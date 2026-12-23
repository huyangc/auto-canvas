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
from statistics import median
import xml.etree.ElementTree as ET

from rsi_experiment import (capture_delivery_valid, digest, engine_files, file_hash, read,
                            resources, save, first_legal_timing)

AUDIT_VERSION = 'delivery-bound-v4'


def validator_identity(protocol):
    return digest({'code':protocol['code_files'], 'resources':protocol['resources']})


def verify_validator(engine, protocol):
    if engine_files(engine) != protocol['code_files'] or resources(engine) != protocol['resources']:
        raise ValueError('Independent validator differs from frozen baseline')
    return validator_identity(protocol)


def load_module(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


def save_audit(path, result):
    """Keep previous measurement evidence when an audit adapter is tightened."""
    path = Path(path)
    if path.exists():
        archive = path.parent/'audit-history'/(file_hash(path)+'.json')
        archive.parent.mkdir(exist_ok=True)
        if not archive.exists():
            archive.write_bytes(path.read_bytes())
    save(path, result)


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
    if context['scene'].power_connections is not None and power['view'].get('groups'):
        raise ValueError('Custom supply leads cannot be silently merged')
    checked = module.supply._validate(context, power['view'])
    if checked != power['view']['validation'] or context['metrics'] != power['verified_full_metrics']:
        raise ValueError('Formal independent route/supply validation differs')


def relocated_supply_context(data, source, par, placement, comps, nets, index,
                             routed, metrics, validation, scene):
    """Adapter for the already-existing explicit power schema, not a waiver.

    The frozen native validator has checked every recorded lead and true marker
    entry. Reconstruct the untouched display terminals for the frozen rail
    validator, without importing the experimental generator or changing rules.
    """
    from netlist2schematic.rendering.presentation import configure_presentation
    from netlist2schematic.rendering.sa_render import net_label_render_hints
    if data.get('directional_power', {}).get('version') != 'opposed-supply-exit-v1':
        raise ValueError('Unsupported explicit-power presentation')
    configure_presentation(placement, source, data.get('source_cell'), comps, nets, 'clean')
    hints = net_label_render_hints(par, placement, comps, nets, index, routed, validation)
    terminals = []
    markers = {m['identity']: m for m in scene.power_markers}
    for record in scene.power_connections:
        identity = record['component_id'], record['pin']
        pin, marker = scene.power_corridors[identity], markers[identity]
        terminals.append(dict(component_id=identity[0], component=index[identity[0]],
            pin=identity[1], net=record['net'], symbol=record['symbol'], point=pin.point,
            direction=pin.direction, escape=pin.escape, segments=record['segments'],
            stub=(pin.point, record['anchor']), marker_rect=marker['rect'], marker_origin=marker['origin']))
    geometry = par.GEO_DOC['vdd-port']['orientations'][0]
    pin, box = geometry['pins'][0], geometry['viewBoxAABB']
    gaps = [b-a for key in ('column_x', 'row_y') for a,b in
            zip(getattr(placement,key,()), getattr(placement,key,())[1:]) if b>a]
    return dict(data=data, source=source, par=par, placement=placement, comps=comps,
        nets=nets, index=index, routed=routed, metrics=metrics, validation=validation,
        scene=scene, terminals=terminals, hints=hints, scale=median(gaps) if gaps else par.CELL,
        geometry=dict(pin=(pin['at']['x'],pin['at']['y']),
                      box=(box['x'],box['y'],box['x']+box['width'],box['y']+box['height'])))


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


def frozen_readability(scene, experiment, record, evaluator, research, area):
    root=experiment/'measurement-relations-v2'
    manifest=read(root/'manifest.json')
    if file_hash(experiment/'protocol.json')!=manifest['source_protocol_sha256']:
        raise ValueError('Measurement protocol changed')
    for path,expected in manifest['evaluator_files'].items():
        if file_hash(path)!=expected:raise ValueError('Frozen measurement implementation changed: '+path)
    name=record['tag']+'.json';path=root/name
    if file_hash(path)!=manifest['relations'][name]:raise ValueError('Frozen measurement relations changed')
    relations=read(path)
    report=research.evaluate(scene,relations)
    extension=load_module('frozen_core',evaluator.parent.parent/'step15-supplement-analysis/core_interference.py')
    core=extension.measure_shared_control_intrusion(scene,relations['regions'])
    report['metrics']['shared_control_intrusion']=core
    values={}
    for metric,rows in [('structure_intrusion',report['metrics']['structure_intrusion']['details']),
                        ('leaf_intrusion',report['metrics']['leaf_intrusion']['details']),
                        ('branch_order',report['metrics']['branch_order']['details']),
                        ('shared_control_intrusion',core['regions'])]:
        values[metric]={row['id']:float(row.get('value',row.get('violated')))
                        for row in rows if row.get('value',row.get('violated')) is not None}
    report['decision_record']=dict(validated=True,
        scope_hash=digest(dict(protocol=file_hash(experiment/'protocol.json'),
            measurement_manifest=file_hash(root/'manifest.json'),relations=file_hash(path),unit_h=40)),
        metrics=report['metrics'],relation_values=values,canvas_area=area)
    report['coverage_audit']=relations['audit']
    return report


def delivery_binding(record):
    """Bind measurements to one successfully delivered native/formal artifact set."""
    if (record.get('status') != 'complete_artifacts_pending_independent_audit'
            or (record.get('exit_code') != 0 and not capture_delivery_valid(record))):
        return None
    flow = read(Path(record['output'])/'flow-result.json')
    if flow != record.get('flow_result'):
        raise ValueError('Delivery record changed after the request')
    display = flow['display']
    if flow.get('native_valid') is not True or display.get('status') != 'valid':
        raise ValueError('Delivery did not complete valid native and formal artifacts')
    native, svg = Path(record['placement']), Path(record['formal_svg'])
    if (native.resolve() != Path(flow['native_placement']).resolve() or
            svg.resolve() != Path(display['primary_svg']).resolve()):
        raise ValueError('Artifact paths disagree with the delivery record')
    formal = read(display['record'])
    if (file_hash(native) != flow['native_sha256'] or
            flow['native_sha256'] != formal['original_file_sha256'] or
            Path(formal['original_placement']).resolve() != native.resolve()):
        raise ValueError('Native placement is not the one used to draw the formal SVG')
    if file_hash(svg) != display['svg_sha256'] or display['svg_sha256'] != formal['svg_sha256']:
        raise ValueError('Formal SVG does not match the delivered snapshot')
    return formal


def negative_evidence(path, record):
    """Track absent as well as present artifacts; a restored file is new evidence."""
    files = {str(Path(path).resolve()), str(Path(record['output'])/'flow-result.json')}
    for key in ('source', 'placement', 'formal_svg'):
        if record.get(key):
            files.add(str(Path(record[key]).resolve()))
    flows = [record.get('flow_result', {})]
    try:
        flows.append(read(Path(record['output'])/'flow-result.json'))
    except (OSError, ValueError):
        pass
    for flow in flows:
        if not isinstance(flow, dict):
            continue
        display = flow.get('display', {})
        for value in (flow.get('native_placement'), display.get('primary_svg'), display.get('record')):
            if value:
                files.add(str(Path(value).resolve()))
    result = {}
    for name in sorted(files):
        try:
            result[name] = file_hash(name)
        except FileNotFoundError:
            result[name] = 'missing'
    return result


def checked_audit(path, record, audit_record, protocol):
    """Saved measurements remain usable only while their evidence is intact."""
    try:
        version = audit_record.get('audit_version')
        # v3 never accepted a valid delivery with a failed evidence writer.
        compatible = version == AUDIT_VERSION or (version == 'delivery-bound-v3'
            and (record.get('exit_code') == 0 or audit_record.get('status') != 'valid'))
        if (not compatible or
                audit_record.get('validator_identity') != validator_identity(protocol) or
                audit_record.get('record_sha256') != file_hash(path)):
            raise ValueError('audit/validator/request identity changed')
        if audit_record.get('status') in ('invalid', 'not_generated'):
            if audit_record.get('negative_evidence') != negative_evidence(path, record):
                raise ValueError('failed/missing artifact evidence changed')
            return audit_record
        if audit_record.get('status') != 'valid':
            raise ValueError('audit has no completed verdict')
        formal = delivery_binding(record)
        if formal is None:
            raise ValueError('request did not complete')
        files = {'delivery_sha256':Path(record['output'])/'flow-result.json',
                 'native_sha256':record['placement'], 'formal_svg_sha256':record['formal_svg'],
                 'formal_record_sha256':record['flow_result']['display']['record']}
        if any(audit_record.get(key) != file_hash(file) for key,file in files.items()):
            raise ValueError('measured artifact changed')
        return audit_record
    except (KeyError, ValueError, OSError) as error:
        return {'status':'pending','reason':'requires independent re-audit: '+str(error)}


def verify_measurement(experiment, evaluator):
    """Verify every frozen formula before imports, also for supplemental inputs."""
    protocol = read(experiment/'protocol.json')
    manifest = read(experiment/'measurement-relations-v2/manifest.json')
    if (Path(protocol['evaluator']).resolve() != evaluator.resolve() or
            file_hash(evaluator) != protocol['evaluator_sha256'] or
            file_hash(experiment/'protocol.json') != manifest['source_protocol_sha256']):
        raise ValueError('Frozen measurement protocol/standard changed')
    for name, expected in manifest['evaluator_files'].items():
        if file_hash(name) != expected:
            raise ValueError('Frozen measurement implementation changed: ' + name)


def verify_saved_request(data, record, protocol):
    if record.get('supplement'):
        if file_hash(record['supplement']) != record['supplement_sha256']:
            raise ValueError('Supplement roster changed')
        info = next(c for c in read(record['supplement'])['cases'] if c['tag'] == record['tag'])
    else:
        info = protocol['inputs'][record['tag']]
    if data.get('source_cell') != info['cell']:
        raise ValueError('Delivered cell differs from frozen request')
    if (Path(data['source_netlist']).resolve() != Path(info['source']).resolve() or
            file_hash(info['source']) != info['sha256']):
        raise ValueError('Source differs from frozen roster')
    engine = Path(record['command'][5]).parent
    bundle = (engine / 'analog-canvas-main').resolve()
    # Null denotes the generator's installed bundle. A missing key is not
    # evidence of a library, and the resource hashes are always required.
    saved = data.get('analog_canvas_root', '')
    if saved is not None and (not isinstance(saved, str) or not saved or Path(saved).resolve() != bundle):
        raise ValueError('Delivered symbol resources differ from frozen request')
    if resources(engine) != protocol['resources']:
        raise ValueError('Delivered symbol resources differ from frozen request')
    return bundle


def audit(path, experiment, evaluator):
    verify_measurement(experiment, evaluator)
    from netlist2schematic.common.sa_saved import load_placement, saved_routing_options
    from netlist2schematic.routing.sa_routing import validate_final_routes
    from netlist2schematic.routing.routing_rules import build_scene
    from netlist2schematic.plugins.formal_output import formal_output
    record = read(path)
    formal = delivery_binding(record)
    if formal is None:
        return {'status': 'not_generated', 'reason': record['status']}
    started = time.perf_counter()
    protocol = read(experiment / 'protocol.json')
    bundle = verify_saved_request(read(record['placement']), record, protocol)
    data, source, par, placement, comps, nets, index = load_placement(
        record['placement'], analog_canvas_root=bundle)
    options = saved_routing_options(data)
    routed, metrics, validation = validate_final_routes(par, nets, placement, index,
                                                  list(data['routes'].items()), options=options)
    if metrics != data['metrics']:
        raise ValueError('Saved metrics disagree with independently checked routes')
    if formal_output._digest(formal_output._snapshot(formal)) != formal['snapshot_sha256']:
        raise ValueError('Formal snapshot mismatch')
    native_scene = build_scene(par, nets, placement, index, options=options)
    context = (relocated_supply_context(data, source, par, placement, comps, nets, index,
                                       routed, metrics, validation, native_scene)
               if native_scene.power_connections is not None else
               formal_output.supply._load_context(Path(record['placement'])))
    verify_formal_power(formal['power_snapshot'], context,
        [Path(protocol['baseline_engine']), Path(record['command'][5]).parent], formal_output)
    if file_hash(record['formal_svg']) != formal['svg_sha256']:
        raise ValueError('Formal drawing hash mismatch')
    xml = ET.parse(record['formal_svg']).getroot()
    components = [e.attrib['data-component'] for e in xml.iter() if 'data-component' in e.attrib]
    if sorted(components) != sorted(c['id'] for c in comps):
        raise ValueError('Formal SVG does not display every device exactly once')
    bounds = [float(n) for n in xml.attrib['viewBox'].split()]
    result = {'status': 'valid', 'audit_version':AUDIT_VERSION,
              'validator_identity':validator_identity(protocol), 'record_sha256':file_hash(path),
              'formal_record_sha256':file_hash(record['flow_result']['display']['record']),
              'delivery_sha256':file_hash(Path(record['output'])/'flow-result.json'),
              'native_sha256':file_hash(record['placement']), 'formal_svg_sha256':file_hash(record['formal_svg']),
              'first_legal_timing':first_legal_timing(record), 'validation': validation, 'metrics': metrics,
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
        if not record.get('supplement') and (experiment/'measurement-relations-v2/manifest.json').is_file():
            measured=frozen_readability(scene,experiment,record,evaluator,research,result['canvas_area'])
            save(path.parent/'readability-metrics.json',measured)
            result['readability']=measured['decision_record']
            result['coverage_audit']=measured['coverage_audit']
    except (ValueError, KeyError, AttributeError) as error:
        result['research_scene_validation'] = {'state': 'unknown', 'reason': str(error)}
    result['verification_seconds'] = time.perf_counter() - started
    return result


def main():
    p = argparse.ArgumentParser(__doc__)
    p.add_argument('--experiment', required=True, type=Path)
    p.add_argument('--validator-engine', required=True, type=Path)
    p.add_argument('--label', required=True)
    p.add_argument('--record', type=Path, help='Audit one explicit record from this label')
    args = p.parse_args()
    args.experiment, args.validator_engine = args.experiment.resolve(), args.validator_engine.resolve()
    protocol = read(args.experiment / 'protocol.json')
    verify_validator(args.validator_engine, protocol)
    sys.path.insert(0, str(args.validator_engine))
    # Import the explicitly frozen package before the historical research
    # evaluator adds its own search paths. Never substitute optimizer code.
    import netlist2schematic.routing.routing_rules
    evaluator = Path(protocol['evaluator'])
    if file_hash(evaluator) != protocol['evaluator_sha256']:
        raise ValueError('Evaluation standard changed')
    label_root = (args.experiment/'runs'/args.label).resolve()
    if args.record and not args.record.resolve().is_relative_to(label_root):
        raise ValueError('Record must belong to the requested label')
    paths = [args.record] if args.record else sorted(label_root.glob('*/attempt-*/experiment-record.json'))
    for record in paths:
        try:
            result = audit(record, args.experiment, evaluator)
        except (ValueError, KeyError, OSError, TypeError) as error:
            result = {'status':'invalid', 'reason':str(error)}
        if result['status'] in ('invalid', 'not_generated'):
            result.update(audit_version=AUDIT_VERSION,
                          validator_identity=validator_identity(protocol),
                          record_sha256=file_hash(record),
                          negative_evidence=negative_evidence(record, read(record)))
        save_audit(record.parent / 'independent-audit.json', result)
        print(record.parent.parent.name, result['status'], result.get('research_scene_validation', {}).get('state'),
              result.get('reason', '')[:160], flush=True)


if __name__ == '__main__':
    main()
