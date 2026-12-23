"""Two-way automorphisms of the typed *visible* port graph.

No graph isomorphism search. Refine vertex colours, propose exchanging
doubletons in each movable component, then verify the entire permutation
on every typed edge. Failing to find a certificate is not a proof of
asymmetry. Equal model dimensions or analogue function are not asserted.
"""
from __future__ import annotations

from collections import Counter, defaultdict
from functools import lru_cache
from itertools import combinations

from .balance import bounded
from .composition import PASSIVE, midpoint
from .measure import HEIGHT as H, mean, summarise


def _buckets(values):
    groups=defaultdict(list)
    for k,value in values.items():
        groups[value].append(k)
    return list(groups.values())


def _colors(values):
    # Actual numbers can change under relabeling; their equivalence classes cannot.
    return {v:i for i,row in enumerate(_buckets(values)) for v in row}


def _graph(c):
    vertices={("part",d):("part",t) for d,t in c.types.items()}
    edges=[]
    for n,pins in c.pins.items():
        # Supply nodes are fixed pointwise. Only I/O *membership* is preserved.
        vertices["node",n]=("rail",n) if n in c.rails else ("signal",n in c.external)
        for d,role in pins:
            edges.append((("part",d),("node",n),"both" if c.types[d] in PASSIVE else role))
    return vertices,edges


def _certificate(c):
    vertices,edges=_graph(c)
    if len(vertices)>512 or len(edges)>1024:
        return ()
    graph=defaultdict(list)
    for u,v,key in edges:
        graph[u].append((key,v))
        graph[v].append((key,u))
    color=_colors(vertices)
    for _ in range(min(24,len(vertices))):
        split=_colors({v:(x,tuple(sorted((key,color[n]) for key,n in graph[v])))
                       for v,x in color.items()})
        if len(set(split.values()))==len(set(color.values())):
            break
        color=split
    twin={}
    for cell in _buckets(color):
        if len(cell)==2:
            a,b=cell
            twin[a]=b
            twin[b]=a
    todo=set(twin)
    valid=[]
    while todo:
        stack=[todo.pop()]
        region=set()
        while stack:
            v=stack.pop()
            region.add(v)
            for other in [twin[v],*(n for _,n in graph[v])]:
                if other in todo:
                    todo.remove(other)
                    stack.append(other)
        evidence={x:twin[x] for x in region}
        touched=Counter((u,v,r) for u,v,r in edges if u in region or v in region)
        after=Counter((evidence.get(u,u),evidence.get(v,v),r) for u,v,r in touched.elements())
        if touched!=after or not any(v[0]=="node" for v in region):
            continue
        devices={(u[1],v[1]) for u,v in evidence.items() if u[0]=="part" and u[1]<v[1]}
        if not devices:
            continue
        # A mapping of two nets alone does not establish a matched circuit region.
        if not any(c.types[a] in PASSIVE or a in c.flow for a,b in devices):
            continue
        valid.append(tuple(sorted(devices)))
    return tuple(sorted(valid))


@lru_cache(maxsize=128)
def _remember(types,nets,rails,external):
    from .evidence import observer
    c=observer().model.Circuit(dict(types),dict(nets),rails,external)
    return _certificate(c)


def exchanges(c):
    return _remember(tuple(sorted(c.types.items())),tuple(sorted(c.net.items())),
                     frozenset(c.rails),frozenset(c.external))


def geometry(view):
    c=view.circuit
    blocks=[]
    disparity=[]
    for group in exchanges(c):
        axes=[]
        level=[]
        facing=[]
        branch=[]
        for a,b in group:
            x,y=midpoint(view,a)
            p,q=midpoint(view,b)
            if a in c.flow:
                g,h=(view.at[c.terminals(d)[1]][0] for d in (a,b))
                facing.append(float((g-x)*(h-p)>=0))
            elif c.types[a] in PASSIVE and len(c.ports[a])==2:
                def dx(d):
                    l,r=(view.at[pin] for pin in c.ports[d])
                    return abs(l[0]-r[0])>abs(l[1]-r[1])
                facing.append(float(dx(a)!=dx(b)))
            else:
                continue
            level.append(bounded(abs(y-q)/H,.6,.20))
            axes.append((x+p)/(2*H))
            branch.append([a,b])
        if not axes:
            continue
        separation=[bounded(abs(x-y),.9,.25) for x,y in combinations(axes,2)]
        # The two arms of a folded design can legitimately have independent axes.
        # Smooth contribution, no prohibition and no sign penalty for crossing over.
        loss=.32*mean(level)+.23*mean(facing)+.45*(mean(separation) or 0.)
        disparity.append(loss)
        blocks.append(dict(pairs=branch,axis_mae=round(mean(separation) or 0.,5),
                           height=round(mean(level),5),pose=round(mean(facing),5)))
    return dict(orbit=summarise(disparity),certificates=blocks)
