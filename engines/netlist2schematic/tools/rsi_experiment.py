"""Frozen, serial RSI experiment driver; never imported by production flow.

The manifest is an input, not an outcome filter. Failed requests remain in the
denominator. Each invocation uses a fresh directory and an owned process tree.
"""
from __future__ import annotations

import argparse
from collections import Counter, defaultdict
import hashlib
import json
from math import isfinite
import os
from pathlib import Path
import platform
import subprocess
import sys
import threading
import time


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(',', ':')).encode()).hexdigest()


def file_hash(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def read(path):
    return json.loads(Path(path).read_text(encoding='utf-8-sig'))


def save(path, value):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')


def engine_files(root):
    root = Path(root)
    paths = [*root.glob('*.py'), *root.joinpath('netlist2schematic').rglob('*.py')]
    return {p.relative_to(root).as_posix(): file_hash(p) for p in sorted(set(paths))}


def resources(root):
    root = Path(root)
    paths = [root / 'symbol-geometry.json', *root.joinpath('analog-canvas-main').rglob('*.json')]
    return {p.relative_to(root).as_posix(): file_hash(p) for p in sorted(set(paths)) if p.is_file()}


def request_environment(cwd, experiment_env=None, *, production_defaults=False):
    inherited = {key:value for key,value in os.environ.items()
                 if not key.startswith('NETLIST2SCHEMATIC_RSI_')}
    # Published experiments specify their own strategies; a later production
    # promotion must not silently change an explicit off/baseline replay.
    if production_defaults and experiment_env:
        raise ValueError('Default-entry evidence cannot use experiment overrides')
    defaults = {} if production_defaults else {'NETLIST2SCHEMATIC_RSI_DEFAULTS': 'off'}
    environment = {**inherited, 'PYTHONUNBUFFERED': '1', 'PYTHONDONTWRITEBYTECODE': '1',
                   **defaults, **(experiment_env or {})}
    # Never let a caller's unrelated project redirect the frozen symbol tree.
    environment['ANALOG_CANVAS_ROOT'] = str(Path(cwd).resolve()/'analog-canvas-main')
    return environment


def first_legal_timing(record):
    """A verified recovery may precede the first timestamped normal candidate."""
    for candidate in (record.get('candidate_pipeline') or {}).get('candidates', []):
        for stage in candidate.get('stages', []):
            if stage.get('status') != 'valid':
                continue
            if stage['stage'] != 'normal':
                return {'seconds':None, 'reason':'earlier verified recovery has no log timestamp'}
            value = record.get('first_legal_observed_seconds')
            return {'seconds':value, 'reason':'first verified normal candidate log' if value is not None else 'legacy record has no timestamp'}
    return {'seconds':None, 'reason':'no timestamped verified candidate'}


def typed_graph(devices, relaxed=False, omit=None):
    import networkx as nx
    from netlist2schematic.netlist.netlist_core import SRC_ALIASES, SNK_ALIASES
    fields = {'MOS': ('d', 'g', 's', 'bulk'), 'BJT': ('c', 'b', 'e', 'substrate'),
              'PASSIVE': ('a', 'b'), 'ISRC': ('p', 'n'), 'VSRC': ('p', 'n'),
              'VCVS': ('op', 'on', 'ip', 'in'), 'OPAMP': ('ip', 'in', 'op')}
    g = nx.Graph()
    for name, dev in devices.items():
        if name == omit:
            continue
        kind = 'RLC' if relaxed and dev['type'] in ('R', 'L', 'C') else dev['type']
        g.add_node(('d', name), kind='device:' + kind)
        for port in fields[dev['cls']]:
            if port not in dev:
                continue
            net = dev[port]
            rail = 'high' if net in SRC_ALIASES else 'low' if net in SNK_ALIASES | {'vee', 'vee!'} else 'signal'
            role = 'terminal' if dev['type'] in ('R', 'L', 'C') else port
            g.add_node(('n', net), kind='net:' + rail)
            g.add_node(('p', name, port), kind='pin:' + role)
            g.add_edge(('d', name), ('p', name, port))
            g.add_edge(('p', name, port), ('n', net))
    return g


def family_groups(cases, inventories):
    """Isomorphic relaxed graphs, including one removable terminal attachment.

    Operational near-family rule, not a claim to identify all circuit functions.
    All matches are verified by typed graph isomorphism, not WL hash alone.
    """
    import networkx as nx
    buckets = defaultdict(list)
    parent = {c['tag']: c['tag'] for c in cases}
    def root(tag):
        while parent[tag] != tag:
            tag = parent[tag]
        return tag
    evidence = []
    for case in cases:
        tag, devs = case['tag'], inventories[case['tag']]
        graph = typed_graph(devs, relaxed=True)
        variants = [('relaxed_RLC_types', graph)]
        for name, dev in devs.items():
            if dev['type'] in ('R', 'L', 'C') and any(graph.degree(('n', dev[p])) == 1 for p in ('a', 'b')):
                variants.append(('one_terminal_attachment_removed', typed_graph(devs, True, name)))
        for rule, g in variants:
            key = nx.weisfeiler_lehman_graph_hash(g, node_attr='kind', iterations=5)
            for old_tag, old_rule, old in buckets[key]:
                if root(old_tag) == root(tag):
                    continue
                if nx.is_isomorphic(g, old, node_match=nx.algorithms.isomorphism.categorical_node_match('kind', '')):
                    a, b = sorted((root(tag), root(old_tag)))
                    parent[b] = a
                    evidence.append({'a': tag, 'b': old_tag, 'rules': [rule, old_rule]})
            buckets[key].append((tag, rule, g))
    groups = defaultdict(list)
    for c in cases:
        groups[root(c['tag'])].append(c['tag'])
    return sorted((sorted(g) for g in groups.values())), evidence


def split_groups(cases, groups, seed):
    """Choose whole families; prefer exactly five held-out cases in each bin."""
    bins = sorted({c['size_bin'] for c in cases})
    by_tag = {c['tag']: c for c in cases}
    ranked = sorted(groups, key=lambda g: digest([seed, sorted(g)]))
    states = {(0,) * len(bins): ()}
    for i, group in enumerate(ranked):
        counts = tuple(sum(by_tag[t]['size_bin'] == b for t in group) for b in bins)
        for old, selection in list(states.items()):
            new = tuple(a + b for a, b in zip(old, counts))
            if sum(new) <= 24 and max(new) <= 8 and new not in states:
                states[new] = (*selection, i)
    target = (5,) * len(bins)
    chosen = min(states, key=lambda s: (abs(sum(s) - 20), sum(abs(a-b) for a,b in zip(s,target)), s))
    held = sorted(t for i in states[chosen] for t in ranked[i])
    dev = sorted(set(by_tag) - set(held))
    pilot = []
    for b in bins:
        eligible = [t for t in dev if by_tag[t]['size_bin'] == b]
        pilot.extend(sorted(eligible, key=lambda t: digest([seed, 'pilot', t]))[:2])
    return {'development': dev, 'holdout': held, 'pilot': pilot,
            'holdout_by_bin': dict(zip(bins, chosen)), 'exact_balance': chosen == target}


def confirmed_delivery(path):
    """A completed, hash-bound delivery marker, not merely a candidate log."""
    path = Path(path)
    try:
        flow = read(path)
        display = flow['display']
        native, svg = Path(flow['native_placement']), Path(display['primary_svg'])
        if (flow.get('native_valid') is not True or display.get('status') != 'valid'
                or not native.resolve().is_relative_to(path.parent.resolve())
                or not svg.resolve().is_relative_to(path.parent.resolve())
                or file_hash(native) != flow['native_sha256']
                or file_hash(svg) != display['svg_sha256']):
            return None
        return dict(delivery_sha256=file_hash(path), written_unix=path.stat().st_mtime,
                    native_sha256=flow['native_sha256'],
                    svg_sha256=display['svg_sha256'])
    except (OSError, ValueError, KeyError, TypeError):
        return None


def capture_delivery_valid(record):
    """Archive failure cannot rescue a generation that missed its deadline."""
    capture = record.get('capture_finalization') or {}
    observed, budget = record.get('delivery_completed_seconds'), record.get('generation_budget_seconds')
    if (record.get('command', []).count('--capture-candidates') != 1
            or capture.get('status') not in ('timeout', 'failed')
            or type(observed) not in (int, float) or type(budget) not in (int, float)
            or not isfinite(observed) or not isfinite(budget) or not 0 <= observed <= budget
            or not record.get('output')):
        return False
    command = record['command']
    try:
        if command.count('--time-seconds') != 1 or float(command[command.index('--time-seconds')+1]) != budget:
            return False
    except (IndexError, TypeError, ValueError):
        return False
    proof = confirmed_delivery(Path(record['output'])/'flow-result.json')
    return proof is not None and proof == capture.get('verified_delivery')


def execute_owned(command, cwd, log_path, seconds, experiment_env=None, *, production_defaults=False,
                  delivery_path=None, capture_seconds=5):
    from netlist2schematic.flow.process_budget import WORKER_ENV, stop_tree
    options = ({'creationflags': getattr(subprocess, 'CREATE_NO_WINDOW', 0)} if os.name == 'nt'
               else {'start_new_session': True})
    start = time.perf_counter()
    started_unix = time.time()
    events = []
    first_legal = []
    delivery, delivered_at, completed_at, capture = None, None, None, None
    raw_code, deadline_missed = None, False
    if delivery_path is not None and Path(delivery_path).exists():
        raise ValueError('Candidate capture needs a fresh delivery path')
    environment = request_environment(cwd, experiment_env, production_defaults=production_defaults)
    if delivery_path is not None:
        # This owner enforces generation and archive deadlines separately. A
        # second CLI watchdog would kill timely delivery during archive flush.
        environment[WORKER_ENV] = '1'
    with log_path.open('w', encoding='utf-8') as log:
        process = subprocess.Popen(command, cwd=cwd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
            text=True, encoding='utf-8', errors='replace', **options,
            env=environment)
        def consume():
            for line in process.stdout:
                log.write(line)
                log.flush()
                elapsed = time.perf_counter() - start
                if line.startswith(('Candidate ', 'Quality candidate ', 'Final:', 'Formal SVG:')):
                    events.append({'seconds': elapsed, 'message': line.rstrip()})
                if line.startswith('Quality candidate ') and ': score=' in line and not first_legal:
                    first_legal.append(elapsed)
            process.stdout.close()
        reader = threading.Thread(target=consume, daemon=True)
        reader.start()
        try:
            if delivery_path is None:
                code = process.wait(timeout=seconds)
            else:
                # Once formal delivery is observed within the original request
                # budget, only evidence I/O remains. It has its own bounded wait.
                while True:
                    elapsed = time.perf_counter() - start
                    delivery = confirmed_delivery(delivery_path)
                    if delivery is not None:
                        delivered_at = time.perf_counter() - start
                        # The marker may be noticed just after the last poll.
                        # Its fresh-file write time must still be in budget.
                        completed_at = delivery['written_unix'] - started_unix
                        if not 0 <= completed_at <= seconds:
                            raise subprocess.TimeoutExpired(command, seconds)
                        capture_start = time.perf_counter()
                        try:
                            code = process.wait(timeout=capture_seconds)
                            raw_code = code
                            capture_status = 'complete' if code == 0 else 'failed'
                        except subprocess.TimeoutExpired:
                            stop_tree(process)
                            code, capture_status = 124, 'timeout'
                        capture = dict(status=capture_status, budget_seconds=capture_seconds,
                            seconds=time.perf_counter()-capture_start, verified_delivery=delivery)
                        break
                    if elapsed >= seconds:
                        raise subprocess.TimeoutExpired(command, seconds)
                    try:
                        code = process.wait(timeout=min(.1, seconds-elapsed))
                        raw_code = code
                        # Publication and a failed archive write can both occur
                        # between polls. Keep the real process code and inspect
                        # the finished delivery once more before classifying it.
                        delivery = confirmed_delivery(delivery_path)
                        if delivery is not None:
                            delivered_at = time.perf_counter()-start
                            completed_at = delivery['written_unix']-started_unix
                            if 0 <= completed_at <= seconds:
                                capture = dict(status='complete' if code == 0 else 'failed',
                                    budget_seconds=capture_seconds, seconds=None,
                                    timing_basis='child exited between polls; archive duration unknown',
                                    verified_delivery=delivery)
                            else:
                                # A zero child exit is not proof of an on-time
                                # drawing. Preserve it separately from admission.
                                code, deadline_missed = 124, True
                        break
                    except subprocess.TimeoutExpired:
                        pass
        except subprocess.TimeoutExpired:
            stop_tree(process)
            code = 124
            deadline_missed = True
        except BaseException:
            # Interrupting the driver must not leave its detached child tree
            # running into the next serial timing measurement.
            stop_tree(process)
            reader.join(timeout=5)
            raise
        reader.join(timeout=5)
        if reader.is_alive():
            raise RuntimeError('Owned process output did not close after process exit')
    result = {'exit_code': code, 'total_seconds': time.perf_counter()-start,
            'status': 'timeout' if code == 124 else 'failed' if code else 'exited',
            'first_legal_observed_seconds': first_legal[0] if first_legal else None,
            'first_legal_timing_basis': 'unbuffered post-validation candidate log; missing events remain unknown',
            'stage_events': events}
    if delivery_path is not None:
        result.update(generation_budget_seconds=seconds, delivery_observed_seconds=delivered_at,
                      delivery_completed_seconds=completed_at,
                      process_exit_code=raw_code,
                      generation_deadline_status=('exceeded' if deadline_missed else
                          'met' if capture is not None else 'not_observed'),
                      capture_finalization=capture or dict(status='not_observed'))
    return result


def prepare(args):
    for name in ('manifest', 'engine', 'output', 'standard'):
        setattr(args, name, getattr(args, name).resolve())
    if (args.output / 'protocol.json').exists():
        raise ValueError('Protocol already exists; refusing to replace a frozen experiment')
    sys.path.insert(0, str(args.engine))
    from netlist2schematic.netlist.netlist_core import parse_netlist
    from netlist2schematic.recognition.circuit_structures import analyze_structures
    manifest = read(args.manifest)
    inventories, inputs = {}, {}
    for case in manifest['cases']:
        folder = args.manifest.parent / case['folder']
        changed = [name for name, expected in case['files'].items() if file_hash(folder / name) != expected]
        if changed:
            raise ValueError('Frozen input changed: ' + case['tag'] + ' ' + repr(changed))
        devs = parse_netlist(folder / 'input.cir', cell=case.get('cell'))
        inventories[case['tag']] = devs
        inputs[case['tag']] = {'source': str(folder / 'input.cir'), 'sha256': file_hash(folder / 'input.cir'),
                              'cell': case.get('cell'), 'size_bin': case['size_bin']}
        save(args.output / 'relations' / (case['tag'] + '.json'), {
            'version': 'frozen-topology-evidence-v1', 'source_sha256': inputs[case['tag']]['sha256'],
            'devices': devs, 'structures': analyze_structures(devs),
            'audit_status': 'machine_evidence_requires_metric_coverage_audit'})
    groups, evidence = family_groups(manifest['cases'], inventories)
    split = split_groups(manifest['cases'], groups, args.seed)
    save(args.output / 'split.json', {**split, 'families': groups, 'family_evidence': evidence,
        'rule': 'R/L/C-type variants and at most one dangling R/L/C attachment, typed exact isomorphism',
        'limitation': 'Operational family definition; not a proof that all functional analogues are isolated'})
    relation_hashes = {p.name: file_hash(p) for p in sorted((args.output / 'relations').glob('*.json'))}
    protocol = {'version': 'n2s-rsi-experiment-v1', 'manifest': str(args.manifest),
        'manifest_sha256': file_hash(args.manifest), 'baseline_commit': args.commit,
        'baseline_engine': str(args.engine), 'code_files': engine_files(args.engine),
        'resources': resources(args.engine), 'inputs': inputs, 'split_sha256': file_hash(args.output / 'split.json'),
        'relations_sha256': relation_hashes, 'evaluator': str(args.standard), 'evaluator_sha256': file_hash(args.standard),
        'seconds': 120, 'seed': 20261029, 'iterations': 20000, 'concurrency': 1,
        'parameters': ['--time-seconds', '120', '--seed', '20261029', '--iterations', '20000',
                       '--formal-output', 'auto', '--formal-power-rails', 'auto', '--net-labels', 'off'],
        'environment': {'python': sys.version, 'executable': sys.executable,
                        'platform': platform.platform(), 'cpu': platform.processor(), 'logical_cpus': os.cpu_count()},
        'timing': 'owned CLI process start to exit; success additionally requires formal and native artifacts; verification recorded separately'}
    save(args.output / 'protocol.json', protocol)
    print(json.dumps({'split': split, 'families': len(groups), 'protocol': str(args.output / 'protocol.json')}, ensure_ascii=False))


def run_cases(args):
    args.experiment, args.engine = args.experiment.resolve(), args.engine.resolve()
    if args.supplement:
        args.supplement = args.supplement.resolve()
    protocol = read(args.experiment / 'protocol.json')
    split = read(args.experiment / 'split.json')
    for path, expected in [(Path(protocol['manifest']), protocol['manifest_sha256']),
                           (args.experiment / 'split.json', protocol['split_sha256']),
                           (Path(protocol['evaluator']), protocol['evaluator_sha256'])]:
        if file_hash(path) != expected:
            raise ValueError('Frozen experiment changed: ' + str(path))
    if resources(args.engine) != protocol['resources']:
        raise ValueError('Symbol resources differ from baseline')
    inputs = protocol['inputs']
    supplement = read(args.supplement) if args.supplement else None
    if supplement:
        if (supplement['main_manifest_sha256'] != protocol['manifest_sha256']
                or supplement['split_sha256'] != protocol['split_sha256']):
            raise ValueError('Supplement belongs to a different frozen split')
        inputs = {c['tag']: c for c in supplement['cases']}
        for c in supplement['cases']:
            for name, expected in c['files'].items():
                if file_hash(args.supplement.parent/c['folder']/name) != expected:
                    raise ValueError('Supplement source changed')
    tags = args.cases.split(',') if args.cases else list(inputs) if supplement else split[args.subset]
    if set(tags) & set(split['holdout']) and not args.final:
        raise ValueError('Holdout is reserved for --final evaluation')
    sys.path.insert(0, str(args.engine))
    codes = engine_files(args.engine)
    experiment_env = {'NETLIST2SCHEMATIC_RSI_RECOVERY': args.recovery_experiment,
                      'NETLIST2SCHEMATIC_RSI_POWER': args.power_experiment}
    if getattr(args, 'bridge_experiment', None) is not None:
        experiment_env['NETLIST2SCHEMATIC_RSI_BRIDGE'] = args.bridge_experiment
    if getattr(args, 'partial_experiment', None) is not None:
        experiment_env['NETLIST2SCHEMATIC_RSI_PARTIAL'] = args.partial_experiment
    if getattr(args, 'inline_experiment', None) is not None:
        experiment_env['NETLIST2SCHEMATIC_RSI_INLINE'] = args.inline_experiment
    if getattr(args, 'deferred_experiment', None) is not None:
        experiment_env['NETLIST2SCHEMATIC_RSI_DEFERRED'] = args.deferred_experiment
    if getattr(args, 'islands_experiment', None) is not None:
        experiment_env['NETLIST2SCHEMATIC_RSI_ISLANDS'] = args.islands_experiment
    if getattr(args, 'pure_experiment', None) is not None:
        experiment_env['NETLIST2SCHEMATIC_RSI_PURE'] = args.pure_experiment
    signature = digest({'code': codes, 'protocol': file_hash(args.experiment / 'protocol.json'),
                        'environment': experiment_env})
    for tag in tags:
        info = inputs[tag]
        if file_hash(info['source']) != info['sha256']:
            raise ValueError('Source changed: ' + tag)
        root = args.experiment / 'runs' / args.label / tag
        root.mkdir(parents=True, exist_ok=True)
        count = 1
        while (root / ('attempt-%02d' % count)).exists():
            count += 1
        output = root / ('attempt-%02d' % count)
        output.mkdir()
        command = [sys.executable, '-X', 'utf8', '-B', '-u', str(args.engine / 'run_flow.py'), info['source'],
                   *protocol['parameters'], '--out-dir', str(output)]
        if info['cell']:
            command += ['--cell', info['cell']]
        record = {'tag': tag, 'size_bin': info['size_bin'], 'label': args.label, 'attempt': count,
                  'signature': signature, 'code_files': codes, 'command': command, 'status': 'running',
                  'source_sha256': info['sha256'], 'output': str(output), 'started_unix': time.time()}
        record.update(experiment_env=experiment_env, source=info['source'],
                      supplement=str(args.supplement) if supplement else None,
                      supplement_sha256=file_hash(args.supplement) if supplement else None)
        save(output / 'experiment-record.json', record)
        print('START', args.label, tag, flush=True)
        record.update(execute_owned(command, args.engine, output / 'flow.log', protocol['seconds'], experiment_env))
        code = record['exit_code']
        if engine_files(args.engine) != codes or file_hash(info['source']) != info['sha256']:
            record['status'] = 'invalidated_by_input_or_code_change'
        elif code == 0 and (output / 'flow-result.json').is_file():
            flow = read(output / 'flow-result.json')
            record['flow_result'] = flow
            native = Path(flow.get('native_placement', ''))
            svg = Path(flow.get('display', {}).get('primary_svg', ''))
            if native.is_file() and svg.is_file():
                data = read(native)
                record.update(routing_stage=data.get('routing_stage'), metrics=data.get('metrics'),
                              quality=data.get('quality'), validation=data.get('validation'),
                              candidate_pipeline=data.get('candidate_pipeline'),
                              simplify=data.get('route_simplification'), placement=str(native), formal_svg=str(svg))
                if (flow.get('native_valid') and flow.get('display', {}).get('status') == 'valid'
                        and file_hash(native) == flow.get('native_sha256')
                        and file_hash(svg) == flow['display'].get('svg_sha256')):
                    record['status'] = 'complete_artifacts_pending_independent_audit'
        if (output / 'routing-diagnostics.json').is_file():
            record['failure'] = read(output / 'routing-diagnostics.json')
        timing = first_legal_timing(record)
        record['first_normal_candidate_observed_seconds'] = record.get('first_legal_observed_seconds')
        record['first_legal_observed_seconds'] = timing['seconds']
        record['first_legal_timing_basis'] = timing['reason']
        save(output / 'experiment-record.json', record)
        print('DONE', args.label, tag, record['status'], round(record['total_seconds'], 3), flush=True)


def main():
    parser = argparse.ArgumentParser(__doc__)
    sub = parser.add_subparsers(dest='mode', required=True)
    p = sub.add_parser('prepare')
    for name in ('manifest', 'engine', 'output', 'standard'):
        p.add_argument('--' + name, type=Path, required=True)
    p.add_argument('--commit', required=True)
    p.add_argument('--seed', default='rsi-eval100-family-split-v1')
    p = sub.add_parser('run')
    p.add_argument('--experiment', type=Path, required=True)
    p.add_argument('--engine', type=Path, required=True)
    p.add_argument('--label', required=True)
    p.add_argument('--subset', choices=('pilot', 'development', 'holdout'), default='pilot')
    p.add_argument('--cases')
    p.add_argument('--final', action='store_true')
    p.add_argument('--supplement', type=Path)
    p.add_argument('--recovery-experiment', choices=('off', 'keep-normal-success'), default='off')
    p.add_argument('--power-experiment', choices=('off', 'directional'), default='off')
    p.add_argument('--bridge-experiment', choices=('off', 'two-ended'))
    p.add_argument('--partial-experiment', choices=('off', 'known-modules'))
    p.add_argument('--inline-experiment', choices=('off', 'capacitive-taps'))
    p.add_argument('--deferred-experiment', choices=('off', 'flexible-core'))
    p.add_argument('--islands-experiment', choices=('off', 'separate'))
    p.add_argument('--pure-experiment', choices=('off', 'source-nodes'))
    args = parser.parse_args()
    (prepare if args.mode == 'prepare' else run_cases)(args)


if __name__ == '__main__':
    main()
