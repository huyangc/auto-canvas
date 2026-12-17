"""A signal can pass the edge of a power stub without touching its ink."""
from copy import deepcopy
import json
from pathlib import Path
import unittest

from netlist2schematic.rendering.ground_ink import fit_ground

GROUND = json.loads((Path(__file__).resolve().parents[1] /
    'analog-canvas-main/packages/components/definitions/ground.json').read_bytes())['symbol']


class GroundInkTest(unittest.TestCase):
    def test_clear_ground_keeps_original_geometry(self):
        result, end = fit_ground(GROUND, (44, 71), [((-22, 98), (70, 98))])
        self.assertIs(result, GROUND)
        self.assertEqual(end, (44, 71))

    def test_ordinary_and_directional_leads_keep_real_contact(self):
        saved = deepcopy(GROUND)
        for origin, offset in [((0, 0), 10), ((50, 712), 0), ((-8, -42), 11)]:
            x, y = origin
            signal = [((x-90, y+offset), (x+25, y+offset))]
            drawing, end = fit_ground(GROUND, origin, signal)
            self.assertEqual(end, (x, y-10))
            stem, *bars = drawing['primitives']
            self.assertEqual(stem['from'], GROUND['pins'][0]['at'])
            self.assertEqual(stem['to']['y'], bars[0]['from']['y'])
            self.assertEqual(len({bar['from']['y'] for bar in bars}), 3)
            self.assertTrue(all(bar['from']['y'] <= offset-3 for bar in bars))
        self.assertEqual(saved, GROUND)

    def test_unknown_ground_artwork_is_not_reinterpreted(self):
        shape = dict(GROUND, primitives=GROUND['primitives'][:-1])
        result, origin = fit_ground(shape, (0,0), [((-40,10), (40,10))])
        self.assertIs(result, shape)
        self.assertEqual(origin, (0,0))
