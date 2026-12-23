"""Read one drawing, independent of the selector. Only evidence available in that stage."""
from __future__ import annotations

import math
from collections import defaultdict
from functools import lru_cache
from pathlib import Path

from .evidence import RELEASE, check, digest, observer, packed
from .relations import extra
from .wayfinding import reading
from .balance import balance

REVISION = "R3-observations-2"
EXTENSION = "R3-fork-observations-1"
HEIGHT = 40.0
LOCAL_FANOUT = 4
AXES = ("block", "axis", "order", "access", "trace", "label", "organization")
LEDGER = ("column.private_uphill", "column.private_axis", "tail.wrong_side",
          "tail.distance", "module.contact", "terminal.behind", "terminal.offset",
          "series.reverse", "paired.residual", "wire.crowded", "wire.extra", "wire.return",
          "route.outside", "route.peak", "route.parallel", "text.occluded",
          "label.misdirected", "label.distance", "input.inward", "coupled.outward",
          "wire.bends", "block.weave", "chain.span", "module.obstruction")


def signature():
    return digest(packed([REVISION, RELEASE, *[
        digest(Path(__file__).with_name(name).read_bytes().replace(b"\r\n", b"\n"))
        for name in ("measure.py", "relations.py", "wayfinding.py", "balance.py")]]))


def mean(values):
    return math.fsum(values) / len(values) if values else None


def summarise(values):
    """Keep volume and worst case. An empty population is unknown, never perfect."""
    return [len(values), round(math.fsum(values), 7), round(max(values), 7)] if values else None


def _center(view, device):
    if device not in view.circuit.flow:
        return view.xy[device]
    a, b = view.circuit.flow[device]
    return tuple((x+y) / 2 for x, y in zip(view.at[a], view.at[b]))


def organization(view, *, detail=False):
    """Local neighbourhood of low-fanout signals, measured without generator labels.

    Each signal votes once. Each component on it contributes the nearest other
    component on that signal. A shared supply has no vote. All ties are symmetric.
    Distances use real pin locations for reach and conduction centres for neighbours.
    """
    c = view.circuit
    xy = {d: _center(view, d) for d in c.types}
    peers = defaultdict(set)
    groups = {}
    for net, pins in c.pins.items():
        if net in c.rails:
            continue
        group = defaultdict(list)
        for pin in pins:
            group[pin[0]].append(view.at[pin])
        if not 2 <= len(group) <= LOCAL_FANOUT:
            continue
        groups[net] = group
        for d in group:
            peers[d].update(group)

    def distance(a, b):
        return (abs(a[0]-b[0])+abs(a[1]-b[1])) / HEIGHT

    unrelated = {
        d: [distance(xy[d], xy[t]) for t in xy if t not in linked]
        for d, linked in peers.items()
    }
    reach, crowd, bend, logged = [], [], [], []
    for net, group in groups.items():
        contacts, inside, offset = [], [], []
        for d in group:
            candidates = [(distance(p, q), min(abs(p[0]-q[0]), abs(p[1]-q[1])) / HEIGHT)
                          for t in group if d != t for p in group[d] for q in group[t]]
            span, shift = min(candidates)
            neighbor = min(distance(xy[d], xy[t]) for t in group if t != d)
            # Fractional counts avoid a step when two devices are almost equally near.
            count = math.fsum(min(1., max(0., (neighbor-w-.25) / .75))
                              for w in unrelated[d])
            contacts.append(span)
            offset.append(shift)
            inside.append(count)
        vals = tuple(round(mean(xs), 7) for xs in (contacts, inside, offset))
        reach.append(vals[0])
        crowd.append(vals[1])
        bend.append(vals[2])
        if detail:
            logged.append(dict(net=net, participants=sorted(group), span=vals[0],
                               closer_unrelated=vals[1], lateral=vals[2]))
    # An empty band has to cross the whole circuit. Ignore outer canvas margins.
    gaps = []
    if len(xy) >= 4:
        for values in zip(*xy.values()):
            z = sorted(values)
            gaps.append(max(b-a for a, b in zip(z, z[1:])) / HEIGHT)
    # Joint supply bands are *opportunities*, not asserted electrical merges.
    # Use actual rail taps, not a literal supply name or the eventual rail renderer.
    bands = []
    for net in c.rails:
        taps = c.taps.get(net, ())
        pins = c.pins.get(net, ())
        if len({p[0] for p in pins}) < 2 or not taps:
            continue
        sides = {c.flow[p[0]].index(p) for p in taps}
        if len(sides) != 1:
            continue
        levels = sorted(view.at[p][1] / HEIGHT for p in pins)
        mode = max(sum(0 <= z-y <= .125+1e-8 for z in levels) for y in levels)
        bands.append(1-mode/len(levels))
    r = dict(reach=summarise(reach), neighbors=summarise(crowd),
             lateral=summarise(bend), gap=summarise(gaps), supply=summarise(bands))
    if detail:
        r["nets"] = sorted(logged, key=lambda row: (-row["span"], row["net"]))
    return r


@lru_cache(maxsize=1)
def r21_config():
    api = observer()
    check(api.model.H == HEIGHT, "height convention changed")
    return api.stable.settings()


def measure(view, stage, *, observed=None, detail=False):
    """Measure an already checked view. The public CLI always performs the audit first."""
    check(stage in ("sketch", "final", "reference", "control"), "bad observation stage")
    if stage == "final":
        check(view.proof.get("native_valid") and view.proof.get("svg_verified"),
              "finished evaluation requires native and SVG verification")
    api = observer()
    check(stage != "sketch" or view.labels is None, "text leak into sketch")
    o, u = observed if observed is not None else api.stable.analyze(view, detail=detail)
    check(o["circuit"] == view.circuit.identity, "wrong observation for drawing")
    r = api.stable.result((o, u), cfg=r21_config(), detail=detail)
    v = o["values"]
    facts = {k: summarise(v[k]) for k in LEDGER if v.get(k)}
    pairs = u["pairs"]
    if pairs:
        facts["split"] = summarise([t["factor"]*t["cut"] for t in pairs])
        facts["reliable_split"] = summarise([float(t["factor"] >= .8 and t["cut"]) for t in pairs])
        facts["pair_span"] = summarise([t["span"]*t["factor"] for t in pairs])
    if u["feeds"]:
        facts["feed_displacement"] = summarise([t["dx"] for t in u["feeds"]])
    if u["streaks"]:
        facts["streak"] = summarise(u["streaks"])
    if u["power_inside"]:
        facts["inset_supply"] = summarise(u["power_inside"])
    facts["frame"] = summarise([u["frame_span"]])
    # R2.1 supplies exactly the same six components, including stage-specific omissions.
    rec = dict(measurement=REVISION, addition=EXTENSION, stage=stage, topology=o["circuit"], family=o["family"],
               typed=o["typed"], axes=r["axes"], r21=r["score"], risks=r["risks"],
               scope=r["scope"], missing=r["missing"], ambiguity=r["ambiguity"],
               raw=r["raw"], facts=facts, neighborhood=organization(view, detail=detail),
               extension=extra(view, u, HEIGHT, detail=detail),
               reading=reading(view, HEIGHT, detail=detail),
               balance=balance(view, HEIGHT, detail=detail),
               losses=r["losses"], audit=bool(o["formal_audit"]))
    if detail:
        rec["explain"] = {k: r[k] for k in ("columns", "context", "structure", "events",
                                            "explanations", "measurement_fixes") if k in r}
    return rec
