"""Run the normal engine and preserve editable progress for the web supervisor."""
from __future__ import annotations

import argparse
from hashlib import sha256
import json
from pathlib import Path
import sys
from time import perf_counter


def run(args):
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    sys.path.insert(0, str(args.engine_root.resolve()))
    from drafts import choose_payloads, write_atomic
    from engine_export import export_saved
    from candidate_schedule import Checkpoints
    from netlist2schematic.common.sa_common import configure_resources, load_local
    from netlist2schematic.flow import run_flow as flow

    started = perf_counter()
    deadline = started + args.seconds
    profile = json.loads(args.profile.read_text(encoding='utf8'))
    source = args.engine_root / 'layout-input.cir'
    source_digest = sha256(source.read_bytes()).hexdigest()
    source_hash = profile['source']['sha256']
    args.out_dir.mkdir(parents=True, exist_ok=True)
    resources = configure_resources(args.engine_root / 'analog-canvas-main')
    par = load_local('place_and_route', 'place-and-route.py')
    layout_budget = args.layout_budget
    report_path = args.out_dir / 'editable-engine-report.json'

    def check_source():
        if sha256(source.read_bytes()).hexdigest() != source_digest:
            raise ValueError('Algorithm input changed while preparing an editable result')

    checkpoints = Checkpoints(args.out_dir, profile, par, deadline, check_source)
    remaining = deadline - perf_counter()
    if remaining <= 0:
        raise ValueError('No time remaining for layout')
    try:
        # The engine owns eligibility, scheduling, recovery, cleanup and choice.
        # Checkpoints are fallbacks, never competitors to the published drawing.
        data = flow.run(source, out_dir=args.out_dir, analog_canvas_root=resources,
                        iterations=args.iterations, seed=args.seed, time_seconds=remaining,
                        layout_budget=layout_budget, on_checkpoint=checkpoints)
    except flow.ROUTING_FAILURES as exc:
        check_source()
        if exc.diagnostics.get('reason') != 'candidate_pipelines_failed':
            raise
        pipeline = exc.diagnostics['candidate_pipeline']
        fallback = choose_payloads(args.out_dir, source_hash)
        if fallback is None:
            message = failure_message(pipeline['candidates'])
            write_atomic(report_path, dict(status='failed', message=message,
                scheduling=pipeline, layout_budget_policy=layout_budget,
                reason='no_safe_full_device_pose_or_routes', checkpoints=checkpoints.events))
            raise ValueError(message) from exc
        payload, path = fallback
    else:
        check_source()
        pipeline = data['candidate_pipeline']
        placement = args.out_dir / (source.stem + '-placement.json')
        payload = export_saved(placement, profile)
        if str(payload['selected_candidate']) != pipeline['selected_candidate']:
            raise ValueError('Selected candidate does not match the saved drawing')
        payload.update(source_hash=source_hash, result_kind='complete',
                       scheduling_policy=pipeline['version'])
        payload['validation'].update(geometry_valid=True, complete=True)
        # Keep the final result separate even if the pre-cleanup checkpoint
        # had fewer bends or a shorter score. There is only one selector.
        path = args.out_dir / 'flow-winner.json'
        write_atomic(path, payload)

    check_source()
    summary = dict(status=payload['result_kind'], selected_candidate=payload['selected_candidate'],
                   seconds=round(perf_counter() - started, 6))
    write_atomic(report_path, dict(**summary, candidate_order=pipeline['candidate_order'],
        selection=pipeline.get('selection'), candidates=pipeline['candidates'],
        scheduling=pipeline, checkpoints=checkpoints.events, layout_budget_policy=layout_budget,
        wire_plan=str(path.resolve()), reference_candidate_used=pipeline.get('reference_fallback_used', False),
        bus_used=False))
    print(json.dumps(summary))


def failure_message(records):
    reasons = []
    for record in records:
        for stage in record.get('stages', []):
            for candidate in stage.get('diagnostics', {}).get('candidates', []):
                packing = candidate.get('passive_skeleton')
                if packing is not None and not packing.get('applied'):
                    usage = packing.get('normal_packing_budget', {})
                    reasons.append(f"candidate {record['candidate_id']}: attachment placement "
                        f"{packing.get('stop_reason', 'incomplete')}"
                        + (f" ({usage['stop_reason']})" if usage.get('stop_reason') else ''))
    message = 'No complete safe all-device layout was available'
    return message + ('; ' + '; '.join(reasons) if reasons else '')


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--engine-root',type=Path,required=True)
    parser.add_argument('--profile',type=Path,required=True)
    parser.add_argument('--out-dir',type=Path,required=True)
    parser.add_argument('--seconds',type=float,required=True)
    parser.add_argument('--iterations',type=int,default=20000)
    parser.add_argument('--seed',type=int,default=20261029)
    parser.add_argument('--layout-budget',choices=('legacy','adaptive'),default='legacy')
    args=parser.parse_args()
    run(args)


if __name__=='__main__':main()
