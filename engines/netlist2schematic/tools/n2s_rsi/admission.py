"""Prospective algorithm admission. Never used to regrade a closed experiment."""

from __future__ import annotations

from collections import Counter, defaultdict
from pathlib import Path
from tempfile import TemporaryDirectory

from n2s_judge.evidence import check

from . import model, solver


# Names are fixed before a proposal. A target affects only the reach test.
# In particular, a change or regression outside the target is never hidden.
TARGETS = ("passive", "source", "bjt", "inductor", "parallel", "series", "opamp")
ADVISORY = frozenset({"low_decision_coverage", "weak_family_evidence"})
CONFLICT = frozenset({"negative_cohort", "negative_size_band", "negative_family_net"})


def matches(devices):
    from netlist2schematic.netlist.netlist_core import terminal_nets, SRC_ALIASES, SNK_ALIASES

    devices = tuple(devices)
    classes = {d["cls"] for d in devices}
    kinds = set()
    if "BJT" in classes:
        kinds.add("bjt")
    if classes & {"VSRC", "ISRC"}:
        kinds.add("source")
    if classes & {"VCVS", "OPAMP"}:
        kinds.add("opamp")
    degree = Counter(node for d in devices for node in terminal_nets(d))
    paths = defaultdict(set)
    edges = set()
    for d in devices:
        if d["cls"] != "PASSIVE":
            continue
        kinds.add("passive")
        if d["type"] == "L":
            kinds.add("inductor")
        a, b = d["a"], d["b"]
        if a == b or d["type"] not in ("R", "L", "C"):
            continue
        edge = frozenset((a, b))
        if edge in edges:
            kinds.add("parallel")
        edges.add(edge)
        paths[a].add(b)
        paths[b].add(a)
    if any(
        len(ends) == 2 and degree[k] == 2 and k.casefold() not in SRC_ALIASES | SNK_ALIASES
        for k, ends in paths.items()
    ):
        kinds.add("series")
    return kinds


def target_cases(study, name):
    """Freeze the subset using the same pinned source, cell and parser before generation."""
    from netlist2schematic.netlist.netlist_core import parse_netlist

    check(name in TARGETS, "unknown topology target")
    ids = []
    with TemporaryDirectory(prefix="n2s-target-") as tmp:
        path = Path(tmp) / "input.cir"
        for key, item in sorted(model.cohorts(study).items()):
            path.write_bytes(solver.source(study, item))
            cell = item["bound"]["params"]["controls"].get("source_cell")
            devices = parse_netlist(path, cell=cell)
            check(len(devices) == item["n"], "device count drift in topology registration")
            if name in matches(devices.values()):
                ids.append(key)
    check(ids, "no registered cases match this topology")
    return dict(name=name, ids=ids)


def screen(result, rows, trial, policy):
    """Split diagnostic warnings from safety gates. Keep raw counts and all cohorts."""
    p = policy["algorithm"]
    if "visual_admission" not in p or trial["scope"] == "pilot":
        return
    target = trial["meta"].get("target")
    if target:
        selected = set(target["ids"])
        check(selected and selected <= {r["id"] for r in rows}, "incomplete registered target")
        population = {r["family"] for r in rows if r["id"] in selected and r["status"] == "paired"}
        affected = {
            r["family"] for r in rows
            if r["id"] in selected and r["status"] == "paired" and not r["same"]
        }
        result["target"] = dict(
            name=target["name"], families=len(population), affected=len(affected),
            outside=result["affected"] - len(affected),
        )
        result["reasons"] = [x for x in result["reasons"] if x != "too_few_changed_families"]
        if len(affected) < max(p["min_families"], p["min_changed_fraction"] * len(population)):
            result["reasons"].append("too_few_changed_families")
    flags = list(result["reasons"])
    if (result["stats"]["decision"]["family_net"] or 0) < 0:
        flags.append("negative_family_net")
    result["warnings"] = [k for k in flags if k in ADVISORY | CONFLICT]
    result["reasons"] = [k for k in flags if k not in ADVISORY | CONFLICT]


def formal(trial):
    return (
        trial.get("axis") == "algorithm" and trial["scope"] in {"full", "confirm"}
        and trial.get("protocol") in ("dual-3.1", "dual-3.2")
    )


def visual_result(counts, config, scope):
    """The unit of analysis is one majority decision, not one API response."""
    check(scope in ("pilot", "full") and config["denominator"] == "decisive",
          "invalid win-rate rule")
    wins, losses = counts.get("B", 0), counts.get("A", 0)
    clear = wins + losses
    if not clear:
        return None, ["no_decisive_pairs"]
    share = wins / clear
    return share, [] if share >= config[scope + "_min_share"] else ["low_visual_win_rate"]


def pending_reasons(trial):
    """Conflicting measurements require a second panel. An abstention alone does not."""
    vote = trial["votes"]
    reasons = list(vote["reasons"])
    if "visual_algorithm_conflict" in reasons:
        current = vote["by_direction"]["current"]
        if current["judge_on_all"]["net_B"] == 0 and not any(
            code in current["flags"] for code in (
                "call_sign_reversed", "full_sign_reversed", "answered_subset_not_representative"
            )
        ):
            reasons.remove("visual_algorithm_conflict")
    return reasons + [x for x in trial["screen"].get("warnings", []) if x in CONFLICT]


def recheckable(reasons):
    return bool(reasons) and all(
        code in CONFLICT or code == "visual_algorithm_conflict"
        or code in {"reversal_control.A", "reversal_control.B", "reversal_control.C"}
        for code in reasons
    )


def waiting(state):
    """One independent reading of the same sealed pairs, never another draw of cases."""
    cfg = state.policy["algorithm"].get("visual_admission")
    if not cfg or not cfg.get("confirmation_limit") or not state.api_only:
        return []
    used = Counter(t["meta"].get("confirm") for t in state.runs.values())
    return [
        r["id"] for r in state.runs.values()
        if r["axis"] == "algorithm" and r["scope"] == "full"
        and r.get("outcome") in ("candidate", "inconclusive") and r["before"] == state.current
        and used[r["id"]] < cfg["confirmation_limit"] and not r["screen"]["reasons"]
        and r.get("reader_kind") == "AI" and (r.get("api") or r.get("codex"))
        and "votes" in r and "review" in r
        and recheckable(r["reasons"])
    ]


def confirmation_meta(trial, framework):
    return dict(
        confirm=trial["id"], parent_seal=trial["seal"], panel_seal=trial["review"]["sealed"],
        framework=framework, timing=trial["meta"]["timing"], custom_cases=False,
        experiment=trial["meta"]["experiment"],
        **({"target": trial["meta"]["target"]} if "target" in trial["meta"] else {}),
        **({"focus": trial["meta"]["focus"]} if "focus" in trial["meta"] else {}),
    )


def check_registration(state, spec):
    meta = spec["meta"]
    if spec["scope"] != "confirm":
        check(spec["scope"] in {"pilot", "full"} and "confirm" not in meta
              and "native_basis" not in spec["candidate"], "misplaced confirmation")
        check("target" not in meta or spec["axis"] == "algorithm", "judge cannot target cases")
        return
    source = meta.get("confirm")
    check(state.api_only and spec["axis"] == "algorithm" and source in waiting(state),
          "not eligible for a single independent review")
    parent = state.runs[source]
    check(
        meta == confirmation_meta(parent, state.framework)
        and spec["candidate"] == dict(parent["candidate"], basis=spec["id"], native_basis=source)
        and spec["cases"] == parent["cases"] == parent["done"],
        "confirmation must keep the original version, cases and evidence",
    )


def decision(trial):
    if trial["protocol"] == "dual-3.2":
        check(trial["phase"] == "decision" and trial["votes"]["kind"] in ("AI", "human"),
              "invalid admission")
        _, reasons = visual_result(trial["votes"]["counts"], trial["admission"], trial["scope"])
        return ("inconclusive", reasons) if reasons else ("promoted", [])
    reasons = pending_reasons(trial)
    if trial["scope"] == "confirm":
        # Two separate positive panels can outweigh a numerical conflict. Neither
        # the first panel's wins nor its controls are votes in the second panel.
        reasons = [r for r in reasons if r not in CONFLICT and r != "visual_algorithm_conflict"]
    elif trial["reader_kind"] == "AI" and (trial.get("api") or trial.get("codex")) and recheckable(reasons):
        return "candidate", reasons
    if reasons:
        return "inconclusive", reasons
    check(trial["phase"] == "decision" and trial["votes"]["kind"] != "fixture", "invalid admission")
    return "promoted", []
