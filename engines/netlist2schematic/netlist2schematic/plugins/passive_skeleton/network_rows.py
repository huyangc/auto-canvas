"""Display precedence across a passive fork with one unambiguous feeder.

No net is contracted. A connected R/L domain may contain parallel paths or
cycles, but its external conduction ports must identify exactly one upstream
device and at least two distinct downstream nodes. Control taps do not become
conduction edges. This evidence never assigns voltages or a common column.
"""
from collections import defaultdict

from netlist2schematic.recognition import device_leveling as dl

VERSION = 'single-feed-passive-network-rows-v2'
FLAG = 'NETLIST2SCHEMATIC_RSI_NETWORK_ROWS'
MODE = 'single-feed'


def discover(devices, comps):
    """Return auditable domain evidence; ambiguous boundaries remain unknown."""
    from netlist2schematic.layout.place_and_route import power_marker_sym
    passive = {name: d for name, d in devices.items()
               if d['cls'] == 'PASSIVE' and d['type'] in ('R', 'L')}
    adjacent, members_at, visible = defaultdict(set), defaultdict(set), defaultdict(list)
    for name, device in passive.items():
        a, b = device['a'], device['b']
        adjacent[a].add(b)
        adjacent[b].add(a)
        members_at[a].add(name)
        members_at[b].add(name)
    for comp in comps:
        for pin, net in comp['nodes'].items():
            visible[net].append((comp['id'], pin))
    pending = set(adjacent)
    report = dict(version=VERSION, domains=[], skipped=[], orders=[],
                  electrical_node_merges=[], display_only=True)
    while pending:
        nodes, todo = set(), [min(pending)]
        while todo:
            net = todo.pop()
            if net in nodes:
                continue
            nodes.add(net)
            pending.discard(net)
            todo.extend(adjacent[net] - nodes)
        members = set().union(*(members_at[net] for net in nodes))
        if len(members) < 2:
            continue  # Existing unique-chain rules own single accessories.
        record = dict(id='rl-domain:' + '|'.join(sorted(members)),
                      members=sorted(members), nets=sorted(nodes),
                      upstream=[], downstream=[], control_taps=[], ignored_short_ports=[])
        reason = 'power_boundary' if any(power_marker_sym(net) for net in nodes) else None
        for net in sorted(nodes):
            for name, pin in sorted(visible[net]):
                if name in members:
                    continue
                device = devices[name]
                terminal = dict(device=name, pin=pin, net=net)
                if device['cls'] not in ('MOS', 'BJT'):
                    reason = reason or 'unsupported_boundary_terminal'
                    continue
                control = 'G' if device['cls'] == 'MOS' else 'B'
                if pin == control:
                    record['control_taps'].append(terminal)
                    continue
                conduction = ('D', 'S') if device['cls'] == 'MOS' else ('C', 'E')
                if pin not in conduction:
                    # In particular, a visible MOS bulk port is not a D/S
                    # boundary even when D=S or its net matches the inlet.
                    reason = reason or 'unknown_active_terminal'
                    continue
                inlet, outlet = dl.in_terminal(device), dl.out_terminal(device)
                if inlet == outlet:
                    # D=S/C=E does not establish a directed conducting step.
                    record['ignored_short_ports'].append(terminal)
                elif net == inlet:
                    record['downstream'].append(terminal)
                elif net == outlet:
                    record['upstream'].append(terminal)
                else:
                    reason = reason or 'unknown_active_terminal'
        upstream = {p['device'] for p in record['upstream']}
        downstream = {p['device'] for p in record['downstream']}
        if len(upstream) != 1:
            reason = reason or 'nonunique_conduction_feed'
        if len({p['net'] for p in record['downstream']}) < 2:
            reason = reason or 'not_a_multinode_fork'
        if upstream & downstream:
            reason = reason or 'feed_returns_to_domain'
        if reason:
            report['skipped'].append(dict(record, reason=reason))
            continue
        feeder = next(iter(upstream))
        record['evidence'] = 'one_outlet_and_multiple_inlet_nodes_through_rl_only'
        report['domains'].append(record)
        report['orders'].extend(dict(upper=feeder, lower=name,
                                    reason='rl_network_display_order', evidence_id=record['id'])
                                for name in sorted(downstream))
    return report


def compatible_orders(devices, existing, proposed):
    """Reject every new domain participating in a cycle; never displace old orders."""
    old_pairs = {(r['upper'], r['lower']) for r in existing}
    candidates = [dict(r) for r in proposed
                  if (r['upper'], r['lower']) not in old_pairs]
    active = {name for name, d in devices.items() if d['cls'] in ('MOS', 'BJT')}
    if any(r['upper'] not in active or r['lower'] not in active for r in candidates):
        raise ValueError('Passive network display orders must name existing active devices')
    adjacency = {name: set() for name in active}
    for row in [*existing, *candidates]:
        adjacency[row['upper']].add(row['lower'])
    components = dl.tarjan_scc(active, adjacency)
    terminals = set(dl.active_terminal_nets(devices))
    electrical = {net: set() for net in terminals}
    for a, b, _ in dl.build_active_edges(devices):
        electrical[a].add(b)
    electrical_scc = dl.tarjan_scc(terminals, electrical)
    intrinsic = {name for name in active if
                 electrical_scc[dl.in_terminal(devices[name])] ==
                 electrical_scc[dl.out_terminal(devices[name])]}
    bad = {r['evidence_id'] for r in candidates
           if (components[r['upper']] == components[r['lower']]
               or r['upper'] in intrinsic or r['lower'] in intrinsic)}
    accepted = [r for r in candidates if r['evidence_id'] not in bad]
    rejected = [dict(r, skip_reason='conflicts_with_display_partial_order') for r in candidates
                if r['evidence_id'] in bad]
    return accepted, rejected
