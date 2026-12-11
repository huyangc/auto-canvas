"""An export error must remain visible, without dropping other comparisons."""
import argparse
import json
import shutil
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'tools'))
import layout_corpus_review as review


class CorpusReviewTests(unittest.TestCase):
    def setUp(self):
        # Artifact integrity itself is covered by rsi_measure tests. Here
        # exercise propagation of its verdict without fabricating a validator.
        guard=patch.object(review,'checked_audit',side_effect=lambda p,r,a,protocol:a)
        self.checked=guard.start();self.addCleanup(guard.stop)

    def fixture(self, root, *, stale=False):
        manifest=root/'manifest.json';evaluator=root/'evaluator.py'
        (root/'gt.svg').write_text('<svg/>',encoding='utf8')
        review.save(manifest,dict(cases=[dict(tag=t,folder='.',files={'gt.svg':review.file_hash(root/'gt.svg')}) for t in ('A','B')]))
        evaluator.write_text('# fixture',encoding='utf8')
        review.save(root/'protocol.json', {'baseline_engine':str(root/'engine'),
            'manifest':str(manifest),'manifest_sha256':review.file_hash(manifest),
            'evaluator':str(evaluator),'evaluator_sha256':review.file_hash(evaluator)})
        source=root/'input.cir';source.write_text('R1 a 0 1k\n',encoding='utf8')
        for label in ('before','after'):
            review.save(root/'runs'/label/'request-plan.json', {'cases':['A','B'],
                'protocol_sha256':review.file_hash(root/'protocol.json')})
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
            self.assertIn(a['export_log'],(root/'review/index.html').read_text(encoding='utf8'))

    def test_stale_independent_audit_is_not_presented_as_valid(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);args,inputs=self.fixture(root,stale=True)
            with patch.object(review,'frozen_inputs',return_value=inputs),patch.object(review.subprocess,'run') as export:
                with self.assertRaisesRegex(ValueError,'Stale independent audit'):
                    review.build(args)
            export.assert_not_called()

    def test_changed_artifact_verdict_is_not_silently_accepted(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);args,inputs=self.fixture(root)
            self.checked.side_effect=lambda *args:dict(status='pending',reason='measured artifact changed')
            with patch.object(review,'frozen_inputs',return_value=inputs),patch.object(review.subprocess,'run') as export:
                with self.assertRaisesRegex(ValueError,'measured artifact changed'):review.build(args)
            export.assert_not_called();self.checked.assert_called_once()

    def test_changed_protocol_and_supplement_are_rejected(self):
        for mode in ('protocol','supplement'):
            with self.subTest(mode=mode),tempfile.TemporaryDirectory() as tmp:
                root=Path(tmp);args,inputs=self.fixture(root)
                for label in ('before','after'):
                    path=root/'runs'/label/'request-plan.json';plan=review.read(path)
                    if mode=='protocol':plan['protocol_sha256']='old'
                    else:
                        supplement=root/'supplement.json';supplement.write_text('{}')
                        plan.update(supplement=str(supplement),supplement_sha256='old')
                    review.save(path,plan)
                with patch.object(review,'frozen_inputs',return_value=inputs),patch.object(review.subprocess,'run') as export:
                    with self.assertRaisesRegex(ValueError,'Comparison '+mode+' changed'):review.build(args)
                export.assert_not_called()

    def test_repeated_cases_keep_pair_specific_logs_and_directories(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);args,inputs=self.fixture(root)
            shutil.copytree(root/'runs/before',root/'runs/other')
            args.pair=['before,after','other,after'];destinations=[]
            def execute(command,**kwargs):
                destinations.append(command[command.index('--out-dir')+1])
                return argparse.Namespace(returncode=1,stdout='failure '+str(len(destinations)))
            with patch.object(review,'frozen_inputs',return_value=inputs),patch.object(review.subprocess,'run',side_effect=execute):
                review.build(args)
            cases=review.read(root/'review/comparison.json')['cases']
            self.assertEqual(len(set(destinations)),4)
            self.assertEqual(len({c['export_log'] for c in cases}),4)
            for c in cases:
                self.assertEqual(review.file_hash(root/'review'/c['export_log']),c['export_log_sha256'])

    def test_changed_gt_and_duplicate_pair_are_rejected(self):
        for mode in ('gt','pair'):
            with self.subTest(mode=mode),tempfile.TemporaryDirectory() as tmp:
                root=Path(tmp);args,inputs=self.fixture(root)
                if mode=='gt':(root/'gt.svg').write_text('<svg>changed</svg>')
                else:args.pair*=2
                with patch.object(review,'frozen_inputs',return_value=inputs),patch.object(review.subprocess,'run') as export:
                    with self.assertRaisesRegex(ValueError,'Frozen GT reference|Repeated comparison pair'):
                        review.build(args)
                export.assert_not_called()


if __name__=='__main__':
    unittest.main()
