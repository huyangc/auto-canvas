"""Fit the three ground bars inside a crowded, already routed supply exit."""
from netlist2schematic.routing.routing_rules import segment_distance


def fit_ground(symbol, origin, signals):
    """Keep the genuine pin and shrink only ink, never a net or its path.

    A fixed lead protects its contact, not all the artwork beyond that
    contact. Legacy and alternate library symbols are left alone unless
    they have the standard vertical stem and three descending bars.
    """
    parts = symbol.get('primitives', ())
    if (len(parts) != 4 or any(p.get('kind') != 'line' for p in parts)
            or not symbol.get('pins')):
        return symbol, origin
    stem, *bars = parts
    local = symbol['pins'][0]['at']
    if (stem['from'] != local or local['x'] or stem['to']['x']
            or local['y'] >= stem['to']['y']
            or any(b['from']['y'] != b['to']['y'] for b in bars)):
        return symbol, origin
    ox, oy = origin
    touch = (ox, oy + local['y'])
    def clear(lines, gap):
        for line in lines:
            a, b = [(ox + line[k]['x'], oy + line[k]['y']) for k in ('from','to')]
            if any(segment_distance(a, b, p, q) < gap for p, q in signals):
                return False
        return True
    if clear(parts, 5):
        return symbol, origin
    for levels, scale, gap in (((4, 8, 12), 1., 5), ((1, 4, 7), .7, 3)):
        short = [dict(stem, to=dict(x=0, y=local['y'] + levels[0]))]
        for bar, offset in zip(bars, levels):
            adjusted = dict(bar, style=dict(bar.get('style', {}), strokeWidth=2*scale))
            for key in ('from','to'):
                adjusted[key] = dict(x=bar[key]['x'] * scale, y=local['y'] + offset)
            short.append(adjusted)
        if clear(short, gap):
            return dict(symbol, primitives=short), touch
    return symbol, origin
