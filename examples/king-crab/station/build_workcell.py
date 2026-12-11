"""Build workcell.xml and textured MuJoCo meshes from the original GLB.

Requires Python, NumPy, SciPy and MuJoCo. Distances in the generated model are metres.
"""
import json
import math
import struct
import zlib
from pathlib import Path
from xml.etree import ElementTree as ET

import numpy as np

HERE = Path(__file__).resolve().parent
MESH_DIR = HERE / "assets"
SCALE = 0.36
BELT_Z = 0.64
SCAN_X = -0.12
FORK_PIVOT = 0.66543335


def value(x):
    if isinstance(x, (tuple, list, np.ndarray)):
        return " ".join(value(a) for a in x)
    return f"{x:.9g}" if isinstance(x, (float, np.floating)) else str(x)


def tag(parent, kind, **attrs):
    return ET.SubElement(parent, kind, {k: value(v) for k, v in attrs.items()})


def mesh_xyz(array):
    """GLB is Y-up and faces -Z. The station is Z-up and transports along +X."""
    return np.stack((-array[:, 2], -array[:, 0], array[:, 1]), axis=1)


def png_palette(path, row):
    # Eight identical RGB rows avoid a degenerate one-pixel dimension in viewers.
    h = 8
    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind+data))
    hdr = struct.pack(">2I5B", len(row), h, 8, 2, 0, 0, 0)
    path.write_bytes(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", hdr)
                     + chunk(b"IDAT", zlib.compress((b"\0" + row.tobytes())*h, 9))
                     + chunk(b"IEND", b""))


def convert_meshes(assets):
    """Use a monotonic per-part colour palette to retain the source pigmentation."""
    data = (HERE.parent / "king-crab.glb").read_bytes()
    json_len, = struct.unpack_from("<I", data, 12)
    doc = json.loads(data[20:20+json_len])
    payload = memoryview(data)[28+json_len:]
    def array(idx):
        a = doc["accessors"][idx]
        v = doc["bufferViews"][a["bufferView"]]
        dtype = {5121:"u1", 5123:"<u2", 5125:"<u4", 5126:"<f4"}[a["componentType"]]
        n = {"SCALAR":1, "VEC3":3, "VEC4":4}[a["type"]]
        return np.frombuffer(payload, dtype, count=a["count"]*n,
                             offset=v.get("byteOffset",0)+a.get("byteOffset",0)).reshape(-1,n)
    MESH_DIR.mkdir(exist_ok=True)
    parts = []
    for m in doc["meshes"]:
        name = m["name"]
        prim = m["primitives"][0]
        attrs = prim["attributes"]
        xyz = (mesh_xyz(array(attrs["POSITION"]))*SCALE).astype("<f4")
        normals = mesh_xyz(array(attrs["NORMAL"])).astype("<f4")
        faces = array(prim["indices"]).reshape(-1, 3).astype("<i4")
        linear = array(attrs["COLOR_0"])[:, :3].astype(float)/255.
        srgb = 255*np.where(linear <= .0031308, 12.92*linear, 1.055*linear**(1/2.4)-.055)
        lum = np.sum(srgb * [0.2126, 0.7152, 0.0722], axis=1)
        idx = np.clip(np.rint(lum), 0, 255).astype(int)
        known = np.unique(idx)
        colors = np.array([srgb[idx == i].mean(axis=0) for i in known])
        palette = np.stack([np.interp(np.arange(256), known, channel) for channel in colors.T], axis=1)
        png_palette(MESH_DIR / (name+".png"), np.rint(palette).astype("u1"))
        uv = np.column_stack(((np.clip(lum,0.,255.)+.5)/256., np.full(len(lum),.5))).astype("<f4")
        with (MESH_DIR/(name+".msh")).open("wb") as f:
            f.write(struct.pack("<4i", len(xyz), len(normals), len(uv), len(faces)))
            for block in [xyz, normals, uv, faces]:
                f.write(block.tobytes())
        tag(assets, "mesh", name=name, file="assets/"+name+".msh")
        tag(assets, "texture", name="tex_"+name, type="2d", file="assets/"+name+".png")
        tag(assets,"material",name="mat_"+name,texture="tex_"+name,specular=.27,shininess=.24)
        parts.append(name)
    return parts


def box(parent, name, pos, half, material, touch=False, **kw):
    return tag(parent, "geom", name=name, type="box", pos=pos, size=half,
               material=material, **({"class":"support"} if touch else {}), **kw)


def bar(parent, name, a, b, radius, material):
    return tag(parent, "geom", name=name, type="cylinder", fromto=(*a, *b),
               size=radius, material=material)


def site(parent, name, p):
    return tag(parent, "site", name=name, pos=p, size=.001, group=5, rgba=(1,1,1,0))


def add_belt(world, name, y, width, xmin, xmax, transparent):
    z = BELT_Z
    half = (xmax-xmin)/2
    mid = (xmin+xmax)/2
    surface = "clear_pu" if transparent else "belt_teal"
    box(world, name+"_surface", (mid,y,z-.002), (half,width/2,.002), surface, True)
    box(world, name+"_return", (mid,y,z-.084), (half,width/2,.002), surface)
    for i,x in enumerate([xmin,xmax]):
        bar(world, f"{name}_drum{i}", (x,y-width*.51,z-.043), (x,y+width*.51,z-.043), .042, "roller")
    for sign in [-1,1]:
        rail_y = y+sign*(width/2+.0125)
        box(world, f"{name}_rail{sign}", (mid,rail_y,z-.045), (half+.033,.01,.029),"steel")
        box(world, f"{name}_edge{sign}", (mid,rail_y,z-.011), (half+.033,.006,.004),"dark_metal")
        for i,x in enumerate([xmin,xmax]):
            box(world,f"{name}_bearing{sign}_{i}",(x,rail_y+sign*.006,z-.045),(.034,.015,.028),"bearing")
            bar(world,f"{name}_shaft{sign}_{i}",(x,rail_y,z-.043),(x,rail_y+sign*.03,z-.043),.009,"steel_bright")
    for i,x in enumerate(np.linspace(xmin+.08,xmax-.08,4)):
        # Keep the clear aperture beneath the measuring station free of crossbars.
        if abs(x-SCAN_X) < .16:
            continue
        box(world,f"{name}_tie{i}",(x,y,z-.11),(.014,width*.60,.013),"steel")
        if not transparent:
            continue
        bar(world,f"{name}_idler{i}",(x,y-width*.5,z-.020),(x,y+width*.5,z-.020),.015,"roller")
    for i,x in enumerate([xmin+.13,xmax-.13]):
        box(world,f"{name}_post{i}",(x,y,z*.5-.042),(.021,.024,z*.5-.048),"steel")
        box(world,f"{name}_foot{i}",(x,y,.014),(.05,.045,.009),"dark_metal")


def add_vision(world):
    cx,cy,cz = SCAN_X,0,BELT_Z
    theta=math.radians(40.)
    fovy=math.degrees(2*math.atan(.165/(2*.45)))
    for name, up, disp in [
        ("top", (1,0,0), (0,0,1)),
        ("oblique", (math.cos(theta),0,math.sin(theta)), (-math.sin(theta),0,math.cos(theta))),
        ("bottom", (-1,0,0), (0,0,-1))]:
        direction = np.array(disp)
        lens = np.array((cx,cy,cz))+.45*direction
        tag(world, "camera", name=name, pos=lens, xyaxes=(0,-1,0,*up), fovy=fovy,
            resolution=(2592,1944))
        # Frame hardware sits behind each optical centre. Cylinders face the target.
        end = lens+.021*direction
        bar(world,name+"_lens_barrel",lens+.002*direction,end,.018,"rubber")
        cam_body=tag(world,"body",name=name+"_housing",pos=lens+.049*direction,
                     xyaxes=(0,-1,0,*up))
        box(cam_body,name+"_camera_case",(0,0,0),(.036,.028,.028),"instrument")
        for k in range(4):
            box(cam_body,f"{name}_fin{k}",(0,0,.012*k-.020),(.038,.029,.0015),"edge_steel")
        box(cam_body,name+"_camera_lamp",(.030,.029,0),(.003,.001,.006),"light_teal")
        attach=lens+.065*direction
        bar(world,name+"_bracket", attach, (attach[0],.173,attach[2]), .009,"steel_bright")
    # Freestanding U-channel mast is behind the belt, clear of the three optical cones.
    for i,x in enumerate([cx-.31,cx+.13]):
        box(world,f"optical_post{i}",(x,.177,.735),(.013,.013,.46),"steel")
        box(world,f"optical_base{i}",(x,.17,.274),(.030,.044,.013),"bearing")
    box(world,"optical_top_cross",(cx-.09,.177,1.164),(.24,.012,.013),"steel")
    box(world,"optical_under_cross",(cx-.09,.177,.153),(.23,.012,.013),"steel")
    # A pair of diffuse backlight strips flanks the upper colour camera's central opening.
    for i,s in enumerate([-1,1]):
        y=s*.145
        box(world,f"lamp_housing{i}",(cx,y,.963),(.12,.017,.009),"instrument")
        box(world,f"lamp_diffuser{i}",(cx,y,.952),(.116,.014,.002),"diffuser")
    # 50 mm square, in the image corner, inscribed on the surface with an open centre.
    ref_x,ref_y = cx+.050,.078
    d=.025
    p=[(ref_x-d,ref_y+d,cz),(ref_x-d,ref_y-d,cz),
       (ref_x+d,ref_y-d,cz),(ref_x+d,ref_y+d,cz)]
    for i,(a,b) in enumerate(zip(p,p[1:]+p[:1])):
        site(world,"cal_"+str(i),a)
        bar(world,"calibration_edge"+str(i),a,b,.0007,"calibration")
    site(world,"inspection_origin",(cx,cy,cz))


def add_buffer_and_outputs(world):
    for i in range(10):
        x=-.65+.16*i
        site(world,f"pocket_{i:02d}",(x,.32,BELT_Z))
        # Parallel runners leave clearances for the supporting transfer fork.
        for j,dx in enumerate([-.055,0,.055]):
            box(world,f"buffer_{i}_{j}",(x+dx,.32,.635),(.011,.11,.005),"pocket",True)
        box(world,f"buffer_backstop_{i}",(x,.437,.657),(.074,.005,.020),"edge_steel")
        box(world,f"buffer_tag_{i}",(x,.445,.646),(.022,.005,.007),"light_teal")
    for i,y in enumerate([.241,.41]):
        box(world,f"shelf_rail{i}",(.07,y,.602),(.803,.012,.018),"steel")
    for i,x in enumerate([-.68,.83]):
        box(world,f"shelf_leg{i}",(x,.38,.301),(.021,.022,.298),"steel")
    for name,cy in [("hold",0),("reject",-.30)]:
        box(world,name+"_bin_base",(1.105,cy,.467),(.09,.113,.012),"pocket" if name=="hold" else "belt_teal",True)
        for i,s in enumerate([-1,1]):
            box(world,f"{name}_bin_wall{i}",(1.105,cy+s*.114,.525),(.094,.005,.066),"edge_steel")
        box(world,name+"_bin_far",(1.20,cy,.535),(.006,.119,.072),"steel")
        site(world,name+"_out",(1.10,cy,.485))


def add_arms(world, act):
    def slide(body, name, axis, limits, kp=1000):
        tag(body,"joint",name=name,type="slide",axis=axis,range=limits,damping=10,armature=.003)
        tag(act,"position",name=name+"_drive",joint=name,kp=kp,kv=65,ctrlrange=limits)
    # A1 turns a cantilevered fork about the anatomical transverse axis.
    box(world,"a1_mount",(-.68,-.157,.65),(.075,.026,.08),"instrument")
    lift=tag(world,"body",name="a1_carriage",pos=(-.68,0,FORK_PIVOT))
    slide(lift,"a1_lift",(0,0,1),(0,.13),1900)
    box(lift,"a1_shuttle",(0,-.154,.006),(.045,.025,.042),"teal")
    roll=tag(lift,"body",name="a1_fork")
    tag(roll,"joint",name="a1_roll",type="hinge",axis=(0,1,0),range=(0,math.pi),damping=.55,armature=.004)
    tag(act,"position",name="a1_roll_drive",joint="a1_roll",kp=35,kv=3.0,ctrlrange=(0,math.pi))
    bar(roll,"a1_spindle",(0,-.158,0),(0,-.102,0),.014,"steel_bright")
    h=.644-FORK_PIVOT
    box(roll,"a1_yoke",(0,-.108,h*.5),(.040,.010,abs(h)*.54),"steel_bright")
    for i,x in enumerate([-.030,.030]):
        box(roll,f"a1_tine{i}",(x,-.002,h),(.005,.101,.0016),"steel_bright",True)
    # A2 retracts clear of the belt and sweeps across to the reject conveyor.
    box(world,"a2_actuator_case",(.25,.222,.693),(.052,.087,.038),"instrument")
    push=tag(world,"body",name="a2_shuttle",pos=(.25,.117,.668))
    slide(push,"a2_push",(0,-1,0),(0,.405),1200)
    box(push,"a2_platen",(0,.004,0),(.071,.004,.025),"ochre")
    for i,x in enumerate([-.031,.031]):
        bar(push,f"a2_guide{i}",(x,.010,.007),(x,.136,.007),.005,"steel_bright")
    # A3 Cartesian planar transfer carriage; fork remains at the slotted shelf level.
    box(world,"a3_gantry_beam",(.18,.494,1.22),(.96,.028,.034),"steel")
    for i,x in enumerate([-.755,1.115]):
        box(world,f"a3_gantry_post{i}",(x,.494,.612),(.023,.027,.607),"steel")
    a3x=tag(world,"body",name="a3_x_carriage")
    slide(a3x,"a3_x",(1,0,0),(-.70,1.12),2000)
    box(a3x,"a3_traveller",(0,.494,1.22),(.042,.035,.048),"teal")
    box(a3x,"a3_cross_arm",(0,.076,1.247),(.019,.415,.016),"steel")
    a3y=tag(a3x,"body",name="a3_fork")
    slide(a3y,"a3_y",(0,1,0),(-.33,.34),1400)
    box(a3y,"a3_head",(0,0,1.245),(.031,.038,.031),"instrument")
    box(a3y,"a3_mast",(.072,0,.95),(.006,.008,.294),"steel_bright")
    box(a3y,"a3_fork_back",(.069,0,.652),(.007,.029,.009),"teal")
    for i,y in enumerate([-.022,.022]):
        box(a3y,f"a3_tine{i}",(0,y,.644),(.070,.004,.0015),"steel_bright",True)


def add_crabs(world, parts):
    def mm(point):
        # Generator's authoring frame is +Y forward, +Z up, +X animal's right.
        x,y,z = point
        return y*SCALE/1000,-x*SCALE/1000,z*SCALE/1000
    for i in range(11):
        name=f"crab{i:02d}"
        pos=(-.87,0,.642) if i==0 else (3.0+i*.30,-.9,.202)
        body=tag(world,"body",name=name,pos=pos)
        tag(body,"freejoint",name=name+"_free")
        tag(body,"inertial",pos=(0,0,.021),mass=.14,diaginertia=(.00026,.00014,.00030))
        for part in parts:
            tag(body,"geom",name=name+"_"+part,type="mesh",mesh=part,material="mat_"+part,
                group=2 if part.startswith("Carapace_") else 1)
        tag(body,"geom",name=name+"_shell_proxy",type="ellipsoid",pos=mm((0,-3,77)),
            size=(.078*SCALE,.083*SCALE,.031*SCALE),**{"class":"crab_contact"})
        for s in [-1,1]:
            tag(body,"geom",name=f"{name}_gauge_proxy_{s}",type="capsule",
                fromto=(*mm((s*73,-15,64)),*mm((s*88,-15,70.2))),size=.001*SCALE,
                **{"class":"crab_contact"})
            for j, (root,knee,toe) in enumerate([
                    ((52,34,57),(170,116,119),(264,150,2.3)),
                    ((52,1,56),(190,18,126),(310,-16,2.3)),
                    ((46,-30,56),(150,-98,111),(236,-176,2.3))]):
                root=(root[0]*s,*root[1:]); knee=(knee[0]*s,*knee[1:]); toe=(toe[0]*s,*toe[1:])
                # End capsules narrow to support the feet close to Z=0.
                for k,(a,b,r) in enumerate([(root,knee,.008),(knee,toe,.0023)]):
                    tag(body,"geom",name=f"{name}_leg_{s}_{j}_{k}",type="capsule",
                        fromto=(*mm(a),*mm(b)), size=r*SCALE,**{"class":"crab_contact"})
        # Tallest folded knee in the original fixed mesh. Match upside-down support.
        tag(body,"geom",name=name+"_dorsal_knee_stop",type="sphere",
            pos=mm((-191,18,139.29645)),size=.002*SCALE,**{"class":"crab_contact"})
        for s in [-1,1]:
            site(body,f"{name}_tip_{s}",mm((s*89,-15,70.2)))
    # Idle bodies are parked outside the module, on their own support.
    box(world,"inactive_parking_support",(4.72,-.9,.186),(1.56,.18,.014),"dark_metal",True,
        group=5,rgba=(0,0,0,0))


def build():
    root=ET.Element("mujoco",{"model":"Bristol Bay red king crab sorting module"})
    tag(root,"compiler",angle="radian",autolimits="true",balanceinertia="true")
    tag(root,"option",timestep=.005,integrator="implicitfast",gravity=(0,0,-9.81))
    tag(root,"statistic",center=(0,0,.67),extent=1.50)
    visual=tag(root,"visual")
    tag(visual,"global",azimuth=125,elevation=-18,offwidth=2592,offheight=1944)
    tag(visual,"map",znear=.002,zfar=16,shadowscale=.75)
    tag(visual,"quality",shadowsize=2048)
    default=tag(root,"default")
    tag(default,"geom",group=0,contype=0,conaffinity=0,friction=(.65,.015,.001))
    sup=tag(default,"default",**{"class":"support"})
    tag(sup,"geom",contype=1,conaffinity=2,margin=.0001)
    proxy=tag(default,"default",**{"class":"crab_contact"})
    tag(proxy,"geom",group=4,contype=2,conaffinity=1,rgba=(0,0,0,0),margin=.0001)
    asset=tag(root,"asset")
    materials={
        "steel":(.49,.57,.59,1),"steel_bright":(.72,.76,.76,1),"edge_steel":(.36,.43,.44,1),
        "dark_metal":(.16,.22,.23,1),"instrument":(.09,.145,.16,1),"bearing":(.14,.25,.25,1),
        "roller":(.42,.48,.46,1),"clear_pu":(.27,.72,.68,.20),"belt_teal":(.13,.31,.29,1),
        "teal":(.075,.40,.38,1),"ochre":(.88,.44,.15,1),"rubber":(.045,.06,.062,1),
        "light_teal":(.32,.83,.70,1),"diffuser":(.93,.96,.90,1),"calibration":(.07,.08,.08,1),
        "pocket":(.46,.56,.52,1),"deck":(.65,.67,.63,1),"deck_seam":(.50,.53,.51,1)}
    for name, rgba in materials.items():
        tag(asset,"material",name=name,rgba=rgba,specular=.36 if "steel" in name else .20,
            shininess=.35 if "steel" in name else .16)
    parts=convert_meshes(asset)
    world=tag(root,"worldbody")
    tag(world,"light",name="studio_key",pos=(-1,-1,2.9),dir=(.4,.42,-1),directional="true",
        diffuse=(.80,.78,.73),ambient=(.33,.34,.34))
    tag(world,"light",name="studio_fill",pos=(1,.8,1.7),dir=(-.5,-.3,-1),
        directional="true",diffuse=(.42,.48,.48),castshadow="false")
    box(world,"module_deck",(0,0,-.023),(1.23,.60,.023),"deck",True)
    for i,x in enumerate(np.linspace(-1.1,1.1,10)):
        box(world,f"deck_joint_{i}",(x,0,.0001),(.00075,.59,.0002),"deck_seam")
    add_belt(world,"main",0,.20,-1,1,True)
    add_belt(world,"reject_belt",-.30,.21,.12,1,False)
    add_vision(world)
    add_buffer_and_outputs(world)
    act=ET.Element("actuator")
    add_arms(world,act)
    add_crabs(world,parts)
    root.append(act)
    ET.indent(root,space="  ")
    ET.ElementTree(root).write(HERE/"workcell.xml",encoding="utf-8",xml_declaration=True)


if __name__=="__main__":
    build()
    from add_so101 import install
    install()
    from wrist_cameras import install as mount_cameras
    mount_cameras()
    from wrist_cameras import review_arm
    review_arm()

    from zipfile import ZipFile, ZIP_DEFLATED
    archive = HERE / "workcell-mjcf.zip"
    with ZipFile(archive.with_suffix(".tmp"), "w", ZIP_DEFLATED) as bundle:
        for file in [HERE / "workcell.xml", HERE / "so101/LICENSE", *sorted(MESH_DIR.iterdir())]:
            if file.is_file() and not file.name.startswith("."):
                bundle.write(file, file.relative_to(HERE))
    archive.with_suffix(".tmp").replace(archive)
