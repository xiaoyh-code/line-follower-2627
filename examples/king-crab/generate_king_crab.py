#!/usr/bin/env python3
"""Build an editable static red king crab visual asset. Requires Python 3 and NumPy.

Run python generate_king_crab.py [--width-mm 160] [--output king-crab.glb].
The authored coordinates below are millimetres, +Y forward, +Z up. Exported
glTF coordinates are metres, -Z forward, +Y up, +X to the animal's right.
The anatomical design is informed by Alaska Sea Grant's Biological Field
Techniques for Lithodid Crabs (2005), figs. 3a, 21a, 27a-c. All geometry
and pigments are procedural. The width argument sets the shell excluding
spines. A second, wider landmark pair lies on the lateral spine tips.
"""
import argparse
import json
import math
import struct
from pathlib import Path

import numpy as np

rng = np.random.default_rng(1849)
TAU = 2 * math.pi
UP = np.array([0., 0., 1.])


def unit(v):
    v = np.asarray(v, dtype=float)
    return v / np.linalg.norm(v)


def rgb(r, g, b):
    return np.array([r, g, b], dtype=float)


def mix(a, b, factor):
    return np.asarray(a) + (np.asarray(b) - a) * np.clip(factor, 0., 1.)


def smooth(a, b, x):
    t = np.clip((x-a)/(b-a), 0., 1.)
    return t*t*(3.-2.*t)


def mottle(p):
    x, y, z = p
    return (0.44*math.sin(.123*x + .058*y + .119*z + 1.9*math.sin(.056*y)) +
            .25*math.sin(.256*x - .183*y + .25*z) +
            .19*math.sin(.49*x + .36*y - .47*z) + .12*math.sin(x*.85-y*.76))


WINE = rgb(94, 39, 43)
RUST = rgb(164, 66, 43)
CORAL = rgb(194, 108, 72)
HORN = rgb(87, 49, 41)
CREAM = rgb(212, 163, 127)
IVORY = rgb(224, 195, 159)
HINGE = rgb(119, 71, 64)
EYE = rgb(25, 17, 22)


class Part:
    def __init__(self, name, material=0):
        self.name, self.material = name, material
        self.points, self.colors, self.faces = [], [], []

    def ring(self, points, colors, previous=None, flip=False):
        start = len(self.points)
        self.points.extend(points)
        self.colors.extend(colors)
        ring = list(range(start, start + len(points)))
        if previous is not None:
            for i, a in enumerate(previous):
                j = (i+1) % len(ring)
                tris = [(a, previous[j], ring[j]), (a, ring[j], ring[i])]
                self.faces.extend(tuple(reversed(t)) if flip else t for t in tris)
        return ring

    def cap(self, ring, point, color, inward=False):
        k = len(self.points)
        self.points.append(point)
        self.colors.append(color)
        for i, a in enumerate(ring):
            b = ring[(i+1) % len(ring)]
            self.faces.append((k, b, a) if inward else (k, a, b))


def coords(p):
    return np.array(p, dtype=float)


def frame(tangent):
    d = unit(tangent)
    ref = UP if abs(d[2]) < .94 else coords([0, 1, 0])
    a = unit(ref - d*np.dot(d, ref))
    return a, np.cross(d, a)


def tube(part, rings, pigment, sides=16, rib=0.):
    """Loft sections (centre, radius toward dorsal surface, lateral radius)."""
    previous = None
    centers = np.array([section[0] for section in rings])
    for j, (center, height, width) in enumerate(rings):
        if j == len(rings)-1 and height == width == 0:
            part.cap(previous, center, pigment(1., UP, center))
            return
        d = centers[min(j+1, len(rings)-1)] - centers[max(0,j-1)]
        a, b = frame(d)
        points, colors = [], []
        for i in range(sides):
            theta = i*TAU/sides
            c, s = math.cos(theta), math.sin(theta)
            fluting = 1. + rib*math.cos(3*theta + .3)
            normal = c*a + s*b
            p = center + (height*c*a + width*s*b)*fluting
            points.append(p)
            colors.append(pigment(j/(len(rings)-1), normal, p))
        ring = part.ring(points, colors, previous)
        if previous is None:
            part.cap(ring, center, colors[0], inward=True)
        previous = ring
    part.cap(previous, centers[-1], colors[0])


def solid(color, variation=0):
    return lambda t,n,p: color + variation*mottle(p)


def path_tube(part, points, widths, color, sides=14, rib=0.):
    rings = [(coords(p), h, w) for p, (h, w) in zip(points, widths)]
    tube(part, rings, color, sides, rib)


def thorn(part, base, tip, radius, color=RUST, pale=False):
    base, tip = coords(base), coords(tip)
    axis = tip-base
    a, b = frame(axis)
    # The tip is a single shared vertex, also used for the gauge landmarks.
    previous = None
    for t, r in [(0., .92), (.15, 1), (.35, .68), (.62, .38), (.86, .16)]:
        center = base + axis*t
        points, colors = [], []
        for i in range(8):
            angle = i*TAU/8
            offset = a*math.cos(angle)+b*math.sin(angle)
            p = center + offset*radius*r
            points.append(p)
            colors.append(mix(color, IVORY if pale else CORAL, .18+.56*t) + 5*mottle(p))
        ring = part.ring(points, colors, previous)
        if previous is None:
            part.cap(ring, base, color, inward=True)
        previous = ring
    part.cap(previous, tip, mix(color, IVORY if pale else HORN,.72))


def oval(part, center, radii, color, sides=22):
    center, radii = coords(center), coords(radii)
    previous = None
    for phi in np.linspace(-1.49, 1.49, 15):
        points, colors = [], []
        for i in range(sides):
            th = TAU*i/sides
            n = coords([math.cos(phi)*math.cos(th), math.cos(phi)*math.sin(th), math.sin(phi)])
            p = center+radii*n
            points.append(p)
            colors.append(color + 4*mottle(p))
        ring = part.ring(points,colors,previous)
        if previous is None:
            part.cap(ring,center-radii*UP,color,inward=True)
        previous=ring
    part.cap(previous,center+radii*UP,color)


# y, half-width, dorsal height and outer rim height of a section.
SHELL_PROFILE = np.array([
    [-82, 1.4, 2.5, 59], [-78, 30, 12, 59], [-68, 51, 22, 60],
    [-52, 66, 31, 61], [-35, 75.5, 36, 62], [-15, 80, 39.5, 64],
    [0, 78.5, 41, 64], [17, 73, 39.5, 65], [33, 63, 34, 66],
    [48, 51, 29, 67], [56, 38, 23, 67.5], [63, 34, 18, 68], [70, 19, 9, 68],
    [73, 2.5, 3.4, 68]], dtype=float)


def profile(y):
    # Slope-limited Hermite interpolation preserves the authored rim extrema.
    x = SHELL_PROFILE[:,0]
    values = SHELL_PROFILE[:,1:]
    secants = np.diff(values,axis=0)/np.diff(x)[:,None]
    slopes = np.zeros_like(values)
    slopes[0], slopes[-1] = secants[0], secants[-1]
    for i in range(1,len(x)-1):
        a,b = secants[i-1],secants[i]
        same = a*b > 0
        slopes[i,same] = 2*a[same]*b[same]/(a[same]+b[same])
    k = int(np.clip(np.searchsorted(x,y,side='right')-1,0,len(x)-2))
    dx = x[k+1]-x[k]
    t = np.clip((y-x[k])/dx,0.,1.)
    return ((2*t**3-3*t*t+1)*values[k] + (t**3-2*t*t+t)*dx*slopes[k] +
            (-2*t**3+3*t*t)*values[k+1] + (t**3-t*t)*dx*slopes[k+1])


def relief(x,y):
    """Paired branchial lobes flanking gastric and cardiac carapace regions."""
    ax = abs(x)
    lobe = 6.4*math.exp(-((ax-46)/19)**2-((y+15)/32)**2)
    waist = 5.2*math.exp(-((ax-(19+.005*(y+9)**2))/3.2)**2-((y+2)/38)**4)
    groove = 4.0*math.exp(-((y-(2+.011*x*x))/3.9)**2-((ax-13)/31)**4)
    ridge = 2.6*math.exp(-((ax-14)/9.)**2-((y+24)/22.)**2)
    return lobe + ridge - waist - groove


def dorsal(x,y):
    w,h,z = profile(y)
    s = math.sqrt(max(0.,1-(x/w)**2))
    return z + h*s**.87 + s*(relief(x,y) + .6*mottle((x,y,75)))


def shell_skin(x,y,z,up):
    if up < 0:
        return mix(CREAM, WINE, .7*(1+up)**2) + 9*mottle((x,y,z))
    t = .46 + .35*mottle((x,y,z)) + .19*math.cos(y*.07 + .045*abs(x))
    return mix(WINE, RUST, t) + 8*mottle((x+76,y,0)) + 1.1*up*relief(x,y)


def make_carapace():
    shell, armour = Part("Carapace_solid_shell"), Part("Carapace_spines_and_tubercles")
    previous = None
    y_slices = np.unique(np.r_[np.linspace(-82,73,91), SHELL_PROFILE[:,0]])
    for y in y_slices:
        w,h,z0 = profile(y)
        points, colors = [], []
        for i in range(96):
            theta = i*TAU/96
            c,s = math.cos(theta),math.sin(theta)
            x = w*c
            if s>=0:
                z = z0 + h*s**.87 + s*(relief(x,y) + .6*mottle((x,y,75)))
            else:
                z = z0 + min(16.,h*.65)*s
            points.append((x,y,z))
            colors.append(shell_skin(x,y,z,s))
        ring = shell.ring(points, colors, previous, flip=True)
        if previous is None:
            shell.cap(ring, (0,y,z0), WINE)
        previous = ring
    shell.cap(previous,(0,y,z0),WINE,inward=True)
    for side in [1,-1]:
        for y in [-72,-62,-52,-43,-33,-24,-15,-5,5,15,25,35,44,52,59,65]:
            w,h,z = profile(y)
            if y == -15:
                b, tip = (side*78.7,y,64), (side*89.,y,70.2)
            else:
                reach = 5.6 + 1.4*math.sin(y*.37)
                b = (side*(w-1.3),y,z+.1)
                tip = (side*(w+reach),y+.06*y,z+5.7+.9*math.sin(y))
            thorn(armour,b,tip,3.2,RUST)
        for y,x,h in [(-37,13,8.5),(-17,12,10.),(1,10.,10.5),(35,15,8),(49,10,6)]:
            x*=side
            z = dorsal(x,y)
            thorn(armour,(x,y,z-1.4),(x+side*1.3,y+1.6,z+h),3.4,RUST)
        for yy,xx,h in [(-56,27,6),(-48,41,6),(-33,52,9),(-10,56,9),(7,51,8.5),(21,42,7),(34,32,6.7)]:
            x=xx*side
            z=dorsal(x,yy)
            thorn(armour,(x,yy,z-1.3),(x+3.2*side,yy+1.5,z+h),3.5)
    # Smaller, irregularly dispersed tubercles between the main spine tracts.
    for i in range(300):
        y = rng.uniform(-75,64)
        w = profile(y)[0]
        x = rng.uniform(-w*.96, w*.96)
        z = dorsal(x,y)
        radius = rng.uniform(.58,1.95)
        thorn(armour,(x,y,z-.38),(x+np.sign(x)*radius*.35,y+.3,z+radius*rng.uniform(.65,1.6)),radius,
              mix(WINE,RUST,rng.random()))
    return [shell,armour]


def shell_pigment(t, normal, p):
    patches = mottle(p)
    dorsal_color = mix(WINE, CORAL, .47+.35*patches+.14*math.sin(.043*p[0]-.019*p[1]))
    underside = mix(CREAM,IVORY,.34+.32*patches)
    n = normal[2] + .16*patches
    return mix(underside,dorsal_color,smooth(-.57,.12,n)) + 4*patches


def limb_link(part, start, end, height, width, rows, seed, dactyl=False):
    start,end = coords(start),coords(end)
    delta = end-start
    a,b = frame(delta)
    length = np.linalg.norm(delta)
    curve = a*length*.039+b*length*.014*math.sin(seed)
    shape = [(0,.59),(.04,.85),(.1,1.02),(.23,1.),(.56,.88),(.78,.76),(.91,.71),(.96,.72),(1,.52)]
    if dactyl:
        shape = [(0,.8),(.1,1.),(.3,.81),(.58,.62),(.8,.31),(.97,.05),(1,0.)]
    fractions=np.unique(np.r_[np.linspace(0,1,23),[v[0] for v in shape]])
    def section(t):
        center = end if t == 1 else start + t*delta + math.sin(math.pi*t)*curve
        r = np.interp(t, *zip(*shape))
        return center,height*r,width*r
    def pigment(t,n,p):
        color = shell_pigment(t,n,p)
        if dactyl:
            return mix(color, HORN*.66,smooth(.61,.91,t))
        band = .57*(1-smooth(.016,.063,t))+.52*smooth(.952,.986,t)
        return mix(color, CREAM+3*mottle(p),band)
    tube(part,[section(t) for t in fractions],pigment,sides=22,rib=.068)
    for row, count in rows:
        for k in range(count):
            t=(k+1)/(count+1)+rng.uniform(-.014,.014)
            center,h,w=section(t)
            angle=row+rng.uniform(-.10,.1)
            c,s=math.cos(angle),math.sin(angle)
            direction=unit(c*a+s*b)
            base=center+(.88*h*c*a+.88*w*s*b)
            size=(.27+.23*rng.random())*h
            tip=base+direction*size*.98+unit(delta)*size*.46
            thorn(part,base,tip,max(.72,size*.44),mix(RUST,CORAL,rng.uniform(0,.4)))


def hinge(part,p,vector,size):
    p=coords(p)
    d=unit(vector)
    fractions=[(-.78,.53),(-.52,.83),(-.31,.94),(-.16,.85),(.02,.90),(.26,1),(.49,.84),(.71,.54)]
    tube(part,[(p+size*t*d, size*r*.79,size*r) for t,r in fractions],
         lambda t,n,p: mix(HINGE,CREAM,.39+.21*math.cos(t*TAU*2)),sides=19)


def walking_leg(side, index):
    side_str="R" if side==1 else "L"
    part=Part(f"{side_str}_walking_leg_{index+1}")
    poses=[
        [(45,33,57),(76,48,61),(162,114,118),(188,125,108),(244,137,40),(266,150,0)],
        [(52,1,56),(79,4,59),(190,18,126),(215,13,115),(284,-2,39),(313,-16,0)],
        [(46,-30,56),(72,-41,58),(150,-98,111),(172,-117,97),(216,-157,33),(237,-179,0)]]
    pts=np.array(poses[index],dtype=float)
    if side==-1:
        shift=[4,-7,6][index]
        pts[2:,1]+=np.array([1,3,7,10])*shift/5
        pts[2:4,2]+=[4,-1]
        pts[3:,0]+=[2,-4,-7]
    pts[:,0]*=side
    specs=[(12,14),(11.2,13.2),(11,12.6),(7.6,8.6),(4.8,5.9)]
    for k,(h,w) in enumerate(specs):
        if k:
            hinge(part,pts[k],pts[k+1]-pts[k-1],w*1.08)
        count=[3,11,4,8,0][k]
        rows=[(.1,count),(1.55,count//2),(-1.23,count//2)]
        limb_link(part,pts[k],pts[k+1],h,w,rows,k+index+side,k==4)
    return part


def cheliped(side):
    crusher=side==1
    part=Part("R_cheliped_crusher" if crusher else "L_cheliped_cutter")
    arm=np.array([(32,49,60),(61,67,63),(103,84,82),(111,105,68)] if crusher else
                 [(32,49,60),(59,74,65),(83,104,83),(90,124,68)],dtype=float)
    arm[:,0]*=side
    for i,(h,w) in enumerate([(10,13),(12,14),(11,13)]):
        if i: hinge(part,arm[i],arm[i+1]-arm[i-1],w)
        limb_link(part,arm[i],arm[i+1],h,w,[(0.,4),(.99,3),(-1.21,3)],i+side)
    wrist=arm[-1]
    forward=unit([-.43*side,.90,-.065] if crusher else [-.28*side,.96,-.085])
    z,lat=frame(forward)
    def local(dist,height=0,width=0):
        return wrist+dist*forward+height*z+width*lat
    length=57 if crusher else 49
    halfheight=20 if crusher else 12.9
    halfwidth=20 if crusher else 12
    palmshape=[(0,.44,.44),(.07,.64,.65),(.20,.86,.89),(.41,1.02,1.02),(.65,1,1),(.84,.88,.89),(1,.59,.66)]
    def pwm(t):
        return np.interp(t,*zip(*[(r[0],r[1]) for r in palmshape])),np.interp(t,*zip(*[(r[0],r[2]) for r in palmshape]))
    prings=[]
    for t in np.unique(np.r_[np.linspace(0,1,29),[r[0] for r in palmshape]]):
        h,w=pwm(t)
        prings.append((local(t*length),h*halfheight,w*halfwidth))
    tube(part,prings,shell_pigment,30)
    for i in range(38 if crusher else 24):
        t=rng.uniform(.15,.83)
        theta=rng.uniform(-1.77,1.7)
        h,w=pwm(t)
        n=unit(z*math.cos(theta)+lat*math.sin(theta))
        p=local(t*length)+.94*(z*math.cos(theta)*h*halfheight+lat*math.sin(theta)*w*halfwidth)
        sz=rng.uniform(2.,5.)
        thorn(part,p,p+sz*n+forward*.7,sz*.53)
    # The fixed finger grows from the lower palm; a separate toothed movable
    # finger occupies the dorsal hinge. Their distal hooks leave a narrow gape.
    f=1 if crusher else .87
    fixed=[(-12,-6,10,9),(-2,-8,9,8),(8,-10,7,6),(19,-10,5.2,4.8),
           (28,-7,3.7,3.6),(34,-4,1.9,1.8),(35,-2,.35,.3)]
    moving=[(-11,8,9.2,9),(-3,12,8.4,8),(7,14,6.8,6.2),(17,13,5.3,5),
            (26,9,3.5,3.2),(32,5,1.8,2.),(34,2,.3,.4)]
    def finger_color(t,n,p):
        orange=mix(CREAM,CORAL,.58+.25*mottle(p))
        return mix(orange, HORN*.64,smooth(.53,.85,t))
    # An inward roll of the wrist places the opposed fingers on an oblique
    # plane. The larger claw stays partly closed, the smaller cutter gapes.
    def finger_point(x,y):
        return local(length+x*f, y*f*.76, -side*y*f*.65)
    for curve in [fixed,moving]:
        rings=[]
        for x,y,h,w in curve:
            if curve is moving and not crusher:
                y+=float(smooth(-8,25,x))*5.5
            rings.append((finger_point(x,y),h*f,w*f))
        tube(part,rings,finger_color,21)
    for i in range(5):
        dist=(2+i*5.5)*f
        for upper in [False,True]:
            height=((5.3+.08*dist) if upper else (-3.1-.07*dist))*f
            if upper and not crusher:
                height+=float(smooth(-8,25,dist/f))*5.5*f
            base=finger_point(dist/f,height/f)
            tooth=(2.7 if crusher else 1.9)*f
            closing_axis=z*.76-lat*(side*.65)
            thorn(part,base,base+closing_axis*tooth*(-1 if upper else 1),tooth*.84,CREAM,True)
    return part


def face_and_venter():
    vent, face, eyes = Part("Ventral_plates_and_tucked_P5"),Part("Rostrum_mouthparts_and_antennae"),Part("Corneas",1)
    for i,(y,rx,ry) in enumerate([(-58,36,19),(-41,43,17),(-25,45,17),(-11,37,16),(0,28,14)]):
        oval(vent,(-2+.08*y,y,50.5-.8*i),(rx,ry,5.9),mix(CREAM,IVORY,.16+.13*i))
    for side in [-1,1]:
        pts=np.array([(53,-32,53),(58,-50,46),(45,-60,44),(34,-53,44)],dtype=float)
        pts[:,0]*=side
        path_tube(vent,pts,[(4,4),(3,3),(2.2,2.2),(.6,.7)],solid(CREAM,7))
        for k in range(3):
            pts=np.array([(14+k*3,49,53),(17+k*4,62,47),(8+k*4,72,48),(4+k*4,73,54)],dtype=float)
            pts[:,0]*=side
            path_tube(face,pts,[(4,4),(3.4,3.3),(2.3,2.),(.8,.8)],solid(mix(HINGE,CREAM,.28*k),5))
        stalk=np.array([[19,62,68],[22,70,69],[24.5,77,74]],dtype=float)
        stalk[:,0]*=side
        path_tube(face,stalk,[(4.7,4.9),(3.3,3.4),(3.4,3.3)],solid(RUST,8))
        oval(eyes,stalk[-1]+[side*.3,.8,1.],(4.1,4.4,4.5),EYE)
        # One long flagellum and a shorter bifid antennule on each side.
        for short in [False,True]:
            if short:
                points=[(13,65,63),(14,81,67),(13,91,72),(17,106,75),(19,120,74)]
                widths=[2.9,2.1,1.25,.64,.13]
            else:
                points=[(28,60,61),(34,78,61),(45,92,66),(57,112,70),
                        (70,135,67),(83,157,60),(91,177,47)]
                widths=[4.0,3.4,1.55,1.15,.86,.56,.16]
            pts=np.array(points,dtype=float)
            pts[:,0]*=side
            path_tube(face,pts,[(r,r) for r in widths],solid(mix(HORN,RUST,.52),7),sides=12)
            if short:
                path_tube(face,[pts[2],pts[3]+[3*side,-3,3],pts[4]+[6*side,-9,5]],
                          [(1.,.9),(.55,.52),(.12,.12)],solid(CORAL))
        thorn(face,(34*side,63,62),(40*side,81,68),3.8)
        thorn(face,(6*side,66,72),(6*side,80,79),4.5)
    thorn(face,(0,67,71),(0,89,70),7.5)
    return [vent,face,eyes]


LANDMARKS = {
    "Shell_width_L_bare": (-80., -15.,64.),
    "Shell_width_R_bare": (80., -15.,64.),
    "Gauge_tip_L_spines_included": (-89.,-15.,70.2),
    "Gauge_tip_R_spines_included": (89.,-15.,70.2),
}


def gltf_xyz(points, scale):
    xyz=np.array(points)
    return (xyz[..., [0,2,1]]*np.array([1.,1.,-1.])*scale).astype('<f4')


def export(parts, path, width):
    data=bytearray()
    views,accessors,meshes=[],[],[]
    scale=width/160/1000
    nodes=[{"name":"Red_king_crab","children":[],"extras":{
        "species":"Paralithodes camtschaticus","bareShellWidthMetres":.16*width/160,
        "gaugeWidthIncludingLateralSpinesMetres":.178*width/160,
        "forward":"-Z","up":"+Y","anatomicalRight":"+X",
        "assetRole":"Static visual reference in a fixed contact pose"}}]

    def accessor(array, gltype, layout, target, bounded=False, normalized=False):
        while len(data)%4: data.append(0)
        start=len(data)
        data.extend(array.tobytes())
        index=len(views)
        views.append(dict(buffer=0,byteOffset=start,byteLength=len(data)-start,target=target))
        item=dict(bufferView=index,componentType=gltype,count=len(array),type=layout)
        if bounded:
            item.update(min=array.min(axis=0).tolist(),max=array.max(axis=0).tolist())
        if normalized: item['normalized']=True
        accessors.append(item)
        return len(accessors)-1

    for part in parts:
        p=gltf_xyz(part.points,scale)
        idx=np.asarray(part.faces,dtype=np.int64)
        normals=np.zeros_like(p,dtype=float)
        cross=np.cross(p[idx[:,1]]-p[idx[:,0]],p[idx[:,2]]-p[idx[:,0]])
        for i in range(3): np.add.at(normals,idx[:,i],cross)
        magnitudes=np.linalg.norm(normals,axis=1)
        if np.any(magnitudes==0): raise ValueError(f"Zero normal in {part.name}")
        normals=(normals/magnitudes[:,None]).astype('<f4')
        srgb=np.clip(np.array(part.colors)/255.,0,1)
        linear=np.where(srgb<=.04045,srgb/12.92,((srgb+.055)/1.055)**2.4)
        color=np.full((len(p),4),255,dtype='u1')
        color[:,:3]=np.rint(linear*255).astype('u1')
        attrs=dict(POSITION=accessor(p,5126,"VEC3",34962,True),
                   NORMAL=accessor(normals,5126,"VEC3",34962),
                   COLOR_0=accessor(color,5121,"VEC4",34962,normalized=True))
        itype='<u2' if len(p)<=65535 else '<u4'
        ind=accessor(idx.reshape(-1).astype(itype),5123 if itype=='<u2' else 5125,"SCALAR",34963)
        mesh_idx=len(meshes)
        meshes.append({"name":part.name,"primitives":[dict(attributes=attrs,indices=ind,material=part.material)]})
        nodes[0]['children'].append(len(nodes))
        nodes.append(dict(name=part.name,mesh=mesh_idx))
    for name,point in LANDMARKS.items():
        nodes[0]['children'].append(len(nodes))
        nodes.append(dict(name=name,translation=gltf_xyz(point,scale).tolist()))
    mats=[{"name":name,"pbrMetallicRoughness":{"baseColorFactor":[1.,1.,1.,1.],
          "metallicFactor":0.,"roughnessFactor":r}} for name,r in [("Pigmented_cuticle",.56),("Cornea",.21)]]
    doc={"asset":{"version":"2.0","generator":"Original procedural red king crab asset"},
         "scene":0,"scenes":[{"nodes":[0]}],"nodes":nodes,"meshes":meshes,"materials":mats,
         "accessors":accessors,"bufferViews":views,"buffers":[{"byteLength":len(data)}]}
    chunk=json.dumps(doc,separators=(',',':')).encode()
    chunk+=b' '*(-len(chunk)%4)
    data.extend(b'\0'*(-len(data)%4))
    with path.open("wb") as f:
        f.write(struct.pack('<4sII',b'glTF',2,28+len(chunk)+len(data)))
        for tag,block in [(b'JSON',chunk),(b'BIN\0',data)]:
            f.write(struct.pack('<I4s',len(block),tag))
            f.write(block)


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--width-mm',type=float,default=160)
    parser.add_argument('--output',type=Path,default=Path(__file__).with_name('king-crab.glb'))
    args=parser.parse_args()
    if not math.isfinite(args.width_mm) or args.width_mm<=0:
        parser.error('--width-mm must be finite and positive')
    parts=make_carapace()+face_and_venter()
    for side in [-1,1]:
        parts.append(cheliped(side))
        parts.extend(walking_leg(side,i) for i in range(3))
    export(parts,args.output,args.width_mm)
    print(f"{args.output}: {sum(len(p.faces) for p in parts):,} triangles")


if __name__=='__main__':
    main()
