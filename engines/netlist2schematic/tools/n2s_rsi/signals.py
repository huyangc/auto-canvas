"""Anonymous evidence available to an experimental judge, never a layout instruction."""

from __future__ import annotations

from collections import defaultdict
import math

from n2s_judge.composition import PASSIVE, pairs, tail_terminal
from n2s_judge.evidence import check
from n2s_judge.measure import HEIGHT as H
from n2s_judge.norms import mix

VOCABULARY = "drawing-measurements-1"
NAMES = {
    "layout": frozenset((
        "block", "alignment", "order", "attachment", "organization", "flow", "dx_h",
        "core", "peer", "tail", "columns", "rows", "taps", "bank", "bilateral", "load_pair",
        "passive_tail", "orbit", "elbow", "level", "lead", "separation", "trunk",
        "uphill", "axis_error", "intrusion", "paired_offset", "reverse", "wrong_side",
        "gate_in", "coupled_out", "contacts", "contact_block", "lateral", "reach", "unrelated",
        "hub_offset", "tier_inversion", "through_offset", "spread", "island",
    )),
    "routing": frozenset((
        "trace", "trace_base", "excursion", "excess_h", "outside_fraction", "outside_peak", "affected_fraction",
        "load", "turns", "length", "crossings", "crowded", "parallel", "backtrack", "detour", "peak", "corridor",
    )),
    "presentation": frozenset((
        "label", "label_offset", "occlusion", "name_rows", "gap", "row_gap", "column_gap",
        "label_error", "balance", "frame", "space", "whitespace",
    )),
}


def _summary(values):
    if not values:
        return None
    return [len(values), math.fsum(values), max(values)]


def _hubs(v):
    """Two matched branches and ONE rail-fed current source at their common node.

    Include the meeting of two matched, unbranched loads. Do not recenter two
    separate side sources, a bus, or a node shared by unrelated branches.
    """
    c = v.circuit
    candidates = defaultdict(set)
    for left, right in pairs(c):
        feed = tail_terminal(c, (left, right))
        if feed and c.types[feed[0]] == "current-source":
            contact = (c.terminals(left)[2], c.terminals(right)[2])
            if set(c.pins[c.net[feed]]) == {feed, *contact}:
                candidates[feed].add(contact)
        # Each drain must have only a single passive continuation. Connecting
        # two arbitrary branches to one bias source is insufficient.
        ends = []
        for d in (left, right):
            drain = c.terminals(d)[0]
            on = c.net[drain]
            if on in c.rails or len(c.pins[on]) != 2:
                break
            pin = next(p for p in c.pins[on] if p != drain)
            part = pin[0]
            if c.types[part] not in PASSIVE or len(c.ports[part]) != 2:
                break
            ends.append(next(p for p in c.ports[part] if p != pin))
        if len(ends) != 2:
            continue
        a, b = ends
        node = c.net[a]
        if a[0] == b[0] or c.types[a[0]] != c.types[b[0]] or node in c.rails or c.net[b] != node:
            continue
        rest = [p for p in c.pins[node] if p not in ends and p not in
                (c.terminals(left)[1], c.terminals(right)[1])]
        if len(rest) != 1:
            continue
        feed = rest[0]
        if c.types[feed[0]] == "current-source" and any(c.net[p] in c.rails for p in c.ports[feed[0]]):
            candidates[feed].add((a, b))
    for pin, attachments in candidates.items():
        if len(attachments) == 1:
            a, b = next(iter(attachments))
            yield abs(v.at[pin][0] - (v.at[a][0] + v.at[b][0]) / 2) / H


def geometry(v):
    """Only topology, visible terminals and component extents. No engine role hints."""
    c = v.circuit
    through, misplaced = [], []
    # Traverse only degree-two unambiguous links. A folded branch, a shared
    # gate or an arbitrary same-rail arm must not acquire a vertical constraint.
    entries = {p[0]: p for p in c.flow.values()}
    exits = {p[1]: p for p in c.flow.values()}
    # A directed cycle gives no unambiguous top and bottom. Do not propagate
    # through rails, which terminate a path regardless of their fanout.
    next_nodes = defaultdict(set)
    for source, sink in c.flow.values():
        if c.net[source] not in c.rails and c.net[sink] not in c.rails:
            next_nodes[c.net[source]].add(c.net[sink])

    def cyclic(start):
        seen, pending = set(), list(next_nodes.get(start, ()))
        while pending:
            node = pending.pop()
            if node == start:
                return True
            if node not in seen:
                seen.add(node)
                pending.extend(next_nodes.get(node, ()))
        return False

    for net, pins in c.pins.items():
        if net in c.rails or len(pins) != 2:
            continue
        incoming = [p for p in pins if p in entries]
        outgoing = [p for p in pins if p in exits]
        if (len(incoming) != 1 or len(outgoing) != 1
                or incoming[0][0] == outgoing[0][0] or cyclic(net)):
            continue
        top, bottom = v.at[outgoing[0]], v.at[incoming[0]]
        through.append(abs(bottom[0] - top[0]) / H)
        misplaced.append(float(bottom[1] < top[1]))
    xs, ys = zip(*v.xy.values(), strict=True)
    gaps = []
    if len(xs) >= 4:
        for coords in (xs, ys):
            z = sorted(coords)
            gaps.append(max(b-a for a, b in zip(z, z[1:])) / H)
    # Inner void only. Margins and SVG page dimensions never enter the score.
    balance = None
    if len(xs) >= 4 and max(xs) != min(xs):
        center = (max(xs) + min(xs)) / 2
        balance = abs(math.fsum(x - center for x in xs)) * 2 / len(xs) / (max(xs) - min(xs))
    return dict(hub_offset=_summary(list(_hubs(v))), tier_inversion=_summary(misplaced),
                through_offset=_summary(through), balance=balance,
                column_gap=gaps[0] if gaps else None, row_gap=gaps[1] if gaps else None)


def measure(o, parent, reference):
    """Project observations to scalar evidence with an opportunity count for each."""
    values, domains = {}, {}
    def put(key, value, domain=1):
        if value is None:
            return
        check(type(value) in (int, float) and math.isfinite(value) and abs(value) <= 1e9,
              "invalid numeric observation")
        domains[key] = domain
        values[key] = float(value)

    def summaries(group, fields):
        for name, origin in fields.items():
            term = (o.get(group) or {}).get(origin)
            if term:
                put(name, mix(term), term[0])

    old = parent["axes"]
    for name, axis in (("block", "block"), ("alignment", "axis"), ("order", "order"),
                       ("attachment", "access"), ("organization", "organization"),
                       ("trace", "trace"), ("label", "label")):
        put(name, old[axis])
    summaries("composition", dict(core="core", peer="peer", tail="tail", columns="columns",
                                 rows="row", taps="taps", bank="bank", name_rows="name_rows"))
    summaries("page", dict(level="level", lead="lead", bilateral="bilateral", orbit="orbit",
                           load_pair="mirrored_loads", passive_tail="passive_tail",
                           corridor="corridor", elbow="elbow", island="island"))
    summaries("facts", dict(uphill="column.private_uphill", axis_error="column.private_axis",
                            paired_offset="paired.residual", gate_in="input.inward",
                            coupled_out="coupled.outward", intrusion="reliable_split",
                            reverse="series.reverse", wrong_side="tail.wrong_side",
                            detour="wire.extra", backtrack="wire.return", crowded="wire.crowded",
                            parallel="route.parallel", peak="route.peak", contacts="module.contact",
                            contact_block="module.obstruction", frame="frame", occlusion="text.occluded",
                            label_error="label.misdirected", label_offset="label.distance"))
    summaries("neighborhood", dict(gap="gap", reach="reach", unrelated="neighbors", lateral="lateral"))
    summaries("spatial", dict(hub_offset="hub_offset", tier_inversion="tier_inversion",
                              through_offset="through_offset"))
    for k in ("balance", "column_gap", "row_gap"):
        put(k, (o.get("spatial") or {}).get(k))
    for term in parent.get("local_terms", ()):
        key = dict(reach="separation", gap="whitespace", neighbors="spread", lateral="trunk").get(term["metric"])
        if key:
            put(key, 100 * (1 - term["loss"]), term["n"])
    put("space", 100 - 100 * min(1, max(0, values["gap"] - 1.5) / 3) if "gap" in values else None)
    record = o.get("conventions") or {}
    check(not record or record["schema"] == reference["schema"], "inconsistent port observations")
    support = reference["support"]
    direction = record.get("direction")
    if direction and direction["kind"] in support:
        kind, span = direction["kind"], direction["dx_h"]
        domain = (kind, len(direction["inputs"]), len(direction["outputs"]))
        put("dx_h", span, domain)
        # One symbol height is sufficient. Extra horizontal stretch earns nothing.
        put("flow", 100 - 100 * support[kind] * min(1, max(0, (1 - span) / 2)), domain)
    rail = record.get("supply")
    if rail and rail["nets"]:
        domain = (tuple(sorted(rail["bounds"])), rail["nets"])
        put("outside_fraction", rail["ratio"], domain)
        put("excess_h", rail["extra"] / (rail["nets"] * H), domain)
        put("outside_peak", rail["peak_h"], domain)
        put("affected_fraction", rail["affected"] / rail["nets"], domain)
        put("excursion", min(1.0, rail["extra"] / (2 * H)), domain)
    n = o["scope"]["connections"]
    if n:
        for name, raw in (("turns", "bends"), ("length", "length"), ("crossings", "crossings")):
            x = o["raw"].get(raw)
            if x is not None:
                put(name, x / n, n)
        put("load", parent["task_load"], n)
        put("trace_base", o["axes"]["trace"], n)
    return values, domains
