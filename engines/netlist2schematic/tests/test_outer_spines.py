"""A data or bias net may form a visual spine without becoming a supply."""
from types import SimpleNamespace as Node
from unittest import TestCase

from netlist2schematic.synthesis import outer_spines as rims


def board(xs=(-20, 44, 120), side=-1, shift=0, high=40, turn=180, split=True):
    def p(x, y):
        return (x, shift - side*y)

    def pin(kind, x, y, dy=0):
        return Node(pin=kind, escape=p(x, y), direction=(int(dy == 0), dy))

    spine = [pin('S' if side < 0 else 'E', x, 40, side) for x in xs]
    pins = {'tap': spine, 'out': [pin('G', -10, high), pin('B', turn, 92)]}
    scene = Node(pins=pins, options=Node(cross_clearance=12))
    lines = [(p(-50, 18), p(turn, 18))]
    if split and turn > 32:
        lines = [(p(x, 18), p(u, 18)) for x, u in [(-50, 32), (32, turn)]]
    # A draw of the spine itself, including an outer tap, is not a return.
    lines.extend([(p(11, 18), p(11, 60)), (p(0, 62), p(118, 62))])
    return Node(pose=Node(scene=scene), paths=[
        ('tap', [(p(-75, 13), p(100, 13))]), ('out', lines)])


class SourceSpineTests(TestCase):
    def test_mirror_translate_polarity_and_cut_invariance(self):
        for side in (-1, 1):
            for split in (True, False):
                sketch = board(side=side, shift=590, split=split)
                layout = rims.spines(sketch.pose.scene)
                self.assertEqual(len(layout), 1)
                self.assertEqual(rims.spill(layout, sketch)['tap', 'out', side], 140)
                self.assertNotIn(('tap', 'tap', side), rims.spill(layout, sketch))
                self.assertTrue(rims.escapes(layout, {}, sketch))
                self.assertFalse(rims.escapes(layout, rims.spill(layout, sketch), sketch))
                self.assertIsNotNone(rims.corridor(layout))

    def test_do_not_protect_a_lone_pair_a_short_twig_or_an_internal_row(self):
        for taps in [(-40, 100), (0, 46, 52), (0, 0, 125)]:
            self.assertFalse(rims.spines(board(xs=taps).pose.scene))
        sketch = board()
        sketch.pose.scene.pins['tap2'] = [Node(pin='S', escape=(82, 0), direction=(0, -1))]
        self.assertFalse(rims.spines(sketch.pose.scene))
        self.assertIsNone(rims.corridor(()))
        self.assertIsNone(rims.corridor([('a', -1, 62, 10, 150), ('b', 1, 45, 10, 150)]))

    def test_required_port_and_unrelated_region_do_not_count(self):
        for sketch in [board(high=12), board(turn=10), board(xs=(210, 310, 380))]:
            layout = rims.spines(sketch.pose.scene)
            self.assertFalse(rims.escapes(layout, {}, sketch))
        sketch = board()
        layout = rims.spines(sketch.pose.scene)
        self.assertTrue(rims.escapes(layout, {('tap', 'other', -1): 1000}, sketch))
