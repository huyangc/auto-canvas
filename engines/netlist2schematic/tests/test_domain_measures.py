"""Isolated power rows must not erase unreadable singletons."""

import unittest

from netlist2schematic.plugins.composition.axis_reading import supply_alignment


class DomainMeasures(unittest.TestCase):
    def test_one_row_a_lone_outlier_and_a_nearby_row(self):
        for levels in ([100] * 6, [100] * 5 + [460], [10, 10, 125, 125], [-200, -200, 60, 60, 60]):
            with self.subTest(levels=levels):
                self.assertTrue(all(a == b for a, b in supply_alignment(levels)))

    def test_two_independently_drawn_banks(self):
        levels = [50, 50, 50, 410, 410, 550]
        items = list(supply_alignment(levels))
        self.assertEqual(items[:3], [(0.0, 0.0)] * 3)
        self.assertEqual(items[-1], (1.5, 1.5))
        original, local = items[3]
        self.assertTrue(original > local > 0)
        self.assertEqual(list(supply_alignment([x - 484 for x in levels])), items)
        self.assertEqual(list(supply_alignment(levels[::-1])), items[::-1])
        self.assertEqual(list(supply_alignment([x * 1.0 for x in levels])), items)
