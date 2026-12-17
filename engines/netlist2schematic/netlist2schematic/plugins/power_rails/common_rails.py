"""Bounded search for shared top and bottom supply rails on a frozen drawing.

A lane is a single horizontal track. Only pins that can reach that track by
a clear outward vertical segment participate. An obstruction splits a track
into independent runs. No empty lane is reserved in the signal graph.
"""
from __future__ import annotations

from collections import Counter, defaultdict
from itertools import chain
from math import ceil, floor, isfinite
from time import perf_counter

from netlist2schematic.rendering.sa_render import _overlap, _text_box
from netlist2schematic.routing.routing_rules import (
    EPS, _inflate, check_deadline, merge_runs, segment_hits_rect,
)
from .rail_core import (
    COMMON_VERSION, MAX_TRIALS, _group_geometry, hints_for, supply_side, tap_gap_limit, validate_view,
)


def _key(port):
    return port['component_id'], port['pin']


def _pins_in_order(ports):
    return sorted(ports, key=lambda p: (p['point'][0], p['point'][1]))


def _tracks(ports, sign, options):
    step = options.grid_step
    # Work in an outward-increasing coordinate system on both sides.
    levels = sorted({ceil(sign*p['escape'][1]/step) for p in ports}, reverse=True)
    seen = set()
    for lift in (0, 1, 2, 4):
        for level in levels:
            y = sign*(level+2+ceil(lift*options.center_spacing/step))*step
            if y not in seen:
                yield y
                seen.add(y)
                if len(seen) >= 24:
                    return


def _timed(items, deadline):
    """Keep a single high fan-out track from consuming the export reserve."""
    for i, item in enumerate(items):
        if i % 64 == 0:
            check_deadline(deadline, 'shared_tracks')
        yield item


def _blocked(a, b, blocks, owner=None, *, deadline=None):
    return any(index != owner and segment_hits_rect(a, b, box)
               for index, box in _timed(blocks, deadline))


def _runs(ports, sign, y, blocks, scale, options, gap, deadline=None):
    """Split at obstacles. Never force an interior tap through another row."""
    lane = []
    for p in _timed(ports, deadline):
        x = p['point'][0]
        length = sign*(y-p['escape'][1])
        if not options.grid_step-EPS <= length <= 2*scale+EPS:
            continue
        if _blocked(p['point'], (x, y), blocks, p['component'], deadline=deadline):
            continue
        if lane:
            last = lane[-1]['point'][0]
            if (x-last < options.center_spacing-EPS or
                    x-last > gap+EPS or _blocked((last, y), (x, y), blocks, deadline=deadline)):
                if len(lane) > 1:
                    yield lane
                lane = []
        lane.append(p)
    if len(lane) > 1:
        yield lane


def _proposals(scene, ports, blocks, scale, deadline):
    """Prefer a complete rail, then give each supply its own first trial."""
    by_side = defaultdict(list)
    for p in _timed(ports.values(), deadline):
        side = supply_side(p)
        if side:
            by_side[p['net'], side].append(p)
    first, rest = [], []
    gap = tap_gap_limit(scene,scale)
    for (net, side), members in sorted(by_side.items()):
        if len(members) < 2:
            continue
        sign = 1 if side == 'bottom' else -1
        items = _pins_in_order(members)
        choices = []
        for y in _tracks(items, sign, scene.options):
            check_deadline(deadline, 'shared_tracks')
            for run in _runs(items, sign, y, blocks, scale, scene.options, gap, deadline):
                xs = [p['point'][0] for p in run]
                # The length includes the vertical extension of every tap.
                length = xs[-1]-xs[0]+sum(abs(y-p['point'][1]) for p in run)
                choices.append(((-len(run), length, sign*y, xs[0], net), net, side, run, y))
        if choices:
            choices.sort(key=lambda item: item[0])
            first.append(choices[0])
            rest.extend(choices[1:])
    return sorted(first, key=lambda item: item[0])+sorted(rest, key=lambda item: item[0])


def _subruns(candidates, accepted, deadline):
    """After full tracks, try contiguous ends with different cap seats.

    Never recursively enumerate subsets. All seats use the same global
    trial and audit counters and each trial restores all omitted markers.
    """
    for rank, net, side, run, y in candidates:
        check_deadline(deadline, 'shared_tracks')
        if len(run) < 3 or all(_key(p) in accepted for p in run):
            continue
        for size in dict.fromkeys((len(run)-1, (len(run)+1)//2, 2)):
            for part in (run[:size], run[-size:]):
                if all(_key(p) not in accepted for p in part):
                    yield rank, net, side, part, y


def _seats(members, options):
    step = options.grid_step
    xs = [p['point'][0] for p in members]
    center = floor((xs[0]+xs[-1])/2/step)*step
    taps = sorted(xs, key=lambda x: (abs(x-center), x))
    if abs(taps[0]-center) < 2*options.cross_clearance:
        center = taps[0]
    seats = [center, *taps[:5], xs[0], xs[-1]]
    # On an odd row all the previous seats can lie exactly above taps.
    # Try the two interior gaps nearest the middle before splitting it.
    if len(xs) >= 3:
        mids = [floor((a+b)/2/step)*step for a, b in zip(xs, xs[1:])
                if b-a >= 4*options.cross_clearance]
        seats.extend(sorted(mids, key=lambda x: (abs(x-center), x))[:2])
    return list(dict.fromkeys(seats))


def _label(group, shape, sign, boxes, lines, deadline=None):
    rect = shape['rect']
    x, y = shape['origin']
    options = [(rect[2]+4, y+8, 'start'), (rect[0]-4, y+8, 'end'),
               (x, rect[1]-4 if sign == -1 else rect[3]+19, 'middle')]
    for lx, ly, align in options:
        bounds = _text_box(lx, ly, group['net'], align)
        if any(_overlap(bounds, b, 3) for b in _timed(boxes, deadline)):
            continue
        avoid = _inflate(bounds, 3)
        if any(segment_hits_rect(a, b, avoid) for a, b in _timed(lines, deadline)):
            continue
        return dict(text=group['net'], x=lx, y=ly, anchor=align, bounds=list(bounds))
    return None


def build_common_view(scene, routed, terminals, geometry, hints, *, scale, seconds):
    from netlist2schematic.routing.orthogonal_router import RoutingFailure
    if type(seconds) not in (int, float) or not isfinite(seconds) or seconds < 0:
        raise ValueError('Shared-supply seconds must be finite and non-negative')
    started = perf_counter()
    deadline = started+seconds
    view = dict(version=COMMON_VERSION, scale=scale, groups=[])
    ports = {_key(p): p for p in terminals}
    options = scene.options
    accepted = set()
    attempted = audits = 0
    rejected = Counter()
    stop = 'candidates_exhausted'
    try:
        check_deadline(deadline, 'shared_tracks')
        signals = [s for name, lines in routed if name not in scene.power_nets
                   for s in merge_runs(lines, deadline=deadline)]
        # These boxes only reject obviously blocked lanes. The original scene
        # and full verifier are always used again for acceptance.
        blocks = list(scene.body_rects)
        blocks.extend((-1, _inflate((a[0], a[1], b[0], b[1]), options.center_spacing-2*EPS))
                      for a, b in signals)
        blocks.extend((-1, _inflate(h['bounds'], 3)) for kind in ('component_text','port_text')
                      for h in hints[kind])
        candidates = _proposals(scene, ports, blocks, scale, deadline)
        for _, net, side, run, y in chain(candidates, _subruns(candidates, accepted, deadline)):
            check_deadline(deadline, 'shared_tracks')
            if attempted >= MAX_TRIALS or audits >= 16:
                stop = 'candidate_limit'
                break
            members = [p for p in run if _key(p) not in accepted]
            if len(members) < 2:
                continue
            member_ids = [_key(p) for p in members]
            removed = accepted.union(member_ids)
            others = [p for k, p in ports.items() if k not in removed]
            retained = [p['marker_rect'] for p in others]
            existing = [s for p in others for s in p.get('segments', [p['stub']])]
            existing.extend(s for g in view['groups'] for s in g['segments'])
            sign = 1 if side == 'bottom' else -1
            step = options.grid_step
            lift = options.halo+4*step+max(0, geometry['box'][3]-geometry['pin'][1])
            group = dict(net=net, side=side, ports=[list(k) for k in member_ids], rail_y=y)
            old_text = hints_for(hints, view['groups']+[group])['text_obstacles']
            old_text.extend(g['label']['bounds'] for g in view['groups'])
            boxes = [b for _, b in scene.body_rects]+retained+old_text
            for x in _seats(members, options):
                if attempted >= MAX_TRIALS or audits >= 16:
                    break
                check_deadline(deadline, 'shared_tracks')
                attempted += 1
                group['anchor'] = [x, y+sign*lift]
                try:
                    shape = _group_geometry(group, ports, geometry, options, scale, deadline)
                except ValueError as exc:
                    rejected[str(exc)] += 1
                    continue
                rect = shape['rect']
                if (any(_overlap(rect, b, 3) for b in _timed(boxes, deadline))
                        or any(segment_hits_rect(a, b, rect) for a, b in _timed(chain(signals, existing), deadline))
                        or _blocked(*shape['connector'], blocks, deadline=deadline)):
                    rejected['occupied_cap'] += 1
                    continue
                if any(segment_hits_rect(a,b,rect) for a,b in shape['segments']
                       for rect in _timed(retained, deadline)):
                    rejected['retained_symbol'] += 1
                    continue
                label = _label(group, shape, sign, boxes+[rect],
                               signals+existing+list(shape['segments']), deadline)
                if label is None:
                    rejected['label'] += 1
                    continue
                group.update(label=label, segments=[[list(a), list(b)] for a,b in shape['segments']])
                trial = {**view, 'groups': view['groups']+[group]}
                audits += 1
                try:
                    validate_view(scene, routed, terminals, geometry, trial, hints,
                                  scale=scale, deadline=deadline)
                    check_deadline(deadline, 'shared_rail_commit')
                except RoutingFailure:
                    raise
                except ValueError as exc:
                    rejected[str(exc)] += 1
                    continue
                view = trial
                accepted.update(member_ids)
                break
    except RoutingFailure:
        stop = 'time_budget'
    view.update(status='merged' if accepted else 'unchanged', diagnostics=dict(
        attempted=attempted, audits=audits, rejected=dict(rejected), stop_reason=stop,
        elapsed_seconds=round(perf_counter()-started, 6)))
    return view
