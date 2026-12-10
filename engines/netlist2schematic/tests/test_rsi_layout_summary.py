"""A successful picture or a wire win is not a confirmed layout improvement."""
from copy import deepcopy
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]/'tools'))
from rsi_layout_summary import summarize_rows


class LayoutSummaryTests(unittest.TestCase):
    def row(self, tag='E001'):
        side = dict(record_sha256='pinned', record=dict(routing_stage='normal'),
                    audit=dict(status='valid', metrics=dict(wirelength=100, crossings=2, bends=4)),
                    timing=dict(generation_seconds=3))
        return dict(tag=tag, before=deepcopy(side), after=deepcopy(side), frozen_comparison=None)

    def test_missing_metrics_and_reviews_remain_unknown(self):
        row = self.row(); del row['after']['audit']['metrics']['wirelength']
        value = summarize_rows([row], ['E001'])
        self.assertEqual(value['frozen_decisions']['before'], {'unknown': 1})
        self.assertIsNone(value['paired_native_totals']['wirelength']['after'])
        self.assertEqual(value['totals']['after']['wirelength']['measured'], 0)
        self.assertFalse(value['goal_layout_count_met'])
        self.assertEqual(value['material_layout_benefits'], [])

    def test_failed_or_bus_output_is_not_offset_by_other_success(self):
        a, b = self.row(), self.row('E002')
        a['after']['audit']['status'] = 'invalid'
        b['after']['record']['routing_stage'] = 'bus_fallback'
        value = summarize_rows([a,b], ['E001','E002'])
        self.assertEqual(value['new_failures'], ['E001','E002'])
        self.assertEqual(value['new_bus'], ['E002'])
        self.assertEqual(value['valid']['after'], 0)

    def test_review_must_bind_exact_images_and_state_material_reason(self):
        row = self.row()
        review = dict(tag='E001', before_record_sha256='pinned', after_record_sha256='old',
                      engineer_confirmed=True, material_layout_benefit=True,
                      topology='paired_inputs', reason='input pair kept together')
        self.assertFalse(summarize_rows([row], ['E001'], [review])['material_layout_benefits'])
        review['after_record_sha256'] = 'pinned'
        self.assertEqual(len(summarize_rows([row], ['E001'], [review])['material_layout_benefits']), 1)

    def test_partial_or_duplicate_scope_is_rejected(self):
        for rows, expected in [([self.row()], ['E001','E002']),
                               ([self.row(),self.row()], ['E001'])]:
            with self.assertRaises(ValueError):
                summarize_rows(rows, expected)
