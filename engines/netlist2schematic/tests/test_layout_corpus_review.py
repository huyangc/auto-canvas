"""An export error must remain visible, without dropping other comparisons."""
import argparse
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'tools'))
import layout_corpus_review as review


class CorpusReviewTests(unittest.TestCase):
    def fixture(self, root, *, stale=False):
        review.save(root/'protocol.json', {'baseline_engine':str(root/'engine')})
        source=root/'input.cir';source.write_text('R1 a 0 1k\n',encoding='utf8')
        for label in ('before','after'):
            review.save(root/'runs'/label/'request-plan.json', {'cases':['A','B']})
            for tag in ('A','B'):
                folder=root/'runs'/label/tag/'attempt-01'
                record=folder/'experiment-record.json'
                review.save(record,dict(total_seconds=1,metrics=dict(wirelength=10,crossings=0,bends=0)))
                review.save(folder/'independent-audit.json', dict(
                    record_sha256='changed' if stale else review.file_hash(record),status='valid',width=20,height=30))
        args=argparse.Namespace(experiment=root,name='review',pair=['before,after'])
        return args,{k:dict(source=str(source)) for k in ('A','B')}

    def test_failed_export_preserves_case_log_and_continues(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);args,inputs=self.fixture(root);calls=[]
            def execute(command, **kwargs):
                calls.append(command)
                tag=command[-1]
                if tag=='A':
                    return argparse.Namespace(returncode=1,stdout='Export path failed; native result untouched')
                destination=Path(command[command.index('--out-dir')+1])
                review.save(destination/'review.json',dict(candidates={
                    '2':dict(status='independently_valid'),'3':dict(status='not_executed')}))
                (destination/'index.html').write_text('result',encoding='utf8')
                return argparse.Namespace(returncode=0,stdout='exported')
            with patch.object(review,'frozen_inputs',return_value=inputs),patch.object(review.subprocess,'run',side_effect=execute):
                review.build(args)
            result=review.read(root/'review/comparison.json')
            self.assertEqual(len(calls),2)
            a,b=result['cases'];self.assertEqual([x['tag'] for x in result['cases']],['A','B'])
            self.assertEqual(a['candidates']['2']['status'],'export_failed')
            self.assertEqual(a['export_exit_code'],1);self.assertIsNone(a['review_sha256'])
            self.assertEqual(b['candidates']['3']['status'],'not_executed')
            self.assertEqual(b['current']['geometry_and_readability']['width'],20)
            self.assertIsNone(b['current']['geometry_and_readability']['wire_research'])
            self.assertIn('A-export.log',(root/'review/index.html').read_text(encoding='utf8'))

    def test_stale_independent_audit_is_not_presented_as_valid(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);args,inputs=self.fixture(root,stale=True)
            with patch.object(review,'frozen_inputs',return_value=inputs),patch.object(review.subprocess,'run') as export:
                with self.assertRaisesRegex(ValueError,'Stale independent audit'):
                    review.build(args)
            export.assert_not_called()


if __name__=='__main__':
    unittest.main()
