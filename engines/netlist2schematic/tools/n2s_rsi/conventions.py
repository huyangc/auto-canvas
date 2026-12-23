"""Reading conventions inferred from connections, optional in the absence of evidence.

Supply strokes are a separate geometry layer. Neither the canvas border, ordinary
signal excursions, nor the side on which a device was placed can set a supply.
"""

from __future__ import annotations

from collections import defaultdict
from math import fsum
from statistics import mean

from n2s_judge.composition import PASSIVE, pairs
from n2s_judge.measure import HEIGHT as H

SCHEMA = "power-ports-2"
EPS = 1e-7


def runs(edges):
    """Union collinear intervals. Crossing strokes do not share length."""
    rows = defaultdict(list)
    for (x, y), (xx, yy) in edges:
        if y == yy and x != xx:
            rows[True, y].append(tuple(sorted((x, xx))))
        elif x == xx and y != yy:
            rows[False, x].append(tuple(sorted((y, yy))))
        elif (x, y) != (xx, yy):
            raise ValueError("non-orthogonal")
    for (horizontal, at), spans in sorted(rows.items()):
        merged = []
        for lo, hi in sorted(spans):
            if not merged or lo > merged[-1][1] + EPS:
                merged.append([lo, hi])
            else:
                merged[-1][1] = max(merged[-1][1], hi)
        for lo, hi in merged:
            yield horizontal, at, lo, hi


def _supply_side(v, net):
    # A role declared by the native symbol takes priority. Only the existing
    # supply set is eligible for the conventional generated power aliases.
    side = v.proof.get("sides", {}).get(net)
    if side in {"top", "bottom"}:
        return side
    name = str(net).casefold().strip("!")
    if name in {"vdd", "vcc"}:
        return "top"
    if name in {"vss", "vee", "gnd", "0"} and (name != "0" or not v.proof.get("raw_sha256")):
        return "bottom"
    return None


def boundaries(v):
    """Identify a common rail through power pins, T taps and horizontal trunks.

    Only a trunk joining at least two different power pins is a shared boundary.
    A separate symbol supplies its own boundary at its inward edge. If there are
    several levels, use the outer envelope, not the closest internal bias tap.
    """
    c = v.circuit
    if not c.rails:
        return {}
    signs = {n: _supply_side(v, n) for n in c.rails}
    landmarks = defaultdict(list)
    for n, box in v.supplies:
        side = signs.get(n)
        if side:
            landmarks[side].append(box[3 if side == "top" else 1])
    points = defaultdict(set)
    for n in c.rails:
        for p in c.pins.get(n, ()):
            if p in v.at:
                points[v.at[p]].add(n)
    wires = list(v.power_wires)
    # Use explicit connections, never a junction at an X crossing.
    parent = {}

    def root(p):
        parent.setdefault(p, p)
        while p != parent[p]:
            parent[p] = parent[parent[p]]
            p = parent[p]
        return p

    for a, b in wires:
        parent[root(a)] = root(b)
    for x, y in list(parent.keys() | points.keys()):
        for (u, h), (w, k) in wires:
            if (y == h == k and min(u, w) < x < max(u, w)) or (
                x == u == w and min(h, k) < y < max(h, k)
            ):
                parent[root((x, y))] = root((u, h))
    groups = defaultdict(list)
    terms = defaultdict(list)
    tracks = defaultdict(list)
    for p, names in points.items():
        for n in names:
            groups[root(p)].append(n)
            terms[root(p)].append(p)
    for a, b in wires:
        if a[1] == b[1] and a[0] != b[0]:
            tracks[root(a)].append((a, b))
    rails = defaultdict(list)
    for k, edges in tracks.items():
        if len(set(groups[k])) != 1 or len(set(terms[k])) < 2:
            continue
        side = signs.get(groups[k][0])
        if side is None:
            continue
        for _, y, lo, hi in runs(edges):
            if hi - lo >= H and len({x for x, _ in terms[k] if lo <= x <= hi}) >= 2:
                rails[side].append(y)
    result = {}
    for side, choose in (("top", min), ("bottom", max)):
        if rails[side] or landmarks[side]:
            result[side] = dict(
                y=choose(rails[side] or landmarks[side]), origin="rail" if rails[side] else "symbol"
            )
    if len(result) == 2 and result["top"]["y"] >= result["bottom"]["y"] - EPS:
        return {}
    return result


def supply_overrun(v):
    if v.proof.get("unresolved") or v.proof.get("diagonal"):
        return None
    bounds = boundaries(v)
    if not bounds:
        return None
    wires = {}
    for net, edges in sorted(v.wires.items()):
        if net in v.circuit.rails:
            continue
        pins = [v.at[p] for p in v.circuit.pins.get(net, ()) if p in v.at]
        pins.extend(v.proof.get("ports", {}).get(net, ()))
        if len(pins) < 2:
            continue
        try:
            spans = list(runs(edges))
        except ValueError:
            return None
        length = fsum(hi - lo for _, _, lo, hi in spans)
        if length < EPS:
            continue
        amounts = {}
        raw = peak = 0.0
        for side, sign in (("top", -1), ("bottom", 1)):
            if side not in bounds:
                continue
            wall = sign * bounds[side]["y"]
            # A terminal already beyond the wall must be reached. Disclose the
            # raw figure as well as the length beyond that necessary envelope.
            limit = max(wall, max(sign * p[1] for p in pins))

            def cut(value, sign=sign, spans=spans):
                return fsum(
                    (hi - lo if sign * at > value + EPS else 0)
                    if horizontal
                    else max(0, min(hi - lo, max(sign * hi, sign * lo) - value))
                    for horizontal, at, lo, hi in spans
                )

            raw += cut(wall)
            amounts[side] = cut(limit)
            peak = max(
                peak,
                max(
                    sign * at if horizontal else max(sign * hi, sign * lo)
                    for horizontal, at, lo, hi in spans
                )
                - limit,
            )
        wires[net] = dict(length=length, raw=raw, extra=fsum(amounts.values()), peak=peak, **amounts)
    if not wires:
        return None
    length = fsum(d["length"] for d in wires.values())
    extra = fsum(d["extra"] for d in wires.values())
    peak = max(d["peak"] for d in wires.values())
    affected = sum(d["extra"] > EPS for d in wires.values())
    return dict(
        bounds=bounds,
        length=length,
        extra=extra,
        ratio=extra / length,
        raw=fsum(d["raw"] for d in wires.values()),
        peak_h=peak / H,
        affected=affected,
        nets=len(wires),
        affected_nets={n: x for n, x in wires.items() if x["raw"] > EPS},
    )


def _entry(c, p):
    """A private control terminal driven externally, possibly through a passive path."""
    seen = {p[0]}
    outer = p
    while True:
        n = c.net[outer]
        if n in c.rails:
            return
        group = c.pins[n]
        if n in c.external and len(group) == 1:
            return outer
        if len(group) != 2:
            return
        other = next((q for q in group if q != outer), None)
        if not other or other[0] in seen:
            return
        d = other[0]
        seen.add(d)
        if len(c.ports[d]) != 2:
            return
        outer = next(s for s in c.ports[d] if s != other)
        if c.types[d] == "voltage-source" and c.net[outer] in c.rails:
            return other
        if c.types[d] not in PASSIVE:
            return


def endpoints(c):
    """No positions, electrical net spellings or ordering decisions in this function."""
    external = c.external - c.rails
    amps = [d for d, k in c.types.items() if k.startswith("opamp")]
    if amps:
        if len(amps) != 1:
            return
        ports = c.ports[amps[0]]
        targets = [p for p in ports if p[1] in {"OUT", "OUT+", "OUT-"} and c.net[p] not in c.rails]
        if not targets:
            return
        outputs = {c.net[p] for p in targets}
        # Do not confuse a feedback summing junction with the input port.
        # Follow unbranched passive paths at the entrance and skip return paths.
        if not outputs <= external:
            return
        src = set()
        for p in ports:
            if p[1] not in {"IN+", "IN-"} or c.net[p] in c.rails | outputs:
                continue
            if c.net[p] in external:
                src.add(p)
                continue
            for q in c.pins[c.net[p]]:
                d = q[0]
                if c.types[d] not in PASSIVE or len(c.ports[d]) != 2:
                    continue
                far = next(s for s in c.ports[d] if s != q)
                entry = _entry(c, far)
                if entry and c.net[entry] not in c.rails | outputs:
                    src.add(entry)
        # Clocks and control ports of a switching cell are not op-amp inputs.
        if src and len(src) <= 2 and {c.net[q] for q in src} | outputs == external:
            return "amplifier", sorted(src), targets
        return
    drains = {c.terminals(d)[0] for d in c.active}
    gates = {c.terminals(d)[1] for d in c.active}
    inputs = {p: q for p in gates if (q := _entry(c, p)) is not None}
    if not inputs:
        return
    outputs = {}
    for n in external:
        ps = c.pins.get(n, ())
        sinks = drains.intersection(ps)
        if sinks and not gates.intersection(ps):
            outputs[n] = sorted(sinks)
    if not 1 <= len(outputs) <= 2:
        return
    forks = []
    for row, kind in pairs(c).items():
        if kind != "fork":
            continue
        controls = {c.terminals(d)[1] for d in row}
        if len(controls & inputs.keys()) != 2:
            continue
        nodes = {c.net[c.terminals(d)[0]] for d in row}
        if len(outputs) == 2 and nodes != outputs.keys():
            continue
        if {c.net[p] for p in controls} & nodes:
            continue
        forks.append([inputs[p] for p in sorted(controls)])
    if len(forks) == 1:
        family = "pair_two" if len(outputs) == 2 else "pair_one"
        source = forks[0]
    elif not forks and len(outputs) == 1 and len(inputs) == 1:
        p, q = next(iter(inputs.items()))
        source = [q]
        family = "input_chain" if p != q else "single"
        if external - set(outputs) - {c.net[q]}:
            return
    else:
        return
    if set(outputs) & {c.net[p] for p in source}:
        return
    # Require a path from control to output through conduction/drain nodes.
    # Supply-only coincidence, disconnected bias blocks and clocks do not qualify.
    reachable = {c.net[p] for p in source}
    graph = defaultdict(set)
    for d, k in c.types.items():
        if d in c.active:
            dr, g, s = (c.net[p] for p in c.terminals(d))
            graph[g].update((dr, s))
            graph[dr].add(s)
            graph[s].add(dr)
        elif k in PASSIVE and len(c.ports[d]) == 2:
            a, b = (c.net[p] for p in c.ports[d])
            graph[a].add(b)
            graph[b].add(a)
    queue = list(reachable)
    while queue:
        for q in graph[queue.pop()] - c.rails - reachable:
            reachable.add(q)
            queue.append(q)
    if set(outputs) <= reachable:
        return family, source, sorted(p for ps in outputs.values() for p in ps)


def direction(v):
    result = endpoints(v.circuit)
    if not result:
        return None
    kind, ins, outs = result

    def anchors(pins):
        by_net = defaultdict(list)
        for p in pins:
            by_net[v.circuit.net[p]].append(v.at[p][0])
        return {k: mean(sorted(values)) for k, values in sorted(by_net.items())}

    left = anchors(ins)
    right = anchors(outs)
    # Same ruler for native and generated drawings. External pin labels have
    # different visibility; both use physical contact coordinates.
    dx = (mean(sorted(right.values())) - mean(sorted(left.values()))) / H
    return dict(kind=kind, inputs=left, outputs=right, dx_h=dx)


def facts(v):
    return dict(schema=SCHEMA, supply=supply_overrun(v), direction=direction(v))
