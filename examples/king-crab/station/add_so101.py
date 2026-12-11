"""Integrate RobotStudio SO-101 bodies and solve sampled tool paths in metres."""
from pathlib import Path
from copy import deepcopy
import xml.etree.ElementTree as ET
import json
import numpy as np
import mujoco as mj
from scipy.optimize import least_squares
D=Path(__file__).resolve().parent
def install():
    root=ET.parse(D/'workcell.xml')
    if root.find(".//body[@name='r1_base']") is None:
        src=ET.parse(D/'so101/so101.xml')
        for e in src.findall('default/default'): root.find('default').append(deepcopy(e))
        for e in src.findall('asset/*'):
            e=deepcopy(e)
            if 'file' in e.attrib: e.set('file','assets/'+e.get('file'))
            root.find('asset').append(e)
        for i,(x,y,z,heading) in enumerate([(-.68,-.37,.67,np.pi/2),(.46,-.15,.60,np.pi)],1):
            prefix=f'r{i}_'; body=deepcopy(src.find('worldbody/body'))
            body.attrib.pop('quat');body.set('pos',f'{x} {y} {z}');body.set('euler',f'0 0 {heading}')
            grip=body.find(".//body[@name='gripper']")
            tip=grip.find("geom[@name='fixed_jaw_sph_tip1']")
            ET.SubElement(grip,'site',name='tcp',pos=tip.get('pos'),size='.002')
            for parent in body.iter('body'):
                for g in list(parent.findall('geom')):
                    if g.get('class')!='visual':parent.remove(g)
            for e in body.iter():
                if 'name' in e.attrib:e.set('name',prefix+e.get('name'))
            root.find('worldbody').append(body)
            for a in src.findall('actuator/position'):
                a=deepcopy(a)
                for k in ['name','joint']:a.set(k,prefix+a.get(k))
                root.find('actuator').append(a)
        for g in root.findall('.//geom'):
            if g.get('name','').startswith(('a1_','a2_')):
                g.set('contype','0');g.set('conaffinity','0');g.set('group','4');g.set('rgba','0 0 0 0');g.attrib.pop('material',None)
        root.write(D/'workcell.xml',encoding='utf-8',xml_declaration=True)
    m=mj.MjModel.from_xml_path(str(D/'workcell.xml'));d=mj.MjData(m)
    paths={}
    for i in [1,2]:
        axes=[m.joint(f'r{i}_'+key).id for key in ['shoulder_pan','shoulder_lift','elbow_flex','wrist_flex','wrist_roll']]
        ix=m.jnt_qposadr[axes];limits=m.jnt_range[axes];site=m.site(f'r{i}_tcp').id
        last=np.zeros(5);rows=[];errors=[]
        for t in np.linspace(0,1,61):
            if i==1:
                h=min(t*3,1,(1-t)*3);roll=np.clip(t*3-1,0,1)
                pos=[-.68,-.027,.665+.09*h];wr=1.57-3.14*roll
            else:pos=[.25,-.30*t,.665+.095*np.sin(np.pi*t)];wr=0.
            def residual(q):
                d.qpos[ix]=q;mj.mj_kinematics(m,d)
                axis=-d.site_xmat[site].reshape(3,3)[:,2]
                side=(axis-np.array([0,1,0]))*13 if i==1 else []
                return np.r_[(d.site_xpos[site]-pos)*100,(q[4]-wr)*2,(q-last)*.004,side]
            sol=least_squares(residual,last,bounds=limits.T,max_nfev=140)
            last=sol.x;errors.append(np.linalg.norm(residual(last)[:3])*10);rows.append(last.round(6).tolist())
        print(i,'max tool error mm',max(errors));paths[str(i)]=rows
    (D/'arm-paths.json').write_text(json.dumps(paths))
if __name__=='__main__':install()
