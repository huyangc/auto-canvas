import sys
from pathlib import Path
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]/'tools'))
from rsi_summary import percentile, stats


def row(seconds, state='valid', stage='normal', status='complete'):
    return {'total_seconds':seconds, 'audit':{'status':state},
            'status':status, 'routing_stage':stage}


class SummaryTests(unittest.TestCase):
    def test_failed_time_and_bus_stay_in_denominator_not_success_speed(self):
        result=stats([
            {'baseline':row(10), 'current':row(8), 'svg_identical':True},
            {'baseline':row(120,'not_generated',status='timeout'),
             'current':row(50,stage='bus_fallback'), 'svg_identical':False},
            {'baseline':row(20), 'current':row(2,'invalid',status='failed'), 'svg_identical':False}])
        self.assertEqual(result['requests'],3)
        self.assertEqual(result['baseline']['total_request_seconds'],150)
        self.assertEqual(result['current']['total_request_seconds'],60)
        self.assertEqual(result['current']['ordinary_success'],1)
        self.assertEqual(result['current']['bus_success'],1)
        self.assertEqual(result['current']['matched_p50_seconds'],8)
        self.assertEqual(result['baseline']['matched_p50_seconds'],10)
        self.assertEqual(result['current']['first_legal_observation_count'],0)

    def test_empty_times_are_unknown_not_zero(self):
        self.assertIsNone(percentile([], .9))
        self.assertEqual(percentile([10,20],.9),19)


if __name__ == '__main__':
    unittest.main()
