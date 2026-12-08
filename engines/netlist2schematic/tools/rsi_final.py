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


def prepare(experiment, engine, commit):
    experiment, engine = Path(experiment), Path(engine).resolve()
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
    save(target, plan)
    return plan


def execute(experiment):
    experiment = Path(experiment)
    plan = read(experiment/'final-plan.json')
    if (file_hash(experiment/'protocol.json') != plan['protocol_sha256'] or
            file_hash(experiment/'measurement-relations-v2/manifest.json') != plan['measurement_manifest_sha256']):
        raise ValueError('Frozen final scope changed')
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
            else:
                if item['cached']:
                    raise ValueError('Frozen cache missing')
                command = [sys.executable, '-X', 'utf8', '-B', str(here/'rsi_experiment.py'), 'run',
                    '--experiment', str(experiment), '--engine', str(engine), '--label', item['label'],
                    '--cases', tag, '--final']
                if side == 'current':
                    command += ['--recovery-experiment', 'keep-normal-success', '--power-experiment', 'directional']
                subprocess.run(command, check=True)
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
