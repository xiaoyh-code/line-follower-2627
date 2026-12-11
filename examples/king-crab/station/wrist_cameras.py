from pathlib import Path
import xml.etree.ElementTree as ET
def install():
    p=Path(__file__).with_name('workcell.xml')
    tree=ET.parse(p)
    for name,parent,pos,axes in [('wrist1','r1_gripper','0.01 -.055 -.015','1 0 0 0 .85 .53'),('wrist2','r2_gripper','0.01 -.055 -.015','1 0 0 0 .85 .53'),('wrist3','a3_fork','.04 -.08 .83','1 0 0 0 .91 .42')]:
        if tree.find(f".//camera[@name='{name}']") is None:
            ET.SubElement(tree.find(f".//body[@name='{parent}']"),'camera',name=name,pos=pos,xyaxes=axes,fovy='72')
    tree.write(p,encoding='utf-8',xml_declaration=True)
if __name__=='__main__':install()

def review_arm():
    from copy import deepcopy
    p=Path(__file__).with_name('workcell.xml')
    tree=ET.parse(p)
    if tree.find(".//body[@name='r3_base']") is not None:return
    gantry=tree.find(".//body[@name='a3_fork']")
    cam=gantry.find("camera[@name='wrist3']");gantry.remove(cam)
    arm=deepcopy(tree.find(".//body[@name='r2_base']"));arm.set('pos','.21 -.15 .60')
    for e in arm.iter():
        if e.get('name','').startswith('r2_'):e.set('name','r3_'+e.get('name')[3:])
    grip=arm.find(".//body[@name='r3_gripper']")
    grip.find("camera[@name='wrist2']").set('name','wrist3')
    gantry.append(arm)
    act=tree.find('actuator')
    for e in list(act):
        if e.get('name','').startswith('r2_'):
            copy=deepcopy(e)
            for key in ['joint','name']:copy.set(key,'r3_'+copy.get(key)[3:])
            act.append(copy)
    tree.write(p,encoding='utf-8',xml_declaration=True)
if __name__=='__main__':review_arm()
