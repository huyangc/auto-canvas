"""Pack only free space within a stage. Keep pin stubs and body sizes intact."""

from .geometry import placement


def contracts(par, m, pl):
    """Try shortening a reference at one edge of a multi-stage amplifier."""
    if not m.gates:
        return
    raw = {i: (*pl.pos_of(i), o) for i, o in enumerate(pl.orient)}
    refs = []
    for i, n in m.gates.items():
        edge = m.vertical.get(i)
        if not edge or n not in edge or n in m.rails:
            continue
        other = [k for k, p in m.taps[n] if m.types[k] == "current-source"]
        gates = [k for k, p in m.taps[n] if p in {"G", "B"}]
        if len(gates) < 2 or len(other) != 1:
            continue
        source = other[0]
        if other[0] not in m.vertical or not any(w in m.rails for w in m.vertical[source]):
            continue
        if abs(raw[source][0] - raw[i][0]) < 24 and abs(raw[source][1] - raw[i][1]) >= 162:
            refs.append((i, source))
    if not refs:
        return
    for gap in (92, 108):
        poses = raw.copy()
        for anchor, source in refs:
            x, y, o = poses[source]
            poses[source] = x, poses[anchor][1] + (gap if y > poses[anchor][1] else -gap), o
        for i, (a, b) in m.vertical.items():
            if i in m.gates or m.types[i] != "capacitor":
                continue
            n = a if b in m.rails else b if a in m.rails else None
            if n is None:
                continue
            devices = [k for k, p in m.taps[n] if k in m.gates and p in ("D", "C")]
            if len(devices) != 2:
                continue
            x1, _y1 = pl.pin_world(devices[0], "D" if "D" in m.nodes[devices[0]] else "C")
            x2, _y2 = pl.pin_world(devices[1], "D" if "D" in m.nodes[devices[1]] else "C")
            x, y, o = poses[i]
            if x1 == x2 and abs(x - x1) > 76:
                poses[i] = x1 + (74 if x > x1 else -74), y, o
        yield placement(par, m.comps, poses)
