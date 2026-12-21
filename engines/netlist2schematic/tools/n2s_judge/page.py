"""Page evidence for an experimental R3.2. Units are schematic glyph heights.

No source identifier, training label, file name or picture of a reference
drawing is available to the extractor. Each cue is an opportunity and a
loss in [0,1], never a pass from empty evidence.
"""
from __future__ import annotations

from collections import Counter, defaultdict
from math import fsum

from .balance import bounded
from .composition import AUX, PASSIVE, pairs, midpoint
from .measure import HEIGHT as H, mean, summarise
from .orbits import geometry

VERSION = "visible-frame-v1"


def corridor(v):
    """Horizontal excursions above or below *all* symbols' ports.

    Count the long return, not short fan-outs or the frame of the SVG.
    Add collinear parts before thresholding so data serialization is irrelevant.
    """
    c=v.circuit
    if len(v.at)<2:
        return None
    ys=[q[1] for q in v.at.values()]
    lo,hi=min(ys)-.28*H,max(ys)+.28*H
    lengths=[]
    for net,pins in c.pins.items():
        if net in c.rails or len(pins)<2:
            continue
        outside=fsum(abs(x-u) for (x,y),(u,w) in v.wires.get(net,())
                     if abs(y-w)<1e-7 and (y<lo or y>hi))
        lengths.append(bounded(outside/H,2.,.65))
    return summarise(lengths)


def sources(v, stage):
    """Distance between genuinely shared power and independent power marks.

    A sketch has no presentation. Record only row opportunities in it.
    Do not reward a redundant or missing terminal. A power point with
    fewer than two different owners cannot contribute.
    """
    c=v.circuit
    counts=Counter(n for n,_ in v.supplies)
    active=[]
    alignment=[]
    supply_taps=[]
    for net in sorted(c.rails):
        contacts=c.pins.get(net,())
        if len({p[0] for p in contacts})<2:
            continue
        usable=[p for p in contacts if p[0] not in c.flow or p in c.flow[p[0]]]
        if len(usable)<2:
            continue
        levels=[v.at[p][1] for p in usable]
        n=len(usable)
        top=max(sum(abs(y-t)<=.15*H for t in levels) for y in levels)
        alignment.append((n-top)/(n-1))
        if stage!="sketch" and 0<counts[net]<=len(contacts):
            supply_taps.append(len(contacts))
            active.append((counts[net]-1)/(len(contacts)-1))
    return dict(rail=summarise(active), level=summarise(alignment),
                rail_pins=sum(supply_taps), markers=sum(counts.values()) if counts else None)


def _side(v,d):
    t=v.circuit.terminals(d)[1]
    x=v.at[t][0]-v.column(d)
    return 0 if abs(x)<.15*H else 1 if x>0 else -1


def paired_cues(v,centers):
    """Endpoint evidence, not the name of the device or the name of a rail."""
    c=v.circuit
    termination=[]
    attachments=[]
    bilateral=[]
    detail=[]
    for pair,role in pairs(c).items():
        a,b=pair
        p,q=c.terminals(a),c.terminals(b)
        sn=c.net[p[2]]
        axis=(v.at[p[2]][0]+v.at[q[2]][0])/2
        if role=="fork" and sn not in c.rails and sn not in c.external and len(c.pins[sn])==3:
            other=[r for r in c.pins[sn] if r[0] not in pair]
            if len(other)==1 and c.types[other[0][0]] in {"resistor","inductor","inductor-compact"}:
                end=other[0]
                d=end[0]
                if len(c.ports[d])==2 and any(c.net[x] in c.rails for x in c.ports[d]):
                    offset=abs(v.at[end][0]-axis)/H
                    forward=(v.at[end][1]-(v.at[p[2]][1]+v.at[q[2]][1])/2)*c.pole(a)/H
                    shift=abs(centers[d][0]-axis)/H
                    termination.append(1. if forward<-.1 else .70*bounded(offset,.48)+.30*bounded(shift,.5))
                    detail.append(dict(pair=list(pair),feed=d,terminal=end[1],offset=round(offset,5),
                                       backward=forward<-.1))
        # Mirror evidence for a unique two-device pair, not for a bank.
        # A functionally different diode-connected mirror leg need not have
        # a mirrored wire. Here only intrinsic symbol geometry contributes.
        dy=abs(centers[a][1]-centers[b][1])/H
        side_a,side_b=_side(v,a),_side(v,b)
        bilateral.append(.60*bounded(dy,.45)+.40*float(side_a*side_b!=-1))
        for left,right in zip(p,q):
            m,n=c.net[left],c.net[right]
            if m==n or m in c.rails or n in c.rails:
                continue
            def related(net,partner):
                out=defaultdict(list)
                for pin in c.pins[net]:
                    d=pin[0]
                    if c.types[d] not in AUX or len(c.ports[d])!=2:
                        continue
                    tail,=[r for r in c.ports[d] if r!=pin]
                    remote=c.net[tail]
                    if remote in {net,partner}:
                        continue
                    tag=(c.types[d],remote in c.rails,remote in c.external)
                    out[tag].append((pin,tail))
                return out
            l,r=related(m,n),related(n,m)
            for tag in l.keys()&r.keys():
                if len(l[tag])!=1 or len(r[tag])!=1:
                    continue
                # Compare each part with respect to the corresponding anchor.
                # Equal offsets to opposite sides are equally good.
                def points(item,root):
                    return tuple(((v.at[t][0]-v.at[root][0])/H,
                                  (v.at[t][1]-v.at[root][1])/H) for t in item)
                lpts=points(l[tag][0],left)
                rpts=points(r[tag][0],right)
                err=mean([abs(x+u)+abs(y-w) for (x,y),(u,w) in zip(lpts,rpts)])
                attachments.append(bounded(err,1.,.2))
    return dict(passive_tail=summarise(termination), passive_feeds=detail,
                mirrored_loads=summarise(attachments), bilateral=summarise(bilateral))


def _distance(p,q):
    return (abs(p[0]-q[0])+abs(p[1]-q[1]))/H


def isolated(v,centers):
    """How far are power-only attachments from the nearest relevant contact?

    These may be functional decoupling elements. Do not treat them as
    unrelated objects, and do not require them to coincide with a transistor.
    """
    c=v.circuit
    gaps=[]
    for d,t in c.types.items():
        if t not in PASSIVE or len(c.ports[d])!=2:
            continue
        nodes={c.net[p] for p in c.ports[d]}
        if len(nodes)!=2 or not nodes.issubset(c.rails):
            continue
        peers={p[0] for n in nodes for p in c.pins[n] if p[0]!=d}
        peers={q for q in peers if any(c.net[p] not in c.rails for p in c.ports[q])}
        if peers:
            span=min(_distance(centers[d],centers[q]) for q in peers)
            gaps.append(bounded(span,1.5,2.75))
    return summarise(gaps)


def local_pattern(v,centers):
    """Recognize columns and rows inside corresponding low-fanout paths.

    An explicit local graph disallows accidental grid matches with devices
    in unrelated stages. No preference for rigid global symmetry.
    """
    c=v.circuit
    hinges=[]
    angle=[]
    gap=[]
    for n,pins in c.pins.items():
        if n in c.rails or len(pins)!=2:
            continue
        p,q=pins
        a,b=p[0],q[0]
        if a==b or not (c.types[a] in AUX or c.types[b] in AUX):
            continue
        x,y=v.at[p]
        u,w=v.at[q]
        # Short, straight, end-to-end alignment matters more than order of symbols.
        gap.append(bounded(_distance((x,y),(u,w)),1.7,1.45))
        hinges.append(bounded(min(abs(x-u),abs(y-w))/H,.5,.15))
        if c.types[a] not in AUX or c.types[b] not in AUX:
            continue
        def upright(d):
            x,y=[v.at[z] for z in c.ports[d]]
            return abs(x[1]-y[1])>abs(x[0]-y[0])
        if len(c.ports[a])==len(c.ports[b])==2:
            angle.append(float(upright(a)!=upright(b)))
    return dict(elbow=summarise(hinges),turn=summarise(angle),lead=summarise(gap))


def page(v,stage):
    centers={d:midpoint(v,d) for d in v.circuit.types}
    return dict(version=VERSION,corridor=corridor(v),island=isolated(v,centers),**geometry(v),
                **paired_cues(v,centers),**sources(v,stage),**local_pattern(v,centers))
