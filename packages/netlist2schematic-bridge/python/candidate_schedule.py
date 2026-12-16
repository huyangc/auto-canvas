"""Write request-local fallback geometry without directing engine scheduling."""
from __future__ import annotations

import json
from time import perf_counter

from drafts import make_draft, selection_key, write_atomic
from engine_export import export_context


class Checkpoints:
    def __init__(self, folder, profile, par, deadline, check_source):
        self.folder = folder
        self.profile = profile
        self.par = par
        self.deadline = deadline
        self.check_source = check_source
        self.events = []

    def reserve_finish(self, seconds):
        self.deadline = min(self.deadline, perf_counter() + max(0., seconds))

    def selected(self, identifier):
        write_atomic(self.folder / 'flow-selection.json', dict(
            selected_candidate=str(identifier), source_hash=self.profile['source']['sha256']))

    def __call__(self, identifier, *, rows=None, result=None):
        from netlist2schematic.routing.orthogonal_router import RoutingFailure
        from netlist2schematic.routing.routing_rules import RoutingOptions

        # Reference and composition are eligible only as verified final
        # selections. Never turn either into a draft or an ad-hoc alternate.
        if identifier not in ('2', '3') or perf_counter() >= self.deadline:
            return
        self.check_source()
        if result is not None:
            placement, comps, nets, index, metadata, routed = result
            if not routed[2].get('valid'):
                raise ValueError('Unverified candidate result')
            payload = export_context(self.par, placement, comps, nets, index, *routed,
                                     self.profile, RoutingOptions(), metadata)
            payload['validation'].update(geometry_valid=True, complete=True)
            payload.update(result_kind='complete', selected_candidate=identifier)
            self.write(identifier, payload)
            return

        deadline = min(self.deadline, perf_counter() + 2)
        poses = [row for row in rows or [] if row.get('context') is not None
                 and str(row.get('candidate_id')) == identifier]
        poses.sort(key=lambda row: -len((row.get('checkpoint') or {}).get('completed', {})))
        for row in poses[:4]:
            if perf_counter() >= deadline:
                break
            try:
                draft = make_draft(self.par, row['context'], row.get('checkpoint'), self.profile,
                                   row.get('options') or RoutingOptions(), identifier, deadline=deadline)
            except (ValueError, KeyError, RoutingFailure) as error:
                self.events.append(dict(candidate_id=identifier, stage='draft_checkpoint_rejected',
                                        message=str(error)))
                continue
            self.write(identifier, draft)

    def write(self, identifier, payload):
        self.check_source()
        if (identifier not in ('2', '3') or str(payload['selected_candidate']) != identifier or
                not payload['validation'].get('geometry_valid')):
            raise ValueError('Foreign or unverified candidate checkpoint')
        payload['source_hash'] = self.profile['source']['sha256']
        # A repaired candidate may have both a partial and a complete result.
        # Until the core chooses, only the partial one is a web draft.
        suffix = '-draft' if payload['result_kind'] == 'editable_draft' else ''
        path = self.folder / f'candidate-{identifier}{suffix}-wire-plan.json'
        if path.is_file():
            previous = json.loads(path.read_text(encoding='utf8'))
            if previous['source_hash'] != payload['source_hash']:
                raise ValueError('Stale candidate checkpoint')
            if selection_key(previous) <= selection_key(payload):
                return
        write_atomic(path, payload)
        self.events.append(dict(candidate_id=identifier, stage=payload['result_kind']))
