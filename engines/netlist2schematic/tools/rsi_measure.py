"""Independent saved-output audit using a specified frozen validator checkout.

No layout, routing, simplification or topology recognition runs here. Research
metric coverage is explicit; this adapter does not replace an unknown with 0.
"""
from __future__ import annotations
import argparse
from collections import defaultdict
from copy import deepcopy
import importlib.util
import json
from pathlib import Path
import sys
import time
import xml.etree.ElementTree as ET

from rsi_experiment import digest, file_hash, read, save


def load_module(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


def canonical_dependencies(dependencies, engine_roots):
    """Relocate only known engine roots; preserve names AND content hashes."""
    result = deepcopy(dependencies)
    files = {}
    for name, checksum in dependencies['resource_files'].items():
        path = Path(name).resolve()
        key = next(('engine/' + path.relative_to(root.resolve()).as_posix() for root in engine_roots
                    if path.is_relative_to(root.resolve())), str(path))
        if key in files:
            raise ValueError('Duplicate canonical resource')
        files[key] = checksum
    result['resource_files'] = files
    return result


def verify_formal_power(power, context, roots, module):
    # The original plugin binds cache paths to its executing checkout. A frozen
    # independent validator has another cache path. Compare a strict relocation
    # of known roots, then call the unchanged geometry/power validator.
    module.supply._check_dependencies(power['dependencies'])
    expected = module.supply._dependencies(context['source'], context['par'], context['comps'])
    if canonical_dependencies(expected, roots) != canonical_dependencies(power['dependencies'], roots):
        raise ValueError('Formal source/resource identity differs across checkouts')
    if module.supply._digest(power['view']) != power['view_sha256']:
        raise ValueError('Formal view fingerprint differs')
    identity = dict(version=module.supply.VERSION, original=power['original'],
                    dependencies=power['dependencies'], seconds=power['policy']['seconds'])
    if module.supply._digest(identity) != power['fingerprint']:
        raise ValueError('Formal supply snapshot fingerprint differs')
    checked = module.supply._validate(context, power['view'])
    if checked != power['view']['validation'] or context['metrics'] != power['verified_full_metrics']:
        raise ValueError('Formal independent route/supply validation differs')


def normalized_scene(data, par, placement, comps, nets, index, original_scene):
    from netlist2schematic.common.sa_geometry import geometry_symbol
    from netlist2schematic.routing.routing_rules import on_segment
    scene = {'format': 'schematic-scene-v1', 'unit_h': 40, 'devices': {},
             'routes': deepcopy(data['routes']), 'labels': [], 'texts': []}
    for net in original_scene.power_nets:
        scene['routes'][net] = original_scene.fixed_segments[net]
        for a, b in original_scene.fixed_segments[net]:
            # A power marker is an explicit logical net equivalence. Both ends
            # are connected; anchor b is on the preserved, actual power lead.
            scene['labels'].append({'net': net, 'text': net, 'point': b,
                                    'role': 'existing_supply_equivalence'})
    for i, comp in enumerate(comps):
        x, y = placement.pos_of(i)
        box = par.GEO_DOC[geometry_symbol(comp)]['orientations'][placement.orient[i]]['viewBoxAABB']
        dev = {'kind': comp['symbol'], 'center': [x, y],
               'bbox': [x+box['x'], y+box['y'], x+box['x']+box['width'], y+box['y']+box['height']],
               'nodes': comp['nodes'], 'pins': {}, 'escape': {}, 'directions': {}}
        for pin, net in comp['nodes'].items():
            p = tuple(placement.pin_world(i, pin))
            direction = tuple(par.DIR_VEC[placement.pin_dir(i, pin)])
            dev['pins'][pin] = p
            dev['directions'][pin] = direction
            signals = [q for q in original_scene.pins.get(net, ()) if q.component == i and q.pin == pin]
            if signals:
                dev['escape'][pin] = signals[0].escape
            else:
                exits = []
                for a, b in original_scene.fixed_segments[net]:
                    if not on_segment(p, a, b):
                        continue
                    for end in (a, b):
                        delta = (end[0]-p[0], end[1]-p[1])
                        if (delta[0]*direction[1] == delta[1]*direction[0]
                                and sum(delta[k]*direction[k] for k in (0,1)) > 0):
                            exits.append(end)
                if not exits:
                    raise ValueError('Research scene cannot represent a perpendicular/zero supply exit: '+comp['id']+'.'+pin)
                dev['escape'][pin] = min(exits, key=lambda q: abs(q[0]-p[0])+abs(q[1]-p[1]))
        scene['devices'][comp['id']] = dev
    return scene


def audit(path, experiment, evaluator):
    from netlist2schematic.common.sa_saved import load_placement, saved_routing_options
    from netlist2schematic.routing.sa_routing import validate_final_routes
    from netlist2schematic.routing.routing_rules import build_scene
    from netlist2schematic.plugins.formal_output import formal_output
    record = read(path)
    if not record.get('placement'):
        return {'status': 'not_generated', 'reason': record['status']}
    started = time.perf_counter()
    data, source, par, placement, comps, nets, index = load_placement(record['placement'])
    protocol = read(experiment / 'protocol.json')
    source_hash = protocol['inputs'][record['tag']]['sha256'] if not record.get('supplement') else record['source_sha256']
    if record.get('supplement') and file_hash(record['supplement']) != record['supplement_sha256']:
        raise ValueError('Supplement roster changed')
    if file_hash(source) != source_hash:
        raise ValueError('Source differs from frozen roster')
    options = saved_routing_options(data)
    _, metrics, validation = validate_final_routes(par, nets, placement, index,
                                                  list(data['routes'].items()), options=options)
    if metrics != data['metrics']:
        raise ValueError('Saved metrics disagree with independently checked routes')
    formal = read(record['flow_result']['display']['record'])
    if formal_output._digest(formal_output._snapshot(formal)) != formal['snapshot_sha256']:
        raise ValueError('Formal snapshot mismatch')
    context = formal_output.supply._load_context(Path(record['placement']))
    verify_formal_power(formal['power_snapshot'], context,
        [Path(protocol['baseline_engine']), Path(record['command'][5]).parent], formal_output)
    if file_hash(record['formal_svg']) != formal['svg_sha256']:
        raise ValueError('Formal drawing hash mismatch')
    xml = ET.parse(record['formal_svg']).getroot()
    components = [e.attrib['data-component'] for e in xml.iter() if 'data-component' in e.attrib]
    if sorted(components) != sorted(c['id'] for c in comps):
        raise ValueError('Formal SVG does not display every device exactly once')
    bounds = [float(n) for n in xml.attrib['viewBox'].split()]
    native_scene = build_scene(par, nets, placement, index, options=options)
    result = {'status': 'valid', 'validation': validation, 'metrics': metrics,
              'width': bounds[2], 'height': bounds[3], 'canvas_area': bounds[2]*bounds[3],
              'device_count': len(comps), 'visible_pin_count': sum(len(c['nodes']) for c in comps),
              'geometry_identity': digest({'placement': data['placement'], 'grid': data.get('layout_grid'),
                  'routes': data['routes'], 'power': data.get('power_connections'),
                  'formal_power': formal['power_snapshot']['view']['groups']}),
              'label_clarity': {'state': 'unknown', 'reason': 'font rendering and overlap need visual audit'}}
    # Wire arithmetic is exactly the frozen research implementation. Include
    # only declared signal nets, so supply merging cannot improve this vector.
    wires = load_module('frozen_wires', evaluator.parent.parent / 'step08-wire-tracing/measure_wires.py')
    result['wire_research'] = wires.evaluate_wires(data['routes'], 40,
                                                selected_nets=set(native_scene.pins))
    research = load_module('frozen_metrics', evaluator.parent.parent / 'step14-multiobjective/evaluate.py')
    try:
        scene = normalized_scene(data, par, placement, comps, nets, index, native_scene)
        result['research_scene_validation'] = research.validate_scene(scene)
        save(path.parent / 'research-scene.json', scene)
    except (ValueError, KeyError, AttributeError) as error:
        result['research_scene_validation'] = {'state': 'unknown', 'reason': str(error)}
    result['verification_seconds'] = time.perf_counter() - started
    return result


def main():
    p = argparse.ArgumentParser(__doc__)
    p.add_argument('--experiment', required=True, type=Path)
    p.add_argument('--validator-engine', required=True, type=Path)
    p.add_argument('--label', required=True)
    args = p.parse_args()
    sys.path.insert(0, str(args.validator_engine))
    # Import the explicitly frozen package before the historical research
    # evaluator adds its own search paths. Never substitute optimizer code.
    import netlist2schematic.routing.routing_rules
    protocol = read(args.experiment / 'protocol.json')
    evaluator = Path(protocol['evaluator'])
    if file_hash(evaluator) != protocol['evaluator_sha256']:
        raise ValueError('Evaluation standard changed')
    for record in sorted((args.experiment/'runs'/args.label).glob('*/attempt-*/experiment-record.json')):
        try:
            result = audit(record, args.experiment, evaluator)
        except (ValueError, KeyError, OSError, TypeError) as error:
            result = {'status':'invalid', 'reason':str(error)}
        save(record.parent / 'independent-audit.json', result)
        print(record.parent.parent.name, result['status'], result.get('research_scene_validation', {}).get('state'),
              result.get('reason', '')[:160], flush=True)


if __name__ == '__main__':
    main()
