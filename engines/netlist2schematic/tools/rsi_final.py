"""One frozen paired evaluation; resume records, never retry failed circuits.

Only the outcome-blind pilot roster may reuse first baseline records. All other
baseline requests and all current requests execute once. A resumed interrupted
request requires an explicit failure record, not an automatic second attempt.
"""
from __future__ import annotations
import argparse
from pathlib import Path
import subprocess
import sys
import time

from rsi_experiment import digest, engine_files, file_hash, read, save


def validate_plan(experiment, plan, protocol):
    """Pin the roster before a resume can overwrite its progress evidence."""
    experiment = Path(experiment)
    split = read(experiment/'split.json')
    progress = experiment/'final-progress.json'
    if (file_hash(experiment/'protocol.json') != plan['protocol_sha256'] or
            file_hash(experiment/'split.json') != protocol['split_sha256'] or
            file_hash(experiment/'measurement-relations-v2/manifest.json') != plan['measurement_manifest_sha256'] or
            progress.exists() and read(progress)['plan_sha256'] != file_hash(experiment/'final-plan.json')):
        raise ValueError('Frozen final scope changed')
    rows = plan['cases']
    if (sorted(row['tag'] for row in rows) != sorted(protocol['inputs']) or
            set(split['development']) & set(split['holdout']) or
            set(split['development']) | set(split['holdout']) != set(protocol['inputs'])):
        raise ValueError('Final case roster differs from frozen protocol/split')
    for row in rows:
        tag = row['tag']
        expected_subset = 'holdout' if tag in split['holdout'] else 'development'
        if row['size_bin'] != protocol['inputs'][tag]['size_bin'] or row['subset'] != expected_subset:
            raise ValueError('Final subset/size assignment changed: ' + tag)


def validate_record(plan, entry, side, protocol, record):
    """Reject wrong flags, budgets, source, case, output directory and lineage."""
    item, tag = entry[side], entry['tag']
    info = protocol['inputs'][tag]
    engine = Path(plan['baseline_engine' if side == 'baseline' else 'engine'])
    path = Path(item['record'])
    if item['cached'] and file_hash(path) != item['cache_sha256']:
        raise ValueError('Cached record changed: ' + tag)
    codes = plan['code_files'][side]
    env = {'NETLIST2SCHEMATIC_RSI_RECOVERY':'keep-normal-success' if side == 'current' else 'off',
           'NETLIST2SCHEMATIC_RSI_POWER':'directional' if side == 'current' else 'off'}
    if (record['code_files'] != codes or record['tag'] != tag or record['label'] != item['label']
            or record['attempt'] != 1 or record['source_sha256'] != info['sha256']
            or file_hash(info['source']) != info['sha256']
            or Path(record['output']).resolve() != path.parent.resolve()):
        raise ValueError('Frozen request identity mismatch: ' + tag)
    signature_data = {'code':codes, 'protocol':plan['protocol_sha256']}
    if record.get('experiment_env') is None:
        # The first baseline pilot predates the two experiment flags. Its exact
        # record was bound at final-plan creation; the baseline code has neither
        # experimental branch. Do not extend this exception to new/resumed runs.
        if not (side == 'baseline' and item['cached'] and
                codes == protocol['code_files'] and file_hash(path) == item['cache_sha256']):
            raise ValueError('Missing experiment configuration: ' + tag)
    else:
        if record['experiment_env'] != env:
            raise ValueError('Experiment configuration mismatch: ' + tag)
        signature_data['environment'] = env
    if record['signature'] != digest(signature_data):
        raise ValueError('Frozen request signature mismatch: ' + tag)
    expected = [sys.executable, '-X', 'utf8', '-B', '-u', str(engine/'run_flow.py'),
                info['source'], *protocol['parameters'], '--out-dir', str(path.parent)]
    if info['cell']:
        expected += ['--cell',info['cell']]
    if record['command'] != expected:
        raise ValueError('Frozen request command mismatch: ' + tag)


def prepare(experiment, engine, commit):
    experiment, engine = Path(experiment).resolve(), Path(engine).resolve()
    target = experiment/'final-plan.json'
    if target.exists():
        raise ValueError('Final plan already frozen; use run to resume')
    protocol, split = read(experiment/'protocol.json'), read(experiment/'split.json')
    baseline = experiment/'baseline/engines/netlist2schematic'
    code = {'baseline': engine_files(baseline), 'current': engine_files(engine)}
    rows = []
    for tag, info in sorted(protocol['inputs'].items()):
        entry = {'tag': tag, 'size_bin': info['size_bin'],
                 'subset': 'holdout' if tag in split['holdout'] else 'development'}
        for side in ('baseline', 'current'):
            cached = side == 'baseline' and tag in split['pilot']
            label = 'baseline-pilot' if cached else 'final-' + side
            path = experiment/'runs'/label/tag/'attempt-01/experiment-record.json'
            if cached:
                record = read(path)
                if record['code_files'] != code[side] or record['source_sha256'] != info['sha256']:
                    raise ValueError('Pilot cache input/code mismatch: ' + tag)
                if record['status'] == 'running':
                    raise ValueError('Unfinished cache: ' + tag)
            entry[side] = {'label': label, 'record': str(path), 'cached': cached,
                           'cache_sha256': file_hash(path) if cached else None}
        rows.append(entry)
    plan = {'version': 'rsi-final-paired-v1', 'created_unix': time.time(),
            'protocol_sha256': file_hash(experiment/'protocol.json'),
            'measurement_manifest_sha256': file_hash(experiment/'measurement-relations-v2/manifest.json'),
            'engine': str(engine), 'baseline_engine': str(baseline), 'commit': commit,
            'code_files': code, 'cases': rows, 'seconds_per_request': protocol['seconds'],
            'policy': 'serial; first outcome only; both engines alternate first by case; holdout final only'}
    for entry in rows:
        if entry['baseline']['cached']:
            validate_record(plan, entry, 'baseline', protocol, read(entry['baseline']['record']))
    save(target, plan)
    return plan


def execute(experiment):
    experiment = Path(experiment).resolve()
    plan = read(experiment/'final-plan.json')
    protocol = read(experiment/'protocol.json')
    validate_plan(experiment, plan, protocol)
    here = Path(__file__).resolve().parent
    for i, entry in enumerate(plan['cases']):
        for side in (('baseline', 'current') if i % 2 == 0 else ('current', 'baseline')):
            engine = Path(plan['baseline_engine' if side == 'baseline' else 'engine'])
            if engine_files(engine) != plan['code_files'][side]:
                raise ValueError('Frozen runtime code changed: ' + side)
            item, tag = entry[side], entry['tag']
            record_path = Path(item['record'])
            if record_path.exists():
                record = read(record_path)
                if record['status'] == 'running':
                    raise ValueError('Interrupted request needs failure accounting: ' + str(record_path))
                if record['code_files'] != plan['code_files'][side]:
                    raise ValueError('Resume code mismatch')
                if item['cached'] and file_hash(record_path) != item['cache_sha256']:
                    raise ValueError('Cached record changed')
                validate_record(plan, entry, side, protocol, record)
            else:
                if item['cached']:
                    raise ValueError('Frozen cache missing')
                if record_path.parent.exists():
                    raise ValueError('Reserved first attempt needs explicit failure accounting: ' + str(record_path))
                command = [sys.executable, '-X', 'utf8', '-B', str(here/'rsi_experiment.py'), 'run',
                    '--experiment', str(experiment), '--engine', str(engine), '--label', item['label'],
                    '--cases', tag, '--final']
                if side == 'current':
                    command += ['--recovery-experiment', 'keep-normal-success', '--power-experiment', 'directional']
                subprocess.run(command, check=True)
                validate_record(plan, entry, side, protocol, read(record_path))
            subprocess.run([sys.executable, '-X', 'utf8', '-B', str(here/'rsi_measure.py'),
                '--experiment', str(experiment), '--validator-engine', plan['baseline_engine'],
                '--label', item['label'], '--record', str(record_path)], check=True)
        save(experiment/'final-progress.json', {'plan_sha256':file_hash(experiment/'final-plan.json'),
             'completed_pairs': i + 1, 'total_pairs': len(plan['cases']), 'last_tag': entry['tag'],
             'updated_unix': time.time(), 'complete': i + 1 == len(plan['cases'])})
        print('PAIR', i + 1, '/', len(plan['cases']), entry['tag'], flush=True)


def main():
    p = argparse.ArgumentParser(__doc__)
    p.add_argument('mode', choices=('prepare', 'run'))
    p.add_argument('--experiment', required=True, type=Path)
    p.add_argument('--engine', type=Path)
    p.add_argument('--commit')
    args = p.parse_args()
    if args.mode == 'prepare':
        if not args.engine or not args.commit:
            p.error('prepare requires --engine and --commit')
        prepare(args.experiment, args.engine, args.commit)
    else:
        execute(args.experiment)


if __name__ == '__main__':
    main()
