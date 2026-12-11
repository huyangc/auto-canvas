"""Read-only corpus contracts: native terminal identity before GT measurements."""
from collections import Counter, defaultdict
from math import isfinite
from pathlib import Path
import sys
import warnings

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from netlist2schematic.netlist.netlist_core import parse_netlist, to_document, SRC_ALIASES, SNK_ALIASES
from rsi_experiment import typed_graph, digest

SUPPORTED = frozenset(('nmos', 'pmos', 'npn', 'pnp', 'resistor', 'capacitor',
                      'inductor', 'diode', 'voltage-source', 'current-source', 'vcvs', 'opamp'))
MARKERS = frozenset(('ground', 'vdd-port', 'vee-port', 'port', 'port-filled', 'cell-pin', 'no-connect'))


def size_bin(count):
    for lo, hi, label in ((1, 5, '01-05'), (6, 10, '06-10'), (11, 15, '11-15'),
                          (16, 20, '16-20'), (21, 40, '21-40'), (41, 80, '41-80')):
        if lo <= count <= hi:
            return label
    return 'outside_1_to_80'


def point(value):
    if isinstance(value, dict):
        value = [value.get('x'), value.get('y')]
    if not isinstance(value, (list, tuple)) or len(value) != 2:
        raise ValueError('missing_coordinate')
    if any(type(v) not in (int, float) or not isfinite(v) for v in value):
        raise ValueError('nonfinite_coordinate')
    return tuple(value)


def audit_export(export, project, path):
    """Do not infer hidden pins or silently flatten unsupported subcircuits."""
    if export.get('status') != 'ready':
        raise ValueError('export_failed: ' + str(export.get('error') or export.get('diagnostics'))[:500])
    unknown = sorted({i['symbol'] for i in export['inventory']} - SUPPORTED - MARKERS)
    if unknown:
        raise ValueError('unsupported_symbols: ' + ','.join(unknown))
    if export.get('terminal_partition_preserved') is not True:
        raise ValueError('unverified_abstract_partition')
    with warnings.catch_warnings(record=True) as caught:
        devices = parse_netlist(path, cell=export['cell'])
    if not devices:
        raise ValueError('empty_netlist')
    rails = SRC_ALIASES | SNK_ALIASES | {'vee', 'vss-', 'vneg'}
    for name, d in devices.items():
        if d['cls'] == 'MOS' and d.get('bulk') not in rails | {d['s']}:
            raise ValueError('hidden_signal_bulk: ' + name)
        if d['cls'] == 'BJT' and d.get('substrate') and d['substrate'] not in rails | {d['e']}:
            raise ValueError('hidden_signal_substrate: ' + name)
    native = {i['id']: i for i in export['inventory'] if i['symbol'] in SUPPORTED}
    cell = next(c for c in export['ir']['cells'] if c['id'] == export['ir']['topCellId'])
    ir = {i['reference'].casefold(): i for i in cell['instances']}
    if len(devices) != len(native) or len(devices) != len(cell['instances']):
        raise ValueError('device_count_or_hierarchy_mismatch')
    if set(ir) != {name.casefold() for name in devices}:
        raise ValueError('device_identity_mismatch')
    doc = next(d for d in project['documents'] if d['id'] == project['topDocumentId'])
    poses = {i['id']: i for i in doc['instances']}
    expected, pin_map, terminals, placements = defaultdict(list), {}, [], {}
    for comp in to_document(devices)['components']:
        inst = ir[comp['id'].casefold()]
        symbol = native[inst['id']]['symbol']
        if comp['symbol'] != ('opamp' if symbol == 'vcvs' else symbol):
            raise ValueError('symbol_or_polarity_changed: ' + comp['id'])
        pose = poses[inst['id']]
        position = point(pose.get('coordinate', pose.get('position')))
        placements[comp['id']] = dict(original_instance=inst['id'], position=position,
            rotation=pose.get('rotation', project.get('defaults', {}).get('instance', {}).get('rotation', 0)),
            mirror=pose.get('mirror', project.get('defaults', {}).get('instance', {}).get('mirror', 'none')))
        nodes = {n['pinName']: n['netName'].casefold() for n in inst['nodes']}
        for pin, net in comp['nodes'].items():
            original = 'OUT+' if pin == 'OUT' and 'OUT' not in nodes and 'OUT+' in nodes else pin
            if nodes.get(original) != net:
                raise ValueError('pin_connection_changed: ' + comp['id'] + '.' + pin)
            key = inst['id'] + '.' + original
            expected[net].append(key)
            pin_map[(inst['id'], original)] = (key, comp['id'], pin, net)
    base_to_group = {b: g['id'] for g in export['gt']['nets'] for b in g['baseNetIds']}
    actual, seen = defaultdict(list), set()
    for t in export['gt']['terminals']:
        entry = pin_map.get((t['instanceId'], t['pinName']))
        if entry is None:
            continue
        key, name, pin, net = entry
        if key in seen:
            raise ValueError('duplicate_original_terminal')
        seen.add(key)
        actual[base_to_group[t['netId']]].append(key)
        terminals.append(dict(device=name, pin=pin, net=net, at=point(t.get('at')),
                              original_instance=t['instanceId'], original_pin=t['pinName']))
    partition = lambda groups: sorted(tuple(sorted(v)) for v in groups.values() if v)
    if partition(expected) != partition(actual):
        raise ValueError('missing_or_changed_visible_terminal_partition')
    types = Counter(d['type'] for d in devices.values())
    classes = Counter(d['cls'] for d in devices.values())
    profile = ('bjt_mixed' if classes['BJT'] else 'opamp_mixed' if classes['OPAMP'] or classes['VCVS']
               else 'mos_with_passives' if classes['MOS'] and classes['PASSIVE'] else
               'mos_source' if classes['MOS'] else 'passive_source')
    pins_per_net = [len(v) for v in expected.values()]
    return devices, dict(valid=True, device_count=len(devices), device_types=dict(types),
        device_classes=dict(classes), profile=profile, size_bin=size_bin(len(devices)),
        passive_fraction=classes['PASSIVE'] / len(devices),
        connection_complexity=dict(nets=len(expected), visible_terminals=sum(pins_per_net),
            max_fanout=max(pins_per_net), junction_nets=sum(v >= 3 for v in pins_per_net)),
        placements=placements, terminals=terminals, terminal_partition_preserved=True,
        parse_warnings=[str(w.message) for w in caught])


def graph_key(graph):
    import networkx as nx
    return nx.weisfeiler_lehman_graph_hash(graph, node_attr='kind', iterations=5)


def equivalent(a, b):
    import networkx as nx
    return nx.is_isomorphic(a, b, node_match=nx.algorithms.isomorphism.categorical_node_match('kind', ''))


def stratified_order(entries, seed):
    """Round-robin source/size strata; titles never determine a topology match."""
    buckets = defaultdict(list)
    for entry in entries:
        prefix = entry['id'].split('-')[0]
        source = prefix if prefix in ('ag', 'ct', 'amsnet', 'ar', 'i2n') else 'community'
        buckets[(size_bin(entry.get('componentCount', 0)), source)].append(entry)
    for values in buckets.values():
        values.sort(key=lambda e: digest([seed, e['id']]))
    while buckets:
        for key in sorted(buckets):
            yield buckets[key].pop(0)
            if not buckets[key]:
                del buckets[key]
