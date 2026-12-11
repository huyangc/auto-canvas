"""Bounded current-default requests and image pairs for the layout/routing goal.

Reuses the frozen protocol and independent validator. Labels are single-use;
published historical batches are never opened for generation.
"""
import argparse
import base64
from html import escape
import json
from pathlib import Path
import subprocess
import sys
import time

from rsi_experiment import (capture_delivery_valid, digest, engine_files, execute_owned, file_hash,
                            first_legal_timing, read, resources, save)

FOLDER = 'layout-routing-20261209'


def protocol_at(experiment):
    protocol = read(experiment / 'protocol.json')
    for key in ('manifest', 'evaluator'):
        if file_hash(protocol[key]) != protocol[key + '_sha256']:
            raise ValueError('Frozen input changed: ' + key)
    return protocol


def frozen_inputs(protocol, supplement=None):
    if not supplement:
        return protocol['inputs']
    supplement = Path(supplement)
    data = read(supplement)
    if (data['main_manifest_sha256'] != protocol['manifest_sha256']
            or data['split_sha256'] != protocol['split_sha256']):
        raise ValueError('Supplement belongs to a different frozen regression')
    inputs = {}
    for case in data['cases']:
        if case['tag'] in inputs or case['tag'] in protocol['inputs']:
            raise ValueError('Supplement tags must be unique and distinct from the main set')
        for name, expected in case['files'].items():
            if file_hash(supplement.parent/case['folder']/name) != expected:
                raise ValueError('Frozen supplement changed: ' + name)
        if file_hash(case['source']) != case['sha256']:
            raise ValueError('Supplement source changed')
        inputs[case['tag']] = case
    return inputs


def run(args):
    exp, engine = args.experiment.resolve(), args.engine.resolve()
    protocol = protocol_at(exp)
    if resources(engine) != protocol['resources']:
        raise ValueError('Frozen symbols changed')
    supplement = args.supplement.resolve() if getattr(args, 'supplement', None) else None
    inputs = frozen_inputs(protocol, supplement)
    supplement_hash = file_hash(supplement) if supplement else None
    tags = list(inputs) if args.cases == 'all' else args.cases.split(',')
    if len(tags) != len(set(tags)) or any(t not in inputs for t in tags):
        raise ValueError('Cases must be a unique subset of the frozen roster')
    if not args.label.startswith('layout-routing-') or Path(args.label).name != args.label:
        raise ValueError('Use a new layout-routing- label')
    if args.production_defaults and args.env:
        raise ValueError('Default-entry proof must not explicitly select a strategy')
    flags = {} if args.production_defaults else {'NETLIST2SCHEMATIC_RSI_DEFAULTS': 'on'}
    for value in args.env:
        key, mode = value.split('=', 1)
        if not key.startswith('NETLIST2SCHEMATIC_RSI_'):
            raise ValueError('Only explicit RSI experiment overrides are supported')
        flags[key] = mode
    code = engine_files(engine)
    root = exp / 'runs' / args.label
    root.mkdir(parents=True, exist_ok=False)
    capture = bool(getattr(args, 'capture_candidates', False))
    plan = dict(version='layout-routing-requests-v1', engine=str(engine), code_files=code,
                environment=flags, production_defaults=args.production_defaults,
                cases=tags, protocol_sha256=file_hash(exp/'protocol.json'),
                supplement=str(supplement) if supplement else None, supplement_sha256=supplement_hash,
                interpretation='Previously seen regression; explicit strategy overrides are not default-entry proof')
    if capture:
        plan['candidate_capture'] = 'same_request_json_snapshots'
    save(root / 'request-plan.json', plan)
    sys.path.insert(0, str(engine))
    for tag in tags:
        info = inputs[tag]
        if supplement and file_hash(supplement) != supplement_hash:
            raise ValueError('Frozen supplement roster changed')
        if engine_files(engine) != code or file_hash(info['source']) != info['sha256']:
            raise ValueError('Runtime or source changed before request')
        output = root / tag / 'attempt-01'
        output.mkdir(parents=True, exist_ok=False)
        command = [sys.executable, '-X', 'utf8', '-B', '-u', str(engine/'run_flow.py'),
                   info['source'], *protocol['parameters'], '--out-dir', str(output)]
        if info['cell']:
            command += ['--cell', info['cell']]
        if capture:
            command += ['--capture-candidates']
        record = dict(tag=tag, size_bin=info['size_bin'], label=args.label, attempt=1,
                      code_files=code, command=command, status='running', source=info['source'],
                      source_sha256=info['sha256'], output=str(output), started_unix=time.time(),
                      experiment_env=flags, production_defaults=args.production_defaults,
                      supplement=str(supplement) if supplement else None, supplement_sha256=supplement_hash,
                      signature=digest(dict(code=code, protocol=plan['protocol_sha256'], environment=flags,
                                            production_defaults=args.production_defaults, supplement=supplement_hash)))
        save(output/'experiment-record.json', record)
        print('START', args.label, tag, flush=True)
        record.update(execute_owned(command, engine, output/'flow.log', protocol['seconds'], flags,
                                    production_defaults=args.production_defaults,
                                    delivery_path=output/'flow-result.json' if capture else None))
        if engine_files(engine) != code or file_hash(info['source']) != info['sha256']:
            record['status'] = 'invalidated_by_input_or_code_change'
        elif (record['exit_code'] == 0 or capture_delivery_valid(record)) and (output/'flow-result.json').is_file():
            flow = read(output/'flow-result.json')
            native = Path(flow.get('native_placement', ''))
            svg = Path(flow.get('display', {}).get('primary_svg', ''))
            record['flow_result'] = flow
            if native.is_file() and svg.is_file():
                data = read(native)
                record.update(placement=str(native), formal_svg=str(svg),
                    routing_stage=data.get('routing_stage'), metrics=data.get('metrics'),
                    quality=data.get('quality'), validation=data.get('validation'),
                    candidate_pipeline=data.get('candidate_pipeline'), simplify=data.get('route_simplification'))
                if (flow.get('native_valid') and flow.get('display', {}).get('status') == 'valid'
                        and file_hash(native) == flow.get('native_sha256')
                        and file_hash(svg) == flow['display'].get('svg_sha256')):
                    record['status'] = 'complete_artifacts_pending_independent_audit'
        if (output/'routing-diagnostics.json').is_file():
            record['failure'] = read(output/'routing-diagnostics.json')
        archive=output/'candidates/manifest.json'
        if capture and archive.is_file():
            # Captured by the owning request, then covered by the independent
            # audit's record digest. Never backfill this proof for old runs.
            record['candidate_archive']=dict(path=str(archive),sha256=file_hash(archive),
                origin='captured_after_owned_request_exit')
        timing = first_legal_timing(record)
        record['first_normal_candidate_observed_seconds'] = record.get('first_legal_observed_seconds')
        record['first_legal_observed_seconds'] = timing['seconds']
        record['first_legal_timing_basis'] = timing['reason']
        save(output/'experiment-record.json', record)
        # The validator imports the original frozen engine in a separate process.
        result = subprocess.run([sys.executable, '-X', 'utf8', '-B', str(Path(__file__).with_name('rsi_measure.py')),
            '--experiment', str(exp), '--validator-engine', protocol['baseline_engine'],
            '--label', args.label, '--record', str(output/'experiment-record.json')],
            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, encoding='utf8')
        (output/'audit.log').write_text(result.stdout, encoding='utf8')
        audit_path = output/'independent-audit.json'
        audit = read(audit_path) if audit_path.exists() else dict(status='audit_incomplete')
        print('DONE', args.label, tag, record['status'], audit['status'],
              round(record['total_seconds'], 3), record.get('metrics'), flush=True)
        if result.returncode:
            raise RuntimeError('Independent audit process failed; inspect ' + str(output/'audit.log'))


def report(args):
    exp = args.experiment.resolve()
    protocol = protocol_at(exp)
    if Path(args.name).name != args.name or args.name in ('.', '..'):
        raise ValueError('Use a new single-directory report name')
    first, second = args.labels.split(',')
    plans = [read(exp/'runs'/label/'request-plan.json') for label in (first, second)]
    if plans[0]['cases'] != plans[1]['cases']:
        raise ValueError('Comparison needs the same ordered case list')
    if plans[0].get('supplement_sha256') != plans[1].get('supplement_sha256'):
        raise ValueError('Comparison needs the same supplement roster')
    supplement = plans[0].get('supplement')
    if supplement and file_hash(supplement) != plans[0]['supplement_sha256']:
        raise ValueError('Frozen supplement changed')
    inputs = frozen_inputs(protocol, supplement)
    target = exp/FOLDER/args.name
    target.mkdir(parents=True, exist_ok=False)
    rows, html = [], ['<!doctype html><meta charset="utf-8"><title>布局与布线对照</title>',
        '<style>body{font:16px system-ui;margin:24px;color:#18232b}main{display:grid;grid-template-columns:repeat(3,1fr);gap:16px}img{width:100%;height:600px;object-fit:contain}article{border:1px solid #aaa;padding:12px}pre{white-space:pre-wrap}section{margin-bottom:36px}</style>',
        '<h1>布局与布线：GT／本轮起点／新策略</h1><p>独立完整验收；未知指标不计零。图形仅作对照，未作为算法输入。</p>']
    def image(path):
        return '<img src="data:image/svg+xml;base64,'+base64.b64encode(Path(path).read_bytes()).decode()+'">'
    for tag in plans[0]['cases']:
        sides = []
        for label in (first, second):
            path = exp/'runs'/label/tag/'attempt-01/experiment-record.json'
            record, audit = read(path), read(path.with_name('independent-audit.json'))
            if audit.get('record_sha256') != file_hash(path):
                raise ValueError('Stale audit: ' + str(path))
            if audit['status'] == 'valid' and (audit['native_sha256'] != file_hash(record['placement'])
                    or audit['formal_svg_sha256'] != file_hash(record['formal_svg'])):
                raise ValueError('Saved result changed')
            sides.append(dict(record=str(path), record_sha256=file_hash(path), audit=audit,
                seconds=record['total_seconds'], stage=record.get('routing_stage'),
                metrics=record.get('metrics'), formal_svg=record.get('formal_svg')))
        rows.append(dict(tag=tag, baseline=sides[0], current=sides[1]))
        html.append('<section><h2>'+escape(tag)+'</h2><main><article>GT'+image(Path(inputs[tag]['source']).with_name('gt.svg'))+'</article>')
        for title, side in zip(('冻结参照', '新策略'), sides):
            description=dict(status=side['audit']['status'],seconds=round(side['seconds'],2),
                             stage=side['stage'],metrics=side['metrics'])
            html.append('<article><b>'+title+'</b><pre>'+escape(json.dumps(description,ensure_ascii=False,indent=2))+'</pre>')
            if side['audit']['status'] == 'valid':
                html.append(image(side['formal_svg']))
            html.append('</article>')
        html.append('</main></section>')
    save(target/'comparison.json', dict(labels=[first,second],cases=rows))
    (target/'index.html').write_text(''.join(html), encoding='utf8')
    print(target/'index.html')


def main():
    parser=argparse.ArgumentParser(__doc__)
    sub=parser.add_subparsers(dest='mode',required=True)
    p=sub.add_parser('run')
    p.add_argument('--experiment',type=Path,required=True)
    p.add_argument('--engine',type=Path,required=True)
    p.add_argument('--label',required=True)
    p.add_argument('--cases',required=True)
    p.add_argument('--supplement',type=Path)
    p.add_argument('--env',action='append',default=[])
    p.add_argument('--capture-candidates', action='store_true',
                   help='Archive same-request candidate 2/3 for later independent review')
    p.add_argument('--production-defaults',action='store_true',
                   help='Run the ordinary entry with no RSI environment flags at all')
    p=sub.add_parser('report')
    p.add_argument('--experiment',type=Path,required=True)
    p.add_argument('--labels',required=True)
    p.add_argument('--name',required=True)
    args=parser.parse_args()
    (run if args.mode=='run' else report)(args)


if __name__ == '__main__':
    main()
