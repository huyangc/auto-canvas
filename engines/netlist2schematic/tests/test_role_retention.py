"""Incumbent integrity is relative to the input topology and rendered poses."""

import unittest

from netlist2schematic.plugins.composition.retention import protect
from netlist2schematic.plugins.composition.topology import compile_model


class Symbols:
    @staticmethod
    def power_marker_sym(n):
        return {"up": "vdd-port", "down": "gnd-port"}.get(n)


class Drawing:
    def __init__(self, xs, ys, *, horizontal=False):
        self.xy = list(zip(xs, ys))
        self.horizontal = horizontal

    def pos_of(self, i):
        return self.xy[i]

    def pin_world(self, i, pin):
        return self.xy[i]

    def pin_dir(self, i, pin):
        return "east" if self.horizontal else "north"


def model(*rows):
    items = []
    for n, line in enumerate(rows):
        kind, *args = line.split()
        pins = {"nmos": "DGS", "pmos": "DGS", "npn": "CBE"}.get(kind, "12")
        items.append(dict(symbol=kind, id=f"d{n}", nodes=dict(zip(pins, args))))
    return compile_model(Symbols, items)


def quality(flow=0, w=100, b=1, errors=0):
    return dict(v1=dict(raw=dict(flow=flow)), metrics=dict(wirelength=w, bends=b), stage_errors=errors)


def issues(m, left, right, a=None, b=None):
    return {v["reason"] for v in protect(m, left, right, a or quality(), b or quality())}


class TestRoleRetention(unittest.TestCase):
    def test_existing_local_pair_is_not_a_bounding_box(self):
        m = model("nmos p bias down", "nmos q bias down", "nmos v xx down", "capacitor q down")
        old = Drawing([0, 200, 400, 100], [0] * 4)
        self.assertFalse(issues(m, old, Drawing([0, 200, 400, 100], [0, 26, 0, 0])))
        self.assertEqual({"split_gate"}, issues(m, old, Drawing([0, 200, 100, 0], [0, 0, 0, 100])))
        self.assertFalse(issues(m, Drawing([0, 200, 100, 0], [0, 0, 0, 100]), old))

    def test_common_bias_fanout_is_not_a_collection_of_pairs(self):
        m = model("nmos p bias down", "nmos q bias down", "nmos v bias down")
        self.assertFalse(issues(m, Drawing([0, 1, 2], [0] * 3), Drawing([2, 0, 1], [0] * 3)))

    def test_shared_nonrail_source_keeps_compact_fan(self):
        m = model("npn p a x", "npn q b x", "npn r c x", "npn s d down", "current-source x down")
        a = Drawing([0, 100, 200, 300, 100], [0, 0, 0, 0, 100])
        b = Drawing([0, 100, 300, 200, 100], [0, 0, 0, 0, 100])
        self.assertEqual(issues(m, a, b), {"split_fan"})

    def test_follow_controls_on_both_sides_including_a_reflection(self):
        m = model("nmos p g down", "nmos q g down", "nmos up p x", "nmos up q y")
        for sign in (1, -1):
            a = Drawing([sign * x for x in (0, 100, -100, 200)], [0, 0, 100, 100])
            b = Drawing([sign * x for x in (0, 100, 200, 300)], [0, 0, 100, 100])
            self.assertEqual(issues(m, a, b), {"output_flanks"})
            self.assertFalse(issues(m, b, a))
            crossed = Drawing([0, 100, 200, -100], [0, 0, 100, 100])
            mirrored = Drawing([100, 0, 200, -100], [0, 0, 100, 100])
            self.assertEqual(issues(m, a, crossed), {"output_identity"})
            self.assertFalse(issues(m, a, mirrored))

    def test_ambiguous_control_load_does_not_force_wings(self):
        m = model("nmos p g down", "nmos q g down", "nmos up p x", "nmos up q y", "nmos up q z")
        a = Drawing([0, 100, -100, 200, 300], [0, 0, 100, 100, 100])
        b = Drawing([0, 100, 200, 300, 400], [0, 0, 100, 100, 100])
        self.assertNotIn("output_flanks", issues(m, a, b))

    def test_series_alignment_uses_both_terminals(self):
        for name in ("resistor", "inductor", "capacitor"):
            m = model("nmos up u x", name + " x y", "nmos y v down")
            a = Drawing([110, 110, 110], [0, 100, 200])
            b = Drawing([110, 110, 110], [0, 100, 200], horizontal=True)
            self.assertEqual(issues(m, a, b), set() if name == "capacitor" else {"broken_series_axis"})
            self.assertFalse(issues(m, a, Drawing([110, 130, 110], [0, 100, 200])))

    def test_control_trade_needs_more_than_a_mirror_change(self):
        m = model("nmos a p down", "nmos b q down", "nmos c r down")
        a = Drawing([0, 100, 200], [0] * 3)
        self.assertFalse(issues(m, a, a, quality(), quality(1)))
        self.assertEqual(
            issues(m, a, a, quality(), quality(1, 140, 3)), {"input_access_with_longer_path"}
        )
        self.assertFalse(issues(m, a, a, quality(errors=1), quality(1, 140, 3)))
