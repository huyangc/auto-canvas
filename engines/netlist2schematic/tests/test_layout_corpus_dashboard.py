"""Chinese report text must survive the exact UTF-8 write/read path."""
from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'tools'))
from layout_corpus_dashboard import render


class CorpusDashboardTests(unittest.TestCase):
    def test_utf8_text_and_counts_are_not_question_marks(self):
        record=dict(metrics=dict(wirelength=100,crossings=1,bends=2))
        html=render(dict(entries=[1,2,3]),dict(cases=[1,2]),dict(discovery=[1],supplement=[2]),
                    dict(screened=[1,2,3]),dict(cases=[dict(baseline=record,current=record)]))
        with tempfile.TemporaryDirectory() as tmp:
            path=Path(tmp)/'index.html';path.write_text(html,encoding='utf8',newline='\n')
            restored=path.read_bytes().decode('utf8')
        self.assertIn('从大量GT归纳可扩展布局范式',restored)
        self.assertIn('<strong>3</strong>',restored)
        self.assertNotIn('????',restored)
        self.assertIn('charset="UTF-8"',restored)

    def test_failed_run_without_metrics_remains_visible_as_unknown(self):
        html=render(dict(entries=[]),dict(cases=[]),dict(discovery=[],supplement=[]),
                    dict(screened=[]),dict(cases=[dict(baseline=dict(metrics=None),
                        current=dict(metrics=dict(wirelength=100,crossings=0,bends=1)))]))
        self.assertIn('1 张定向先导例',html)
        self.assertIn('<td>未知</td><td>100</td>',html)
        self.assertIn('<td>未知</td><td>0</td>',html)


if __name__=='__main__':unittest.main()
