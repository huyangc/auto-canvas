"""Offline development work. No new families, answers, release pointers or solver runs."""

from __future__ import annotations

from pathlib import Path
from tempfile import TemporaryDirectory

from n2s_judge.evidence import check
from n2s_judge.release import read

from . import assessment, evidence, layout_profile, model, rubric, scoring, signals, solver


def load(proposal):
    if isinstance(proposal, dict) or proposal in ("r30", "r31", "r32", "r33"):
        return proposal
    path = Path(proposal)
    check(path.is_file() and path.stat().st_size <= 32768, "pass a small JSON or formula proposal")
    if path.suffix.lower() == ".py":
        return rubric.spec(path.read_text(encoding="utf-8-sig"))
    obj = read(path)
    check(type(obj) is dict, "expected rule patch")
    return obj


def template(state, target, *, from_round=None):
    """Write a new local draft, including the exact active formulas when available."""
    ref = state.current["judge"]
    if from_round is not None:
        r = state.runs.get(from_round)
        check(r and r["axis"] == "judge" and r["phase"] == "closed"
              and r["candidate"].get("id"), "use a closed judge study")
        ref = r["candidate"]
    cfg = model.rule(ref["spec"])
    check(from_round is None or cfg.get("schema") == rubric.SCHEMA, "no program stored for that round")
    if cfg.get("schema") == rubric.SCHEMA:
        source = f'version = "{cfg["version"]}"\n\n{cfg["source"]}'
    else:
        source = layout_profile.SOURCE
    path = target.resolve()
    check(path.suffix == ".py" and not path.is_relative_to(model.ROOT)
          and not path.is_relative_to(Path(state.study)), "write a new .py outside code and study")
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("x", encoding="utf-8", newline="\n") as handle:
        handle.write(source)
    return dict(draft=str(path), basis=state.current["judge"]["version"], from_round=from_round,
                template=rubric.spec(source)["version"],
                groups=rubric.BUDGET, observations={k: sorted(v) for k, v in signals.NAMES.items()})


# These are evidence-level controls, never additional human/visual votes.
CONTROLS = {
    "interruption": ("layout", dict(intrusion=1, block=20)),
    "reversal": ("layout", dict(order=10, uphill=1, tier_inversion=1)),
    "offset": ("layout", dict(through_offset=1, axis_error=1, alignment=40)),
    "off_center": ("layout", dict(hub_offset=1)),
    "passive_displacement": ("layout", dict(lead=1, contacts=5, attachment=30)),
    "input_on_right": ("layout", dict(flow=10, dx_h=-1)),
    "outer_detour": ("routing", dict(corridor=1, excess_h=1, outside_peak=1, outside_fraction=0.4,
                                      affected_fraction=1, excursion=1)),
    "crowded_route": ("routing", dict(crowded=1, crossings=0.5, trace=55, turns=0.7)),
    "unreadable_label": ("presentation", dict(label=40, occlusion=1, label_error=1)),
    "empty_corridor": ("presentation", dict(gap=6, balance=0.7, whitespace=25, space=0)),
}


def controls(cfg):
    dims = rubric.program(cfg["source"])
    ideal = {name: 0 for fields in signals.NAMES.values() for name in fields}
    for k in ("block", "order", "alignment", "attachment", "organization", "flow", "trace",
              "trace_base", "label", "whitespace", "space", "separation", "spread", "trunk"):
        ideal[k] = 100
    ideal.update(dx_h=1, reach=1, gap=2, column_gap=2, row_gap=2, frame=3, length=1, contacts=1)
    base = assessment._measure(dims, ideal)
    check(base["index"] is not None, "missing a whole group on complete measurements")
    result = {}
    for name, (group, patch) in CONTROLS.items():
        worse = assessment._measure(dims, {**ideal, **patch})
        check(worse["index"] is not None and worse["effective"] == base["effective"],
              "rubric dropped evidence during a control")
        loss = base["index"] - worse["index"]
        check(loss > 0 and all(worse["groups"][g] == base["groups"][g] for g in rubric.BUDGET if g != group),
              "failed isolated control " + name)
        result[name] = round(loss, 6)
    return result


def preview(db, state, path, *, diagnose=False):
    """Reproduce exactly the historical gate, on completed evidence only."""
    check(not state.active, "finish pending research first")
    state.check_lane("judge")
    candidate = model.judge_ref(load(path))
    cfg = model.rule(candidate["spec"])
    trial = dict(id=f"R{len(state.runs)+1:04}", before=state.current, candidate=candidate,
                 policy=state.policy, axis="judge")
    screen, _ = evidence.retrospective(state, db, trial)
    data = {"diagnostics": reassess(db, state, candidate)} if diagnose else {}
    return dict(version=candidate["version"], id=candidate["id"], baseline=state.current["judge"]["id"],
                development_only=True, promoted=False, net_gain=screen["net_gain"], **data,
                controls=screen.get("controls"), reasons=screen["reasons"],
                eligible=not screen["reasons"] and not model.same_policy(
                    cfg, model.rule(state.current["judge"]["spec"])),
                results={k: {side: [v[side]["hit"], v[side]["both"]] for side in ("current", "proposed")}
                         for k, v in screen["panels"].items()})


def reassess(db, state, ref):
    """Refresh diagnosis after a judge change. Reuse accepted files, never generate."""
    alg = state.current["algorithm"]
    cfg = model.rule(ref["spec"])
    items = model.cohorts(state.study)
    def cards(temp):
        for key, meta in sorted(items.items()):
            path = Path(temp) / (key + ".cir")
            path.write_bytes(solver.source(state.study, meta))
            artifact = solver.baseline(db, state.study, alg, meta, path)
            yield key, scoring.card(artifact.observation, cfg)

    with TemporaryDirectory() as temp:
        analysis = evidence.profile_from_cards(cfg, cards(temp))
    return dict(analysis, judge=cfg["id"], basis=alg["basis"])
