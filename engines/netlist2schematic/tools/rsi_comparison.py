"""Keep the frozen full decision separate from incomplete measured evidence.

The caller supplies a hash-verified frozen decision module and independently
validated audits. No policy, tolerance or human preference is fitted here.
"""
from __future__ import annotations

from copy import deepcopy
from hashlib import sha256
from math import isclose, isfinite
from pathlib import Path
from types import ModuleType

from rsi_experiment import digest, file_hash, read

VERSION = 'frozen-and-supported-comparison-v1'
WIRE_FIELDS = {'wire_length_h': 'visible_length_h',
               'wire_bends': 'corner_count', 'wire_crossings': 'crossing_count'}


def frozen_case_scope(experiment, tag, unit_h=40):
    """The audit's case identity includes the frozen relation payload, not its label."""
    experiment = Path(experiment)
    manifest_path = experiment/'measurement-relations-v2/manifest.json'
    manifest = read(manifest_path)
    protocol_hash = file_hash(experiment/'protocol.json')
    name = str(tag)+'.json'
    if Path(name).name != name or name not in manifest['relations']:
        raise ValueError('Unknown frozen measurement case')
    relation = experiment/'measurement-relations-v2'/name
    if (protocol_hash != manifest['source_protocol_sha256']
            or file_hash(relation) != manifest['relations'][name]):
        raise ValueError('Frozen case measurement scope changed')
    if unit_h != 40:
        raise ValueError('Frozen native adapter requires H=40')
    return digest(dict(protocol=protocol_hash, measurement_manifest=file_hash(manifest_path),
                       relations=file_hash(relation), unit_h=unit_h))


def load_comparison_lock(experiment, lock_path=None):
    """Load a separately versioned lock; never derive trust from current outputs."""
    experiment = Path(experiment)
    path = Path(lock_path) if lock_path else experiment / 'evaluation-lock.json'
    if not path.is_file():
        raise ValueError('A frozen evaluation-lock.json is required before comparison')
    lock = read(path)
    if lock.get('version') not in ('rsi-comparison-lock-v1', 'rsi-comparison-lock-v2'):
        raise ValueError('Unsupported frozen comparison lock')
    if lock['protocol_sha256'] != file_hash(experiment / 'protocol.json'):
        raise ValueError('Frozen comparison protocol changed')
    if lock['measurement_manifest_sha256'] != file_hash(
            experiment / 'measurement-relations-v2/manifest.json'):
        raise ValueError('Frozen measurement manifest changed')
    return lock


def anchor_identity(summary):
    """Pin the baseline record set even when summaries compare different winners."""
    identities = {}
    for row in summary['cases']:
        if row['tag'] in identities:
            raise ValueError('Duplicate round-zero case')
        side = row['base']
        if not side.get('record_sha256') or not side.get('audit_status'):
            raise ValueError('Round-zero record identity is missing')
        identities[row['tag']] = {key: side.get(key) for key in (
            'record_sha256', 'audit_status', 'native_sha256', 'svg_sha256')}
    return digest(identities)


def load_frozen_anchor(experiment, anchor_path, lock_path=None):
    lock = load_comparison_lock(experiment, lock_path)
    anchor = read(anchor_path)
    if anchor_identity(anchor) != lock['round_zero_records_sha256']:
        raise ValueError('Round-zero baseline records differ from the frozen lock')
    audits = lock.get('round_zero_audits_sha256')
    if not isinstance(audits, dict) or set(audits) != {row['tag'] for row in anchor['cases']}:
        raise ValueError('Immutable round-zero audit hashes are required')
    for row in anchor['cases']:
        path = Path(row['base']['record']).with_name('independent-audit.json')
        if file_hash(path) != audits[row['tag']]:
            raise ValueError('Round-zero audit measurements changed: ' + row['tag'])
    return anchor


def load_frozen_decision(experiment):
    """Reject changed policies/formulas before executing an evaluation module."""
    experiment = Path(experiment)
    load_comparison_lock(experiment)
    protocol = read(experiment / 'protocol.json')
    manifest = read(experiment / 'measurement-relations-v2/manifest.json')
    if manifest['source_protocol_sha256'] != file_hash(experiment / 'protocol.json'):
        raise ValueError('Frozen measurement protocol changed')
    standard = Path(protocol['evaluator']).resolve()
    path = standard.with_name('decision.py')
    frozen = {Path(name).resolve(): checksum
              for name, checksum in manifest['evaluator_files'].items()}
    if standard not in frozen or path not in frozen:
        raise ValueError('Frozen standard and decision identities are required')
    if file_hash(standard) != protocol['evaluator_sha256']:
        raise ValueError('Frozen standard changed')
    verified_source = None
    for name, expected in frozen.items():
        contents = name.read_bytes()
        if sha256(contents).hexdigest() != expected:
            raise ValueError('Frozen measurement file changed: ' + str(name))
        if name == path:
            verified_source = contents
    # Execute the exact verified bytes. Import loaders may use a stale .pyc
    # with the same timestamp/size, or write into the frozen evidence directory.
    module = ModuleType('verified_rsi_decision')
    module.__file__ = str(path)
    exec(compile(verified_source, str(path), 'exec'), module.__dict__)
    return module


def _unknown(reason):
    return dict(classification='unknown', reason=reason, better=[], worse=[],
                deltas={}, review_flags=[])


def compare_readability(decision, baseline, candidate, round_zero):
    """One authoritative full verdict; never substitute missing metrics."""
    if not all(isinstance(record, dict) for record in (baseline, candidate, round_zero)):
        return _unknown('Missing normalized-scene coverage; partial metrics are separate')
    return decision.compare(baseline, candidate, round_zero)


def _wire_vector(audit, unit_h):
    wires = audit.get('wire_research') or {}
    summary = wires.get('selected_summary') or {}
    if not wires:
        return None
    if (wires.get('format') != 'visible-wire-features-v1'
            or wires.get('unit_h') != unit_h or wires.get('non_through_contacts')):
        raise ValueError('Incompatible frozen wire units or invalid contacts')
    nets = wires.get('selected_nets')
    if not isinstance(nets, list) or len(nets) != len(set(nets)):
        raise ValueError('Frozen signal-net scope is missing or duplicated')
    values = {name: summary.get(field) for name, field in WIRE_FIELDS.items()}
    if any(type(value) not in (int, float) or not isfinite(value) or value < 0
           for value in values.values()):
        raise ValueError('Invalid independently measured wire vector')
    raw = summary.get('visible_length')
    if (type(raw) not in (int, float) or not isfinite(raw)
            or not isclose(raw / unit_h, values['wire_length_h'], abs_tol=1e-8)):
        raise ValueError('Raw signal length and fixed-H length disagree')
    return set(nets), values


def compare_audits(decision, baseline, candidate, round_zero, *, scope_hash, unit_h):
    """Compare one exact circuit under three already-verified request scopes.

    unit_h comes from the frozen library/adapter, not a candidate's canvas.
    Native routing metrics remain native; only frozen wire_research supplies
    normalized fallback evidence, and only in the partial evidence report.
    """
    if not scope_hash or type(unit_h) not in (int, float) or not isfinite(unit_h) or unit_h <= 0:
        raise ValueError('Trusted comparison scope and fixed library H are required')
    audits = (baseline, candidate, round_zero)
    if any(a.get('status') != 'valid' for a in audits):
        return dict(version=VERSION, formal=dict(classification='invalid',
                    reason='Independent native/formal validation required', review_flags=[]),
                    supported=dict(classification='unavailable', automatic_promotion=False))
    records = [audit.get('readability') for audit in audits]
    scopes = {record.get('scope_hash') for record in records if record is not None}
    if scopes and scopes != {scope_hash}:
        raise ValueError('Input/evaluator/relation/style scope mismatch')
    formal = compare_readability(decision, *records)
    views = []
    for audit, record in zip(audits, records):
        view = deepcopy(record) if record is not None else dict(
            validated=True, metrics={}, relation_values={}, canvas_area=audit.get('canvas_area'))
        view['scope_hash'] = scope_hash
        views.append(view)
    wire_vectors = [_wire_vector(audit, unit_h) for audit in audits]
    if all(vector is not None for vector in wire_vectors):
        if any(vector[0] != wire_vectors[0][0] for vector in wire_vectors):
            raise ValueError('Signal-net scope differs across comparison anchors')
        for view, vector in zip(views, wire_vectors):
            for name, value in vector[1].items():
                old = view['metrics'].get(name, {})
                if old.get('state') == 'measured':
                    if not isclose(old['value'], value, abs_tol=1e-8):
                        raise ValueError('Normalized-scene and wire-only measurements disagree')
                else:
                    view['metrics'][name] = dict(state='measured', value=value,
                                                source='frozen_wire_research_only')
    observed = decision.compare(*views)
    if observed['classification'] == 'invalid':
        label = 'unavailable'
    elif observed['better'] and observed['worse']:
        label = 'tradeoff'
    elif observed['better']:
        label = 'improvement_only'
    elif observed['worse']:
        label = 'regression_only'
    elif observed['deltas']:
        label = 'within_resolution'
    else:
        label = 'unavailable'
    supported = dict(classification=label, better=observed['better'], worse=observed['worse'],
        deltas=observed['deltas'], unknown=observed['unknown'],
        review_flags=observed['review_flags'], automatic_promotion=False,
        interpretation='Measured evidence only; never a complete aesthetic verdict')
    return dict(version=VERSION, formal=formal, supported=supported,
        unit_h=unit_h, units={name: rule['kind'] for name, rule in decision.POLICY['active_metrics'].items()},
        identical_svg=bool(baseline.get('formal_svg_sha256') and
                           baseline['formal_svg_sha256'] == candidate.get('formal_svg_sha256')))
