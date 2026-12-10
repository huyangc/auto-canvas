"""Inventory descriptors must measure saved physical positions, not guest cells."""
import sys
from pathlib import Path
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'tools'))
from rsi_layout_inventory import _center


class InventoryCoordinatesTest(unittest.TestCase):
    def test_inserted_module_uses_local_offset_and_alignment(self):
        data = {'layout_grid': {'column_x': [64, 188], 'row_y': [64, 190]},
                'placement': {'R1': {'row': 1, 'col': 1, 'dx': 20,
                                     'local_offset': [-154, -92]}}}
        self.assertEqual(_center(data, 'R1'), (54, 98))

    def test_old_grid_origin_matches_saved_loader(self):
        self.assertEqual(_center({'placement': {'M1': {'row': 2, 'col': 3}}},
                                 'M1'), (525, 375))


if __name__ == '__main__':
    unittest.main()
