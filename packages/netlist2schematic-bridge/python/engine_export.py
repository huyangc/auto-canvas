"""Export exact geometry from an isolated, unmodified engine snapshot."""
from __future__ import annotations

import argparse
from collections import Counter
from hashlib import sha256
import json
from pathlib import Path
import sys


def export_context(par, placement, comps, nets, index, routes, metrics, checked,
                   profile, options, metadata=None, *, scene=None):
    """Serialize one pose and its own wires; no routing or algorithm changes."""
    from netlist2schematic.routing.routing_rules import build_scene
    from netlist2schematic.common.supply_markers import symbol_definition
    metadata = metadata or {}
    scene = scene or build_scene(par, nets, placement, index, options=options)
    escapes = {(pin.component,pin.pin):pin.escape for group in scene.pins.values() for pin in group}
    objects, power = [], []
    for component in comps:
        cid = component['id']
        number = index[cid]
        x, y = placement.pos_of(number)
        geometry = par.GEO_DOC[component['symbol']]['orientations'][placement.orient[number]]
        objects.append(dict(engine_id=cid, instance_id=profile['components'][cid]['instance_id'],
            position=dict(x=x, y=y), rotation=geometry['rotation'], mirror=geometry['mirror'],
            pins=[dict(name=pin, net=net, at=list(placement.pin_world(number, pin)),
                       direction=placement.pin_dir(number, pin),
                       **({'escape':list(escapes[number,pin])} if (number,pin) in escapes else {}))
                  for pin, net in component['nodes'].items()]))
    if scene.power_connections is not None:
        for record in scene.power_connections:
            symbol = record['symbol']
            local = par.GEO_DOC[symbol]['orientations'][0]['pins'][0]['at']
            anchor = record['anchor']
            power.append(dict(component_id=record['component_id'], pin=record['pin'],
                net=record['net'], symbol=symbol, anchor=anchor,
                origin=[anchor[0]-local['x'], anchor[1]-local['y']], segments=record['segments']))
    else:
        negative = {(c['component'], c['pin'], c['net']): c for c in scene.negative_connections}
        for net, members in nets.items():
            symbol = par.power_marker_sym(net)
            if not symbol:
                continue
            for cid, pin in members:
                point = list(placement.pin_world(index[cid], pin))
                if symbol == 'vee-port':
                    record = negative[index[cid], pin, net]
                    anchor, segments = record['anchor'], record['segments']
                    origin = anchor
                else:
                    origin = [point[0], point[1]+(-par.STUB_LEN if symbol == 'vdd-port' else par.STUB_LEN)]
                    local = par.GEO_DOC[symbol]['orientations'][0]['pins'][0]['at']
                    anchor = [origin[0]+local['x'], origin[1]+local['y']]
                    # The native Route ends at the real symbol pin, rather than
                    # extending through the glyph to its drawing origin.
                    segments = [[point, anchor]] if point != anchor else []
                power.append(dict(component_id=cid, pin=pin, net=net, symbol=symbol,
                                  anchor=anchor, origin=origin, segments=segments))
    result = dict(protocolVersion=1, components=objects, routes=dict(routes),
        power=power, metrics=metrics, validation=checked,
        negativeSymbol=symbol_definition(),
        selected_candidate=metadata.get('quality', {}).get('selected_candidate', metadata.get('candidate_id')),
        routing_stage=metadata.get('routing_stage', 'normal'),
        candidate_pipeline=metadata.get('candidate_pipeline'))
    if 'layout_budget' in metadata:
        result['layout_budget']=metadata['layout_budget']
    return result


def apply_formal_view(path, profile, wire):
    """Use the verified rail topology and label seats, not SVG artwork."""
    from netlist2schematic.plugins.formal_output import formal_output as formal
    from netlist2schematic.plugins.power_rails import power_rails

    delivery = path.parent / 'flow-result.json'
    if not delivery.is_file():
        return
    info = json.loads(delivery.read_text(encoding='utf8'))
    display = info['display']
    if display['status'] != 'valid':
        return
    record = Path(display['record']).resolve()
    digest = sha256(path.read_bytes()).hexdigest()
    if (not record.is_relative_to((path.parent / 'formal').resolve())
            or info['native_sha256'] != digest or not info['native_valid']):
        raise ValueError('Formal result does not belong to this placement')
    view = json.loads(record.read_text(encoding='utf8'))
    if (view['format'] != formal.FORMAT or view['version'] != formal.VERSION
            or formal._digest(formal._snapshot(view)) != view['snapshot_sha256']
            or view['original_file_sha256'] != digest):
        raise ValueError('Invalid formal drawing snapshot')
    labels = {label['component']: label for label in view['style']['labels']
              if label['kind'] == 'component'}
    for component in wire['components']:
        label = labels.get(component['engine_id'])
        if label is not None:
            component['label'] = {k: label[k] for k in ('x', 'y', 'anchor')}

    power = view['power_snapshot']
    if not power or not power['view']['groups']:
        return
    context = power_rails._load_context(path, view=power['view'])
    formal._check_power(power, context)

    def check_subset(groups):
        # Rebuild untouched taps, label obstacles and marker clearances from
        # the original scene, including groups reserved by the editor.
        power_rails._validate(context, {**power['view'], 'groups': groups})

    _apply_verified_rails(profile, wire, power['view']['groups'], context['geometry']['pin'],
                          check_subset=check_subset)


def _apply_verified_rails(profile, wire, groups, local_pin, *, check_subset=None):
    """Transfer validated electrical segments, preserving authored marker ownership."""
    available = Counter(item['net'] for item in wire['power'])
    authored = Counter(profile['net_names'][marker['net_id']] for marker in profile['markers'])
    kept = []
    for group in groups:
        net = group['net']
        # The profile carries authored markers but no direct-contact map.
        # Even with spare seats, two markers could both require the same
        # merged tap. Preserve this net's original seats in that case.
        if authored[net] > 1:
            continue
        # Never orphan an authored symbol, or fold separate native nets.
        remaining = available[net] - len(group['ports']) + 1
        if remaining >= authored[net]:
            kept.append(group)
            available[net] = remaining
    if not kept:
        return
    if len(kept) < len(groups):
        # A surviving rail could now hit the lead of a restored symbol.
        # Refuse an uncertified mix before editing even one native tap.
        if check_subset is None:
            return
        try:
            check_subset(kept)
        except ValueError:
            return
    by_pin = {(item['component_id'], item['pin']): item for item in wire['power']}
    for group in kept:
        net = group['net']
        keys = [tuple(port) for port in group['ports']]
        bottom = group.get('side') == 'bottom'
        expected = 'ground' if bottom else 'vdd-port'
        if not all(by_pin[key]['net'] == net and by_pin[key]['symbol'] == expected for key in keys):
            raise ValueError('Supply group does not match native inputs')
        anchor = group['anchor']
        # The native editor represents VSS with the positive cap rotated 180°.
        # Its logical net and native supply ownership remain unchanged.
        origin = [a + (offset if bottom else -offset) for a, offset in zip(anchor, local_pin)]
        by_pin[keys[0]] = dict(by_pin[keys[0]], anchor=anchor, origin=origin,
                               rail_taps=[dict(component_id=c, pin=p) for c, p in keys],
                               segments=group['segments'])
        for key in keys[1:]:
            del by_pin[key]
    wire['power'] = list(by_pin.values())


def export_saved(placement_path, profile):
    """Reopen and independently verify the exact placement the flow published."""
    from netlist2schematic.common.sa_saved import load_placement, saved_routing_options
    from netlist2schematic.routing.sa_routing import validate_final_routes
    data, source, par, placement, comps, nets, index = load_placement(placement_path)
    options = saved_routing_options(data)
    routes, metrics, checked = validate_final_routes(par, nets, placement, index,
        list(data['routes'].items()), options=options)
    if not checked['valid']:
        raise ValueError('Core layout failed independent verification')
    result = export_context(par, placement, comps, nets, index, routes, metrics, checked,
                            profile, options, data)
    apply_formal_view(placement_path, profile, result)
    return result


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--engine-root', type=Path, required=True)
    parser.add_argument('--placement', type=Path, required=True)
    parser.add_argument('--profile', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args(argv)
    sys.path.insert(0, str(args.engine_root.resolve()))
    profile = json.loads(args.profile.read_text(encoding='utf-8'))
    result = export_saved(args.placement, profile)
    args.output.write_bytes((json.dumps(result, ensure_ascii=False, indent=2)+'\n').encode('utf-8'))
    print(json.dumps(dict(status='valid', components=len(result['components']), power_markers=len(result['power']),
                         selected_candidate=result['selected_candidate'], metrics=result['metrics'])))


if __name__ == '__main__':
    main()
