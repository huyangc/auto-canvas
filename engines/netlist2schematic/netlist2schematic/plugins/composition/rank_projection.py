"""Fixed-pair multi-objective preference. Supports are shared across candidates."""

from .axis_reading import reading
from .comparison import decide, describe_stage

VERSION = "preserve-and-project-5.1"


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


def describe_projection(m, p, metrics, g):
    return dict(
        active=len(m.gates),
        roles=reading(m, p, g),
        early=describe_stage(m, p, metrics),
        tap=control_taps(m, p),
    )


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
    if not new["active"]:
        return None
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
    if up("axis") > 0.49 and gain < 380:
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
