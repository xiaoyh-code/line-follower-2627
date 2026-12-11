import transferPath from "./arm-paths.json" with {type:"json"};
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import loadMujoco from '@mujoco/mujoco';
import {createController} from './controller.js';
import {layout} from './layout.js';

const xml = await readFile(new URL('./workcell.xml', import.meta.url), 'utf8');
const mj = await loadMujoco();
const assetFiles = [...new Set(Array.from(xml.matchAll(/file="([^"]+)"/g), match => match[1]))];
const files = await Promise.all(assetFiles.map(async name => [name, await readFile(new URL(name, import.meta.url))]));

function withLine(check) {
  const vfs = new mj.MjVFS();
  let model;
  try {
    for (const [name, bytes] of files) vfs.addBuffer(name, new Uint8Array(bytes));
    model = mj.MjModel.from_xml_string(xml, vfs);
  } finally { vfs.delete(); }
  const data = new mj.MjData(model);
  try { check(createController(mj, model, data), model, data); }
  finally { data.delete(); model.delete(); }
}

function runTo(line, phase, during = () => {}) {
  for (let i = 0; i < 700; i++) {
    const state = line.update(0.05);
    assert.equal(state.fault, null);
    during(state);
    if (state.phase === phase) return state;
  }
  assert.fail('Did not reach ' + phase + ' from ' + line.snapshot().phase);
}

function close(actual, expected, tolerance = 0.003) {
  assert.ok(Math.abs(actual - expected) < tolerance, actual + ' differs from ' + expected);
}

test('SO-101 wrists flip and carry specimens to separate exits', () => withLine((line, model, data) => {
  for (const [id, outcome] of [['R', 'reject'], ['K', 'release']]) {
    line.start(id);
    const peak = {lift: 0, angle: 0, push: 0, wristLow: Infinity, wristHigh: -Infinity, transferY: 0};
    const roll=model.jnt_qposadr[mj.mj_name2id(model,3,'r1_wrist_roll')];
    const tip=mj.mj_name2id(model,6,'r2_tcp');
    const scan = runTo(line, 'scan', state => {
      peak.wristLow=Math.min(peak.wristLow,data.qpos[roll]);
      peak.wristHigh=Math.max(peak.wristHigh,data.qpos[roll]);
      peak.lift = Math.max(peak.lift, state.joints.a1_lift);
      peak.angle = Math.max(peak.angle, state.joints.a1_roll);
    });
    assert.ok(peak.wristHigh-peak.wristLow>3.0);
    assert.ok(peak.lift > 0.115 && peak.angle > 3.10);
    const specimen = scan.samples.find(s => s.id === id);
    const position = data.xpos.subarray(specimen.bodyId * 3, specimen.bodyId * 3 + 3);
    close(position[0], layout.scanX);
    close(position[2], layout.beltZ + layout.upsideDownOffset);
    const quaternion = data.xquat.subarray(specimen.bodyId * 4, specimen.bodyId * 4 + 4);
    close(Math.abs(quaternion[2]), 1);
    line.decide(outcome);
    const end = runTo(line, 'idle', state => { peak.push = Math.max(peak.push, state.joints.a2_push); if(state.phase==='a2_push') peak.transferY=Math.min(peak.transferY,data.site_xpos[3*tip+1]); });
    const completed = end.events.filter(e => e.type === 'completed' && e.id === id);
    assert.equal(completed.length, 1);
    assert.equal(completed[0].destination, outcome === 'release' ? 'hold' : 'return');
    close(completed[0].position[1], outcome === 'release' ? 0 : layout.rejectY);
    if(outcome==='reject') assert.ok(peak.transferY < -0.275);
    assert.equal(peak.push > 0.395, outcome === 'reject');
    assert.throws(() => line.start(id), /unique/);
  }
}));

test('ten independent MuJoCo bodies stay in separate pockets until human decisions', () => withLine(line => {
  for (let i = 0; i < 10; i++) {
    const id = 'Q' + i;
    line.start(id);
    runTo(line, 'scan');
    line.decide('review');
    const s = runTo(line, 'idle');
    assert.equal(s.slots[i], id);
    const resident = s.samples.find(r => r.id === id);
    close(resident.pose[0], layout.bufferX[i]);
    close(resident.pose[1], layout.bufferY);
    assert.equal(new Set(s.samples.map(r => r.bodyId)).size, i + 1);
  }
  assert.throws(() => line.start('backpressure'), /full/);
  assert.throws(() => line.setManual(true));
  for (const [slot, decision] of [[9, 'reject'], [0, 'release']]) {
    line.resolve(slot, decision);
    const end = runTo(line, 'idle');
    const event = end.events.at(-1);
    assert.equal(event.id, 'Q' + slot);
    assert.equal(event.type, 'completed');
    assert.equal(event.outcome, decision);
    assert.equal(event.destination, decision === 'release' ? 'hold' : 'return');
    assert.equal(end.slots[slot], null);
    assert.equal(end.slots[4], 'Q4');
    assert.throws(() => line.resolve(slot, decision));
  }
  line.start('backpressure');
  assert.equal(line.snapshot().activeId, 'backpressure');
}));

test('manual targets move servo axes and home before automatic intake resumes', () => withLine(line => {
  line.setManual(true);
  line.setManualTarget('a1_lift', 0.105);
  line.setManualTarget('a1_roll', 1.0);
  line.setManualTarget('a2_push', 0.18);
  line.setManualTarget('a3_x', 0.25);
  line.setManualTarget('a3_y', 0.15);
  assert.throws(() => line.start('manualCollision'));
  assert.throws(() => line.setManualTarget('a2_push', 12));
  const moved = line.update(1.5);
  for (const [name, target] of Object.entries(moved.targets)) close(moved.joints[name], target, 0.015);
  line.setManual(false);
  const home = runTo(line, 'idle');
  for (const value of Object.values(home.joints)) close(value, 0, 0.035);
  line.start('fresh');
}));

test('manual undersize handoff retains the measured specimen through wrist-driven transfer', () => withLine((line, model, data)=>{
  line.start('small');runTo(line,'scan');line.decide('reject',true);
  const input=runTo(line,'manual');assert.equal(input.activeId,'small');
  line.manualGrip(true);
  assert.equal(line.snapshot().attached,1);
  assert.throws(()=>line.manualGrip(false),/副帶/);
  const axes=['shoulder_pan','shoulder_lift','elbow_flex','wrist_flex','wrist_roll'];
  for(const row of transferPath['2']){
    axes.forEach((axis,i)=>line.setManualTarget('r2_'+axis,row[i]));
    line.update(.05);
  }
  line.update(.4);
  assert.ok(line.snapshot().samples[0].pose[1]<-.27);
  line.manualGrip(false);
  assert.equal(runTo(line,'idle').events.at(-1).destination,'return');
}));

test('side-entry grip turns the attached carapace belly-up before release',()=>withLine((line,model,data)=>{
  line.start('side');const site=mj.mj_name2id(model,6,'r1_tcp');
  let checked=false;
  for(let k=0;k<500;k++){
    const s=line.update(.025),sample=s.samples[0];
    if(s.phase==='a1_lower' && s.joints.a1_roll>3.04 && sample.orientation){
      const [x,y]=sample.orientation;
      assert.ok(1-2*(x*x+y*y)<-.94,'dorsal normal must point down while attached');
      assert.ok(-data.site_xmat[site*9+5]>.90,'gripper approaches horizontally from the side');
      checked=true;break;
    }
  }
  assert.ok(checked,JSON.stringify(line.snapshot().events.at(-1)));
}));
