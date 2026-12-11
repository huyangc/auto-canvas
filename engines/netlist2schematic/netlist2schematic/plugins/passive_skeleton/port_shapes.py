"""Port-led terminal modules: a signal chain can turn into its rail branch.

This changes initial module geometry, before reservation and insertion. The
series tree and every original terminal stay intact; no routing rule is relaxed.
The host end follows a control port, or an AC-coupled channel output. The far
rail part follows its supply direction instead of rotating the entire chain.
"""
from collections import defaultdict
from math import ceil

from ...common.retained_strategies import strategy_mode
from ...common.sa_geometry import geometry_symbol
from ...routing.routing_rules import check_deadline
from ...recognition.transistor_topology import CONTROLS
from ..passive_embedding.passive_embedding import VECTORS
from .modules import face
from .module_geometry import template

FLAG = 'NETLIST2SCHEMATIC_RSI_PORT_SHAPES'
VERSION = 'terminal-port-shapes-v2'
ACTIVE = frozenset(('nmos', 'pmos', 'npn', 'pnp'))


def intent(par, placement, comps, index, group):
    """Require a unique live node, a rail and an untapped serial chain.

    Shared controls may have several real hosts, but must agree on their
    approach direction. Ambiguous channel ownership is not a layout licence.
    """
    if strategy_mode(FLAG) != 'port-led' or group.get('source_node_anchor'):
        return None
    if group.get('role') not in ('rail_attachment', 'port_extension'):
        return None
    live = [net for net in group['ends'] if group['anchors'][net]]
    if len(live) != 1:
        return None
    live = live[0]
    rail = next(net for net in group['ends'] if net != live)
    marker = par.power_marker_sym(rail)
    if marker not in ('vdd-port', 'ground', 'vee-port'):
        return None
    tree = face(group['module'], live)
    if (tree['kind'] != 'series' or len(tree['children']) < 2
            or any(node['kind'] != 'part' for node in tree['children'])):
        return None
    hosts = group['anchors'][live]
    controls = all(pin == CONTROLS.get(comps[index[name]]['symbol']) for name, pin in hosts)
    # A resistive bias/drive chain need not turn at its source. Preserve its
    # existing straight alternatives unless there is an actual AC series path.
    # This is terminal-role evidence, not a circuit or instance-name exception.
    controls = controls and any(node['symbol'] == 'capacitor' for node in tree['children'])
    coupled_output = (len(hosts) == 1 and tree['children'][0]['symbol'] == 'capacitor'
                      and comps[index[hosts[0][0]]]['symbol'] in ACTIVE
                      and hosts[0][1] in ('D', 'S', 'C', 'E'))
    if not controls and not coupled_output:
        return None
    if controls:
        directions = {VECTORS[placement.pin_dir(index[name], pin)] for name, pin in hosts}
        if len(directions) != 1:
            return None
        outward = directions.pop()
    else:
        name, _ = hosts[0]
        pin = CONTROLS[comps[index[name]]['symbol']]
        outward = tuple(-v for v in VECTORS[placement.pin_dir(index[name], pin)])
    if not outward[0]:
        return None
    return dict(version=VERSION, live=live, rail=rail, outward=outward,
                rail_direction=(0, -1 if marker == 'vdd-port' else 1), tree=tree,
                evidence='shared_control_approach' if controls else 'series_ac_channel_output',
                hosts=[list(t) for t in hosts])


def geometry(par, placement, comps, index, group, vector, options, *, spacing, extra_keepout,
             deadline=None):
    check_deadline(deadline, 'port_shape_template')
    profile = intent(par, placement, comps, index, group)
    if profile is None:
        return None
    live_index = group['ends'].index(profile['live'])
    outward = tuple(vector) if live_index == 0 else tuple(-v for v in vector)
    if outward != profile['outward']:
        return None  # Other trial orientations retain the ordinary template.
    children = profile['tree']['children']
    prefix = children[0] if len(children) == 2 else dict(
        kind='series', children=children[:-1], ends=[profile['live'], children[-1]['ends'][0]])
    first = template(par, placement, comps, index, prefix, outward, options,
                     spacing=spacing, extra_keepout=extra_keepout, deadline=deadline)
    last = template(par, placement, comps, index, children[-1], profile['rail_direction'],
                    options, spacing=spacing, extra_keepout=extra_keepout, deadline=deadline)
    if first is None or last is None:
        return None
    corner = first['ports'][1]
    sign = profile['rail_direction'][1]
    # Perpendicular symbols have finite width. Two legal straight templates
    # meeting at a corner can otherwise overlap each other's halos.
    clearance = 2 * (options.halo + extra_keepout) + options.grid_step
    missing = (first['envelope'][3] + clearance - corner[1] - last['envelope'][1]
               if sign > 0 else corner[1] + last['envelope'][3] + clearance - first['envelope'][1])
    elbow_gap = ceil(max(0., missing) / options.grid_step) * options.grid_step
    joint = (corner[0], corner[1] + sign * elbow_gap)
    move = lambda point: tuple(point[k] + joint[k] for k in (0, 1))
    positions = {**first['positions'], **{i: move(p) for i, p in last['positions'].items()}}
    orientations = {**first['orientations'], **last['orientations']}
    wires = defaultdict(list)
    for net, segments in first['wires'].items():
        check_deadline(deadline, 'port_shape_template')
        wires[net].extend(segments)
    for net, segments in last['wires'].items():
        check_deadline(deadline, 'port_shape_template')
        wires[net].extend((move(a), move(b)) for a, b in segments)
    if elbow_gap:
        wires[children[-1]['ends'][0]].append((corner, joint))
    boxes = []
    for i, (x, y) in positions.items():
        check_deadline(deadline, 'port_shape_template')
        box = par.GEO_DOC[geometry_symbol(comps[i])]['orientations'][orientations[i]]['viewBoxAABB']
        boxes.append((x + box['x'], y + box['y'],
                      x + box['x'] + box['width'], y + box['y'] + box['height']))
    ports = [first['ports'][0], move(last['ports'][1])]
    if live_index:
        ports.reverse()
    detail = {k: v for k, v in profile.items() if k != 'tree'}
    detail['rail_part'] = children[-1]['device']
    detail['elbow_clearance'] = elbow_gap
    check_deadline(deadline, 'port_shape_template')
    return dict(positions=positions, orientations=orientations, axis=0,
                extent=first['extent'], ports=ports, wires=dict(wires),
                envelope=(min(b[0] for b in boxes), min(b[1] for b in boxes),
                          max(b[2] for b in boxes), max(b[3] for b in boxes)),
                spacing=dict(first['spacing'], port_shape=detail,
                             actions=first['spacing']['actions'] + last['spacing']['actions']))
