"""Keep free signal tracks off the actual, non-resizable power cap artwork.

Power routes already protect their own centre lines. A marker's viewBox
includes blank space and is deliberately *not* a wire obstacle. Extract
opaque rectangular caps and axial stems from the same symbols as the SVG.
Ground has a separate adaptive renderer; do not reserve its nominal size.
"""
from bisect import bisect_left, bisect_right
from functools import lru_cache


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


@lru_cache(maxsize=8)
def _local_boxes(loader, effective, symbol, root):
    # Symbols are immutable over a flow. The resource root is part of the
    # key because the renderer module can be reused by different projects.
    return tuple(_rectangles(effective(loader(symbol))))


def barriers(par, markers, wire_width):
    """Expand rectangles from each real symbol origin by a signal's radius."""
    pad = wire_width / 2
    shapes = {}
    for net, symbol, (x, y) in markers:
        if symbol not in ('vdd-port', 'vee-port'):
            continue
        if symbol not in shapes:
            shapes[symbol] = _local_boxes(par.load_def, par.effective_symbol,
                                          symbol, par.resource_root())
        for left, top, right, bottom in shapes[symbol]:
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
