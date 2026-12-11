"""Family-isolation identities and reusable atlas links/counts stay truthful."""
import argparse
from pathlib import Path
import re
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'tools'))
import layout_corpus_atlas as atlas
from layout_corpus_mine import freeze_split
from layout_corpus_trials import prepare
from rsi_experiment import save, file_hash


class CorpusProvenanceTests(unittest.TestCase):
    def test_reused_split_rejects_another_regression(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);save(root/'manifest.json',{})
            regression=root/'regression.json';save(regression,{})
            save(root/'family-split.json',dict(manifest_sha256=file_hash(root/'manifest.json'),
                regression_manifest_sha256='previous'))
            with self.assertRaisesRegex(ValueError,'different regression'):
                freeze_split(root,{}, {},regression)

    def test_trial_roster_cannot_relabel_a_foreign_split(self):
        for different in ('corpus','regression'):
            with self.subTest(different=different),tempfile.TemporaryDirectory() as tmp:
                root=Path(tmp);corpus=root/'corpus';experiment=root/'experiment'
                save(corpus/'manifest.json',dict(cases=[]))
                regression=root/'regression.json';save(regression,{})
                hashes=dict(manifest_sha256=file_hash(corpus/'manifest.json'),regression_manifest_sha256=file_hash(regression))
                hashes['manifest_sha256' if different=='corpus' else 'regression_manifest_sha256']='different'
                save(corpus/'family-split.json',hashes)
                save(experiment/'protocol.json',dict(manifest=str(regression),manifest_sha256=file_hash(regression)))
                args=argparse.Namespace(corpus=corpus,experiment=experiment,cases='A',cohort='supplement',name='trial')
                with self.assertRaisesRegex(ValueError,'identities differ'):prepare(args)
                self.assertFalse((experiment/'trial').exists())

    def test_atlas_uses_input_counts_and_links_inside_the_corpus(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp)
            save(root/'catalog.json',dict(entries=[1,2,3]))
            case=dict(id='A',folder='cases/A',device_count=2,title='test',preview_url='unused',entry={'previewRevision':'one'})
            save(root/'manifest.json',dict(cases=[case,dict(case,id='B')]))
            save(root/'family-split.json',dict(discovery=['A'],supplement=['B']))
            obs=dict(kind='paired_inputs',members=['m1','m2'])
            save(root/'mining-v1/observations.json',dict(manifest_sha256=file_hash(root/'manifest.json'),
                split_sha256=file_hash(root/'family-split.json'),cases=[dict(id='A',observations=[obs])],
                summary=dict(paired_inputs=dict(observations=1,support_drawings=1,support_families=1,shapes={},branch_orders={}))))
            out=root/'mining-v1/atlas-test';(out/'previews').mkdir(parents=True)
            (out/'previews/A.svg').write_text('<svg/>',encoding='utf8')
            (root/'cases/A').mkdir(parents=True)
            (root/'cases/A/input.cir').write_text('fixture',encoding='utf8')
            save(root/'cases/A/project.json',{})
            with patch.object(atlas,'fetch',side_effect=AssertionError('No network required')):atlas.build(root,'atlas-test')
            html=(out/'index.html').read_text(encoding='utf8')
            self.assertIn('完整目录3条；冻结2个',html)
            self.assertIn('1例用于归纳，1例',html)
            for link in re.findall('href="([^"]+)"',html):
                if link.endswith(('input.cir','project.json')):
                    target=(out/link).resolve()
                    self.assertTrue(target.is_relative_to(root));self.assertTrue(target.is_file())


if __name__=='__main__':unittest.main()
