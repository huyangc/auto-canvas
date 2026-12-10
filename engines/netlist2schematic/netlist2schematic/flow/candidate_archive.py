"""Optional, non-searching snapshots of the actual candidate pipeline.

Only JSON is written during the request. Independent validation and rendering
of the two views happen afterwards, with their cost reported separately.
"""
from __future__ import annotations

from copy import deepcopy
from hashlib import sha256
import json
import os
from pathlib import Path
from time import perf_counter

from netlist2schematic.common.sa_common import resource_root


class CandidateArchive:
    def __init__(self, directory, source, cell, par, seed):
        self.directory = Path(directory).resolve()
        self.directory.mkdir(parents=True, exist_ok=False)
        self.source = Path(source).resolve()
        self.source_hash = sha256(self.source.read_bytes()).hexdigest()
        self.cell, self.par, self.seed = cell, par, seed
        self.seconds = 0.
        self.manifest = dict(format='schematic-candidate-archive-v1',
            source_netlist=str(self.source), source_sha256=self.source_hash, source_cell=cell,
            complete=False, selected_candidate=None, snapshots={},
            candidates={key: dict(candidate_id=key, status='not_run') for key in ('2', '3')},
            measurement_stage='same_request_actual_candidates', capture_seconds=0.)
        self._manifest()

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
        self._manifest()

    def _snapshot(self, result, identifier, stage):
        from netlist2schematic.flow.run_flow import _saved_positions
        from netlist2schematic.routing.directional_power import experimental_connections
        from netlist2schematic.routing.routing_rules import RoutingOptions
        placement, comps, nets, index, metadata, routed = result
        if routed[2].get('valid') is not True:
            raise ValueError('Cannot archive unverified wires as a successful candidate')
        if sha256(self.source.read_bytes()).hexdigest() != self.source_hash:
            raise ValueError('Source changed before candidate snapshot')
        data = deepcopy(metadata)
        data.pop('_candidate_cleanup', None)
        data.update(format_version=1, source_netlist=str(self.source), source_cell=self.cell,
            source_sha256=self.source_hash, analog_canvas_root=str(resource_root()), mode='layered',
            seed=self.seed, supply_marker_policy=self.par.CURRENT_POLICY,
            placement=_saved_positions(placement, comps), routes=dict(deepcopy(routed[0])),
            metrics=deepcopy(routed[1]), validation=deepcopy(routed[2]),
            candidate_archive=dict(candidate_id=identifier, stage=stage,
                independent_export_validation='pending', no_layout_or_route_replay=True))
        if hasattr(placement, 'column_x') and hasattr(placement, 'row_y'):
            data['layout_grid'] = dict(column_x=list(placement.column_x), row_y=list(placement.row_y))
        connections = getattr(placement, 'power_connections', None)
        if connections is not None:
            data['power_connections'] = deepcopy(connections)
        elif 'power_connections' not in data:
            connections = experimental_connections(self.par, nets, placement, index,
                RoutingOptions(**routed[2].get('parameters', {})))
            if connections is not None:
                data['power_connections'] = connections
                data['directional_power'] = dict(version='opposed-supply-exit-v1',
                    reason='legacy_supply_lead_opposes_real_pin', symbol_geometry_unchanged=True)
        name = f'candidate-{identifier}-{stage}-placement.json'
        return self._write(name, data)

    def record(self, result, record):
        started = perf_counter()
        identifier = record['candidate_id']
        self.manifest['candidates'][identifier] = deepcopy(record)
        if result is not None:
            self.manifest['snapshots'][identifier] = self._snapshot(result, identifier, 'routed')
        self.seconds += perf_counter() - started
        self._manifest()

    def complete(self, results, report):
        started = perf_counter()
        for row in results:
            _, placement, comps, nets, index, metadata, routed, _, identifier = row
            self.manifest['snapshots'][identifier] = self._snapshot(
                (placement, comps, nets, index, metadata, routed), identifier, 'selection')
        self.manifest.update(complete=True, selected_candidate=report['selected_candidate'],
            selection=deepcopy(report.get('selection')), pipeline=deepcopy(report),
            candidates={r['candidate_id']: deepcopy(r) for r in report['candidates']})
        for identifier in ('2', '3'):
            self.manifest['candidates'].setdefault(identifier, dict(candidate_id=identifier, status='not_run'))
        self.seconds += perf_counter() - started
        self._manifest()
