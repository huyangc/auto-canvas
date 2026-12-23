"""R3: a common readout, symmetric decisions and a conservative shortlist order.

No functions in this file generate, alter or re-route anything. Readout points
are an index, never a probability of human preference or electrical correctness.
"""
from __future__ import annotations

import json
import math
from pathlib import Path

from .burden import task_load, trace_score
from .evolution import augment, tracing_evidence
from .evidence import check, digest, packed
from .measure import AXES, REVISION, r21_config, signature
from .norms import anchors, band, frame_axis

POLICIES = Path(__file__).with_name("policies")
DEFAULT = "r30"
STRUCTURE = ("block", "axis", "order")
REFERENCE = ("narrow_scope",)
HARD = ("reliable_split", "tail.wrong_side", "column.private_uphill")


def policy(name=None):
    key = name or DEFAULT
    check(key.isascii() and key.isalnum(), "not a registered revision")
    cfg = json.loads((POLICIES / (key+".json")).read_bytes())
    check(set(cfg["weights"]) == set(AXES) and sum(cfg["weights"].values()) == 100,
          "incomplete policy")
    check(all(v > 0 and math.isfinite(v) for v in cfg["weights"].values()), "weights")
    check(0 <= cfg["agreement"] <= 1 and 0 < cfg["deadband"] < 100, "bad decision bounds")
    files = ["judge.py", "evolution.py", "burden.py", "norms.py"]
    source = {f:digest((POLICIES.parent/f).read_bytes().replace(b"\r\n",b"\n")) for f in files}
    cfg["id"] = digest(packed([cfg, anchors(), signature(), source]))
    return cfg


def weighted(axes, weights):
    used = {k: w for k, w in weights.items() if axes.get(k) is not None}
    total = math.fsum(used.values())
    if not total:
        return None
    return math.fsum(axes[k]*v for k, v in used.items()) / total


def r21_projection(record):
    """Unmodified relative R2.1 weights, without pretending unrendered text is readable."""
    return weighted(record["axes"], r21_config()["weights"])


def _total(rec, key):
    return rec["facts"].get(key, [0, 0, 0])[1]


def card(rec, cfg=None):
    cfg = cfg or policy()
    check(rec["measurement"] == REVISION, "mixed observations")
    mode = rec["stage"]
    check(mode in ("sketch", "final", "control", "reference"), "unrecognized stage")
    check(mode != "final" or rec["audit"], "missing delivery evidence")
    org, breakdown = frame_axis(rec, cfg["neighborhood"])
    dimensions = dict(rec["axes"], organization=org, trace=trace_score(rec, cfg))
    augment(dimensions, rec, cfg)
    check(set(dimensions) == set(AXES), "missing dimension")
    check(all(x is None or (math.isfinite(x) and 0 <= x <= 100.000001)
              for x in dimensions.values()), "invalid component")
    check(all(x is None or (math.isfinite(x) and x >= 0) for x in rec["raw"].values()),
          "invalid signal statistics")
    packed(rec)  # reject NaN, infinities and non-JSON artifacts
    flags = set(rec["risks"]) - set(REFERENCE)
    if "navigation" in cfg:
        # The observer cannot see through two distinct source resistors.
        # Only the additional matched-arm test provides positive evidence.
        if rec["balance"]["arms"]:
            flags.discard("no_supported_active_relation")
        if rec["reading"]["parallel"]:
            flags.discard("no_supported_accessory_relation")
    if mode == "sketch":
        check(dimensions["label"] is None, "sketch must not see label data")
        flags.discard("incomplete_labels")
    elif dimensions["label"] is None:
        flags.add("missing_label_measurement")
    if dimensions["trace"] is None or rec["scope"]["connections"] == 0:
        flags.add("empty_signals")
    scope = tuple(k for k in AXES if dimensions[k] is not None)
    coverage = sum(cfg["weights"][k] for k in scope)
    structural = {k for k in scope if k in (*STRUCTURE, "access")}
    state = "incomplete" if flags else "thin" if not structural else "observed"
    index = weighted(dimensions, cfg["weights"]) if not flags else None
    return dict(schema=cfg["version"], policy=cfg["id"], stage=mode, state=state,
                risks=sorted(flags), notes=rec["risks"], axes=dimensions,
                index=index, scale_group=band(rec["scope"]["devices"]),
                coverage=coverage, coverage_axes=list(scope), scope=rec["scope"],
                observed_issues=rec["missing"], ambiguity=rec["ambiguity"],
                r21=rec["r21"], r21_projection=r21_projection(rec),
                topology=rec["topology"], family=rec["family"], raw=rec["raw"],
                facts=rec["facts"], local_terms=breakdown, r21_loss_terms=rec["losses"],
                extension=rec.get("extension") if "extension" in cfg else None,
                reading=rec.get("reading") if "navigation" in cfg else None,
                balance=rec.get("balance") if "navigation" in cfg else None,
                task_load=task_load(rec), verified_final=rec["audit"] and mode == "final")


def _guards(before, after, cfg):
    """A guard requests review. It never awards an automatic win to the other side."""
    reasons = []
    for name in HARD:
        if _total(after, name) > _total(before, name):
            reasons.append(name)
    if before["extension"]:
        def inversions(card):
            return sum(t["reversal"] == 1. for t in card["extension"]["continuations"])
        if inversions(after) > inversions(before):
            reasons.append("reversal")
    if before["balance"]:
        for test in ("wrong_side", "reversed"):
            if sum(v[test] for v in after["balance"]["arms"]) > sum(
                    v[test] for v in before["balance"]["arms"]):
                reasons.append("series_tail."+test)
    for k, threshold in cfg["limits"].items():
        x, y = before["axes"][k], after["axes"][k]
        if x is not None and y is not None and x-y > threshold:
            reasons.append("loss."+k)
    for key in ("cross", "bend", "length"):
        name = {"cross": "crossings", "bend": "bends", "length": "length"}[key]
        old, new = before["raw"][name], after["raw"][name]
        if old is not None and new is not None:
            ceiling = max(cfg["min_"+key+"_increase"], cfg["max_"+key+"_factor"]*old)
            if new-old > ceiling+1e-7:
                reasons.append("load."+name)
    return reasons


def decide(a, b, cfg=None, *, proven_isomorphic=False):
    """Compare common opportunities only. Positive contributions favor B."""
    cfg = cfg or policy()
    check(a["policy"] == b["policy"] == cfg["id"], "mixed judge versions")
    check(a["stage"] == b["stage"], "mixed stages")
    check(a["topology"] == b["topology"] or proven_isomorphic, "different terminal graphs")
    flags = sorted(set(a["risks"]+b["risks"]))
    keys = [k for k in AXES if a["axes"][k] is not None and b["axes"][k] is not None]
    if a["coverage_axes"] != b["coverage_axes"]:
        flags.append("changed_domain")
    for k in ("devices", "active", "related", "pairs", "links", "attached", "modules"):
        if a["scope"][k] != b["scope"][k]:
            flags.append("changed_scope."+k)
    weights = cfg["weights"]
    mass = math.fsum(weights[k] for k in keys)
    terms = {k: (b["axes"][k]-a["axes"][k])*weights[k]/mass for k in keys}
    delta = math.fsum(terms.values())
    magnitude = math.fsum(abs(v) for v in terms.values())
    consensus = abs(delta)/magnitude if magnitude > 1e-8 else None
    direction = "tie" if abs(delta) < 1e-8 else "A" if delta < 0 else "B"
    test = "aggregate"
    if flags:
        decision, reasons = "unknown", flags
    elif magnitude < 1e-8:
        decision, reasons = "tie", ["same_evidence"]
    else:
        reasons = []
        old, new = (a, b) if delta > 0 else (b, a)
        decisive_trace = (direction != "tie" and
                          tracing_evidence(old, new, cfg.get("substantial_trace")))
        if decisive_trace:
            test = "clear_trace_gain"
        if not decisive_trace and abs(delta) < cfg["deadband"]:
            reasons.append("small_difference")
        if not decisive_trace and (consensus is None or consensus < cfg["agreement"]):
            reasons.append("conflicting_axes")
        if cfg["mask_small_label_only"] and magnitude-abs(terms.get("label", 0)) < cfg["min_non_label"]:
            reasons.append("annotation_only")
        if direction != "tie":
            reasons += _guards(a, b, cfg) if delta > 0 else _guards(b, a, cfg)
        decision = "review" if reasons else direction
    strong = cfg.get("strong")
    signal = None
    same_convention = a["scope"].get("jumps",0) == b["scope"].get("jumps",0)
    if strong and decision in ("A", "B"):
        if not same_convention:
            decision = "review"
            reasons.append("different_label_convention")
        elif abs(delta) >= strong["margin"] and consensus is not None and consensus >= strong["agreement"]:
            signal = decision
    return dict(decision=decision, reasons=reasons, test=test, strong=signal,
                delta=None if flags else delta, direction=None if flags else direction,
                contributions=terms, agreement=consensus, stage=a["stage"],
                audited=a["verified_final"] and b["verified_final"])


def rank(entries, cfg=None):
    """Input: (unique ID, verified observation) in original proposal order.

    Promote one well supported improvement over the first eligible choice.
    Preserve all other fallbacks in their initial order. No finished score is
    passed when ranking drafts. The caller must separately confirm any winner.
    """
    cfg = cfg or policy()
    if not entries:
        return dict(first=None, order=[], comparisons={}, reason="no_verified_proposals")
    check(len(entries) == len({k for k, _ in entries}), "duplicate proposal")
    check(all(x["stage"]=="sketch" and not x["audit"] for k,x in entries),
          "ranking requires sketch-only observations")
    cards = {k: card(x, cfg) for k, x in entries}
    anchor = entries[0][0]
    comparisons = {k: decide(cards[anchor], q, cfg) for k, q in cards.items() if k != anchor}
    gains = [k for k, e in comparisons.items() if e["decision"] == "B"]
    first = max(gains, key=lambda k: round(comparisons[k]["delta"], 7)) if gains else anchor
    return dict(first=first, order=[first]+[k for k in cards if k != first],
                anchor=anchor, comparisons=comparisons, version=cfg["id"],
                reason="supported_gain" if gains else "keep_original_order")
