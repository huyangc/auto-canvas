"""The guided projection search may not overcharge any path."""

import itertools
import unittest

from netlist2schematic.plugins.composition.tracks import _turn_bounds


class TrackBounds(unittest.TestCase):
    def test_admissible_on_all_heading_sequences(self):
        for bend in (0, 11, 90):
            for start, finish in itertools.product((0, 1), repeat=2):
                for length in range(6):
                    for moves in itertools.product((0, 1), repeat=length):
                        sides = [start, *moves, finish]
                        actual_cost = length + bend * sum(
                            a != b for a, b in itertools.pairwise(sides)
                        )
                        dx = moves.count(0)
                        dy = length - dx
                        direct, across = (dx, dy) if start == 0 else (dy, dx)
                        for goals in [{finish}, {0, 1}]:
                            h = direct + _turn_bounds([across], goals, start, bend)[0]
                            self.assertLessEqual(h, actual_cost)

    def test_two_turns_to_parallel_goal(self):
        self.assertEqual(_turn_bounds([0, 42], {0}, 0, 25), [0, 92])
        self.assertEqual(_turn_bounds([0, 42], {0}, 1, 25), [25, 67])
        self.assertEqual(_turn_bounds([0, 42], {0, 1}, 1, 25), [0, 67])
