"""Optional, non-searching snapshots of the actual candidate pipeline.

Search only retains in-memory evidence. JSON is flushed after delivery (or a
reported failure); validation and rendering of both views happen separately.
"""
from __future__ import annotations

from copy import deepcopy
from hashlib import sha256
import json
import os
import sys
from pathlib import Path
from time import perf_counter

from netlist2schematic.common.sa_common import resource_root


class CandidateArchive:
    def flush_after_error(self, error):
        """Optional evidence I/O must not replace the primary flow failure."""
        try:
            self.flush()
        except Exception as archive_error:
            message = f'Candidate archive could not be saved: {archive_error}'
            if hasattr(error, 'add_note'):
                error.add_note(message)
            print(message, file=sys.stderr, flush=True)

    def __init__(self, directory, source, cell, par, seed):
        self.directory = Path(directory).resolve()
        if self.directory.exists():
            raise FileExistsError(self.directory)
        self.source = Path(source).resolve()
        self.source_hash = sha256(self.source.read_bytes()).hexdigest()
        self.cell, self.par, self.seed = cell, par, seed
        self.resource = str(resource_root())
        self.supply_policy = getattr(par, 'CURRENT_POLICY', None)
        self._pending = {}
        self._flushed = False
        self.seconds = 0.
        self.manifest = dict(format='schematic-candidate-archive-v1',
            source_netlist=str(self.source), source_sha256=self.source_hash, source_cell=cell,
            complete=False, selected_candidate=None, snapshots={},
            candidates={key: dict(candidate_id=key, status='not_run') for key in ('2', '3')},
            measurement_stage='same_request_actual_candidates', capture_seconds=0.,
            capture_policy='deferred_io_after_delivery',
            capture_seconds_basis='memory_freeze_and_snapshot_io_excluding_final_manifest_write',
            interruption_note='A hard-killed process may have no archive; absence is unknown, not not_run')

    def _write(self, name, data):
        path = self.directory / name
        temporary = path.with_suffix(path.suffix + '.tmp')
        temporary.write_text(json.dumps(data, ensure_ascii=False, indent=2, allow_nan=False) + '\n',
                             encoding='utf-8', newline='\n')
        os.replace(temporary, path)
        return dict(path=str(path), sha256=sha256(path.read_bytes()).hexdigest())

    def _manifest(self):
        self.manifest['capture_seconds'] = self.seconds
        self._write('manifest.json', self.manifest)

    def begin(self, identifier):
        self.manifest['candidates'][identifier] = dict(candidate_id=identifier, status='running')

    def _snapshot(self, result, identifier, stage):
        from netlist2schematic.flow.candidate_state import snapshot
        data = snapshot(result, self.source, self.cell, self.par, self.seed, identifier, stage,
                        source_hash=self.source_hash, resource=self.resource, supply_policy=self.supply_policy)
        name = f'candidate-{identifier}-{stage}-placement.json'
        return self._write(name, data)

    def record(self, result, record):
        started = perf_counter()
        identifier = record['candidate_id']
        self.manifest['candidates'][identifier] = deepcopy(record)
        if result is not None:
            # The pipeline passes its existing detached result, not the mutable
            # normal() return. Do not serialize or write between candidates.
            self._pending[identifier] = (result, 'routed')
        self.seconds += perf_counter() - started

    def complete(self, results, report):
        started = perf_counter()
        for row in results:
            _, placement, comps, nets, index, metadata, routed, _, identifier = row
            # Final publication may attach metadata to placement objects. Freeze
            # the selection state before that happens, after all searches end.
            self._pending[identifier] = (deepcopy(
                (placement, comps, nets, index, metadata, routed)), 'selection')
        self.manifest.update(complete=True, selected_candidate=report['selected_candidate'],
            selection=deepcopy(report.get('selection')), pipeline=deepcopy(report),
            candidates={r['candidate_id']: deepcopy(r) for r in report['candidates']})
        for identifier in ('2', '3'):
            self.manifest['candidates'].setdefault(identifier, dict(candidate_id=identifier, status='not_run'))
        self.seconds += perf_counter() - started

    def flush(self):
        """Persist once, after optimization and all budgeted rendering finish."""
        if self._flushed:
            return
        started = perf_counter()
        self.directory.mkdir(parents=True, exist_ok=False)
        for identifier, (result, stage) in self._pending.items():
            self.manifest['snapshots'][identifier] = self._snapshot(result, identifier, stage)
        self.seconds += perf_counter() - started
        self._manifest()
        self._flushed = True
        self._pending.clear()
