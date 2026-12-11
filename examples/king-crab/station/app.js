import load from '@mujoco/mujoco';
import wasm from '@mujoco/mujoco/mujoco.wasm?url';
import xml from './workcell.xml?raw';
import {zipSync,strToU8} from 'three/addons/libs/fflate.module.js';
import {createController,JOINT_NAMES} from './controller.js';
import {createDisplay} from './display.js';
import {measureFrame,buildInspection,reviewInspection} from './inspection.js';

const $=id=>document.getElementById(id);
$('plan-link').href=new URL('../workcell-plan.svg',import.meta.url).href;
$('scene-link').href=new URL('./workcell-mjcf.zip',import.meta.url).href;
const cams=['top','oblique','bottom'];
const labels={release:'留艙',reject:'剔除',review:'人工覆核'};
const phases={idle:'等候入料',intake:'入料',a1_lift:'1 號 SO-101 托起',a1_flip:'反肚 180°',a1_lower:'放回主帶',to_scan:'送往拍攝窗',scan:'同步取像',to_hold:'送入艙',to_eject:'送往剔除位',a2_push:'2 號 SO-101 搬往副帶',to_return:'沿副帶放流',manual:'手動示範',fault:'致動器異常'};
const records=new Map();
let controller,display,state,paused=false,index=0,selected=null,shown=null,capture=null,settings;
let episode=null,recording=false;
const message=m=>{$('message').textContent=m;};
for(const key of ['shape','spines']) $(''+key).replaceChildren(...[['unknown','未判讀'],['red_king','紅帝王蟹'],['snow','雪蟹'],['other','其他']].map(([v,t])=>new Option(t,v)));

function show(id){
  shown=id;
  const item=records.get(id);
  if(!item) return;
  for(const camera of cams) $('img-'+camera).src=item.images[camera];
  $('capture-label').textContent=id+' · '+item.audit.frameCount+' 組同步影像 · 虛擬 640×360 / 30 fps';
}
function download(name,bytes,mime){
  const url=URL.createObjectURL(new Blob([bytes],{type:mime}));
  const a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),5000);
}
function exportCase(item){
  const id=item.audit.id;
  const files={'record.json':strToU8(JSON.stringify({...item.audit,routing:item.route,events:state.events.filter(e=>e.id===id)},null,2))};
  for(const camera of cams) files[camera+'.png']=Uint8Array.from(atob(item.images[camera].split(',')[1]),c=>c.charCodeAt(0));
  download(id+'.zip',zipSync(files,{level:0}),'application/zip');
}
function logs(){
  const rows=[];
  for(const [id,item] of [...records].reverse()){
    const row=document.createElement('article');row.className='record';
    const title=document.createElement('div');title.className='record-title';
    const button=document.createElement('button');button.textContent=id;button.onclick=()=>show(id);
    const outcome=document.createElement('strong');outcome.textContent=(['inspection','size'].includes(item.route.mode)?'':'試車 · ')+labels[item.audit.reviewEvents.length?item.audit.finalDecision:item.route.outcome];
    title.append(button,outcome);
    const p=document.createElement('p');
    const {bottom,oblique,differenceMm}=item.audit.measurements;
    const fmt=n=>Number.isFinite(n)?n.toFixed(2)+' mm':'—';
    p.textContent='底視 '+fmt(bottom.medianMm)+' ／斜視 '+fmt(oblique.medianMm)+' ／差 '+fmt(differenceMm)+'。'+item.audit.reasons.join(' ');
    const save=document.createElement('button');save.className='download';save.textContent='下載影像同記錄';save.onclick=()=>exportCase(item);
    row.append(title,p,save);rows.push(row);
  }
  $('records').replaceChildren(...rows);$('log-count').textContent=rows.length+' 宗';
}
const slots=Array.from({length:10},(_,i)=>{
  const b=document.createElement('button');b.textContent=String(i+1).padStart(2,'0');b.disabled=true;
  b.onclick=()=>{selected=i;controller.inspectSlot(i);show(state.slots[i]);$('view').value="wrist3";display.setView("wrist3");refresh();};$('slots').append(b);return b;
});
function refresh(){
  const idle=state.phase==='idle';
  $('start').disabled=!idle||state.slots.every(Boolean);
  $('pause').disabled=idle||state.phase==='manual'||state.phase==='fault';
  $('manual-tab').disabled=!(idle&&!state.slots.some(Boolean)||state.phase==='manual');
  $('line-tab').disabled=state.phase==='manual_home';
  $('total-done').textContent=String(state.events.filter(e=>e.type==='completed').length).padStart(2,'0');
  $('slot-count').textContent=state.slots.filter(Boolean).length;
  $('case-label').textContent=state.activeId??'等候個案';
  const phase=paused?'已暫停':phases[state.phase]??(state.phase.startsWith('a3_')?'3 號臂執行覆核':state.phase==='manual_home'?'致動器復位':'輸送及對位');
  if($('phase-label').textContent!==phase) $('phase-label').textContent=phase;
  $('sim-clock').textContent='T + '+state.time.toFixed(1)+' s';
  slots.forEach((b,i)=>{
    const id=state.slots[i];b.disabled=!id||!records.has(id);
    b.classList.toggle('occupied',!!id);
    b.title=id??'空格';b.setAttribute('aria-pressed',String(i===selected&&!!id));
  });
  const id=selected===null?null:state.slots[selected];
  const pending=id&&state.samples.some(s=>s.id===id&&s.stage==='buffered');
  $('review-action').hidden=!id;
  $('empty-review').hidden=!!id;
  $('review-case').textContent=id?'格 '+(selected+1)+' · '+id:'';
  $('approve').disabled=$('decline').disabled=!idle||!pending;
  if(state.fault) message(state.fault);
}
function begin(){
  if(!['threshold','margin'].every(k=>$(k).reportValidity()&&$(k).value!=='')) return;
  settings={
    teachReject:$('teach-reject').checked,mode:$('routing').value, count:Number($('frames').value),
    profile:{metric:$('routing').value==='size'?'width':$('metric').value,thresholdMm:Number($('threshold').value),boundaryMm:Number($('margin').value)},
    observations:{appendageCount:Number($('legs').value)||null,shapeVote:$('shape').value,spineVote:$('spines').value,sex:$('sex').value,quality:$('quality').value}
  };
  message('');selected=null;
  state=controller.start('RKC-'+String(++index).padStart(3,'0'));display.setSpecimen(state.samples.find(s=>s.id===state.activeId).bodyId,Number($('specimen').value));refresh();
}
function take(){
  capture??={id:state.activeId,start:state.time,frames:[]};
  if(state.time+.0051<capture.start+capture.frames.length/30) return;
  // Record all three camera outputs at the same MuJoCo state for each simulated FPS sample.
  const frame=display.captureFrame({raw:true,timeMs:state.time*1000,bodyId:state.samples.find(s=>s.id===state.activeId)?.bodyId});
  capture.frames.push(measureFrame(frame));
  capture.images=frame.raw;
  if(capture.frames.length<settings.count) return;
  const audit=buildInspection({id:capture.id,frames:capture.frames,profile:settings.profile,observations:settings.observations,
    cameraFiles:Object.fromEntries(cams.map(k=>[k,k+'.png'])),capturedAt:new Date().toISOString(),
    evidence:{...frame.meta,source:'virtual MuJoCo cameras',profile:'LeRobot preview output',nominalFps:30,physicalCameraUsed:false,savedImages:'last synchronized group'}});
  if(settings.mode==='size'){
    const width=audit.measurements.bottom.medianMm;
    audit.originalEvidenceDecision=audit.decision;
    audit.decision=!Number.isFinite(width)||width===settings.profile.thresholdMm?'review':width>settings.profile.thresholdMm?'release':'reject';
    audit.finalDecision=audit.decision==='review'?null:audit.decision;
    audit.reasons=[Number.isFinite(width)?'底視殼闊 '+width.toFixed(2)+' mm，門檻 '+settings.profile.thresholdMm+' mm。':'未取得有效尺寸。'];
  }
  const outcome=['size','inspection'].includes(settings.mode)?audit.decision:settings.mode;
  const item={audit,images:capture.images,route:{mode:settings.mode,outcome}};
  if(outcome==='review'&&audit.decision!=='review') {
    item.audit={...audit,finalDecision:null};
  }
  records.set(audit.id,item);show(audit.id);logs();capture=null;
  state=controller.decide(outcome,settings.teachReject);
}
function resolve(outcome){
  const id=state.slots[selected],item=records.get(id);
  const operator=$('operator').value.trim();
  if(!operator){message('請填覆核人姓名或代號。');$('operator').focus();return;}
  const updated=item.audit.decision==='review' ? reviewInspection(item.audit,{decision:outcome,operator,decidedAt:new Date().toISOString()}) :
    {...item.audit,finalDecision:outcome,reviewEvents:[{decision:outcome,operator,decidedAt:new Date().toISOString(),source:'route_test'}]};
  state=controller.resolve(selected,outcome);item.audit=updated;logs();refresh();message('');
}
function bind(){
  const wrap=fn=>()=>{try{fn();}catch(e){message(e.message);}};
  $('start').onclick=wrap(begin);
  $('pause').onclick=()=>{paused=!paused;$('pause').textContent=paused?'繼續流水線':'暫停流水線';refresh();};
  $('approve').onclick=wrap(()=>resolve('release'));$('decline').onclick=wrap(()=>resolve('reject'));
  $('view').onchange=e=>display.setView(e.target.value);
  const manual=on=>{
    state=controller.setManual(on);$('automatic').hidden=on;$('manual').hidden=!on;
    $('line-tab').setAttribute('aria-pressed',String(!on));$('manual-tab').setAttribute('aria-pressed',String(on));
    if(!on&&recording) $('record').click();
    if(on){$('demo-arm').value='0';switchArm();}else{$('view').value='overview';display.setView('overview');}
    refresh();
  };
  function switchArm(){
    const i=Number($('demo-arm').value);
    try{controller.manualStage(i);}catch(e){$('demo-arm').value=String(state.manualArm);message(e.message);return;}
    state=controller.snapshot();
    display.setSpecimen(state.samples.find(x=>x.id==='DEMO').bodyId,i===0?1:.72);
    $('view').value='wrist'+(i+1);display.setView($('view').value);
    for(const [name,value] of Object.entries(state.armTargets)){
      const input=$(name);input.parentNode.hidden=!name.startsWith('r'+(i+1)+'_');
      input.value=value;input.parentNode.querySelector('output').textContent=Number(value).toFixed(2)+' rad';
    }
    message(i===0?'夾實後調低腕轉角度，從腕鏡方向順時針翻身。':'夾實細蟹，移到副帶上方後放開。');
  }
  $('demo-arm').onchange=switchArm;
  for(const [id,close] of [['grasp',true],['letgo',false]]) $(id).onclick=wrap(()=>{controller.manualGrip(close);message(close?'已附著夾爪':'已放開');});
  $('line-tab').onclick=wrap(()=>manual(false));$('manual-tab').onclick=wrap(()=>manual(true));
  $('record').onclick=()=>{
    recording=!recording;
    if(recording) episode={kind:'mujoco_joint_demonstration',units:'metres and radians',nominalFps:30,steps:[]};
    $('record').textContent=recording?'停止錄製':'開始錄製關節示範';
    $('episode-export').disabled=recording||!episode?.steps.length;
  };
  $('episode-export').onclick=()=>download('mujoco-joint-demo.json',JSON.stringify(episode,null,2),'application/json');
  for(const button of document.querySelectorAll('[data-camera]')) button.onclick=()=>{
    const key=button.dataset.camera;
    if(!records.has(shown))return;
    $('zoom-image').src=records.get(shown).images[key];$('zoom-image').alt=$('img-'+key).alt;
    $('zoom-name').textContent=shown+' · '+$('img-'+key).alt;$('zoom').showModal();
  };
  $('close-zoom').onclick=()=>$('zoom').close();
}
async function boot(){
  const mj=await load({locateFile:()=>wasm});
  const vfs=new mj.MjVFS();
  const assets=import.meta.glob('./assets/*.{msh,png,stl}',{eager:true,query:'?url',import:'default'});
  const binaries=await Promise.all(Object.entries(assets).map(async ([name,url])=>{
    const r=await fetch(url);if(!r.ok)throw Error('資產載入失敗 '+name);
    return [name.slice(2),new Uint8Array(await r.arrayBuffer())];
  }));
  for(const [name,bytes] of binaries) vfs.addBuffer(name,bytes);
  const model=mj.MjModel.from_xml_string(xml,vfs);vfs.delete();
  const data=new mj.MjData(model);
  controller=createController(mj,model,data);
  display=await createDisplay($('world'),mj,model,data);
  state=controller.snapshot();
  const captions=['底座','肩','肘','腕俯仰','腕轉','夾爪'];
  Object.keys(state.armPositions).forEach((name,i)=>{
    const j=mj.mj_name2id(model,19,name);
    const [min,max]=model.actuator_ctrlrange.slice(j*2,j*2+2);
    const label=document.createElement('label');label.className='field';
    const head=document.createElement('span');head.className='slider-label';head.textContent=captions[i%6];
    const out=document.createElement('output');head.append(out);
    const input=document.createElement('input');Object.assign(input,{type:'range',id:name,min,max,value:0,step:(max-min)/600});
    input.oninput=()=>{const value=Number(input.value);out.textContent=value.toFixed(3)+' rad';controller.setManualTarget(name,value);};
    label.append(head,input);$('sliders').append(label);
  });
  bind();$('loading').hidden=true;$('engine-state').textContent='運行中';refresh();
  let previous=performance.now(), lastDraw=0;
  function tick(now){
    const delta=Math.max(0,Math.min(.1,(now-previous)/1000));previous=now;
    try{
      if(!paused&&state.phase!=='fault'){
        state=controller.update(state.phase==='scan'?1/30:delta);
        if(state.phase==='scan')take();
        if(state.phase==='manual'&&state.activeId&&$('manual').hidden){
          $('automatic').hidden=true;$('manual').hidden=false;$('demo-arm').value='1';$('demo-arm').disabled=true;
          $('view').value='wrist2';display.setView('wrist2');
          for(const [key,value] of Object.entries(state.armTargets)){const input=$(key);input.parentNode.hidden=!key.startsWith('r2_');input.value=value;input.parentNode.querySelector('output').textContent=value.toFixed(2)+' rad';}
          message('已量出細蟹。可開始錄製，再夾住搬到副帶。');
        }
        if(state.phase!=='manual'&&$('demo-arm').disabled){
          if(recording)$('record').click();
          $('automatic').hidden=false;$('manual').hidden=true;$('demo-arm').disabled=false;
          $('view').value='overview';display.setView('overview');
        }
        if(recording&&state.phase==='manual'&&(!episode.steps.length||state.time-episode.steps.at(-1).time>=1/30-.003))
          {
            const step={time:state.time,targets:state.armTargets,positions:state.armPositions,arm:state.manualArm+1,attached:state.attached,crab:state.samples.find(x=>x.id===(state.activeId??'DEMO'))};
            if(!episode.steps.length||state.time-(episode.lastImageTime??-1)>=.2){step.camera='wrist'+step.arm;step.jpeg=display.wristImage(step.camera);episode.lastImageTime=state.time;}
            episode.steps.push(step);
          }
      }
      if(now-lastDraw>45){display.draw();refresh();lastDraw=now;}
    } catch(e){paused=true;refresh();message(e.message);console.error(e);}
    requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);
}
boot().catch(e=>{$('loading').textContent='場景載入失敗：'+e.message;$('engine-state').textContent='載入失敗';console.error(e);});
