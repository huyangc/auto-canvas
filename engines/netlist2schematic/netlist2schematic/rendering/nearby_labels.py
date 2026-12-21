"""Bounded label assignment around real owners; no electrical geometry moves."""
from math import hypot
from heapq import nsmallest
from itertools import chain
from time import perf_counter

from netlist2schematic.rendering.sa_render import _overlap, _wire_in_box

VERSION='nearby-owner-labels-v1'
COMPLETION_VERSION='nearby-boundary-slots-v1'


class LabelAssignmentError(ValueError):
    """No readable combination of local name positions fits the drawing."""


def box_distance(a,b):
    return hypot(max(b[0]-a[2],a[0]-b[2],0.),max(b[1]-a[3],a[1]-b[3],0.))


def local_candidates(box,size):
    x0,y0,x1,y1=box;cx,cy=(x0+x1)/2,(y0+y1)/2
    for gap in (6.,10.,16.,24.,36.,48.):
        for slide in (0.,-8.,8.,-16.,16.,-24.,24.,-32.,32.,-40.,40.):
            yield cx+slide,y0-gap-8.5,'middle'
            yield cx+slide,y1+gap+size*1.12,'middle'
            yield x0-gap-3,cy+3+slide,'end'
            yield x1+gap+2,cy+3+slide,'start'
        # Small caps and short passive symbols can be boxed in along all four
        # axes by their leads. Use the adjacent diagonal pockets as well.
        yield x0-gap-3,y0-gap-8.5,'end'
        yield x1+gap+2,y0-gap-8.5,'start'
        yield x0-gap-3,y1+gap+size*1.12,'end'
        yield x1+gap+2,y1+gap+size*1.12,'start'


def boundary_candidates(record, boxes, wires, bounds_of, font_size, *, deadline=None):
    """Finite near-owner slots at obstacle boundaries, without moving geometry.

    The regular templates remain the first choice. This completion is used only
    for an empty pool; the caller reapplies exactly the same ownership, distance
    and collision predicates. At most 32 coordinates per axis are combined.
    """
    def expired():
        return deadline is not None and perf_counter() >= deadline
    if expired():
        return
    own = record['owner_box']
    left, top, right, bottom = bounds_of(0, 0, record['text'], 'start', record['kind'])
    limit = (4.25 if record['kind'] in ('supply', 'shared-supply') else 2.5)*font_size
    xmin, xmax = own[0]-limit-right, own[2]+limit-left
    ymin, ymax = own[1]-limit-bottom, own[3]+limit-top
    cx, cy = (own[0]+own[2]-left-right)/2, (own[1]+own[3]-top-bottom)/2
    xs, ys = {cx, xmin, xmax}, {cy, ymin, ymax}
    # Wire contact is closed in _wire_in_box. Keep a small positive margin
    # beyond the existing two-unit guard, not a smaller guard.
    margin = 2.02
    obstacles = chain(boxes, ((min(a[0], b[0]), min(a[1], b[1]),
                               max(a[0], b[0]), max(a[1], b[1])) for a, b in wires))
    for x0, y0, x1, y1 in obstacles:
        if expired():
            return
        if x1+margin < xmin+left or x0-margin > xmax+right or \
                y1+margin < ymin+top or y0-margin > ymax+bottom:
            continue
        xs.update((x0-margin-right, x1+margin-left))
        ys.update((y0-margin-bottom, y1+margin-top))
    def admissible(values, low, high):
        for value in values:
            if expired():
                return
            if low <= value <= high:
                yield value
    xs = nsmallest(32, admissible(xs, xmin, xmax), key=lambda x: (abs(x-cx), x))
    if expired():
        return
    ys = nsmallest(32, admissible(ys, ymin, ymax), key=lambda y: (abs(y-cy), y))
    candidates = []
    for x in xs:
        for y in ys:
            if expired():
                return
            point = (x, y, 'start')
            key = (box_distance(bounds_of(x, y, record['text'], 'start', record['kind']), own),
                   abs(x-cx)+abs(y-cy), y, x)
            candidates.append((key, point))
    candidates.sort(key=lambda item: item[0])  # At most 1024 already-checked keys.
    if expired():
        return
    yield from (point for _, point in candidates)


def assign(records,component_boxes,boxes,wires,bounds_of,extended,*,font_size,
           seconds=1.,max_states=20000,slot_completion='off',checkpoint=None):
    """Joint finite assignment, prioritizing the labels with the fewest slots."""
    from netlist2schematic.common.retained_strategies import strategy_mode
    indexed = strategy_mode('NETLIST2SCHEMATIC_RSI_LABEL_INDEX') == 'local'
    started=perf_counter();deadline=started+seconds
    pools=[];completed=[];completion_attempts=0
    # A wire may be the only obstacle to an otherwise valid local name.
    # Retain a bounded sample for empty pools only, never a relaxed slot.
    blocked = {}
    allow_pair = (slot_completion == 'joint-boundary' or
                  (slot_completion == 'boundary' and
                   strategy_mode('NETLIST2SCHEMATIC_RSI_LABEL_PAIR') == 'boundary'))

    # Optional route trials have a shared, absolute cutoff. Pool building can
    # cost more than the solver itself. Keep normal exports on the original
    # iterables and let the caller abandon a trial without a partial result.
    def checked(items):
        for i, item in enumerate(items):
            if i % 64 == 0:
                checkpoint()
            yield item

    def scan(items):
        return checked(items) if checkpoint is not None else items

    def build_pool(index, *, supplement=False):
        nonlocal completion_attempts
        if checkpoint is not None:
            checkpoint()
        record = records[index]
        own=record.get('owner_box')
        component=record.get('component') if record['kind']=='component' else None
        candidates=list(record['candidates'])
        if own is not None:
            candidates=list(local_candidates(own,font_size))+candidates
        # Ordinary port slots are supplemented only when needed, preserving
        # actual pin anchors. Component names never move to a global ring.
        elif record['kind']=='port':
            candidates+=list(extended(record['anchor']))
        limit=(4.25 if record['kind'] in ('supply','shared-supply') else 2.5)*font_size
        # Use only obstacles meeting a padded owner neighborhood when the
        # complete text box (including the ownership radius) fits inside.
        # Long names and ports outside that neighborhood still use all items.
        near = None
        if indexed and own is not None:
            pad = 2*limit+4*font_size+3
            near = own[0]-pad, own[1]-pad, own[2]+pad, own[3]+pad
            local_components = {k:b for k,b in scan(component_boxes.items()) if _overlap(near,b,1)}
            local_boxes = [b for b in scan(boxes) if _overlap(near,b,1)]
            local_wires = [(a,b) for a,b in scan(wires) if _wire_in_box(a,b,near,margin=1)]
        seen=set();pool=[];wire_only=[]
        def add_candidate(order, x, y, align):
            key=(x,y,align)
            if key in seen:return
            seen.add(key)
            bounds=bounds_of(x,y,record['text'],align,record['kind'])
            gap=box_distance(bounds,own) if own is not None else hypot(x-record['anchor'][0],y-record['anchor'][1])
            if own is not None and gap>limit:return
            owners, obstacles, leads = component_boxes, boxes, wires
            if near:
                radius = max(gap, 2.)
                if (near[0] <= bounds[0]-radius and near[1] <= bounds[1]-radius
                        and near[2] >= bounds[2]+radius and near[3] >= bounds[3]+radius):
                    owners, obstacles, leads = local_components, local_boxes, local_wires
            if component is not None and any(box_distance(bounds,b)<gap-1e-8
                    for name,b in scan(owners.items()) if name!=component):return
            if any(_overlap(bounds,b,2) for b in scan(obstacles)):return
            if any(_wire_in_box(a,b,bounds,margin=2) for a,b in scan(leads)):
                if component and not pool and len(wire_only) < 96:
                    wire_only.append(bounds)
                return
            pool.append(((0,0,gap,order),x,y,align,bounds,0,0,0))
        for order,(x,y,align) in enumerate(scan(candidates)):
            add_candidate(order,x,y,align)
        if ((not pool or supplement) and own is not None
                and slot_completion in ('boundary', 'joint-boundary') and perf_counter()<deadline):
            before = len(pool)
            for order,(x,y,align) in enumerate(boundary_candidates(
                    record,boxes,wires,bounds_of,font_size,deadline=deadline),len(candidates)):
                if perf_counter()>=deadline:break
                completion_attempts+=1
                # The SVG writes group-local text coordinates to two decimal
                # places. Validate those actual coordinates before accepting.
                ox,oy=record.get('origin',(0.,0.))
                x,y=round(x-ox,2)+ox,round(y-oy,2)+oy
                add_candidate(order,x,y,align)
            if len(pool)>before:completed.append(index)
        if not pool and wire_only:
            blocked[component] = tuple(wire_only)
        pool.sort(key=lambda item:item[0])
        # Keep several directions available instead of letting one row of
        # almost identical nearby slots consume all options.
        return pool[:64]
    pools = [build_pool(i) for i in range(len(records))]
    if checkpoint is not None:
        checkpoint()
    missing=[dict(kind=r['kind'],text=r['text'],component=r.get('component'))
             for r,p in zip(records,pools) if not p]
    if missing:
        error = LabelAssignmentError('No nearby readable label position: '+repr(missing))
        if all(m['component'] in blocked for m in missing):
            error.wire_slots = blocked
        raise error
    selected={};states=0

    def solve(pending, previous=None, latest=None):
        nonlocal states
        if not pending:return True
        if states>=max_states or perf_counter()>=deadline:return False
        options=[]
        occupied=[item[4] for item in selected.values()] if not indexed else []
        filtered = {}
        for i in pending:
            if checkpoint is not None:
                checkpoint()
            if indexed:
                # The parent's pool already excludes every earlier label.
                # Filtering only the new choice preserves order and backtracks
                # without carrying any rejected descendant's exclusions.
                available = pools[i] if previous is None else [
                    item for item in previous[i] if not _overlap(item[4],latest,2)]
                filtered[i] = available
            else:
                available=[item for item in pools[i] if not any(_overlap(item[4],b,2) for b in scan(occupied))]
            if not available:return False
            options.append((len(available),records[i]['anchor'][1],records[i]['anchor'][0],i,available))
        _,_,_,i,available=min(options,key=lambda item:item[:4])
        remaining=[j for j in pending if j!=i]
        for item in available:
            states+=1;selected[i]=item
            if solve(remaining,filtered,item[4]):return True
            del selected[i]
            if states>=max_states or perf_counter()>=deadline:break
        return False

    solved = solve(list(range(len(records))))
    pairs = []
    if not solved and allow_pair and states < max_states and perf_counter() < deadline:
        # Individually nonempty slots can all cover the same pocket. Supplement
        # only proven incompatible pairs, once per owner, on the original clock.
        for i, pool in enumerate(pools):
            if perf_counter() >= deadline:
                break
            for j in range(i):
                if checkpoint is not None:
                    checkpoint()
                if all(_overlap(a[4],b[4],2) for a in pool for b in pools[j]):
                    pairs.append((j,i))
        for i in sorted({i for pair in pairs for i in pair} - set(completed)):
            if perf_counter() >= deadline:
                break
            pools[i] = build_pool(i,supplement=True)
        if pairs and perf_counter() < deadline:
            solved = solve(list(range(len(records))))
    if not solved:
        raise LabelAssignmentError('Nearby label assignment exhausted its finite search; labels were not detached from owners')
    report=dict(version=VERSION,
        states=states,max_component_gap=2.5*font_size,max_supply_gap=4.25*font_size,
        ownership_violations=0,component_names_global_search=False)
    if completed:
        report['slot_completion']=dict(version=COMPLETION_VERSION,
            record_indices=completed,attempts=completion_attempts,
            maximum_per_record=1024,policy_unchanged=True)
        if pairs:
            report['slot_completion']['conflicting_pairs'] = [list(pair) for pair in pairs]
    return [selected[i] for i in range(len(records))],report
