"""Short-lived, untrusted channel sketches for one joint geometry search."""
from __future__ import annotations

from collections import Counter
from dataclasses import dataclass
from time import perf_counter

from netlist2schematic.plugins.composition import alternatives, search
from netlist2schematic.plugins.composition.axis_reading import WEIGHTS
from netlist2schematic.plugins.composition.decks import broad
from netlist2schematic.plugins.composition.rank_projection import describe_projection
from netlist2schematic.plugins.composition.towers import build
from netlist2schematic.plugins.composition.tracks import Tracks, track_order
from netlist2schematic.routing import interior
from netlist2schematic.routing.orthogonal_router import RoutingFailure
from netlist2schematic.routing.routing_rules import (
    build_scene, check_deadline, static_shape_conflicts,
)
from netlist2schematic.routing.sa_routing import RoutingValidationError, measure_routes

from .plan import Pose

FAILURES = (RoutingFailure, RoutingValidationError)
CROSS = 144
# Optional searches leave the last quarter second for original-pin validation.
VERIFY_MARGIN = .25


@dataclass
class Sketch:
    pose: Pose
    paths: list
    metrics: dict
    score: float
    detail: dict


def merit(view, metrics):
    """Charge each physical fact once, expressed in units of wire length.

    Fan width and shared-bias span are ambiguous at a fold. Their evidence
    saturates at a single local disruption. A split input pair, reversed
    arm or misaligned stack is still counted separately at each occurrence.
    A passive-only graph has no source/drain order to penalize.
    """
    score = metrics["wirelength"] + CROSS * metrics["crossings"] + 52 * metrics["bends"]
    if view is None:
        return score
    roles, phase, trace = view["roles"], view["early"], view["trace"]
    for key, value in roles["raw"].items():
        if key in ("fan", "bank", "trunk", "unused"):
            value = min(1., value)
        score += value * WEIGHTS[key]
    score += .45 * phase["organization"] + 140 * phase["stage_errors"]
    score += min(360, .32 * phase["reflected_arm_residual"])
    score += 142 * view["tap"]["error"] + 140 * view["channels"]["coupling"]
    score += 150 * view["channels"]["source"]
    if trace:
        score += .24 * trace["worst"] + .24 * trace["excursion"]
    return score


def competitive_trace(base, other, delta):
    """Bound extra length by documented savings on both tracing cues."""
    if delta > CROSS or other["crossings"] > base["crossings"] + 1:
        return False
    extension = other["wirelength"] - base["wirelength"]
    if extension <= CROSS:
        return True
    # Spending more than one crossing of length needs a shorter visual
    # trace on *both* axes of complexity. At least half the saved bend and
    # crossing cost must remain after paying for the extra wire.
    return (other["crossings"] < base["crossings"]
            and other["bends"] < base["bends"]
            and extension <= .1 * base["wirelength"] and delta <= -extension)


def assessment(circuit, pose, paths, metrics, deadline):
    """Compare different spacings, branch orders and attachments on like terms."""
    pl, scene = pose.placement, pose.scene
    detail, view = {}, None
    m = circuit.incidence
    if m and m.gates:
        view = describe_projection(m, pl, metrics, circuit.arms, paths)
        detail.update(roles=view["roles"]["raw"], penalty=view["roles"]["penalty"],
                      stage_errors=view["early"]["stage_errors"], trace=view["trace"])
    score = merit(view, metrics)
    # The external routing limit is local to each signal's *own* terminals.
    # Do not penalize an external pin for the necessary run to reach it.
    band = interior.plan(circuit.par, scene, deadline) if interior.enabled() else None
    if band:
        (over, side), _ = band.exposure(paths, scene)
        blocked = band.obstructed(paths, scene, deadline)
        score += 1.3 * over + 0.35 * side + 62 * blocked
        detail.update(over=over, side=side, blocked_rails=blocked)
    return Sketch(pose, paths, metrics, round(score, 3), detail)


def sketch(circuit, pose, deadline, counts, *, reopen=False, retained=None, interior_hint=None,
           formal_exits=()):
    """Try a sparse terminal board. Its paths require independent verification."""
    scene = pose.scene
    opts = scene.options
    if opts.grid_step != 2 or opts.center_spacing < 6 or not scene.pins:
        return None
    seeds = retained or {}
    if getattr(pose.placement, "passive_module_guides", None):
        from netlist2schematic.plugins.passive_skeleton.module_connections import complete_routes

        seeds = complete_routes(circuit.par, pose.placement, circuit.nets, circuit.index,
                                scene, deadline=deadline)
    board = Tracks(scene, interior=interior_hint) if interior_hint else Tracks(scene)
    if board.n > opts.max_nodes:
        counts["oversized_boards"] += 1
        return None

    # Reserve only the seats of known singleton ports, on a temporary
    # search board. Do not alter the fixed stubs or the scene's geometry.
    if formal_exits:
        from .entry_tracks import single_landings
        for _, _, _, seat in single_landings(scene, formal_exits, opts.halo):
            board.paint(board.bodies, seat, 0, closed=True)

    def try_tracks(grid, trials, *, long_first=False):
        order = track_order(scene, long_first, seeds)
        for _ in range(trials):
            check_deadline(deadline, "track_requests")
            counts["track_trials"] += 1
            paths, failed = grid.route(order, deadline, seeds=seeds)
            if paths is not None:
                counts["complete_sketches"] += 1
                stats = measure_routes(circuit.par, paths, pose.placement, scene, deadline)
                return assessment(circuit, pose, paths, stats, deadline)
            if not order or order[0] == failed:
                break
            order.remove(failed)
            order.insert(0, failed)
        return None

    trial = try_tracks(board, 2)
    if trial or not reopen or not interior.enabled():
        return trial
    # The oriented projections and ordinary sparse tracks both failed.
    # Add access coordinates at terminals before resorting to detailed A*.
    # A weakly oriented circuit has no trustworthy bank order for this step.
    deadline = min(deadline, perf_counter() + 1.8)
    region = interior.plan(circuit.par, scene, deadline)
    if region is not None:
        dense = Tracks(scene, landings=True, interior=region)
        if dense.n <= opts.max_nodes:
            counts["access_boards"] += 1
            return try_tracks(dense, 3) or try_tracks(dense, 3, long_first=True)
    return None


def static_pose(circuit, label, pl, data, deadline):
    if len(pl.comp_at) != len(circuit.comps):
        return None
    scene = build_scene(circuit.par, circuit.nets, pl, circuit.index, circuit.options,
                        deadline=deadline)
    if static_shape_conflicts(scene, deadline=deadline):
        return None
    return Pose(label, pl, data, scene)


class Frontier:
    """Deduplicate actual poses and bound retained search state, not net count."""

    def __init__(self, circuit):
        self.circuit = circuit
        self.shortlist = []
        self.seen = set()
        self.counts = Counter()
        self.unrouted = []
        self.stats = {"counts": self.counts}

    def offer(self, pose, deadline, *, relaxed=False):
        key = search.shape(pose.placement)
        if key in self.seen:
            return None
        self.seen.add(key)
        self.counts["poses"] += 1
        try:
            reopen = (relaxed and self.circuit.incidence is not None
                      and bool(self.unrouted) and not self.shortlist)
            draft = sketch(self.circuit, pose, deadline, self.counts, reopen=reopen)
        except FAILURES as error:
            if error.diagnostics.get("reason") == "power_connections":
                raise
            draft = None
        if draft is None:
            if len(self.unrouted) < 3:
                self.unrouted.append(pose)
            return None
        self.shortlist.append(draft)
        self.shortlist.sort(key=lambda row: row.score)
        del self.shortlist[10:]
        return draft

    def prioritize_blocks(self, deadline):
        """Prefer intact local groups within one crossing of the best wiring.

        Only previously connected sketches are eligible. Count unrelated
        components inside each role's own bounds with the same ancestry and
        confidence rules as the published structural diagnostics.
        """
        if len(self.shortlist) < 2 or not self.circuit.structures:
            return
        from netlist2schematic.layout.layout_quality import _structure_quality

        cutoff = min(deadline, perf_counter() + .025)
        c = self.circuit

        def organization(row):
            error, spread, groups = _structure_quality(
                row.pose.placement, c.comps, c.index, c.structures, cutoff)
            return error, spread, sum(len(g["interlopers"]) for g in groups)

        first = self.shortlist[0]
        wire = merit(None, first.metrics)
        try:
            alignment, dispersion, intrusions = organization(first)
            if not intrusions:
                return
            best, chosen = 0., None
            for i, row in enumerate(self.shortlist[1:], 1):
                delta = merit(None, row.metrics) - wire
                # Guard both local complexity and the total cost. A cheaper
                # trace cannot buy a cluster of new intersections.
                if not competitive_trace(first.metrics, row.metrics, delta):
                    continue
                axis, spread, count = organization(row)
                if count >= intrusions or axis > alignment + 1e-8 or spread >= dispersion:
                    continue
                # Each avoided intrusion is worth at most one crossing.
                # Axis errors are measured in hundreds of drawing units.
                gain = (CROSS * (intrusions - count) + 100 * (alignment - axis)
                        - (row.score - first.score))
                if gain > best:
                    best, chosen = gain, (i, axis, spread, count, delta)
            check_deadline(cutoff, "block_order")
        except FAILURES as exc:
            if exc.diagnostics.get("reason") == "power_connections":
                raise
            self.stats["block_priority"] = dict(status="expired")
            return
        if chosen is not None:
            i, axis, spread, count, delta = chosen
            self.shortlist.insert(0, self.shortlist.pop(i))
            self.stats["block_priority"] = dict(
                status="prioritized", from_index=i, gain=round(best, 3),
                wire_delta=round(delta, 3), intrusions=[intrusions, count],
                alignment=[alignment, axis], dispersion=[dispersion, spread])

    def explore(self, deadline):
        """Derive spatial alternatives from one oriented incidence graph."""
        c = self.circuit
        m = c.incidence
        if not m:
            self.stats["incidence"] = "unoriented"
            return
        wide = bool(m.gates) and broad(m, build(m, c.arms))
        start = perf_counter()
        stop = min(deadline, start + (8. if wide else 6.))
        columns = min(stop, start + (1.35 if wide else 2.3 if m.gates else 3.5))
        self.stats["incidence"] = "oriented"
        try:
            self._columns(columns)
        except FAILURES as err:
            if err.diagnostics.get("reason") == "power_connections":
                raise
            self.stats["order_stop"] = err.diagnostics.get("reason")
        if m.gates and perf_counter() < stop:
            try:
                self._ports(stop)
            except FAILURES as err:
                if err.diagnostics.get("reason") == "power_connections":
                    raise
                self.stats["interface_stop"] = err.diagnostics.get("reason")
        self.stats["sketch_seconds"] = round(perf_counter() - start, 5)

    def _columns(self, deadline):
        c = self.circuit
        stats = {}
        phases = search.column_poses(c.par, c.incidence, c.nets, c.index, c.options, deadline,
                                     stats, shape_limit=168 if c.incidence.gates else 240)
        self.stats["column_shapes"] = stats["shapes"]
        self.stats["feasible_columns"] = stats["feasible"]
        for _, pl, scene, _ in (phases or [])[:18]:
            check_deadline(deadline, "column_orders")
            if self.counts["complete_sketches"] >= 9:
                break
            self.offer(Pose("columns", pl, {}, scene), deadline)
        if self.shortlist:
            pl = self.shortlist[0].pose.placement
            for tighter in search.contractions(c.par, c.incidence, pl):
                check_deadline(deadline, "column_spacing")
                if self.counts["poses"] >= 24:
                    break
                pose = static_pose(c, "columns", tighter, {}, deadline)
                if pose:
                    self.offer(pose, deadline)

    def _ports(self, deadline):
        c = self.circuit
        stats = {}
        ordered = alternatives.port_poses(c.par, c.incidence, c.nets, c.index, c.arms,
                                           c.options, deadline, stats, bounded=True)
        self.stats["interface_shapes"] = sum(v["shapes"] for v in stats.values())
        best = float("inf")
        completed = 0
        for rank, family, predicted, pl, scene in ordered[:27]:
            check_deadline(deadline, "port_orders")
            if completed >= 12:
                break
            if rank >= 2 and predicted > best * 1.5 + 120:
                continue
            if self.offer(Pose(family, pl, {}, scene), deadline):
                best = min(best, predicted)
                completed += 1
