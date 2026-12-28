"""Versioned convention-aware challenger; never patch the R3.1 evaluator."""

from __future__ import annotations

from functools import lru_cache
import math
import re

from n2s_judge import experiments, judge, replay
from n2s_judge.evidence import check, digest, packed
from n2s_judge.release import champion, read
from .conventions import H, SCHEMA
from .reference import PRIOR
from . import assessment, rubric


@lru_cache(maxsize=1)
def prior():
    p = read(PRIOR)
    check(p["schema"] == SCHEMA, "reference extractor drift")
    return p


def proposal(patch=None):
    p = prior()
    cfg = champion().copy()
    cfg.update(
        version="R3.3-power-ports",
        ltr=0,
        conventions={
            "schema": SCHEMA,
            "support": {k: x["lower95"] for k, x in p["fit"]["by_kind"].items() if x["use"]},
            "training": digest(packed(p["fit"])),
            **p["policy"],
        },
    )
    if patch is not None:
        # A research variant changes a single ceiling. Do not allow a settings
        # file to alter training evidence, support cutoffs or admission gates.
        fields = set(patch) - {"base", "version"}
        name = patch.get("version")
        check(
            patch.get("base") == "r33"
            and isinstance(name, str)
            and re.fullmatch(r"ports-[A-Za-z0-9_.-]{1,52}", name),
            "provide a distinct ports- version",
        )
        check(len(fields) == 1 and fields <= p["policy"].keys(), "vary one R3.3 penalty ceiling")
        key = fields.pop()
        amount = patch[key]
        check(
            type(amount) in (int, float) and 0 <= amount <= 100 and amount != p["policy"][key],
            "provide a changed 0..100 point ceiling",
        )
        cfg["version"] = name
        cfg["conventions"][key] = float(amount)
    cfg["id"] = digest(packed(cfg))
    return cfg


def penalties(record, cfg):
    weights = cfg["conventions"]
    check(record["schema"] == weights["schema"], "different reading evidence")
    r = record.get("supply")
    trace = None
    if r:
        # A deep excursion and many small ones are different tracking problems.
        # Suppress tiny excursions. All terms are bounded, in symbol heights.
        extent = min(1.0, r["extra"] / (2 * H))
        penalty = (
            0.55 * min(1.0, r["ratio"] / 0.25)
            + 0.25 * min(1.0, r["peak_h"] / 2)
            + 0.20 * r["affected"] / r["nets"]
        )
        trace = weights["trace_max"] * extent * penalty
    p = record.get("direction")
    organization = None
    if p and p["kind"] in weights["support"]:
        confidence = weights["support"][p["kind"]]
        # Positive means the output is on the right. No additional reward for
        # spreading a layout farther than one symbol height.
        organization = (
            weights["organization_max"] * confidence * max(0.0, min(1.0, (1.0 - p["dx_h"]) / 2))
        )
    return dict(trace=trace, organization=organization)


def card(obs, cfg):
    if cfg.get("schema") == rubric.SCHEMA:
        return assessment.card(obs, cfg)
    q = experiments.card(obs, cfg)
    if "conventions" not in cfg:
        return q
    # Keep the R3.1 trade-off veto. Its numeric advisory has zero mass in this profile.
    record = obs.get("conventions")
    q["conventions"] = record
    q["deductions"] = {}
    if record:
        for name, amount in penalties(record, cfg).items():
            before = q["axes"][name]
            if amount is not None and before is not None:
                q["deductions"][name] = min(amount, before)
                q["axes"][name] = max(0.0, before - amount)
        q["index"] = None if q["risks"] else judge.weighted(q["axes"], cfg["weights"])
    return q


def eligible(a, b, axis, cfg=None):
    left, right = [q["conventions"] or {} for q in (a, b)]
    if axis == "trace":
        return all(x.get("supply") for x in (left, right)) and (
            set(left["supply"]["bounds"]) == set(right["supply"]["bounds"])
            and left["supply"]["nets"] == right["supply"]["nets"]
        )
    support = (cfg or proposal())["conventions"]["support"]
    return all(x.get("direction") for x in (left, right)) and (
        left["direction"]["kind"] == right["direction"]["kind"] and left["direction"]["kind"] in support
    )


def _signed(row, prefix=""):
    """Apply the decision contract only after the frozen judge has checked comparability."""
    delta = row.get(prefix + "delta")
    if delta is None or row.get(prefix + "decision") == "unknown":
        return
    check(math.isfinite(delta), "non-finite judge delta")
    direction = "B" if delta > 0 else "A" if delta < 0 else "tie"
    why = prefix + "why" if prefix else "reasons"
    if row[prefix + "decision"] != direction:
        row[prefix + "advisories"] = row[why]
        row[why] = []
    row[prefix + "direction"] = row[prefix + "decision"] = direction


def paired(x, y, cfg, *, equivalent=False, policy=None):
    result = _compare(x, y, cfg, equivalent=equivalent)
    if (policy or {}).get("comparison") == "signed_delta":
        _signed(result)
    return result


def _compare(x, y, cfg, *, equivalent):
    if cfg.get("schema") == rubric.SCHEMA:
        return assessment.compare(x, y, cfg, equivalent=equivalent)
    if "conventions" not in cfg:
        return experiments.paired(x, y, cfg, equivalent=equivalent)
    # If one image lacks a comparable boundary or I/O evidence neither should
    # be preferred for losing an opportunity.
    left, right = ({**q, "axes": dict(q["axes"])} for q in (x, y))
    missing = []
    for axis in ("trace", "organization"):
        if not eligible(x, y, axis, cfg):
            for q in (left, right):
                if axis in q["deductions"]:
                    q["axes"][axis] += q["deductions"][axis]
            missing.append(axis)
    for q in (left, right):
        q["index"] = None if q["risks"] else judge.weighted(q["axes"], cfg["weights"])
    d = experiments.paired(left, right, cfg, equivalent=equivalent)
    return {**d, "unavailable_conventions": missing}


def report(a, b, *, policy=None):
    cfg = proposal()
    l, r = (card(t, cfg) for t in (a, b))
    comp = paired(l, r, cfg, policy=policy)

    def thin(q):
        return dict(
            index=q["index"],
            axes={k: q["axes"][k] for k in ("trace", "organization")},
            deductions=q["deductions"],
            observations=q["conventions"],
        )

    return dict(
        A=thin(l),
        B=thin(r),
        decision=comp["decision"],
        delta=comp["delta"],
        missing=comp["unavailable_conventions"],
        version=cfg["version"],
    )


def coded(section, row, views, configs, *, policy=None):
    usual = {k: t for k, t in configs.items()
             if "conventions" not in t and t.get("schema") != rubric.SCHEMA}
    scored = replay.coded(section, row, views, usual)
    for name, cfg in configs.items():
        if name in usual:
            continue
        a, b = (card(o, cfg) for o in views)
        d = paired(a, b, cfg, equivalent=row.get("mode") in ("terminals", "isomorphic"))
        check(
            row.get("mode") in (None, "terminals", "isomorphic") or not d["direction"],
            "unequal terminals",
        )
        scored.update({name + "_" + attr: d.get(attr) for attr in replay.STAGES})
        scored[name + "_delta"] = d.get("delta")
        scored[name + "_why"] = d["reasons"]
        scored[name + "_missing"] = d["unavailable_conventions"]
    if (policy or {}).get("comparison") == "signed_delta":
        for name in configs:
            _signed(scored, name + "_")
    return scored
