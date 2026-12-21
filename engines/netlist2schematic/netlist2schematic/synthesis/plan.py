"""Electrical facts shared by geometry search, routing and recovery.

An acyclic conduction projection is optional. The original device graph and
visible pins remain authoritative even when no projection can be derived.
"""
from __future__ import annotations

from dataclasses import dataclass
from functools import cached_property
from pathlib import Path

from netlist2schematic.layout import structured_placement as sp
from netlist2schematic.plugins.composition.arms import correspondence
from netlist2schematic.plugins.composition.topology import compile_model
from netlist2schematic.plugins.passive_skeleton.plan import compile_plan


@dataclass
class Circuit:
    par: object
    source: Path
    cell: str | None
    devices: dict
    comps: list
    nets: dict
    index: dict
    levels: dict
    structures: list
    attachment: dict
    options: object
    incidence: object | None

    @classmethod
    def read(cls, par, source, cell, options):
        devices = sp.parse_netlist(source, cell=cell)
        doc = sp.to_document(devices)
        comps, nets = list(doc["components"]), dict(doc["nets"])
        if not comps:
            raise ValueError("The selected netlist contains no supported devices")
        index = {part["id"]: i for i, part in enumerate(comps)}
        levels = sp.dl.compute_levels(devices)
        conduction = {
            d[pin] for d in devices.values() if sp._active(d)
            for pin in ("d", "s", "c", "e") if d.get(pin) is not None
        }
        attachment = sp.legacy.attach_info(devices, levels["net_levels"], conduction)
        fixed = any(c.get("fixed") for c in comps)
        return cls(par, Path(source), cell, devices, comps, nets, index, levels,
                   sp._structures(devices), attachment, options,
                   None if fixed else compile_model(par, comps))

    @cached_property
    def arms(self):
        return correspondence(self.incidence) if self.incidence is not None else None

    @cached_property
    def modules(self):
        return compile_plan(self.par, self.devices, self.comps, self.nets, self.structures)

    @cached_property
    def axes(self):
        from netlist2schematic.layout.local_axis import input_pairs

        return input_pairs(self.source, self.cell, self.comps, self.nets, self.structures,
                           devices=self.devices)

    def facts(self):
        return dict(levels=self.levels["device_levels"], structs=self.structures,
                    attach=self.attachment, sym_pairs=[])


@dataclass
class Pose:
    """A complete static pose. Hints and attempted routes never prove success."""
    family: str
    placement: object
    metadata: dict
    scene: object
    # Only a complete primary frame has an editable checkpoint identity.
    # Projection sketches have none, even when they reach detailed routing.
    draft_slot: str | None = None
