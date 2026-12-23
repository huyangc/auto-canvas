"""Paired, masked signal tracing. The correct option follows native pin membership."""
from __future__ import annotations

from collections import Counter, defaultdict
import json
import math
from pathlib import Path
from zipfile import ZipFile

from .ballot import typed_answers
from .blind import key, test_pairs
from .evidence import check, digest, observer, packed
from .judge import policy
from .material import case, read_final
from .plates import image, plate, render, viewport
from .trial import trial

COLORS = {"X":"#0058ff", "R":"#e50026", "G":"#008044", "O":"#f28b00", "P":"#9a00d6"}
LETTERS = "RGOP"


def paths(view):
    observer()
    from readability.evidence import canonical_topology, tracing
    from readability.reader import tasks
    c = view.circuit
    trees, crossed = {}, defaultdict(list)
    for n, pins in c.pins.items():
        if n in c.rails or len(pins) < 2 or n not in view.wires:
            continue
        tree = canonical_topology(view.wires[n], [view.at[p] for p in pins])
        if not tracing._tree(tree):
            trees[n] = tree
    for pt, a, b in tracing._crossings(trees):
        crossed[a].append(pt)
        crossed[b].append(pt)
    counts = {}
    for n,t in trees.items():
        by = {view.at[p]:p for p in c.pins[n]}
        if len(by) != len(c.pins[n]):
            continue
        for extra, turns, xs, tees, a, b in tasks(t, crossed[n]):
            if by[a][0] == by[b][0]:
                continue
            counts[tuple(sorted((by[a], by[b])))] = extra/2+turns+1.5*xs+.5*tees
    return counts


def question(views, token):
    found = [paths(v) for v in views]
    common = [p for p in found[0] if p in found[1]]
    by_pin = views[0].circuit.net
    available = sorted({p for pair in common for p in pair})
    check(all(views[1].circuit.net[p] == by_pin[p] for p in available), "different pin identities")

    def distance(a, b):
        return min(math.dist(v.at[a], v.at[b]) for v in views)

    for ab in sorted(common, key=lambda p:(-sum(f[p] for f in found),key((token,p),"trace"))):
        if distance(*ab) < 19:
            continue
        start, target = ab if key((token,ab), "reverse") < .5 else ab[::-1]
        picks = [target]
        for p in sorted(available, key=lambda p:key((token,ab,p),"distractors")):
            if by_pin[p] in {by_pin[pin] for pin in picks}:
                continue
            if all(distance(p,a) >= 19 for a in [start]+picks):
                picks.append(p)
                if len(picks) == 4:
                    break
        if len(picks) == 4:
            return dict(start=start, options=picks, path_cost=[round(d[ab],4) for d in found])


def gather(root):
    groups = {"changed":[], "uniform":[]}
    omissions = {}
    used = set()
    pairs = test_pairs(root,policy())
    for name, group in (("changed","vs-current"),("uniform","random")):
        for t in sorted(pairs,key=lambda x:key(x["id"],"trace-subset")):
            k = t["id"]
            if group not in t["groups"] or k in used:
                continue
            if name == "uniform" and len(groups[name]) == 32:
                break
            used.add(k)
            slots = [t["a"],t["b"]]
            row = case(root,k)
            shots = [row["candidates"][s] for s in slots]
            with ZipFile(root/"pools"/(k+".zip")) as z:
                views = [read_final(z,s,root) for s in shots]
            item = question(views,k)
            if item is None:
                omissions[k] = name
                continue
            groups[name].append(dict(id=k,rank=slots,svg=[s["svg"] for s in shots],
                                     group=name,**item))
    return groups, omissions


def highlight(svg, positions):
    rings = []
    for ltr, (x,y) in positions.items():
        r = 8 if ltr == "X" else 6.4
        for w,c in ((4.8,"white"), (3.1,COLORS[ltr])):
            rings.append(f'<circle cx="{x}" cy="{y}" r="{r}" fill="none" stroke="{c}" stroke-width="{w}"/>')
    check(svg.count(b"</svg>")==1, "not a standalone drawing")
    return svg.replace(b"</svg>", "".join(rings).encode()+b"</svg>")


def forms(groups, reader):
    rows = []
    for group, cases in groups.items():
        for i,t in enumerate(sorted(cases,key=lambda t:key(t["id"],"trace-mask"))):
            side = (int(reader=="B")+i)%2
            k = t["id"]
            shuffle = sorted(t["options"],key=lambda p:key((k,p),"choices-"+reader))
            rows.append(dict(**t,side=side, pins={**dict(zip(LETTERS, shuffle)), "X":t["start"]}))
    rows.sort(key=lambda t:key(t["id"],"trace-present-"+reader))
    return {reader+str(j+1).zfill(3):t for j,t in enumerate(rows)}


def present(root, reader, form):
    folder = root/"reading"/"trace"/reader
    stack = []
    for j,(num,t) in enumerate(form.items()):
        k, side = t["id"],t["side"]
        choices = case(root,k)["candidates"]
        shots = [choices[i] for i in t["rank"]]
        svgs = [image(root,k,s["final"],h) for s,h in zip(shots,t["svg"],strict=True)]
        with ZipFile(root/"pools"/(k+".zip")) as z:
            view = read_final(z,shots[side],root)
        shown = highlight(svgs[side], {c:view.at[tuple(p)] for c,p in t["pins"].items()})
        scale = min(min(985/viewport(x)[2],579/viewport(x)[3]) for x in svgs)
        img = plate(folder/(str(j//2+1).zfill(3)+".png"),
                    [[(num+"    BLUE  ->  ?     red / green / orange / purple",shown)]],
                    985,579,scale)
        stack.append(img)
        if j%2 or j+1==len(form):
            page = stack[0]
            if len(stack) == 2:
                page["boxes"] += [dict(d,y=d["y"]+page["height"]-14) for d in stack[1]["boxes"]]
                page["height"] += stack[1]["height"]-14
            yield page
            stack.clear()


def write_once(file, value):
    raw = packed(value)
    if not file.exists():
        file.write_bytes(raw)
    else:
        check(file.read_bytes()==raw, "changed trace design")


def run(root):
    base = root/"reading"/"trace"
    base.mkdir(exist_ok=True,parents=True)
    groups, omissions = gather(root)
    write_once(base/"omitted.json", omissions)
    print({k:len(v) for k,v in groups.items()},Counter(omissions.values()),flush=True)
    for letter in "AB":
        mask = forms(groups,letter)
        write_once(base/(letter+"-key.json"),mask)
        render(present(root,letter,mask))


def answer(root,t):
    side = t["side"]
    shot = case(root,t["id"])["candidates"][t["rank"][side]]
    with ZipFile(root/"pools"/(t["id"]+".zip")) as z:
        v = read_final(z,shot,root)
    check(shot["svg"]==t["svg"][side], "unexpected drawing")
    pins = {ltr:tuple(pin) for ltr,pin in t["pins"].items()}
    by = v.circuit.net
    valid = [ltr for ltr in LETTERS if by[pins[ltr]] == by[pins["X"]]]
    check(len(valid)==1 and pins[valid[0]]==tuple(t["options"][0]), "ambiguous trace")
    return valid[0]


def read(root):
    base = root/"reading"/"trace"
    pairs = {}
    trial_by = {t["id"]:t for t in trial(root,policy(),"test")}
    for reader in "AB":
        mask = json.loads((base/(reader+"-key.json")).read_bytes())
        votes = typed_answers(base/(reader+".txt"), tuple(LETTERS+"U"))
        check(set(mask)==set(votes), "missing trace answer")
        for num,t in mask.items():
            k = t["id"]
            h = answer(root,t)
            expect = trial_by[k]["selected"]
            s = t["side"]
            m = [n for n,i in expect.items() if trial_by[k]["summary"][str(i)]["svg"] == t["svg"][s]]
            ok = votes[num][0]==h
            rec = pairs.setdefault(k,dict(group=t["group"],id=k,answers={}))
            check(s not in rec["answers"],"non-counterbalanced assignment")
            rec["answers"][s] = dict(reader=reader,num=num,marked=votes[num][0],
                                     correct=h,ok=ok,methods=m,rank=t["rank"][s],cost=t["path_cost"][s])
    for rec in pairs.values():
        a,b = [rec["answers"][s] for s in (0,1)]
        if rec["group"]=="changed":
            check(any("current" in x["methods"] for x in (a,b)) and
                  any("r3" in x["methods"] for x in (a,b)), "no switch")
    return list(pairs.values())


if __name__ == "__main__":
    import argparse
    p = argparse.ArgumentParser()
    p.add_argument("root",type=Path)
    p.add_argument("--score",action="store_true")
    args = p.parse_args()
    if args.score:
        print(Counter((t["group"],a["reader"],a["ok"]) for t in read(args.root)
                      for a in t["answers"].values()))
    else:
        run(args.root)
