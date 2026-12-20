"""Plan free signal tracks with room for the actual power cap artwork.

Power routes already protect their own centre lines. A marker's viewBox
includes blank space and is deliberately *not* a wire obstacle. Extract
opaque rectangular caps and axial stems from the same symbols as the SVG.
Ground has a separate adaptive renderer. VSS can also be presented as
a negative cap at the same contact on the editor canvas.
"""
from bisect import bisect_left, bisect_right

from netlist2schematic.common.sa_geometry import geometry_symbol


def _recessed_contacts(symbol):
    """Side contacts that must continue outward before turning to a rail.

    Match the editor's visibleSymbolInkBounds in symbol coordinates. An
    unbounded stroke path uses the view box, even if its last point is a
    few units inside. For ordinary lines the unused padding stays free.
    The set of strictly interior contacts is invariant under every allowed
    rotation and reflection. Ignore pointer padding in both cases.
    """
    pins = symbol['pins']
    points = [(p['at']['x'], p['at']['y']) for p in pins]
    for item in symbol['primitives']:
        kind = item['kind']
        if kind == 'line':
            points.extend((p['x'], p['y']) for p in (item['from'], item['to']))
        elif kind in ('polyline', 'polygon'):
            points.extend((p['x'], p['y']) for p in item['points'])
        elif kind == 'circle':
            x, y = item['center']['x'], item['center']['y']
            r = item['radius']
            points.extend(((x-r, y-r), (x+r, y+r)))
        elif kind == 'path':
            b = item.get('bounds')
            if b is None:
                if item.get('fillableBody'):
                    # No certified curve bounds. Do not infer a recessed
                    # contact from blank view-box space.
                    continue
                b = symbol['viewBox']
                points = [(b['x'], b['y']), (b['x']+b['width'], b['y']+b['height'])]
                break
            points.extend(((b['x'], b['y']), (b['x']+b['width'], b['y']+b['height'])))
    if not points:
        return frozenset()
    xs, ys = zip(*points)
    left, right, top, bottom = min(xs), max(xs), min(ys), max(ys)
    return frozenset(p['name'] for p in pins
                     if left + .001 < p['at']['x'] < right - .001
                     and top + .001 < p['at']['y'] < bottom - .001)


def needs_outward_run(par, component, pin, cache):
    """Keep geometry specific to this scene, including per-instance variants."""
    key = geometry_symbol(component)
    if key not in cache:
        cache[key] = _recessed_contacts(par.effective_symbol(par.load_def(key)))
    return pin in cache[key]


def _rectangles(symbol):
    for part in symbol['primitives']:
        if part['kind'] == 'line':
            a, b = part['from'], part['to']
            x1, x2 = sorted((a['x'], b['x']))
            y1, y2 = sorted((a['y'], b['y']))
            style = part.get('style', {})
            stroke = style.get('strokeWidth', part.get('strokeWidth', 2)) / 2
            pad = 0 if style.get('lineCap') == 'butt' else stroke
            if x1 == x2:
                yield x1 - stroke, y1 - pad, x2 + stroke, y2 + pad
            elif y1 == y2:
                yield x1 - pad, y1 - stroke, x2 + pad, y2 + stroke
        elif part['kind'] == 'polygon' and part.get('fill') == 'foreground':
            points = [(p['x'], p['y']) for p in part['points']]
            xs, ys = {x for x, _ in points}, {y for _, y in points}
            if (len(xs) == len(ys) == 2 and len(set(points)) == 4
                    and all(x == u or y == v
                            for (x, y), (u, v) in zip(points, points[1:] + points[:1]))):
                yield min(xs), min(ys), max(xs), max(ys)


def _compact_cap(par, boxes, pad):
    """Smallest admissible downward VSS mark, relative to a ground origin.

    The native editor's fitSupplyInk places this bar four units below
    the contact, at 60% span, with six units to nearby wire centres.
    Keep its clearance open at equality. The existing fixed supply
    lead protects the short stem. The large nominal cap is *not* fixed.
    """
    contact = par.GEO_DOC['ground']['orientations'][0]['pins'][0]['at']
    half_span = round(.6 * max((r - l) / 2 for l, _, r, _ in boxes))
    reach = max(6., pad + 1.6) - 1e-6
    x, y = contact['x'], contact['y'] + 4
    return x - half_span - reach, y - reach, x + half_span + reach, y + reach


def barriers(par, markers, wire_width):
    """Expand rectangles from each real symbol origin by a signal's radius."""
    pad = wire_width / 2
    shapes = {}
    compact = None
    for net, symbol, (x, y) in markers:
        downward = symbol == 'ground' and net.casefold().rstrip('!') == 'vss'
        shape = 'vdd-port' if downward else symbol
        if shape not in ('vdd-port', 'vee-port'):
            continue
        # Resolve once per scene. Resource files may change between runs
        # even when the editor reuses the same interpreter and project.
        if shape not in shapes:
            shapes[shape] = tuple(_rectangles(par.effective_symbol(par.load_def(shape))))
        if downward:
            if compact is None:
                compact = _compact_cap(par, shapes[shape], pad)
            left, top, right, bottom = compact
            yield net, (x + left, y + top, x + right, y + bottom)
            continue
        for left, top, right, bottom in shapes[shape]:
            yield net, (x + left - pad, y + top - pad, x + right + pad, y + bottom + pad)


def mark_gaps(xs, ys, barriers):
    """Return grid edges that pass through ink without landing on it."""
    blocked = set()
    width = len(xs)
    for _, (left, top, right, bottom) in barriers:
        x0, x1 = bisect_left(xs, left), bisect_right(xs, right)
        y0, y1 = bisect_left(ys, top), bisect_right(ys, bottom)
        if 0 < x0 == x1 < width:
            for j in range(y0, y1):
                i = j * width + x0
                blocked.update(((i - 1, i), (i, i - 1)))
        if 0 < y0 == y1 < len(ys):
            for j in range(x0, x1):
                i = y0 * width + j
                blocked.update(((i - width, i), (i, i - width)))
    return blocked
