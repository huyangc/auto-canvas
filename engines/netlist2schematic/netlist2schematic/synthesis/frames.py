"""Localize only the uncertain part of a plan on a layered device frame.

A control loop, subcircuit symbol or unusual supply connection can prevent a
directed port projection. The electrical row planner handles those cases
without dropping any terminal, adding a supply or shorting passive nodes.
"""
from __future__ import annotations

from time import perf_counter

from netlist2schematic.layout import structured_placement as sp
from netlist2schematic.layout.column_pin_alignment import refine_column_pins
from netlist2schematic.layout.local_axis import refine as center_axes
from netlist2schematic.layout.series_alignment import refine_series_alignment
from netlist2schematic.plugins.columns.branch_rows import plan_branch_correspondence
from netlist2schematic.plugins.columns.column_layout import build_column_plan, refine_columns
from netlist2schematic.plugins.columns.row_estimate import make_row_estimator
from netlist2schematic.plugins.organization import branch_layout, route_preparation
from netlist2schematic.plugins.passive_skeleton import candidates as packing
from netlist2schematic.plugins.preflight.placement_preflight import repair_static_ports
from netlist2schematic.routing.routing_rules import check_deadline

from .search import static_pose


def open_channels(circuit):
    """Reserve the wider pitch for congested multi-terminal signal channels."""
    widths = [len(taps) - 1 for node, taps in circuit.nets.items()
              if not circuit.par.power_marker_sym(node) and len(taps) > 1]
    return bool(widths and max(widths) >= 8 and sum(widths) > len(circuit.comps) * 1.5)


def _flexible(circuit, seed, pitch, steps, deadline):
    """Place all symbols when there is no unique passive attachment host."""
    from netlist2schematic.plugins.passive_skeleton.pure_node_modules import refine
    from netlist2schematic.plugins.passive_skeleton.signal_islands import separate

    c = circuit
    par, devices, parts, nets, idx = c.par, c.devices, c.comps, c.nets, c.index
    rows = correspondence = None
    if not c.modules.get("guest_count"):
        original, _ = sp.legacy._allocate_rows(
            devices, parts, idx, c.levels["net_levels"], c.levels["device_levels"], c.attachment)
        estimate = make_row_estimator(devices, parts, nets, idx, c.levels, c.attachment,
                                      c.structures, seed, pitch, passive_layout="flexible")
        rows, correspondence = plan_branch_correspondence(
            par, devices, parts, nets, idx, original, c.structures,
            deadline=deadline, estimate_rows=estimate)
    pl, alignment, pairs = sp._initial_placement(
        devices, parts, nets, idx, c.levels, c.attachment, c.structures,
        seed, pitch, passive_layout="flexible", row_override=rows, deadline=deadline)
    pl, alignment, branches = branch_layout.initialize(
        par, pl, parts, nets, idx, devices, c.structures, alignment,
        options=c.options, deadline=deadline)
    _, _, schedule = sp._anneal(pl, nets, idx, alignment, pairs, steps,
                                min(deadline, perf_counter() + 12))
    roles = sp._orient_latch_clock_access(pl, devices, c.structures, idx)
    sp._enforce_geometry_floor(pl)
    pl, islands = separate(par, pl, parts, nets, idx, options=c.options, deadline=deadline)
    pl, nodes = refine(par, pl, parts, nets, idx, options=c.options, deadline=deadline)
    data = c.facts()
    data.update(annealing=schedule, role_adjustments=roles, signal_islands=islands,
                pure_node_modules=nodes or {}, layout_style="structured",
                layout_branches=branches, candidate_seed=seed,
                passive_skeleton=dict(plan=c.modules, applied=False),
                alignment_relations=[dict(devices=[parts[a]["id"], parts[b]["id"]], weight=w)
                                     for a, b, w in alignment],
                sym_pairs=[(parts[a]["id"], parts[b]["id"]) for a, b, _ in pairs])
    if correspondence is not None:
        data["layout_branch_rows"] = correspondence
    if getattr(pl, "passive_policy", None) == "flexible":
        from netlist2schematic.layout.passive_placement import passive_diagnostics

        data.update(passive_layout_policy="flexible", passive_layout=passive_diagnostics(pl))
    return pl, data


def _align(c, pl, data, deadline):
    """One local trial ledger covers axes and three-port amplifier attachments."""
    args = c.comps, c.nets, c.index
    end = min(deadline, perf_counter() + 1)
    remaining = 128

    def allowance():
        return dict(deadline=end, max_trials=max(0, remaining), seconds=max(0., end - perf_counter()))

    columns = build_column_plan(c.par, pl, *args, c.structures)
    pl, data = refine_columns(c.par, pl, *args, data, columns, c.options, **allowance())
    remaining -= data["layout_columns"]["trials"]
    pl, data = refine_series_alignment(c.par, pl, *args, data, c.options, **allowance())
    remaining -= data["series_alignment"]["trials"]
    pl, data = refine_column_pins(c.par, pl, *args, data, c.options, plan=columns, **allowance())
    pins = data["layout_pin_alignment"]
    remaining -= pins["trials"]
    if c.axes:
        before = pins["trials"]
        pl = center_axes(c.par, pl, c.nets, c.index, c.axes, pins,
                         c.options, end, max(0, remaining))
        remaining -= pins["trials"] - before
    if any(part["symbol"] == "opamp" for part in c.comps):
        from netlist2schematic.plugins.passive_skeleton.opamp_modules import refine_opamp_modules

        pl, report = refine_opamp_modules(c.par, pl, *args, c.modules, c.options, **allowance())
        data["opamp_attachments"] = report
        if report["applied"]:
            data["passive_skeleton"]["module_connections"] = pl.passive_module_guides
    return pl, data


def frame(circuit, wide, seed, steps, deadline, layout_budget, preflight, report):
    """One frame relaxation. Unplaced modules resume from the same active state."""
    c = circuit
    check_deadline(deadline, "frame_start")
    pitch = 1 if wide else 2
    report.update(pitch="open" if wide else "compact", steps=steps)
    modular = c.modules["applicable"] and not report.get("release_modules")
    if modular:
        failures = []
        packed, status = packing.pack_frame(
            c.devices, c.comps, c.nets, c.index, c.levels, c.attachment, c.structures,
            seed, pitch, c.modules, c.options, iterations=steps, deadline=deadline,
            columns=True, branch_layout="auto", packing_failures=failures,
            layout_budget=layout_budget, axis_pairs=c.axes, unified=True)
        if packed is None:
            report["insertion"] = status.get("stop_reason", "incomplete")
            if not failures:
                return None
            check_deadline(deadline, "frame_resume")
            packed = failures[0]["resume"](deadline)
            report["resumed"] = True
        pl, _, _, _, data = packed
    else:
        pl, data = _flexible(c, seed, pitch, steps, deadline)

    args = c.comps, c.nets, c.index
    organized = data.get("layout_branches", {}).get("applied")
    if organized:
        pl, data = route_preparation.prepare(c.par, pl, *args, data, c.options, deadline=deadline)
    if preflight:
        pl, data["port_preflight"] = repair_static_ports(c.par, pl, *args, c.options,
                                                       deadline=deadline)
    if not modular:
        pl, data = _align(c, pl, data, deadline)
    if organized:
        data = branch_layout.refresh(pl, c.comps, c.index, data, stage="before_final_routing")
        if not branch_layout.valid(pl):
            report["reason"] = "branch_contract"
            return None
    metadata = "embedded" if modular else "tiered"
    pose = static_pose(c, metadata, pl, data, deadline)
    if pose is not None:
        pose.draft_slot = str(pitch + 1)
    return pose
