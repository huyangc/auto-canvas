"""Build two regional bands when a one-row stack cover would be wide.

Columns within a section share a potential order. A new section may
restart from a local positive rail. The algorithm never changes a rail
name, combines distinct terminals, or introduces a signal label.
"""

from collections import defaultdict
from time import perf_counter as tick

from .corridors import chains
from .deck_order import channels, coordinated, cuts, lineup
from .ribbons import pose
from .tiers import tiers
from .towers import build


def broad(m, blocks):
    columns = sum(2 if p.second else 1 for p in blocks)
    return len(blocks) >= 5 and columns >= max(8, 2 * m.height)


def frames(m, pieces, keep):
    """Keep two interleaved, independently-fed double columns in the same band."""
    block = {i: k for k, p in enumerate(pieces) for i in p.devices()}
    flank = {
        k: i for p in pieces if p.second for i, ks in enumerate((p.first, p.second)) for k in ks
    }
    pairs = defaultdict(set)
    for h in keep:
        if len(h) != 2:
            continue
        i, j = h
        if i not in flank or j not in flank or block[i] == block[j]:
            continue
        if block[i] > block[j]:
            i, j = j, i
        pairs[block[i], block[j]].add((flank[i], flank[j]))
    occupied = set()
    for (a, b), edges in sorted(pairs.items()):
        if a in occupied or b in occupied:
            continue
        if len(edges) != 2 or any(len(set(c)) != 2 for c in zip(*edges)):
            continue
        if pieces[a].feed and pieces[b].feed:
            continue
        if not pieces[a].feed and pieces[b].feed:
            a, b = b, a
        s = 1 if (0, 0) in edges else -1
        panel = pieces[a]
        outer = pieces[b]
        inner = {
            **dict.fromkeys(panel.first, -0.5),
            **dict.fromkeys(panel.second, 0.5),
            **dict.fromkeys(panel.feed, 0),
        }
        inner.update(dict.fromkeys(outer.first, -s * 1.5))
        inner.update(dict.fromkeys(outer.second, s * 1.5))
        inner.update(dict.fromkeys(outer.feed, 0))
        yield inner
        occupied.update((a, b))
    for k, p in enumerate(pieces):
        if k not in occupied:
            yield {
                **dict.fromkeys(p.first, -0.5 if p.second else 0),
                **dict.fromkeys(p.second, 0.5),
                **dict.fromkeys(p.feed, 0),
            }


def decks(par, m, g, deadline):
    if any(i not in m.vertical for i in m.gates):
        return
    blocks = build(m, g)
    if not broad(m, blocks):
        return
    keep, row = coordinated(m, g)
    blocks = list(frames(m, blocks, keep))
    owner = {i: k for k, b in enumerate(blocks) for i in b}
    if set(owner) != set(m.vertical) or sum(map(len, blocks)) != len(owner):
        return
    width = [int(2 * max(p.values()) + 1) for p in blocks]
    runs = list(channels(m, owner)) + [(h, 17) for h in keep]
    bridge = chains(m)
    if not row:
        row = next(iter(tiers(m, g)), None)
    if not row or set(row) != set(owner):
        return
    for bands in cuts(m, blocks, width, owner, runs, deadline, keep):
        orders = lineup(m, blocks, width, owner, runs, bands, deadline, keep, row)
        for pitch, rise, mode in [(124, 108, False), (114, 104, False), (140, 114, True)]:
            for xx in orders[:2]:
                if tick() > deadline:
                    return
                high = max(row[i] for i in owner if not bands[owner[i]])
                low = min(row[i] for i in owner if bands[owner[i]])
                y = {i: v + (high - low + 2) * bands[owner[i]] for i, v in row.items()}
                for z in alternatives(m, xx, y, keep):
                    pl = pose(par, m, g, xx, z, pitch, rise, mode, bridge)
                    if pl:
                        yield pl
                    if bridge:
                        rev = pose(
                            par, m, g, {k: -u for k, u in xx.items()}, z, pitch, rise, mode, bridge
                        )
                        if rev:
                            yield rev


def alternatives(m, xx, row, keep):
    """The common feed should not sit inside a separate mirror pair."""
    yy = row.copy()
    high = sorted(keep, key=lambda p: -abs(xx[p[0]] - xx[p[-1]]))
    for ids in high:
        if len(ids) != 2:
            continue
        i, j = ids
        if yy[i] != yy[j]:
            continue
        left, right = sorted((xx[i], xx[j]))
        between = [k for k in m.gates if left < xx[k] < right and yy[k] == yy[i]]
        if not between:
            continue
        # Try an adjacent tier for the feed or the outer pair, preserving all through arcs.
        resolved = False
        for movable in (between, ids):
            for delta in (1, -1, 2, -2):
                trial = {**yy, **{k: yy[k] + delta for k in movable}}
                if any(
                    trial[a] >= trial[b] for a, (u, v) in m.vertical.items() for b in m.below[v]
                ):
                    continue
                if len({(xx[k], trial[k]) for k in xx}) < len(xx):
                    continue
                if any(len({trial[k] for k in h}) > 1 for h in keep if len(set(h) & set(movable))):
                    continue
                if any(
                    k not in ids and left < xx[k] < right and trial[k] == trial[i] for k in m.gates
                ):
                    continue
                yy = trial
                resolved = True
                break
            if resolved:
                break
    yield yy
    if row != yy:
        yield row
