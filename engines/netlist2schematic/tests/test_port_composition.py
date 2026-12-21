"""Independent tests of topology, proposals, routing, acceptance and replay."""

from __future__ import annotations

import inspect
import json
import os
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from time import perf_counter
from unittest.mock import Mock, patch

from netlist2schematic.flow import run_flow
from netlist2schematic.plugins.composition.choose import compare
from netlist2schematic.plugins.composition.comparison import decide, describe_stage
from netlist2schematic.plugins.composition.corridors import chains
from netlist2schematic.plugins.composition.criterion import prefer
from netlist2schematic.plugins.composition.fold import panel, squeeze
from netlist2schematic.plugins.composition.geometry import arrangements, placement
from netlist2schematic.plugins.composition.ladders import passive_ladder
from netlist2schematic.plugins.composition.search import search
from netlist2schematic.plugins.composition.topology import compile_model
from netlist2schematic.plugins.composition.tracks import solve
from netlist2schematic.routing.routing_rules import RoutingOptions, build_scene
from netlist2schematic.routing.sa_routing import (
    RoutingValidationError,
    validate_final_routes,
)

PAIR = """* symmetric differential transconductor
Rleft vdd p 4k
Rright vdd q 4k
Mleft p a t 0 nmos
Mright q b t 0 nmos
Ireturn t 0 4u
Rlink p k 400
Cbridge k q 2p
.end
"""
BANK = """* parallel loads
I1 vdd a 20u
I2 vdd b 30u
I3 a 0 20u
I4 b 0 30u
R1 vdd a 1k
R2 vdd b 2k
R3 a 0 1k
R4 b 0 2k
.end
"""


class TestPortComposition(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.par = run_flow.load_local("place_and_route", "place-and-route.py")
        cls.reader = run_flow.load_local("parse_netlist", "parse-netlist.py")

    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.path = self.root / "example.cir"
        self.opts = RoutingOptions()

    def circuit(self, text=PAIR):
        self.path.write_text(text, encoding="utf8")
        doc = self.reader.parse(self.path)
        comps = doc["components"]
        self.index = {c["id"]: k for k, c in enumerate(comps)}
        self.model = compile_model(self.par, comps)
        self.nets = doc["nets"]
        return self.model

    def test_renaming_permutation_and_mirror(self):
        m = self.circuit()
        old = dict(zip(m.names, m.keys))
        self.assertEqual([k for i, j, k in m.peers], ["fork"])
        self.assertEqual(len(chains(m)[0][0]), 2)
        rows = (
            PAIR.replace(" p ", " sigX ")
            .replace(" q ", " sigY ")
            .replace("Mleft", "M94")
            .splitlines()
        )
        new = self.circuit("\n".join([rows[0], *rows[-2:0:-1], ".end"]))
        newcolors = dict(zip(new.names, new.keys))
        newcolors["Mleft"] = newcolors.pop("M94")
        self.assertEqual(old, newcolors)
        self.assertEqual(2, len(chains(new)[0][0]))
        pl = next(arrangements(self.par, new, perf_counter() + 3))
        mirrored = placement(
            self.par,
            new.comps,
            {
                i: (80 - pl.pos_of(i)[0], pl.pos_of(i)[1] + 100, 1 - o if i in new.gates else o)
                for i, o in enumerate(pl.orient)
            },
        )
        for key in ("tail", "pair_skew", "stack", "order_swaps", "facing"):
            metrics = {"wirelength": 20, "bends": 0, "crossings": 0}
            a, b = [describe_stage(new, p, metrics)["v1"]["raw"] for p in (pl, mirrored)]
            self.assertEqual(a.get(key), b.get(key))

    def test_branch_breaks_series_path(self):
        m = self.circuit(PAIR.replace(".end", "Rtest k z 45\n.end"))
        self.assertTrue(all(len(group) == 1 for group, n in chains(m)))

    def test_conduction_cycle_and_custom_symbol_abstain(self):
        self.assertIsNone(
            self.circuit("* cycle\nM1 b q a 0 nmos\nM2 a z b 0 nmos\nR3 b 0 1k\n.end")
        )
        m = self.circuit()
        self.assertIsNone(
            compile_model(self.par, [dict(m.comps[0], geometry_symbol="user"), *m.comps[1:]])
        )

    def test_join_existing_escapes_still_checks_the_whole_scene(self):
        from netlist2schematic.plugins.composition.tracks import Tracks

        m = self.circuit(
            "* facing ports\nR1 vdd a 4k\nM1 a gate 0 0 nmos\nM2 b gate 0 0 nmos\n.end\n"
        )
        for pitch in (92, 96, 98, 88):
            with self.subTest(pitch=pitch):
                pl = placement(
                    self.par,
                    m.comps,
                    {
                        self.index["M1"]: (110, 200, 1),
                        self.index["M2"]: (90 + pitch, 200, 0),
                        self.index["R1"]: (100, 100, 0),
                    },
                )
                scene = build_scene(self.par, self.nets, pl, self.index, self.opts)
                tracks = Tracks(scene)
                first, second = scene.pins["gate"]
                path = tracks.join(
                    second, [first.stub], tracks.masks("gate", {}), perf_counter() + 1
                )
                self.assertEqual(path == [], pitch <= 96)
                result = solve(self.par, self.nets, pl, self.index, scene, perf_counter() + 1)
                if pitch == 88:
                    self.assertIsNone(result)  # Overlapping bodies still fail.
                else:
                    self.assertTrue(result[2]["valid"])

    def test_no_pair_through_ground(self):
        m = self.circuit(PAIR.replace(" t 0 nmos", " 0 0 nmos"))
        self.assertFalse(any(k == "fork" for _, _, k in m.peers))

    def test_upper_and_lower_direct_loads_share_pin_axis(self):
        m = self.circuit()
        p = next(arrangements(self.par, m, perf_counter() + 5))
        self.assertEqual(len(m.names), len(p.comp_at))
        for k in m.gates:
            (h,) = m.above[m.nodes[k]["D"]]
            pin = next(pin for pin, n in m.nodes[h].items() if n == m.nodes[k]["D"])
            self.assertEqual(p.pin_world(k, "D")[0], p.pin_world(h, pin)[0])
        self.assertEqual(len({p.pos_of(i)[1] for i in m.links}), 1)
        self.assertTrue(all(p.pin_dir(i, "1") in ("east", "west") for i in m.links))

    def test_component_size_does_not_scale(self):
        m = self.circuit(BANK)
        p = next(passive_ladder(self.par, m))
        q = squeeze(self.par, m, p, 0.9, 0.9)
        self.assertNotEqual(q.pos_of(0), p.pos_of(0))
        for k, nodes in enumerate(m.nodes):
            for pin in nodes:
                a, b = [
                    tuple(x - y for x, y in zip(v.pin_world(k, pin), v.pos_of(k))) for v in (p, q)
                ]
                self.assertEqual(a, b)

    def test_nonbranching_arms_leave_hub_horizontally(self):
        m = self.circuit("* passive hub\nR1 vdd a 2k\nR2 a 0 1k\nL1 a b 2u\nC1 b 0 1p\n.end")
        pl = next(panel(self.par, m))
        self.assertIn(pl.pin_dir(self.index["L1"], "1"), ("west", "east"))
        self.assertIn(pl.pin_dir(self.index["C1"], "1"), ("north", "south"))

    def test_mask_route_and_corrupt_trace(self):
        m = self.circuit(BANK)
        pl = next(passive_ladder(self.par, m))
        scene = build_scene(self.par, self.nets, pl, self.index, self.opts)
        routes, _, valid = solve(self.par, self.nets, pl, self.index, scene, perf_counter() + 3)
        self.assertTrue(valid["valid"])
        self.assertEqual(valid["router"], "column-tracks-v1")
        with self.assertRaises(RoutingValidationError):
            validate_final_routes(
                self.par, self.nets, pl, self.index, routes[1:], options=self.opts
            )
        scene = build_scene(self.par, self.nets, pl, self.index, RoutingOptions(max_nodes=1))
        self.assertIsNone(solve(self.par, self.nets, pl, self.index, scene, perf_counter() + 3))

    def test_expiration_before_first_proposal(self):
        m = self.circuit()
        output = list(search(self.par, m, self.nets, self.index, self.opts, perf_counter() - 1, {}))
        self.assertEqual([], output)

    def test_declines_unverified_or_expired(self):
        m = self.circuit(BANK)
        row = ((), None, m.comps, self.nets, self.index, {}, None, None, "3")
        budget = Mock()
        budget.remaining.return_value = 0
        for checker, expected in [
            (None, "formal_validation_required"),
            (Mock(), "publication_reserve"),
        ]:
            chosen, _, report = compare(
                row, {}, self.par, self.path, None, self.opts, "safe", 1, "strict", checker, budget
            )
            self.assertIs(chosen, row)
            self.assertEqual(expected, report["reason"])

    def test_scope_and_default(self):
        self.assertIsNone(inspect.signature(run_flow.run).parameters["composition"].default)
        with self.assertRaisesRegex(ValueError, "composition"):
            run_flow.run(self.path, composition="typo")
        self.circuit()
        with self.assertRaisesRegex(ValueError, "composition auto requires"):
            run_flow.run(
                self.path, out_dir=self.root / "out", composition="auto", passive_skeleton="off"
            )

    def test_zero_crossing_protection_independent_from_proxy(self):
        def stats(wl, x, q):
            return dict(
                organization=q,
                cost=q,
                stage_cost=q,
                v1=dict(raw={}),
                metrics=dict(wirelength=wl, bends=5, crossings=x),
            )

        a, b = stats(400, 0, 1000), stats(440, 1, 200)
        self.assertEqual(prefer(a, b), "better")
        self.assertEqual(decide(a, b), "keep_clear_drawing")

    def test_rollback_and_incompatible_primary_modes_skip_projection(self):
        from netlist2schematic.common.retained_strategies import DEFAULTS_FLAG

        self.circuit(BANK)
        for i, (options, env) in enumerate(
            [
                ({"composition": "off"}, {}),
                ({"formal_output": "off", "composition": "off"}, {}),
                ({"column_layout": "off"}, {}),
                ({"branch_layout": "off"}, {}),
                ({}, {DEFAULTS_FLAG: "off"}),
                ({"candidate_id": 2}, {}),
            ]
        ):
            with (
                self.subTest(options=options, env=env),
                patch.dict(os.environ, env),
                patch(
                    "netlist2schematic.plugins.composition.choose.compare",
                    side_effect=AssertionError("unexpected port-driven alternative"),
                ),
            ):
                target = self.root / f"optout-{i}"
                run_flow.run(
                    self.path, iterations=20, simplify_seconds=0, out_dir=target, **options
                )
                data = json.loads(next(target.glob("*-placement.json")).read_text(encoding="utf8"))
                self.assertNotEqual(str(data.get("candidate_id")), "4")
                self.assertTrue(data["validation"]["valid"])

    def test_clearance_kernel_default_is_reversible(self):
        from netlist2schematic.common.retained_strategies import (
            DEFAULTS_FLAG,
            strategy_mode,
        )
        from netlist2schematic.routing.clearance_math import FLAG

        with patch.dict(os.environ, {}, clear=True):
            self.assertEqual(strategy_mode(FLAG), "direct")
            os.environ[DEFAULTS_FLAG] = "off"
            self.assertEqual(strategy_mode(FLAG), "off")
            os.environ[DEFAULTS_FLAG] = "on"
            os.environ[FLAG] = "off"
            self.assertEqual(strategy_mode(FLAG), "off")

    def test_formal_export_replay_and_capture(self):
        self.circuit(BANK)
        out = self.root / "out"
        run_flow.run(
            self.path,
            iterations=30,
            out_dir=out,
            capture_candidates=True,
            simplify_seconds=0,
            time_seconds=45,
        )
        file = next(out.glob("*-placement.json"))
        data, _, par, pl, _, nets, ix = run_flow.load_placement(file)
        self.assertEqual(data["candidate_id"], "4")
        self.assertFalse(data["annealing"]["used"])
        manifest = json.loads((out / "candidates/manifest.json").read_text(encoding="utf8"))
        self.assertEqual(set(manifest["snapshots"]), {"4"})
        self.assertEqual(manifest["pipeline"]["candidate_order"], ["4"])
        for key in ("2", "3"):
            self.assertEqual(manifest["candidates"][key]["status"], "not_run")
        self.assertEqual(manifest["selected_candidate"], "4")
        self.assertTrue(next(out.glob("*-formal.svg")).is_file())
        self.assertEqual(len(set(pl.cell_of)), len(self.model.names))
        validate_final_routes(par, nets, pl, ix, list(data["routes"].items()), options=self.opts)
        with patch(
            "netlist2schematic.plugins.composition.choose.search", side_effect=AssertionError
        ):
            run_flow.simplify_placement(file, out_dir=self.root / "copy", simplify_routes="off")
        copy = json.loads(
            next((self.root / "copy").glob("*-placement.json")).read_text(encoding="utf8")
        )
        self.assertEqual(copy["placement"], data["placement"])
        self.assertEqual(copy["routes"], data["routes"])
