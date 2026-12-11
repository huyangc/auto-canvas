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
from layout_corpus_trials import prepare, copy_trial_preview
from rsi_experiment import save, file_hash


class CorpusProvenanceTests(unittest.TestCase):
    def test_changed_regression_file_rejected_before_parse_or_cached_split(self):
        for cached in (False,True):
            with self.subTest(cached=cached),tempfile.TemporaryDirectory() as tmp:
                root=Path(tmp);save(root/'manifest.json',dict(cases=[]))
                source=root/'input.cir';source.write_text('R1 a 0 1k\n',encoding='utf8')
                regression=root/'regression.json'
                save(regression,dict(cases=[dict(tag='A',folder='.',cell=None,size_bin='small',
                    files={'input.cir':dict(sha256=file_hash(source))})]))
                if cached:save(root/'family-split.json',dict(manifest_sha256=file_hash(root/'manifest.json'),
                    regression_manifest_sha256=file_hash(regression)))
                source.write_text('R1 b 0 1k\n',encoding='utf8')
                with patch('layout_corpus_mine.parse_netlist') as parse:
                    with self.assertRaisesRegex(ValueError,'Frozen regression netlist changed'):
                        freeze_split(root,dict(cases=[]),{},regression)
                parse.assert_not_called()

    def test_cached_trial_preview_requires_matching_content_and_revision(self):
        for mode in ('valid','content','revision','url'):
            with self.subTest(mode=mode),tempfile.TemporaryDirectory() as tmp:
                root=Path(tmp);atlas=root/'mining-v1/atlas';(atlas/'previews').mkdir(parents=True)
                source=atlas/'previews/A.svg';source.write_text('<svg/>',encoding='utf8')
                case=dict(id='A',preview_url='https://example.invalid/A-v1.svg',entry=dict(previewRevision='v1'))
                record=dict(id='A',url=case['preview_url'],revision='v1',path='previews/A.svg',sha256=file_hash(source))
                if mode=='content':source.write_text('<svg>changed</svg>',encoding='utf8')
                elif mode=='revision':record['revision']='v0'
                elif mode=='url':record['url']='https://example.invalid/other.svg'
                save(atlas/'evidence.json',dict(previews=[record]))
                target=root/'gt.svg'
                with patch('layout_corpus_trials.fetch',side_effect=AssertionError('No download for cached GT')):
                    if mode=='valid':
                        result=copy_trial_preview(root,case,target)
                        self.assertEqual(file_hash(target),record['sha256'])
                        self.assertEqual(result['source'],'frozen_atlas')
                    else:
                        with self.assertRaisesRegex(ValueError,'Frozen atlas preview changed'):
                            copy_trial_preview(root,case,target)
                        self.assertFalse(target.exists())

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
