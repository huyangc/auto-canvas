"""Versioned common evaluator. Selection and algorithm review share the same readout.

All later versions inherit the locked R3.0 contracts. The optional page direction
prior is separated from the intrinsic, reflection-invariant diagram index.
"""
from __future__ import annotations

import json
import math
from copy import deepcopy
from pathlib import Path

from . import judge
from .composition import SCHEMA
from .evidence import check, digest, packed
from .measure import AXES
from .norms import mix
from .observed import feature_key

SETTINGS = {
    "axis": ("tail", "core", "peer"),
    "organization": ("bank", "columns", "taps", "row"),
    "label": ("name_rows",),
}
ADDITIONS = {k for fields in SETTINGS.values() for k in fields}


def numeric(value, low, high):
    return type(value) in (int, float) and math.isfinite(value) and low <= value <= high


def validate(cfg):
    check(type(cfg.get("version")) is str and cfg["version"].strip(), "missing version")
    check(set(cfg["weights"]) == set(AXES) and sum(cfg["weights"].values()) == 100,
          "seven weights must add to 100")
    check(all(numeric(w, .01, 100) for w in cfg["weights"].values()), "invalid weight")
    check(set(cfg["scene"]) == ADDITIONS and all(numeric(v,0,1) for v in cfg["scene"].values()),
          "invalid scene shares")
    for members in SETTINGS.values():
        check(sum(cfg["scene"][k] for k in members) <= .75, "overwriting prior")
    check(numeric(cfg["deadband"], .1, 25) and numeric(cfg["agreement"], 0, 1), "decision limits")
    check(numeric(cfg["ltr"], 0, 4), "reading convention")
    check(numeric(cfg["strong"]["margin"],cfg["deadband"],100) and
          numeric(cfg["strong"]["agreement"],cfg["agreement"],1), "strong evidence")
    check(numeric(cfg["min_non_label"], .1, 10), "non-text threshold")
    check(set(cfg["limits"]) == set(AXES) and
          all(numeric(x,.1,100) for x in cfg["limits"].values()), "limits")
    check(numeric(cfg["protect"],.15,1), "organization guard")
    packed(cfg)


def configure(patch):
    seed = judge.policy()
    allowed = {"version","weights","scene","ltr","protect","agreement","deadband",
               "strong","limits","min_non_label","caution"}
    check(set(patch) <= allowed and {"scene","ltr","protect","version"} <= set(patch),
          "invalid revision patch")
    check(patch["version"] != seed["version"], "cannot reuse parent name")
    cfg = dict(parent=seed.pop("id"), **seed)
    cfg.update(deepcopy(patch))
    validate(cfg)
    if "caution" in cfg:
        check(set(cfg["caution"]) == {"span", "opposed", "pressure", "sole"},
              "unknown corroboration rule")
        for key in cfg["caution"]:
            check(numeric(cfg["caution"][key], .02, 10), "bad corroboration bounds")
    cfg["extractor"] = feature_key()
    cfg["source"] = digest(Path(__file__).read_bytes().replace(b"\r\n",b"\n"))
    cfg["id"] = digest(packed(cfg))
    return cfg


def rules(name="r31"):
    if name in ("p0","p1","p2","p3","r30"):
        return judge.policy(name)
    check(isinstance(name, str) and name.isascii() and name.isalnum(), "unregistered judge")
    return configure(json.loads((judge.POLICIES/(name+".json")).read_bytes()))


def _orientation(p):
    """Only an unambiguous fork/input chain and output. Never infer flow from port text."""
    if not p:
        return None
    if p["kind"] == "pair" and p["strength"] < 3:
        return None
    if p["kind"] not in ("pair","chain"):
        return None
    return min(1.,max(-1.,p["dx"]/1.25))


def evaluate(rec, cfg):
    if "scene" not in cfg:
        return judge.card(rec,cfg)
    e = rec["composition"]
    check(e["schema"] == SCHEMA, "stale observations")
    revised = e.get("revised", {})
    fixed = {**rec, "axes":revised.get("axes",rec["axes"]),
             "facts":{**rec["facts"], **revised.get("facts",{})}}
    q = judge.card(fixed,cfg)
    q.update(composition=e, r21_projection=judge.r21_projection(rec))
    values = q["axes"]
    before = dict(values)
    terms = {}
    check(rec["stage"] != "sketch" or e["name_rows"] is None, "future label")
    for axis, features in SETTINGS.items():
        mass, subtotal = 0., 0.
        for key in features:
            weight = cfg["scene"][key]
            x = mix(e[key])
            if x is None or weight == 0:
                continue
            check(numeric(x,0.,1.000001), "invalid layout cue")
            terms[key] = dict(axis=axis, loss=x, weight=weight, count=e[key][0])
            mass += weight
            subtotal += weight*100*(1.-x)
        if not mass:
            continue
        if before[axis] is not None:
            values[axis] = (1-mass)*before[axis]+subtotal
        elif axis != "label":
            # Do not introduce an axis from secondary evidence alone.
            # It could overwhelm a single supported dimension in a small circuit.
            for k in features:
                terms.pop(k,None)
    q["scene_terms"] = terms
    q["before_scene"] = before
    q["index"] = None if q["risks"] else judge.weighted(values,cfg["weights"])
    q["orientation"] = _orientation(e["orientation"])
    check(q["index"] is None or numeric(q["index"],0,100.000001), "bad index")
    return q


def _worse(a,b,cfg):
    reasons = []
    for feature in ("tail", "core", "peer"):
        x, y = a["scene_terms"].get(feature), b["scene_terms"].get(feature)
        if x and y and y["loss"]-x["loss"] > cfg["protect"]:
            reasons.append("conflict."+feature)
    if sum(t["side"] for t in b["composition"]["tails"]) > sum(
            t["side"] for t in a["composition"]["tails"]):
        reasons.append("tail.displaced")
    if "caution" in cfg:
        settings = cfg["caution"]
        x,y = a["raw"], b["raw"]
        # Compression or redistributing crossings may be worthwhile. Lengthening
        # without saving a single bend warrants a second look, not a preference.
        if (None not in (x["length"],y["length"],x["bends"],y["bends"]) and
                y["length"]-x["length"] > max(1.,settings["span"]*x["length"]) and
                y["bends"] >= x["bends"]):
            reasons.append("longer_without_simplification")
        if (a["orientation"] is not None and b["orientation"] is not None and
                a["orientation"]-b["orientation"] >= 1.5 and
                b["index"]-a["index"] < settings["opposed"]):
            reasons.append("reading_direction_tradeoff")
        if (a["task_load"] is not None and b["task_load"] is not None and
                b["task_load"] > (1.+settings["pressure"])*a["task_load"]):
            reasons.append("tracing_tradeoff")
        if (x["crossings"] == y["crossings"] and x["bends"] == y["bends"] and
                None not in (x["length"],y["length"]) and
                abs(x["length"]-y["length"]) < settings["sole"]*max(x["length"],y["length"])):
            gains = [b["axes"][k]-a["axes"][k] for k in b["coverage_axes"] if k!="trace"]
            if max(gains,default=0.) < 1.:
                reasons.append("trace_only_threshold")
    return reasons


def compare(a,b,cfg, *, equivalent=False):
    result = judge.decide(a,b,cfg,proven_isomorphic=equivalent)
    if "scene" not in cfg or result["direction"] is None:
        return result
    def applicable(q):
        return {name:t["count"] for name,t in q["scene_terms"].items()}
    if applicable(a) != applicable(b):
        return {**result, "delta":None, "direction":None, "decision":"unknown", "strong":None,
                "reasons":["different_opportunities"]}
    mode = result["decision"]
    if mode in ("A","B"):
        extra = _worse(a,b,cfg) if mode=="B" else _worse(b,a,cfg)
        if extra:
            result.update(decision="review",strong=None,reasons=extra)
    # Reading convention can only explain a recommendation in close cases.
    # It can never break a structural or electrical veto or create an automatic win.
    flow = None
    if a["orientation"] is not None and b["orientation"] is not None:
        flow = (b["orientation"]-a["orientation"])*cfg["ltr"]/2
    result["convention_points"] = flow
    result["advisory"] = result["direction"]
    if (flow and abs(flow) >= .75*cfg["ltr"] and abs(result["delta"]) < cfg["deadband"]
            and not set(result["reasons"])-{"same_evidence","small_difference","conflicting_axes","annotation_only"}):
        v = result["delta"] + flow
        result["advisory"] = "B" if v>1e-7 else "A" if v < -1e-7 else "tie"
    return result


def order(entries,cfg):
    """Order real proposals using only their audited unlabelled sketch data."""
    check(all(set(e) == {"rank","ink","sketch"} and e["sketch"]["stage"]=="sketch"
              and not e["sketch"]["audit"] for e in entries), "drafts only")
    ids = [e["rank"] for e in entries]
    check(ids == sorted(set(ids)), "proposal order or duplicate")
    if not entries:
        return dict(anchor=None, first=None, order=[], comparisons={}, reason="no_verified_proposals")
    if "scene" not in cfg:
        return judge.rank([(e["rank"],e["sketch"]) for e in entries],cfg)
    anchor = ids[0]
    scores = {e["rank"]:evaluate(e["sketch"],cfg) for e in entries}
    comp = {i:compare(scores[anchor],scores[i],cfg) for i in ids[1:]}
    opts = [i for i,e in comp.items() if e["decision"]=="B"]
    first = max(opts, key=lambda i:round(comp[i]["delta"],7)) if opts else anchor
    return dict(anchor=anchor, first=first, order=[first]+[i for i in ids if i!=first],
                comparisons=comp, reason="supported_gain" if opts else "keep_original_order")
