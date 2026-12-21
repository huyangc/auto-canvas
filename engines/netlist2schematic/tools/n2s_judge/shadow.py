"""Read-only shortlist interface. No formal results, saved winners or votes enter this function."""
from __future__ import annotations

from time import perf_counter

from .evidence import check, draft_drawing, observer
from .judge import policy, rank
from .measure import measure
from .source_check import external_ports


def advise(circuit, shortlist, *, deadline, cfg=None):
    """Read a frontier without mutating it. Return advice, never a routed output.

    Verification precedes any aesthetic comparison. Missing time or evidence
    has a single unambiguous meaning: leave the entire queue alone. Always
    run normal confirmation on a proposed draft. All indices are zero-based.
    """
    from netlist2schematic.synthesis.delivery import verify
    from netlist2schematic.synthesis.search import FAILURES

    start = perf_counter()
    original = list(range(len(shortlist)))
    timing = {"verify": 0., "features": 0., "judge": 0.}
    rejected = []
    raw = []

    def complete(proposal, status):
        return dict(status=status, proposal=proposal, rejected=rejected,
                    requires_confirmation=True, timing={**timing,"total": perf_counter()-start})

    def retain(reason):
        return complete(dict(first=None, order=original, comparisons={}, reason=reason), "unchanged")

    if len(original) < 2:
        return retain("no_pair")
    if not deadline > start:
        return retain("budget")
    observer()
    cfg = cfg or policy()
    external = external_ports(circuit.source, circuit.cell, circuit.comps, circuit.nets)
    for i, shot in enumerate(shortlist):
        when = perf_counter()
        if when >= deadline:
            return retain("budget")
        try:
            wires, _, validation = verify(circuit, shot, deadline)
            check(validation.get("valid") is True, "incomplete precheck")
        except FAILURES as exc:
            rejected.append(dict(rank=i, step="verify", event=type(exc).__name__))
            continue
        finally:
            timing["verify"] += perf_counter()-when
        if perf_counter() >= deadline:
            return retain("budget")
        tick = perf_counter()
        v = draft_drawing(circuit, shot, wires, external)
        raw.append((i, measure(v, "sketch")))
        timing["features"] += perf_counter()-tick
    if perf_counter() >= deadline:
        return retain("budget")
    if len(raw) < 2:
        return retain("insufficient_valid_drafts")
    tick = perf_counter()
    report = rank(raw, cfg)
    timing["judge"] += perf_counter()-tick
    if perf_counter() >= deadline:
        return retain("budget")
    # Leave *all* original opportunities available in their original order.
    # Refinement during production confirmation can change a rejected draft.
    if report["first"] == report["anchor"]:
        report["order"] = original
        return complete(report, "keep")
    report["order"] = [report["first"]]+[i for i in original if i != report["first"]]
    return complete(report, "proposal")
