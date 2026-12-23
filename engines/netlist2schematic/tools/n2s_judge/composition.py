"""Additional visual evidence for revision 3.1. Recognition uses electrical terminals only.

Consider local axes, not symmetry about the whole viewport. Signal reading direction
is a separate observation. It may be unknown or neutral and cannot change hard gates.
"""
from __future__ import annotations

from collections import defaultdict
from itertools import combinations

from .balance import bounded
from .measure import HEIGHT as H, mean, summarise

SOURCE = {"current-source", "voltage-source"}
PASSIVE = {"resistor", "capacitor", "inductor", "inductor-compact"}
AUX = PASSIVE | SOURCE
SCHEMA = "R3-visible-relationships-1"


def midpoint(v, d):
    c=v.circuit
    if d in c.flow:
        pins=c.flow[d]
    elif len(c.ports[d])==2:
        pins=c.ports[d]
    else:
        return v.xy[d]
    return tuple((a+b)/2 for a,b in zip(v.at[pins[0]],v.at[pins[1]]))


def pairs(c):
    # A source group sharing a rail is never sufficient. For paired drains or
    # bases, also require a common control or two non-rail sources under one feed.
    by=defaultdict(list)
    src=defaultdict(list)
    for d in c.active:
        drain,gate,source=[c.net[p] for p in c.terminals(d)]
        if drain==source:
            continue
        if source not in c.rails:
            src[source].append(d)
        if gate not in c.rails and gate!=source:
            by[c.types[d],gate,source].append(d)
    seeds={}
    for row in by.values():
        if len(row)==2 and len({c.net[c.terminals(d)[0]] for d in row})==2:
            seeds[tuple(sorted(row))]="drive"
    for s,row in src.items():
        if len(row)!=2 or c.types[row[0]]!=c.types[row[1]]:
            continue
        (da,ga,_),(db,gb,_)=[tuple(c.net[p] for p in c.terminals(d)) for d in row]
        if da!=db and {ga,gb}.isdisjoint(c.rails|{s}) and (
                {ga,gb}=={da,db} or any(p[0] not in row for p in c.pins[s])):
            seeds[tuple(sorted(row))]="fork"
    return seeds


def tail_terminal(c, ds):
    """Unique supply of a two-source node, even with a passive tap or equal controls."""
    a,b=ds
    joint=c.net[c.terminals(a)[2]]
    if joint in c.rails or c.net[c.terminals(b)[2]]!=joint:
        return None
    only=[]
    for p in c.pins[joint]:
        d=p[0]
        if d in ds:
            if p!=c.terminals(d)[2]:
                return None
            continue
        if c.types[d] in PASSIVE:
            continue
        if c.types[d]=="current-source" and any(c.net[x] in c.rails for x in c.ports[d]):
            only.append(p)
        elif c.types[d]==c.types[a] and p==c.terminals(d)[0] and c.net[c.terminals(d)[2]]!=joint:
            only.append(p)
        else:
            return None
    return only[0] if len(only)==1 else None


def centered(view, groups, pos):
    c=view.circuit
    records=[]
    for pair in groups:
        terminal=tail_terminal(c,pair)
        if terminal is None:
            continue
        a,b=pair
        x,y=[view.at[c.terminals(d)[2]] for d in pair]
        tip=view.at[terminal]
        dy=(tip[1]-(x[1]+y[1])/2)*c.pole(a)/H
        dx=abs(tip[0]-(x[0]+y[0])/2)/H
        off=abs(pos[terminal[0]][0]-(x[0]+y[0])/2)/H
        records.append(dict(pair=pair,feed=terminal[0],side=int(dy<-.1),offset=dx,
                            off_axis=int(dx>1.0),value=1. if dy<-.1 else
                            .8*bounded(dx,.62)+.2*bounded(off,.75)))
    return records


def linked_groups(c,groups):
    """If both drains fan out into peer ports, the neighboring axes can be compared.

    Stop at the first unambiguous two-sided connection. No transitive closure.
    Capacitors and resistors spanning the two nodes are not left or right arms.
    """
    arms=set()
    for ab in groups:
        a,b=ab
        terminals=[c.net[c.terminals(d)[0]] for d in ab]
        if len(set(terminals))!=2 or c.rails.intersection(terminals):
            continue
        branches=defaultdict(lambda:[[],[]])
        for side,n in enumerate(terminals):
            for p in c.pins[n]:
                d=p[0]
                if d in ab:
                    continue
                if d in c.flow:
                    if p not in c.flow[d]:
                        continue
                    tag=(c.types[d],p[1])
                elif c.types[d] in AUX and len(c.ports[d])==2:
                    other,=[c.net[q] for q in c.ports[d] if q!=p]
                    if other in terminals:
                        continue
                    tag=(c.types[d],other)
                else:
                    continue
                branches[tag][side].append(p)
        for x,y in branches.values():
            if len(x)!=1 or len(y)!=1 or x[0][0]==y[0][0]:
                continue
            pair=(x[0][0],y[0][0])
            if pair[0] in c.flow:
                g,h=[c.net[c.terminals(d)[1]] for d in pair]
                if not ((g==h and g not in c.rails) or tuple(sorted(pair)) in groups or
                        (g in c.external-c.rails and h in c.external-c.rails)):
                    continue
            # Sort two columns as entities, preventing duplicate votes from opposite ends.
            code=tuple(sorted(tuple(sorted(x))for x in ((a,pair[0]),(b,pair[1]))))
            arms.add(code)
    return arms


def nested_links(c, groups):
    """Same two non-supply nodes can terminate more than one matched subassembly."""
    rows=defaultdict(list)
    for ds in groups:
        run=ds
        for _ in range(4):
            endpoints=[c.net[c.terminals(d)[0]] for d in run]
            if len(set(endpoints))<2 or any(n in c.rails for n in endpoints):
                break
            rows[tuple(sorted(endpoints))].append(ds)
            choices=[]
            for n in endpoints:
                items=[p[0]for p in c.pins[n]if p[0] in c.flow and p==c.terminals(p[0])[2]]
                if len(items)!=1 or len(c.pins[n])!=2:
                    break
                choices.append(items[0])
            follow=tuple(sorted(choices))
            if len(set(follow))!=2 or set(follow)&(set(ds)|set(run)):
                break
            if c.types[follow[0]]!=c.types[follow[1]]:
                break
            g,h=(c.net[c.terminals(d)[1]]for d in follow)
            if g!=h or g in c.rails:
                break
            run=follow
    return {tuple(sorted((a,b)))for parts in rows.values()
            for a,b in combinations(set(parts),2)if not set(a)&set(b)}


def local_axes(view, pos, groups, tails, relations):
    c=view.circuit
    axes={ds:mean([pos[d][0]for d in ds]) for ds in groups}
    coupled=nested_links(c,groups)
    permitted=defaultdict(set)
    residual=[]
    for pair in sorted(coupled):
        a,b=pair
        residual.append(abs(axes[a]-axes[b])/H)
        for x,y in (pair,pair[::-1]):
            if abs(axes[x]-axes[y]) > .25*H:
                continue
            for item in tails:
                if item["pair"]==x and item["offset"]<=.25 and not item["side"]:
                    permitted[y].add(item["feed"])
    cleared=[]
    corrected=[]
    usage=defaultdict(int)
    for item in relations:
        for d in item["pair"]:
            usage[d]+=1
    for item in relations:
        pair=tuple(sorted(item["pair"]))
        adj=dict(item)
        before=adj["cut"]
        if permitted.get(pair):
            left=sorted(set(adj["intruders"])-permitted[pair])
            adj.update(intruders=left,cut=int(bool(left)or adj["dy"]>.5))
        # An inherited relation can request one device in two incompatible peer rows.
        # Give its span less force when there is no uniquely established pair.
        ambiguous=not item["reason"] and pair not in groups and any(usage[d]>1 for d in pair)
        if ambiguous:
            adj["factor"]*=.18
        if before!=adj["cut"] or ambiguous:
            cleared.append(dict(pair=pair,ignored=sorted(permitted.get(pair,set())),
                                ambiguous=ambiguous))
        corrected.append(adj)
    offsets=[]
    for (x,y),(u,v) in sorted(linked_groups(c,groups)):
        # A column is an arm, sorted device IDs must not decide the layer.
        # Distances depend only on the pair of centers on each arm.
        offsets.append((abs(pos[x][0]-pos[y][0])+abs(pos[u][0]-pos[v][0]))/(2*H))
    return dict(core=summarise([bounded(x,.75) for x in residual]),
                peer=summarise([bounded(x,.85) for x in offsets]),
                tail=summarise([t["value"] for t in tails]),
                tails=tails, adjustments=cleared, nested=len(coupled)),corrected


def presentation(view, groups, pos):
    """Estimate a reading convention from ports only, never from spelling.

    Avoid clocks, shared controls, multiple ambiguous output taps and rail-fed inputs.
    Uses one explicit output and one input group, including a series input capacitor.
    """
    c=view.circuit
    io=c.external-c.rails
    gate={c.terminals(d)[1] for d in c.active}
    drain={c.terminals(d)[0] for d in c.active}
    gate_only={n for n in io if n in c.pins and len(c.pins[n])==1 and c.pins[n][0] in gate}
    outputs=defaultdict(list)
    inputs=[]
    for n in io:
        pins=c.pins.get(n,())
        if not pins or gate.intersection(pins):
            continue
        ds=drain.intersection(pins)
        ends=[p for p in pins if p[0] in c.flow]
        if len(ds)>=2:
            outputs[4].append((n,ds))
        elif ds and (not ends or len(ends)==1 or any(c.types[p[0]] in PASSIVE for p in pins)):
            outputs[3].append((n,ds))
        elif len(ends)==1 and any(c.types[p[0]] in PASSIVE for p in pins):
            outputs[2].append((n,ends))
    for d,t in c.types.items():
        if (t not in PASSIVE|{"voltage-source"}) or len(c.ports[d])!=2:
            continue
        a,b=c.ports[d]
        for p,q in ((a,b),(b,a)):
            node=c.net[p]
            if node in c.rails:
                continue
            approach=c.net[q]
            if not (node in io or (t=="voltage-source" and approach in c.rails)):
                continue
            seen={d}
            for _ in range(4):
                if t=="voltage-source" or node not in io:
                    nxt=node
                else:
                    nxt=approach
                if nxt in c.rails:
                    break
                near=c.pins[nxt]
                guards=[s for s in near if s in gate]
                if len(guards)==1 and not any(s[0] in c.flow and s not in gate for s in near):
                    inputs.append((p,guards[0]))
                    break
                if t in PASSIVE and any(s in drain for s in near) and node in io and not guards:
                    outputs[1].append((node,[p]))
                    break
                others=[s for s in near if s[0] not in seen and c.types[s[0]] in PASSIVE]
                if len(others)!=1 or len(near)!=2 or len(c.ports[others[0][0]])!=2:
                    break
                s,=others
                seen.add(s[0])
                node,=[c.net[w] for w in c.ports[s[0]] if w!=s]
                if node in io:
                    break
    if not outputs or len(outputs[max(outputs)])!=1:
        return None
    terminal,target=outputs[max(outputs)][0]
    x1=mean([view.at[p][0] for p in target])
    private=[]
    for pair,kind in groups.items():
        if kind!="fork":
            continue
        nodes=[c.net[c.terminals(d)[1]] for d in pair]
        if (len(set(nodes))==2 and gate_only.intersection(nodes) and terminal not in nodes and
                not {c.net[c.terminals(d)[0]]for d in pair}.intersection(nodes)):
            private.append(pair)
    if len(private)==1:
        chosen=private[0]
        kind="pair"
    elif not private and len(inputs)==1 and c.net[inputs[0][0]]!=terminal:
        chosen=(inputs[0][0][0],)
        kind="chain"
    elif not private and len(gate_only)==1 and len(c.active)<=4:
        chosen=(c.pins[next(iter(gate_only))][0][0],)
        kind="gate"
    else:
        return None
    distance=(x1-mean([pos[d][0]for d in chosen]))/H
    return dict(kind=kind,dx=round(distance,6),from_devices=sorted(chosen),
                to_devices=sorted({p[0]for p in target}), strength=max(outputs))


def grid(view,pos):
    """Coincidence of physically related rows, common supply paths and attached source banks."""
    c=view.circuit
    distribution=[]
    for n in c.rails:
        taps=[p for p in c.pins.get(n,())if p[0] in c.flow and p in c.flow[p[0]]]
        labels=[p for p in c.pins.get(n,())if c.types[p[0]] in AUX]
        sides={c.flow[p[0]].index(p) for p in taps}
        group=taps+labels
        if len(sides)!=1 or len(group)<2:
            continue
        ys=[view.at[p][1]/H for p in group]
        mainstream=max(sum(abs(y-t)<.15 for t in ys)for y in ys)
        distribution.append((1-mainstream/len(group))**.5)
    result=[]
    for d in c.active:
        peers=[a for a in c.active if a!=d and c.types[d]==c.types[a]]
        if peers:
            dy=min(abs(pos[d][1]-pos[a][1])/H for a in peers)
            result.append(bounded(dy,.55))
    stems=[]
    for d in c.active:
        z=pos[d][0]
        dy=[abs(pos[t][0]-z)/H for t in c.active if t!=d and abs(pos[t][1]-pos[d][1])>H*.75]
        # Count aligned members regardless of whether a row change opens a new opportunity.
        stems.append(float(not dy or min(dy)>.20))
    bank=[]
    for n in c.rails:
        for kind in sorted(SOURCE):
            attached=[p for p in c.pins.get(n,()) if c.types[p[0]]==kind]
            if 2<=len(attached)<=8:
                vals=[view.at[p][1]for p in attached]
                bank.append(bounded((max(vals)-min(vals))/H,.65))
    return dict(taps=summarise(distribution), row=summarise(result),
                columns=summarise(stems) if len(stems)>=4 else None,
                bank=summarise(bank))


def signals(view,ctx):
    pos={d:midpoint(view,d) for d in view.circuit.types}
    groups=pairs(view.circuit)
    tails=centered(view,groups,pos)
    values,changes=local_axes(view,pos,groups,tails,ctx["pairs"])
    metrics=dict(schema=SCHEMA,**values,**grid(view,pos),orientation=presentation(view,groups,pos),
                 name_rows=name_rows(view,groups,pos))
    return metrics,changes


def name_rows(view,groups,pos):
    """Compare label baselines *relative to each device*, preserving mirror equivalence.

    A common offset and reflected left/right positions are equally readable.
    Only labels with one exact owner participate. The draft never has any.
    """
    if not view.labels:
        return None
    by=defaultdict(list)
    for t in view.labels:
        if t.kind=="component" and t.owner in pos:
            by[t.owner].append(t.box)
    misaligned=[]
    for a,b in groups:
        if len(by[a])!=1 or len(by[b])!=1:
            continue
        x,y=by[a][0],by[b][0]
        dy=abs((x[1]+x[3]-y[1]-y[3])/2-pos[a][1]+pos[b][1])/H
        misaligned.append(bounded(dy,.65,.15))
    return summarise(misaligned)
