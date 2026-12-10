"""Pin an interrupted batch continuation without best-of-run substitution."""
from pathlib import Path
from math import isfinite

from rsi_experiment import file_hash, read


INTERRUPTED = 'interrupted_without_complete_delivery'


def _pin(path):
    return dict(path=str(path), sha256=file_hash(path))


def _checked(item):
    path = Path(item['path'])
    if file_hash(path) != item['sha256']:
        raise ValueError('Continuation evidence changed: ' + str(path))
    return path, read(path)


def assemble(experiment, labels):
    """Select the first non-interrupted request; failed requests are retained."""
    experiment = Path(experiment)
    if not labels or len(labels) != len(set(labels)):
        raise ValueError('Unique ordered request labels required')
    plans = [experiment/'runs'/label/'request-plan.json' for label in labels]
    loaded = [read(path) for path in plans]
    first = loaded[0]
    tags = first['cases']
    if len(tags) != len(set(tags)):
        raise ValueError('Duplicate case in first request plan')
    identity = ('code_files', 'environment', 'production_defaults', 'protocol_sha256',
                'supplement_sha256', 'candidate_capture')
    for plan in loaded:
        if (any(plan.get(key) != first.get(key) for key in identity)
                or plan['protocol_sha256'] != file_hash(experiment/'protocol.json')
                or not set(plan['cases']) <= set(tags)):
            raise ValueError('Continuation must retain runtime, strategy and protocol')
    cases, interrupted = {}, []
    for tag in tags:
        requests = []
        previous_start = float('-inf')
        for label, plan in zip(labels, loaded):
            if tag not in plan['cases']:
                continue
            path = experiment/'runs'/label/tag/'attempt-01/experiment-record.json'
            if not path.exists():  # Request never started before the process stopped.
                continue
            record = read(path)
            if (record['tag'] != tag or record['code_files'] != first['code_files']
                    or record.get('experiment_env') != first['environment']
                    or record.get('production_defaults') != first['production_defaults']):
                raise ValueError('Continuation request differs from its plan: ' + tag)
            started = record.get('started_unix')
            if (isinstance(started, bool) or not isinstance(started, (int, float))
                    or not isfinite(started) or started <= previous_start):
                raise ValueError('Continuation requests lack strict chronological order: ' + tag)
            previous_start = started
            requests.append((path, record))
        # Check every timestamp before taking the first completed request.
        # Otherwise an argument-order mistake can hide a previous failure.
        for path, record in requests:
            if record['status'] == INTERRUPTED:
                proof = path.with_name('interruption.json')
                evidence = read(proof)
                original = evidence.get('original_record', {})
                if (original.get('status') != 'running' or original.get('tag') != tag
                        or original.get('code_files') != record['code_files']
                        or not evidence.get('evidence')
                        or path.with_name('flow-result.json').exists()
                        or record.get('exit_code') is not None):
                    raise ValueError('Interrupted request lacks terminal-process evidence: ' + tag)
                interrupted.append(dict(tag=tag, record=_pin(path), evidence=_pin(proof)))
                continue
            if record['status'] == 'running':
                raise ValueError('Request still running: ' + tag)
            cases[tag] = _pin(path)
            break
        if tag not in cases:
            raise ValueError('No completed request, including failures, for ' + tag)
    return dict(version='layout-continuation-roster-v1',
                protocol_sha256=file_hash(experiment/'protocol.json'),
                labels=labels, plans=[_pin(path) for path in plans],
                cases=cases, interruptions=interrupted)


def records(experiment, roster_path):
    """Reconstruct chronological selection so later successes cannot hide failures."""
    roster = read(roster_path)
    if roster.get('version') != 'layout-continuation-roster-v1':
        raise ValueError('Unsupported continuation roster')
    for item in roster['plans']:
        _checked(item)
    for item in roster['cases'].values():
        _checked(item)
    for item in roster['interruptions']:
        _checked(item['record'])
        _checked(item['evidence'])
    if assemble(experiment, roster['labels']) != roster:
        raise ValueError('Continuation roster differs from first completed requests')
    return {tag: Path(item['path']) for tag, item in roster['cases'].items()}, roster
