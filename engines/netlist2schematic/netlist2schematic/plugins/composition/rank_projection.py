"""Fixed-pair multi-objective preference. Supports are shared across candidates."""

from .axis_reading import reading
from .channel_reading import coupling_cost, traces
from .comparison import decide, describe_stage

VERSION = "preserve-and-project-10"


def control_taps(m, pl):
    """Can a reader identify a divider and its control tap without tracing away?"""
    hits = 0
    error = 0
    for node in set(m.gates.values()) - m.rails.keys():
        above = [k for k in m.above[node] if k not in m.gates and m.vertical[k][0] in m.rails]
        below = [k for k in m.below[node] if k not in m.gates and m.vertical[k][1] in m.rails]
        if len(above) != 1 or len(below) != 1:
            continue
        (x, y), (u, v) = (pl.pos_of(k) for k in (above[0], below[0]))
        consumers = [pl.pos_of(i)[1] for i, p in m.taps[node] if p in {"G", "B"}]
        hits += 1
        error += min(1.0, abs(x - u) / 80) + int(not any(y < h < v for h in consumers))
    return dict(support=hits, error=round(error, 3))


def describe_projection(m, p, metrics, g, routes=None):
    return dict(
        active=len(m.gates),
        roles=reading(m, p, g),
        early=describe_stage(m, p, metrics),
        tap=control_taps(m, p),
        channels=coupling_cost(m, p),
        trace=traces(m, p, routes) if routes is not None else None,
    )


def independent_readability(projection, device_count):
    """Conservative absolute screen for skipping the two SA comparisons.

    Work in the same physical units as reading() and traces(). A cheap total
    score must not mask a broken relationship or one bad perimeter detour.
    """
    early = projection["early"]
    ink = early["metrics"]
    roles = projection["roles"]
    raw, support = roles["raw"], roles["support"]
    trace = projection["trace"]
    length = ink["wirelength"]
    reasons = []
    # Missing support is not evidence of perfect alignment. Allow an
    # unbroken drawing even when there are no active branch relationships.
    landmarks = ("tier", "axis", "series", "trunk", "mirror", "direction")
    known = any(support.get(k, 0) for k in landmarks)
    if roles["uncertain"] or not (known or (ink["bends"] == ink["crossings"] == 0)):
        reasons.append("uncertain_structure")
    if early["stage_errors"] or any(
        raw.get(k, 0) for k in ("tier", "inner", "swap", "direction", "reverse",
                                "choked", "flip", "face", "entrance")
    ):
        reasons.append("branch_conflict")
    if max(raw.get("axis", 0), raw.get("series", 0)) > 0.25:
        reasons.append("misalignment")
    if roles["penalty"] > 12 * device_count or early["organization"] > 55 * device_count:
        reasons.append("organization")
    channels = projection["channels"]
    if (projection["tap"]["error"] or max(channels["coupling"], channels["source"]) > 0.5
            or raw.get("drift", 0) > 0.75):
        reasons.append("attachment_access")
    if (not trace or trace["worst"] > 110 or trace["exterior"] > 0.04 * length
            or trace["excursion"] > 0.06 * length):
        reasons.append("detour")
    if (ink["crossings"] * 10 > device_count or ink["bends"] * 4 > device_count * 3
            or length > 160 * device_count):
        reasons.append("trace_density")
    return dict(version="independent-readability-1", devices=device_count,
                supported=known, reasons=reasons)


def concern(old, new):
    a, b = old["roles"]["raw"], new["roles"]["raw"]

    def up(k):
        return b.get(k, 0) - a.get(k, 0)

    aa, bb = old["early"], new["early"]
    x, y = aa["metrics"], bb["metrics"]
    length = y["wirelength"] - x["wirelength"]
    bends = y["bends"] - x["bends"]
    cross = y["crossings"] - x["crossings"]
    gain = old["roles"]["penalty"] - new["roles"]["penalty"]
    geometry = aa["organization"] - bb["organization"]
    if not x["crossings"] and not x["bends"] and bends > 0:
        return "unbroken_original"
    if not new["active"]:
        return None
    if old["channels"]["source"] + 1.25 < new["channels"]["source"]:
        return "lost_drive"
    if old["channels"]["coupling"] + 1.0 < new["channels"]["coupling"]:
        return "moved_channel"
    if old["trace"] and new["trace"]:
        extra = new["trace"]["exterior"] - old["trace"]["exterior"]
        detour = new["trace"]["excursion"] - old["trace"]["excursion"]
        if extra > max(300, x["wirelength"] * 0.14) and (bends > 1 or cross > 0):
            return "outer_turn"
        if detour > max(310, x["wirelength"] * 0.16) and bends > 0 and length > 0:
            return "extra_trace"
        if detour > 240 and extra > 70 and new["trace"]["worst"] > 245 and bends >= 0:
            return "long_perimeter"
    if up("direction") > 0 or up("control_axis") > 0.55:
        return "lost_stage_order"
    if up("entrance") > 0.50 and up("inner") >= 0 and up("flip") >= 0:
        return "hidden_entrance"
    # Do not dismantle an intact horizontal signal chain to reduce
    # aggregate distances on a diagram which is already easy to trace.
    if (
        up("narrow") > 0
        and up("supply") - up("regional_supply") > 1
        and x["crossings"] * 2 < new["active"]
        and x["bends"] < 2 * new["active"]
    ):
        return "split_row"
    if up("receiver") > 0.66:
        return "staggered_receivers"
    if up("command") > 0 and gain < 110:
        return "split_controls"
    if bends >= 3 and length > x["wirelength"] * 0.08 and gain < 150 and cross >= 0:
        return "visible_detour"
    if up("mirror") > 1.7 and up("series") >= 0:
        return "split_mirror"
    if up("tail_span") > 0.36 and up("unused") > 0.35 and (bends > 0 or length > 0):
        return "stretch"
    if up("unused") > 1.45 and up("tail_span") > 0.38:
        return "drift"
    # Loss of corresponding identities cannot be offset by cosmetic details.
    if up("flip") > 0 or up("reverse") > 0:
        return "wrong_turn"
    if up("swap") > 0 and up("bank") > 0:
        return "reversed_legs"
    if up("tier") >= 0.75 and gain < 210:
        return "lost_peer_level"
    if up("inner") > 0 and gain < 280:
        return "interleaving"
    if up("bank") > 1.8 and up("bank") + up("fan") > 2.55:
        return "lost_reflection"
    if up("distance") > 1.9 and up("inner") >= 0:
        return "wide_pair"
    recovered_stage = aa["stage_errors"] > bb["stage_errors"] == 0
    if up("choked") > 0 and not recovered_stage and (gain < 60 or length > 0 and up("axis") >= 0):
        return "blocked_port"
    if up("drift") > 1.08 and up("unused") > 0.36 and gain < 350:
        return "remote_attachment"
    if (
        up("unused") > 1
        and (gain < 120 or bends > 2)
        and gain < 290
        and (length >= 0 or cross >= 0)
    ):
        return "long_columns"
    if up("axis") > 0.49 and (gain < 380 or up("axis") >= 1):
        return "moved_feed"
    if gain < -65 and new["active"] >= 3 and aa["stage_errors"] <= bb["stage_errors"]:
        return "lost_roles"
    # Bound extra trace effort around a demonstrably improved region.
    if cross > 2 or (not x["crossings"] and cross > 0 and gain < 175):
        return "more_crossings"
    if length > max(88, x["wirelength"] * (0.28 if recovered_stage else 0.25)):
        return "length"
    if bends > max(4, x["bends"] * 0.31) and gain < 250 and (cross >= 0 or gain < 35):
        return "bends"
    if (length > 0 and cross > 0 and bends > 0) and gain < 330:
        return "all_trace_costs"
    if length > 0 and gain < 50 and geometry < 310 and cross >= 0 and bends >= -1:
        return "expensive"
    return None


def priority(p):
    s = p["early"]
    m = s["metrics"]
    return (
        p["tap"]["error"] * 142
        + p["channels"]["coupling"] * 140
        + p["channels"]["source"] * 150
        + (
            (
                p["trace"]["exterior"] * 0.45
                + p["trace"]["worst"] * 0.24
                + p["trace"]["excursion"] * 0.24
            )
            if p["trace"]
            else 0
        )
        + p["roles"]["penalty"] * 1.55
        + s["organization"] * 0.98
        + 97 * s["stage_errors"]
        + min(430, s["reflected_arm_residual"] * 0.42)
        + m["wirelength"]
        + m["crossings"] * 102
        + 24 * m["bends"]
    )


def choose(old, new):
    blocker = concern(old, new)
    if blocker:
        return blocker
    before, after = old["early"], new["early"]
    orig = decide(before, after)
    margin = priority(old) - priority(new)
    gain = old["roles"]["penalty"] - new["roles"]["penalty"]
    if not new["active"]:
        return "improved" if orig == "better" else "no_channel_gain"
    channels = old["channels"]["coupling"] - new["channels"]["coupling"]
    if (
        channels >= 0.52
        and margin > 105
        and gain >= -50
        and after["stage_errors"] <= before["stage_errors"]
    ):
        return "improved"
    if (
        gain >= 125
        and margin > priority(old) * 0.12
        and after["stage_errors"] == before["stage_errors"] == 0
        and before["metrics"]["crossings"] >= 4
        and before["metrics"]["bends"] >= 8
        and all(
            after["metrics"][k] <= before["metrics"][k] * factor
            for k, factor in (("wirelength", 1), ("bends", 0.8), ("crossings", 0.75))
        )
    ):
        # Multi-stage circuits can gain an entire legible signal path
        # while paying for a less compact global bounding box. Only take
        # this branch when *both* trace counts fall materially. All above
        # guards, and the separate intact-peer test, still apply.
        return "improved"
    if orig == "better" and margin > 24:
        return "improved"
    if (
        gain >= 105
        and margin > max(64, priority(old) * 0.027)
        and after["stage_errors"] <= before["stage_errors"]
        and after["organization"] - before["organization"] < max(195, 0.7 * gain)
    ):
        return "improved"
    return "insufficient"
