import * as THREE from 'three';
import {OrbitControls} from 'three/addons/controls/OrbitControls.js';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';

const MODEL_URL = new URL('../king-crab.glb', import.meta.url).href;
const VIEW_KEYS = ['top','oblique','bottom'];
const FIXTURE_SCALE = 0.36;
const gltfBasis = new THREE.Matrix4().set(
  0,0,-1,0, -1,0,0,0, 0,1,0,0, 0,0,0,1
);
const unitCube = new THREE.BoxGeometry(2,2,2);
const unitSphere = new THREE.SphereGeometry(1,24,14);
const unitTube = new THREE.CylinderGeometry(1,1,2,32).rotateX(Math.PI/2);

function copyPose(object, positions, matrices, index) {
  const p=index*3, m=index*9;
  object.matrix.set(
    matrices[m],matrices[m+1],matrices[m+2],positions[p],
    matrices[m+3],matrices[m+4],matrices[m+5],positions[p+1],
    matrices[m+6],matrices[m+7],matrices[m+8],positions[p+2], 0,0,0,1
  );
  object.matrixWorldNeedsUpdate=true;
}

function geometryFor(model,id) {
  const type=model.geom_type[id];
  const [a,b,c]=model.geom_size.slice(3*id,3*id+3);
  switch(type) {
    case 0: return [new THREE.PlaneGeometry(2*(a||15),2*(b||15)),[1,1,1]];
    case 2: return [unitSphere,[a,a,a]];
    case 3: return [new THREE.CapsuleGeometry(a,2*b,4,16).rotateX(Math.PI/2),[1,1,1]];
    case 4: return [unitSphere,[a,b,c]];
    case 5: return [unitTube,[a,a,b]];
    case 6: return [unitCube,[a,b,c]];
    case 7: {
      const mid=model.geom_dataid[id];
      const va=model.mesh_vertadr[mid],nv=model.mesh_vertnum[mid];
      const fa=model.mesh_faceadr[mid],nf=model.mesh_facenum[mid];
      const geo=new THREE.BufferGeometry();
      geo.setAttribute('position',new THREE.Float32BufferAttribute(model.mesh_vert.slice(va*3,(va+nv)*3),3));
      geo.setIndex(Array.from(model.mesh_face.slice(fa*3,(fa+nf)*3)));
      geo.computeVertexNormals();
      return [geo,[1,1,1]];
    }
    default:return null;
  }
}

function cameraFromModel(mj,model,data,name) {
  const id=mj.mj_name2id(model,7,name);
  if(id<0) throw Error('MJCF missing camera '+name);
  const camera=new THREE.PerspectiveCamera(THREE.MathUtils.radToDeg(2*Math.atan(Math.tan(THREE.MathUtils.degToRad(model.cam_fovy[id]/2))*0.75)),16/9,.005,12);
  camera.matrixAutoUpdate=false;
  copyPose(camera,data.cam_xpos,data.cam_xmat,id);
  camera.updateMatrixWorld(true);
  return camera;
}

function pixelsToCanvas(bytes,w,h) {
  const canvas=document.createElement('canvas');
  canvas.width=w;canvas.height=h;
  const ctx=canvas.getContext('2d');
  const frame=ctx.createImageData(w,h);
  // WebGL reads back from the lower left. All measurements use image top-left.
  for(let y=0;y<h;y++) frame.data.set(bytes.subarray((h-1-y)*w*4,(h-y)*w*4),y*w*4);
  ctx.putImageData(frame,0,0);
  return {canvas,frame};
}

export async function createDisplay(canvas,mj,model,data) {
  const renderer=new THREE.WebGLRenderer({canvas,antialias:true,powerPreference:'high-performance'});
  renderer.setPixelRatio(Math.min(devicePixelRatio,2));
  renderer.shadowMap.enabled=true;
  renderer.shadowMap.type=THREE.PCFShadowMap;
  renderer.toneMapping=THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure=1.16;
  const scene=new THREE.Scene();
  const background=new THREE.Color(0xe1e9e6);
  scene.background=background;
  const equipment=new THREE.Group();
  scene.add(equipment);
  const sky=new THREE.HemisphereLight(0xfaffff,0xc2bbad,2.15);
  const key=new THREE.DirectionalLight(0xffeddd,2.7);
  key.position.set(-2,-3,5);
  key.shadow.mapSize.set(2048,2048);
  Object.assign(key.shadow.camera,{left:-2,right:2,top:1.8,bottom:-1.8,near:.05,far:10});
  key.shadow.normalBias=.0015;key.shadow.bias=-.00015;key.castShadow=true;
  const fill=new THREE.DirectionalLight(0xd1eeff,1.1);fill.position.set(2,2,2);
  scene.add(sky,key,fill);
  const poses=[],specimens=[],camProps=[];
  const mats=new Map();
  const specimenIds=new Set();
  const asset=(await new GLTFLoader().loadAsync(MODEL_URL)).scene;
  for(let i=1;i<model.nbody;i++){
    const name=mj.mj_id2name(model,1,i);
    if(!/^crab\d+$/.test(name)) continue;
    specimenIds.add(i);
    const g=new THREE.Group();g.matrixAutoUpdate=false;
    const colored=asset.clone(true);colored.quaternion.setFromRotationMatrix(gltfBasis);
    colored.scale.setScalar(FIXTURE_SCALE);
    colored.traverse(o=>{if(o.isMesh){o.castShadow=true;o.receiveShadow=true;}});
    g.add(colored);scene.add(g);specimens.push([i,g]);
  }
  for(let i=0;i<model.ngeom;i++) {
    if(specimenIds.has(model.geom_bodyid[i]) || model.geom_group[i]===4) continue;
    const matid=model.geom_matid[i], rgba=matid<0?model.geom_rgba:model.mat_rgba;
    const start=4*(matid<0?i:matid);
    const [r,g,b,alpha]=rgba.slice(start,start+4);
    if(alpha<.015) continue;
    const name=mj.mj_id2name(model,5,i)||'';
    const materialKey=[r,g,b,alpha].join(',');
    if(!mats.has(materialKey)) mats.set(materialKey,new THREE.MeshStandardMaterial({
      color:new THREE.Color().setRGB(r,g,b,THREE.SRGBColorSpace),roughness:alpha<1?.21:.55,
      metalness:alpha<1?.04:.22,transparent:alpha<1,opacity:alpha,depthWrite:alpha>=1,
      side:THREE.DoubleSide
    }));
    const desc=geometryFor(model,i);
    if(!desc) continue;
    const [geometry,scale]=desc;
    const mesh=new THREE.Mesh(geometry,mats.get(materialKey));
    mesh.scale.set(...scale);
    mesh.castShadow=alpha>.98 && model.geom_type[i]!==0;
    mesh.receiveShadow=true;
    const pose=new THREE.Group();pose.matrixAutoUpdate=false;pose.add(mesh);equipment.add(pose);
    poses.push([i,pose]);
    if(/lens|camera|cam_(top|oblique|bottom)|housing/i.test(name)) camProps.push(pose);
  }
  const overview=new THREE.OrthographicCamera(-1,1,1,-1,.01,45);
  overview.up.set(0,0,1);
  const controls=new OrbitControls(overview,canvas);
  controls.enablePan=true;controls.maxPolarAngle=Math.PI*.49;
  controls.minZoom=.55;controls.maxZoom=6;
  const cams=Object.fromEntries(VIEW_KEYS.map(k=>[k,cameraFromModel(mj,model,data,k)]));
  const white=new THREE.MeshBasicMaterial({color:0xffffff,side:THREE.DoubleSide,toneMapped:false});
  const black=new THREE.MeshBasicMaterial({color:0x000000,side:THREE.DoubleSide,toneMapped:false});
  const views={
    overview: {target:[0,.0,.66],offset:[1.25,-3.7,2.6],width:2.82,height:1.48},
    fork: {target:[-.68,0,.69],offset:[.65,-2.9,1.9],width:1.05,height:.9},
    optical: {target:[-.12,0,.66],offset:[1.15,-3.0,1.9],width:.95,height:.97},
    buffer: {target:[.24,.26,.66],offset:[1.1,-3.5,2.6],width:1.95,height:1.15}
  };
  let wrist=null; const wristCams=Object.fromEntries(['wrist1','wrist2','wrist3'].map(name=>[name,{id:mj.mj_name2id(model,7,name),cam:new THREE.PerspectiveCamera(72,16/9,.004,12)}]));
  function wristCam(name){const {cam,id}=wristCams[name];cam.matrixAutoUpdate=false;copyPose(cam,data.cam_xpos,data.cam_xmat,id);cam.updateMatrixWorld(true);return cam;}
  let preset='overview', targets=new Map();
  function size(force=false) {
    const {width,height}=canvas.getBoundingClientRect();
    if(!width||!height) return;
    const dpr=renderer.getPixelRatio();
    if(!force&&Math.abs(canvas.width-width*dpr)<2&&Math.abs(canvas.height-height*dpr)<2) return;
    renderer.setSize(width,height,false);
    const current=views[preset], aspect=width/height;
    const h=Math.max(current.height,current.width/aspect);
    Object.assign(overview,{left:-h*aspect/2,right:h*aspect/2,top:h/2,bottom:-h/2});
    overview.updateProjectionMatrix();
  }
  function setView(name) {
    wrist=wristCams[name]?name:null;
    const view=views[name];
    if(!view) return;
    preset=name;overview.zoom=1;
    controls.target.set(...view.target);
    overview.position.copy(controls.target).add(new THREE.Vector3(...view.offset));
    overview.lookAt(controls.target);controls.update();size(true);
  }
  function sync() {
    // Acquire typed views once per update; MuJoCo owns their backing memory.
    const gp=data.geom_xpos,gm=data.geom_xmat,bp=data.xpos,bm=data.xmat;
    for(const [i,o] of poses) copyPose(o,gp,gm,i);
    for(const [i,o] of specimens) {
      copyPose(o,bp,bm,i);
      o.visible=bp[3*i+2]>.03 && bp[3*i+2]<1.5 && Math.abs(bp[3*i])<1.55 && Math.abs(bp[3*i+1])<1;
    }
    scene.updateMatrixWorld(true);
  }
  function draw() {size();sync();const cam=wrist?wristCam(wrist):overview;if(wrist){cam.aspect=canvas.clientWidth/canvas.clientHeight;cam.updateProjectionMatrix();}renderer.render(scene,cam);}
  function renderOffscreen(camera,w,h) {
    const k=w+'x'+h;
    if(!targets.has(k)) {
      const target=new THREE.WebGLRenderTarget(w,h);
      target.texture.colorSpace=THREE.SRGBColorSpace;targets.set(k,target);
    }
    const target=targets.get(k), bytes=new Uint8Array(w*h*4);
    renderer.setRenderTarget(target);
    try {renderer.render(scene,camera);renderer.readRenderTargetPixels(target,0,0,w,h,bytes);}
    finally {renderer.setRenderTarget(null);}
    return pixelsToCanvas(bytes,w,h);
  }
  function pass(view,w,h,mode='rgb',bodyId) {
    const restores=[];const was=scene.background;
    const previousOverride=scene.overrideMaterial;
    function visible(o,show){restores.push([o,o.visible]);o.visible=show;}
    const mask=mode==='mask', backlit=view==='bottom'&&mode==='rgb';
    try {
      for(const p of camProps) visible(p,false);
      if(mask||backlit) {
        if(mask){
          visible(equipment,false);
        } else {
          for(const [i,o] of poses) if(!/fiducial|calibration|reference/i.test(mj.mj_id2name(model,5,i)||'')) visible(o,false);
        }
        for(const [id,sample] of specimens) {
          if(bodyId!=null&&id!==bodyId) visible(sample,false);
          if(sample.visible) sample.traverse(o=>{
          if(o.isMesh&&mask&&!/Carapace_solid_shell|Carapace_spines_and_tubercles/i.test(o.name)) visible(o,false);
          });
        }
        scene.background=mask?new THREE.Color(0):new THREE.Color(0xffffff);
        scene.overrideMaterial=mask?white:black;
      }
      return renderOffscreen(cams[view],w,h);
    } finally {
      scene.background=was;scene.overrideMaterial=previousOverride;
      for(const [obj,original] of restores) obj.visible=original;
    }
  }
  const sizeW=640,sizeH=360;
  function calibration(view) {
    return Array.from({length:4},(_,index)=>{
      const id=mj.mj_name2id(model,6,'cal_'+index);
      if(id<0) throw Error('Missing calibration target');
      const v=new THREE.Vector3().fromArray(data.site_xpos,3*id).project(cams[view]);
      return [(v.x+1)*sizeW/2,(1-v.y)*sizeH/2];
    });
  }
  function captureFrame({raw=false,timeMs=0,bodyId}={}) {
    sync();
    const masks={},cal={};
    for(const view of ['bottom','oblique']){
      masks[view]=pass(view,sizeW,sizeH,'mask',bodyId).frame;
      cal[view]=calibration(view);
    }
    const images=raw?Object.fromEntries(VIEW_KEYS.map(view=>[view,pass(view,640,360,'rgb',bodyId).canvas.toDataURL('image/png')])):null;
    return {timeMs,masks,calibration:cal,raw:images,meta:{
      capture:'three-webgl-from-mujoco-world-and-cameras', rawResolution:[640,360],
      maskResolution:[sizeW,sizeH], maskSource:'renderer mesh-ID carapace pass', fixtureScale:FIXTURE_SCALE,
      calibrationSource:'projected MJCF fiducial corners on belt plane',bottomIllumination:'idealized transmitted silhouette; no spectral optics'
    }};
  }
  function cameraPreviews(){sync();return Object.fromEntries(VIEW_KEYS.map(view=>[view,pass(view,640,360).canvas.toDataURL('image/jpeg',.84)]));}
  setView('overview');draw();
  return {wristImage(name){sync();const cam=wristCam(name);cam.aspect=16/9;cam.updateProjectionMatrix();return renderOffscreen(cam,640,360).canvas.toDataURL("image/jpeg",.72);},setSpecimen(bodyId,factor){const g=specimens.find(([id])=>id===bodyId)?.[1]; if(g) g.children[0].scale.setScalar(FIXTURE_SCALE*factor);},draw,setView,captureFrame,cameraPreviews,dispose(){
    controls.dispose();for(const t of targets.values()) t.dispose();renderer.dispose();
  }};
}
