"""Freeze an explicit discovery/holdout roster for the ordinary experiment driver."""
import argparse
import shutil
from pathlib import Path
from xml.etree import ElementTree

from layout_corpus_collect import fetch
from rsi_experiment import read, save, file_hash


def copy_trial_preview(corpus, case, target):
    atlas = corpus/'mining-v1/atlas'
    cached = atlas/'previews'/(case['id']+'.svg')
    provenance = dict(url=case['preview_url'], revision=case['entry']['previewRevision'])
    if cached.exists():
        evidence = atlas/'evidence.json'
        recorded = next((p for p in read(evidence)['previews'] if p['id']==case['id']), None)
        if (not recorded or recorded['url']!=provenance['url'] or
                recorded['revision']!=provenance['revision'] or
                (atlas/recorded['path']).resolve()!=cached.resolve() or
                file_hash(cached)!=recorded['sha256']):
            raise ValueError('Frozen atlas preview changed: '+case['id'])
        data = cached.read_bytes()
        provenance.update(source='frozen_atlas', evidence_sha256=file_hash(evidence))
    else:
        data = fetch(case['preview_url'])
        provenance['source'] = 'downloaded_revision_url'
    if ElementTree.fromstring(data).tag.split('}')[-1]!='svg':
        raise ValueError('Preview did not return SVG: '+case['id'])
    target.write_bytes(data)
    provenance['sha256'] = file_hash(target)
    return provenance


def prepare(args):
    corpus, experiment = args.corpus.resolve(), args.experiment.resolve()
    manifest, split = read(corpus/'manifest.json'), read(corpus/'family-split.json')
    protocol = read(experiment/'protocol.json')
    if (split.get('manifest_sha256') != file_hash(corpus/'manifest.json') or
            split.get('regression_manifest_sha256') != protocol['manifest_sha256'] or
            file_hash(Path(protocol['manifest'])) != protocol['manifest_sha256']):
        raise ValueError('Family split and current regression/corpus identities differ')
    keys = args.cases.split(',')
    if len(keys) != len(set(keys)) or not set(keys) <= set(split[args.cohort]):
        raise ValueError('Every case must belong to the declared frozen cohort')
    cases = {c['id']:c for c in manifest['cases']}
    if Path(args.name).name != args.name:
        raise ValueError('Use a single output directory name')
    output=experiment/args.name
    if output.exists():
        raise ValueError('Never overwrite a frozen trial roster')
    output.mkdir()
    records=[]
    for key in keys:
        c=cases[key];source=corpus/c['folder']
        for name,h in c['files'].items():
            if file_hash(source/name)!=h:raise ValueError('Frozen corpus changed: '+key)
        tag=('D-' if args.cohort=='discovery' else 'H-')+key
        target=output/tag;target.mkdir()
        for name in ('project.json','abstract-export.json','input.cir','input-audit.json','download.json'):
            shutil.copy2(source/name,target/name)
        gt=copy_trial_preview(corpus,c,target/'gt.svg')
        records.append(dict(tag=tag,source_id=key,role=args.cohort,family=split['family_of'][key],
            folder=tag,source=str(target/'input.cir'),sha256=file_hash(target/'input.cir'),
            cell=c['cell'],device_count=c['device_count'],size_bin=c['size_bin'],title=c['title'],
            source_url=c['source_url'],preview_url=c['preview_url'],gt=gt,
            files={p.name:file_hash(p) for p in target.iterdir() if p.is_file()}))
    save(output/'manifest.json',dict(format='n2s-rsi-supplement-v1',cohort=args.cohort,
        corpus_manifest_sha256=file_hash(corpus/'manifest.json'),family_split_sha256=file_hash(corpus/'family-split.json'),
        main_manifest_sha256=protocol['manifest_sha256'],split_sha256=protocol['split_sha256'],
        selection='Explicit mechanism pilots before generating their algorithm outputs; not a random all-gallery test',
        caveat='Discovery trials are NOT independent generalization evidence' if args.cohort=='discovery' else
               'Previously untouched operational families; later tuning on these results makes them seen',cases=records))
    print(output/'manifest.json')
    print(','.join(c['tag'] for c in records))


if __name__=='__main__':
    p=argparse.ArgumentParser(__doc__)
    p.add_argument('--corpus',type=Path,required=True);p.add_argument('--experiment',type=Path,required=True)
    p.add_argument('--cohort',choices=('discovery','supplement'),required=True)
    p.add_argument('--cases',required=True);p.add_argument('--name',required=True)
    prepare(p.parse_args())
