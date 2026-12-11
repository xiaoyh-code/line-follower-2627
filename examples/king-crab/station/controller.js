import {Matrix4,Quaternion,Vector3} from 'three';
// The five positioning servos are integrated by MuJoCo. Rigid specimen transport
// uses a prescribed belt/indexer pose; attached samples follow measured tool axes.
import armPaths from './arm-paths.json' with {type:'json'};
import {layout} from './layout.js';

export const JOINT_NAMES = Object.freeze(['a1_lift', 'a1_roll', 'a2_push', 'a3_x', 'a3_y']);

const {
  beltZ: BELT, pivotZ: ROLL_PIVOT, flipX: A1, scanX: SCAN, pusherX: A2,
  pickupX: BANK_ENTRY, bufferY: BANK_Y, rejectY: REJECT_Y, holdX: EXIT
} = layout;
const INVERTED = BELT + layout.upsideDownOffset;
const SLOTS = layout.bufferX.length;
const HOME = Object.fromEntries(JOINT_NAMES.map(name => [name, 0]));
const LIFT = 0.125;
const FULL_PUSH = 0.405;

const upright = x => [x, 0, BELT, 0];
const inverted = (x, y = 0) => [x, y, INVERTED, Math.PI];
const pocket = index => inverted(layout.bufferX[index], BANK_Y);
const interpolate = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
const ease = t => t * t * (3 - 2 * t);

export function createController(mj, model, data, options = {}) {
  const beltSpeedMps = options.beltSpeedMps ?? 0.22;
  if (!(Number.isFinite(beltSpeedMps) && beltSpeedMps > 0)) throw Error('Invalid belt speed');
  const opt = model.opt;
  const dt = opt.timestep;
  opt.delete?.();
  if (!Number.isFinite(dt) || dt <= 0) throw Error('Invalid MuJoCo timestep');

  function find(kind, name) {
    const id = mj.mj_name2id(model, mj.mjtObj[kind].value, name);
    if (id < 0) throw Error('Missing MuJoCo element: ' + name);
    return id;
  }
  const motors = Object.fromEntries(JOINT_NAMES.map(name => {
    const jid = find('mjOBJ_JOINT', name);
    const drive = find('mjOBJ_ACTUATOR', name + '_drive');
    const limits = model.actuator_ctrlrange;
    return [name, {q: model.jnt_qposadr[jid], drive, min: limits[2 * drive], max: limits[2 * drive + 1]}];
  }));
  const bodies = Array.from({length: SLOTS + 1}, (_, i) => {
    const name = 'crab' + String(i).padStart(2, '0');
    const jid = find('mjOBJ_JOINT', name + '_free');
    return {bodyId: find('mjOBJ_BODY', name), q: model.jnt_qposadr[jid], v: model.jnt_dofadr[jid]};
  });

  const slots = Array(SLOTS).fill(null);
  const residents = Array(bodies.length).fill(null);
  const seen = new Set();
  const events = [];
  const targets = {...HOME};
  let phase = 'idle', active = null, current = null, queue = [], after = null;
  let remainder = 0, elapsed = 0, fromTargets = null, fromPose = null;
  let fault = null;

  const joint = name => data.qpos[motors[name].q];
  const joints = () => Object.fromEntries(JOINT_NAMES.map(name => [name, joint(name)]));
  const emit = (type, extra = {}) => events.push({
    seq: events.length + 1, time: data.time, id: active?.id ?? null, type, ...extra
  });

  function setPhase(next) {
    phase = next;
    if (active) active.stage = next;
  }

  const robotAxes=['shoulder_pan','shoulder_lift','elbow_flex','wrist_flex','wrist_roll','gripper'];
  const robots=[1,2].map(n=>({
    drives:robotAxes.map(k=>find('mjOBJ_ACTUATOR','r'+n+'_'+k)),
    tip:find('mjOBJ_SITE','r'+n+'_tcp'),
    rollQ:model.jnt_qposadr[find('mjOBJ_JOINT','r'+n+'_wrist_roll')]
  }));
  const reviewDrives=robotAxes.map(k=>find("mjOBJ_ACTUATOR","r3_"+k));
  function toolPose(index,pitch){
    const off=robots[index].tip*3,p=data.site_xpos;
    return [p[off],p[off+1],p[off+2]-.025*Math.cos(pitch),pitch];
  }
  let attachment=null, manualArm=0;
  const direct={};
  const allAxes=robots.flatMap((r,i)=>robotAxes.map((k,j)=>({name:'r'+(i+1)+'_'+k,id:r.drives[j],q:model.jnt_qposadr[find('mjOBJ_JOINT','r'+(i+1)+'_'+k)]})));
  function toolMatrix(i){
    const site=robots[i].tip,p=site*3,m=site*9,r=data.site_xmat,t=data.site_xpos;
    return new Matrix4().set(r[m],r[m+1],r[m+2],t[p],r[m+3],r[m+4],r[m+5],t[p+1],r[m+6],r[m+7],r[m+8],t[p+2],0,0,0,1);
  }
  function grasp(i,sample){
    const [x,y,z,pitch]=sample.pose;
    const q=sample.orientation??new Quaternion().setFromAxisAngle(new Vector3(0,1,0),pitch).toArray();
    const world=new Matrix4().compose(new Vector3(x,y,z),new Quaternion(...q),new Vector3(1,1,1));
    attachment={sample,i,relative:toolMatrix(i).invert().multiply(world)};
  }
  function followGrip(){
    if(!attachment)return;
    const {i,sample,relative}=attachment,world=toolMatrix(i).multiply(relative);
    const p=new Vector3(),q=new Quaternion();world.decompose(p,q,new Vector3());
    sample.pose=[p.x,p.y,p.z,sample.pose[3]];sample.orientation=q.toArray();
  }
  function manualStage(i){
    if(phase!=='manual'||attachment)throw Error('請先放開蟹再轉工位');
    manualArm=i;
    residents[0]={id:'DEMO',bodyIndex:0,stage:'manual',pose:i===0?upright(A1):inverted(A2)};
    pinSpecimens();mj.mj_forward(model,data);
  }
  function manualGrip(close){
    if(phase!=='manual')throw Error('請先切換手動模式');
    if(close){const s=active??residents[0],p=toolMatrix(manualArm).elements;
      if(Math.hypot(p[12]-s.pose[0],p[13]-s.pose[1],p[14]-s.pose[2])>.065)throw Error('請先將夾爪移近蟹殼');
      if(manualArm===0&&!attachment){
        const mat=toolMatrix(0).elements;
        if(Math.hypot(p[12]-s.pose[0],p[13]-(s.pose[1]-.027),p[14]-(s.pose[2]+.025))>.022||-mat[9]<.90)
          throw Error('請由近臂一側水平夾住蟹殼邊緣');
      }
      if(!attachment)grasp(manualArm,s);
     }else{
      if(active && (!attachment || Math.abs(active.pose[1]-REJECT_Y)>.085 || active.pose[0]<.12 || active.pose[2]>INVERTED+.10))
        throw Error('請將蟹移到副帶上方再放開');
      attachment=null;
      if(active){active.orientation=null;sequence([transport('to_return',inverted(layout.rejectEndX,REJECT_Y),Math.abs(layout.rejectEndX-active.pose[0]))],()=>completed('reject'));}
    }
    direct['r'+(manualArm+1)+'_gripper']=close?.12:.85;
  }
  function applyControls() {
    const ctrl = data.ctrl;
    reviewDrives.forEach((id,j)=>{ctrl[id]=j===5?.6:armPaths["2"][0][j];});
    const flip=targets.a1_roll>0.001?(1+targets.a1_roll/Math.PI+(1-targets.a1_lift/LIFT))/3:targets.a1_lift/LIFT/3;
    for(let i=0;i<2;i++){
      const t=Math.min(1,Math.max(0,i===0?flip:targets.a2_push/FULL_PUSH))*60;
      const row=armPaths[String(i+1)],a=row[Math.floor(t)],b=row[Math.ceil(t)];
      robots[i].drives.forEach((id,j)=>{ctrl[id]=j===5?((i===0?phase.startsWith('a1_'):phase==='a2_push')?.12:.85):a[j]+(b[j]-a[j])*(t%1);});
    }
    if(phase==="manual") for(const axis of allAxes)ctrl[axis.id]=direct[axis.name];
    for (const name of JOINT_NAMES) ctrl[motors[name].drive] = targets[name];
  }

  function pinSpecimens() {
    const qpos = data.qpos, qvel = data.qvel;
    for (let i = 0; i < bodies.length; i++) {
      const {q, v} = bodies[i];
      // Park unused instances clear of the station, outside all acquisition views.
      const [x, y, z, pitch] = residents[i]?.pose ?? [8 + i, 8, BELT, 0];
      qpos[q] = x;
      qpos[q + 1] = y;
      qpos[q + 2] = z;
      qpos[q + 3] = Math.cos(pitch / 2);
      qpos[q + 4] = 0;
      qpos[q + 5] = Math.sin(pitch / 2);
      qpos[q + 6] = 0;
      if(residents[i]?.orientation){const [x,y,z,w]=residents[i].orientation;qpos.set([w,x,y,z],q+3);}
      qvel.fill(0, v, v + 6);
    }
  }

  function activateNext() {
    current = queue.shift() ?? null;
    if (!current) {
      const finish = after;
      after = null;
      finish?.();
      return;
    }
    elapsed = 0;
    fromTargets = {...targets};
    fromPose = active?.pose.slice();
    if(attachment&&!current.follow){
      if(attachment.i===0 && current.name==='to_scan') fromPose[3]=Math.PI;
      attachment.sample.orientation=null;attachment=null;
    }
    if(current.follow&&!attachment&&['a1_lift','a2_push'].includes(current.name))grasp(current.name==='a1_lift'?0:1,active);
    setPhase(current.name);
  }

  function sequence(steps, done) {
    queue = steps;
    after = done;
    activateNext();
  }

  function onFork() {
    return toolPose(0,Math.max(0,Math.min(Math.PI,data.qpos[robots[0].rollQ]+1.57)));
  }
  const onReviewFork = () => inverted(joint('a3_x'), joint('a3_y'));

  // Linear belt translates at the selected playback speed. The indexer/return
  // chutes below are separate assisted guides, never autonomous gripping claims.
  function transport(name, to, distance, speed = beltSpeedMps, targets = {}) {
    return {name, duration: Math.max(dt, distance / speed), targets, to};
  }
  function servo(name, duration, targets, follow) {
    return {name, duration, targets, follow};
  }

  function start(id) {
    if (phase !== 'idle') throw Error('Line is busy');
    if (slots.every(Boolean)) throw Error('Review buffer is full');
    if (typeof id !== 'string' || !id.trim() || seen.has(id)) throw Error('Expected a unique specimen ID');
    for (let i = 0; i < residents.length; i++) {
      if (residents[i]?.stage === 'completed') residents[i] = null;
    }
    const index = residents.indexOf(null);
    if (index < 0) throw Error('No free specimen proxy');
    seen.add(id);
    active = {id, bodyIndex: index, stage: 'intake', slotIndex: null, decision: null, pose: upright(layout.inletX)};
    residents[index] = active;
    emit('started', {bodyIndex: index, beltSpeedMps});
    sequence([
      transport('intake', upright(A1), A1 - layout.inletX),
      servo('a1_lift', 0.65, {a1_lift: LIFT}, onFork),
      servo('a1_flip', 1.05, {a1_roll: Math.PI}, onFork),
      servo('a1_lower', 0.70, {a1_lift: 0}, onFork),
      transport('to_scan', inverted(SCAN), SCAN - A1)
    ], () => {
      active.pose = inverted(SCAN);
      setPhase('scan');
      emit('scan_ready', {bodyIndex: active.bodyIndex, flipRadians: joint('a1_roll')});
    });
    pinSpecimens();
    mj.mj_forward(model, data);
    return snapshot();
  }

  function completed(outcome) {
    const destination = outcome === 'release' ? 'hold' : 'return';
    active.stage = 'completed';
    active.decision = outcome;
    emit('completed', {outcome, destination, bodyIndex: active.bodyIndex,
      position: active.pose.slice(0, 3), slotIndex: active.slotIndex});
    if (active.slotIndex !== null) slots[active.slotIndex] = null;
    active = null;
    phase = 'idle';
  }

  function decide(outcome,teachReject=false) {
    if (phase !== 'scan') throw Error('Specimen is not at capture station');
    if (!['release', 'reject', 'review'].includes(outcome)) throw Error('Invalid decision');
    const slot = slots.indexOf(null);
    if (outcome === 'review' && slot < 0) throw Error('Review buffer is full');
    active.decision = outcome;
    emit('decision', {outcome});
    // The fork returns once the specimen is clear of the flip station.
    const recover = servo('a1_retract', 0.85, {a1_roll: 0});
    if (outcome === 'release') {
      sequence([recover, transport('to_hold', inverted(EXIT), EXIT - SCAN)], () => completed(outcome));
    } else if(outcome==='reject'&&teachReject){
      sequence([recover,transport('to_eject',inverted(A2),A2-SCAN)],()=>{
        setPhase('manual');manualArm=1;
        for(const a of allAxes)direct[a.name]=data.ctrl[a.id];
        emit('manual_handoff');
      });
    } else if (outcome === 'reject') {
      sequence([
        recover, transport('to_eject', inverted(A2), A2 - SCAN),
        servo('a2_push', 2.1, {a2_push: FULL_PUSH}, () => toolPose(1,Math.PI)),
        transport('to_return', inverted(layout.rejectEndX, REJECT_Y), layout.rejectEndX - A2, beltSpeedMps, {a2_push: 0})
      ], () => completed(outcome));
    } else {
      active.slotIndex = slot;
      slots[slot] = active.id;
      const target = pocket(slot);
      const approachY = 0.16;
      sequence([
        recover, transport('to_review', inverted(BANK_ENTRY), BANK_ENTRY - SCAN),
        transport('index_enter', inverted(BANK_ENTRY, approachY), approachY),
        transport('index_align', inverted(target[0], approachY), Math.abs(BANK_ENTRY - target[0])),
        transport('index_store', target, BANK_Y - approachY)
      ], () => {
        active.stage = 'buffered';
        emit('buffered', {slotIndex: slot, bodyIndex: active.bodyIndex});
        active = null;
        phase = 'idle';
      });
    }
    return snapshot();
  }

  function resolve(slotIndex, outcome) {
    if (phase !== 'idle') throw Error('Line is busy');
    if (!Number.isInteger(slotIndex) || slotIndex < 0 || slotIndex >= SLOTS || slots[slotIndex] === null)
      throw Error('No specimen at selected review slot');
    if (!['release', 'reject'].includes(outcome)) throw Error('Expected release or reject');
    active = residents.find(record => record?.id === slots[slotIndex]);
    const x = pocket(slotIndex)[0];
    const dropX = outcome === 'release' ? EXIT : layout.rejectDropX;
    const dropY = outcome === 'release' ? 0 : REJECT_Y;
    emit('resolved', {slotIndex, outcome, bodyIndex: active.bodyIndex});
    const moves = [
      servo('a3_align', 1, {a3_x: x, a3_y: 0}),
      servo('a3_pick', 0.8, {a3_y: BANK_Y}),
      servo('a3_clear', 0.65, {a3_y: 0.12}, onReviewFork),
      servo('a3_carry', 1.2, {a3_x: dropX}, onReviewFork),
      servo('a3_place', 0.8, {a3_y: dropY}, onReviewFork)
    ];
    if (outcome === 'reject') moves.push(transport('to_return', inverted(layout.rejectEndX, REJECT_Y), layout.rejectEndX - dropX));
    moves.push(servo('a3_retract', 0.9, {a3_x: 0, a3_y: 0}));
    sequence(moves, () => completed(outcome));
    return snapshot();
  }

  function setManual(enabled) {
    if (enabled) {
      if (phase === 'manual') return snapshot();
      if (phase !== 'idle' || slots.some(Boolean)) throw Error('Manual setup requires an empty idle workcell');
      phase = 'manual';
      for(const axis of allAxes)direct[axis.name]=data.ctrl[axis.id];
      manualStage(0);
      emit('manual_started');
    } else if (phase === 'manual') {
      if(active)throw Error('請先完成副帶交接');
      attachment=null;residents[0]=null;
      sequence([servo('manual_home', 1.2, HOME)], () => {phase = 'idle'; emit('manual_ended');});
    }
    return snapshot();
  }
  function setManualTarget(name, target) {
    if (phase !== 'manual') throw Error('Manual mode is disabled');
    const arm=allAxes.find(a=>a.name===name);
    if(arm){const range=model.actuator_ctrlrange;if(target>=range[arm.id*2]&&target<=range[arm.id*2+1])direct[name]=target;return;}
    const axis = motors[name];
    if (!axis || !Number.isFinite(target) || target < axis.min || target > axis.max)
      throw Error('Joint target is outside its actuator range');
    targets[name] = target;
    applyControls();
  }

  function tick() {
    if (current) {
      elapsed += dt;
      const u = Math.min(1, elapsed / current.duration);
      for (const [name, goal] of Object.entries(current.targets)) {
        targets[name] = fromTargets[name] + (goal - fromTargets[name]) * ease(u);
      }
    }
    applyControls();
    mj.mj_step(model, data);
    if (current) {
      if (current.follow && !attachment) active.pose = current.follow();
      if (current.to) active.pose = interpolate(fromPose, current.to, Math.min(1, elapsed / current.duration));
      if (elapsed + 1e-9 >= current.duration) {
        const settled = Object.entries(current.targets).every(([name, goal]) =>
          Math.abs(joint(name) - goal) <= (name === 'a1_roll' ? 0.035 : 0.0025));
        if (settled) activateNext();
        else if (elapsed > current.duration + 4) {
          fault = 'Actuator tracking timeout at ' + phase;
          emit('fault', {reason: fault, joints: joints(), targets: {...targets}});
          current = null;
          setPhase('fault');
        }
      }
    }
    followGrip();
    pinSpecimens();
  }
  function update(seconds) {
    if (!Number.isFinite(seconds) || seconds < 0 || seconds > 60) throw Error('Invalid simulation interval');
    remainder += seconds;
    while (remainder + 1e-12 >= dt) {
      tick();
      remainder -= dt;
    }
    mj.mj_forward(model, data);
    return snapshot();
  }

  function snapshot() {
    const samples = residents.filter(Boolean).map(r => ({
      ...r, pose: r.pose.slice(), bodyId: bodies[r.bodyIndex].bodyId
    }));
    return {
      phase, activeId: active?.id ?? null, activeBodyIndex: active?.bodyIndex ?? null,
      slots: slots.slice(), samples, joints: joints(), targets: {...targets}, events: events.slice(),
      armPositions:Object.fromEntries(allAxes.map(a=>[a.name,data.qpos[a.q]])),armTargets:{...direct},attached:attachment?.i??null,manualArm,time: data.time, beltSpeedMps, fault
    };
  }
  pinSpecimens();
  applyControls();
  mj.mj_forward(model, data);
  return {inspectSlot(i){if(phase==="idle"&&slots[i]){targets.a3_x=layout.bufferX[i];targets.a3_y=BANK_Y;}},manualStage,manualGrip,start, decide, resolve, update, snapshot, setManual, setManualTarget};
}
