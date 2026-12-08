"""Freeze a small, outcome-blind supplementary set from screened public inputs."""
import argparse
from collections import Counter
import json
from pathlib import Path
import shutil
import subprocess
import sys

from rsi_experiment import digest, file_hash, read, save, family_groups


def main():
    p = argparse.ArgumentParser(__doc__)
    p.add_argument('--experiment', required=True, type=Path)
    p.add_argument('--dataset', required=True, type=Path)
    p.add_argument('--engine', required=True, type=Path)
    p.add_argument('--problem', choices=('recovery-cost', 'power-exit'), default='recovery-cost')
    args = p.parse_args()
    destination = args.experiment / ('supplement-round1' if args.problem == 'recovery-cost' else 'supplement-round2')
    if (destination / 'manifest.json').exists():
        raise ValueError('Supplement already frozen')
    sys.path[:0] = [str(args.engine), str(args.dataset / 'tools')]
    from collect import audit_export, topology
    from catalog import fetch
    manifest = read(args.dataset / 'manifest.json')
    split = read(args.experiment / 'split.json')
    sources = {c['source_id'] for c in manifest['cases']}
    exact = {c['topology_hash'] for c in manifest['cases']}
    inventories = {p.stem: read(p)['devices'] for p in (args.experiment / 'relations').glob('*.json')}
    candidates, excluded = [], []
    cache = args.experiment / 'supplement-round1' / 'download-cache'
    cache.mkdir(parents=True, exist_ok=True)
    entries = {e['id']:e for p in (args.dataset/'provenance').glob('catalog-*.json') for e in read(p)['entries']}
    command = [r'D:\auto-canvas-huyangc\.local\preview\runtime\node.exe',
        str(args.dataset/'tools/gallery_abstract_export.mjs'), 'serve', str(args.dataset),
        str(args.dataset/'runtime'), str(args.dataset/'runtime/abstract-api.mjs')]
    # Download before any optimizer trial. A few spare inputs permit family
    # exclusions without selecting on generation outcomes.
    destination.mkdir(parents=True, exist_ok=True)
    with (destination/'export.log').open('w', encoding='utf-8') as log:
        node = subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=log,
                                text=True, encoding='utf-8', creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
        try:
            eligible_counts = Counter()
            for entry in sorted(entries.values(), key=lambda e:digest(['recovery-cost-v1', e['id']])):
                if args.problem == 'power-exit':
                    break
                identifier, count = entry['id'], entry.get('componentCount', 0)
                bucket = 'small' if 1 <= count <= 5 else 'medium' if 8 <= count <= 20 else None
                if identifier in sources or bucket is None or eligible_counts[bucket] >= 6:
                    continue
                folder = cache / identifier
                folder.mkdir(exist_ok=True)
                try:
                    if not (folder/'download.json').exists():
                        (folder/'download.json').write_bytes(fetch('https://analog-canvas.tokenzhang.com/api/gallery/'+identifier+'?download=1'))
                    download = read(folder/'download.json')
                    if download['entry']['previewRevision'] != entry['previewRevision']:
                        raise ValueError('source_changed_since_catalog')
                    (folder/'project.json').write_text(download['projectText'], encoding='utf-8')
                    if not (folder/'abstract-export.json').exists():
                        node.stdin.write(json.dumps({'input': str(folder/'project.json')})+'\n')
                        node.stdin.flush()
                        save(folder/'abstract-export.json', json.loads(node.stdout.readline()))
                    export = read(folder/'abstract-export.json')
                    if export.get('netlist'):
                        (folder/'input.cir').write_text(export['netlist'], encoding='utf-8')
                    audit_export(export, folder/'input.cir')
                    eligible_counts[bucket] += 1
                    print('SCREEN', identifier, bucket, dict(eligible_counts), flush=True)
                except (OSError, ValueError, KeyError) as error:
                    excluded.append({'id':identifier, 'reason':str(error)[:300], 'stage':'download_export'})
                if eligible_counts['small'] >= 6 and eligible_counts['medium'] >= 6:
                    break
        finally:
            node.stdin.close()
            node.wait(timeout=15)
    previous = ({c['source_id'] for c in read(args.experiment/'supplement-round1/manifest.json')['cases']}
                if args.problem == 'power-exit' else set())
    for folder in sorted(cache.iterdir(), key=lambda f: digest([args.problem+'-v1', f.name])):
        if folder.name in sources:
            continue
        if folder.name in previous:
            excluded.append({'id':folder.name, 'reason':'already_in_round1_supplement'})
            continue
        try:
            export = read(folder / 'abstract-export.json')
            devs, audit = audit_export(export, folder / 'input.cir')
            topo, _ = topology(devs)
            if topo in exact:
                raise ValueError('same_typed_topology_as_main')
            count = len(devs)
            passive = any(d['cls'] in ('PASSIVE', 'ISRC', 'VSRC') for d in devs.values())
            role = ('small_counterexample' if count <= 5 else
                    'mixed_candidate_recovery_cost' if passive and count >= 8 else
                    'active_only_transfer' if not passive and count >= 8 else None)
            if args.problem == 'power-exit':
                role = ('source_counterexample' if any(d['cls'] in ('ISRC','VSRC') for d in devs.values()) else
                        'passive_counterexample' if passive else 'active_counterexample')
            if role is None:
                raise ValueError('outside_frozen_problem_strata')
            tag = ('S-' if args.problem == 'recovery-cost' else 'T-') + folder.name
            inventories[tag] = devs
            candidates.append({'tag': tag, 'source_id': folder.name, 'role': role,
                'device_count': count, 'cell': export['cell'], 'audit': audit,
                'topology_hash': topo, 'source_folder': str(folder)})
        except (ValueError, OSError, KeyError) as error:
            excluded.append({'id': folder.name, 'reason': str(error)[:300]})
    groups, _ = family_groups([*manifest['cases'], *candidates], inventories)
    leaked = {t for group in groups if set(group) & set(split['holdout']) for t in group}
    chosen, counts = [], Counter()
    quotas = ({'small_counterexample': 1, 'mixed_candidate_recovery_cost': 2}
              if args.problem == 'recovery-cost' else
              {'source_counterexample':1, 'passive_counterexample':1, 'active_counterexample':1})
    for row in candidates:
        if row['tag'] in leaked:
            excluded.append({'id': row['source_id'], 'reason': 'near_family_overlaps_holdout'})
        elif counts[row['role']] < quotas.get(row['role'], 0):
            chosen.append(row)
            counts[row['role']] += 1
        else:
            excluded.append({'id': row['source_id'], 'reason': 'deterministic_stratum_quota_filled'})
    if counts != Counter(quotas):
        save(destination / 'selection-incomplete.json', {'counts': dict(counts), 'excluded': excluded,
                                                       'eligible': candidates})
        raise ValueError('Insufficient supported, non-leaking supplementary cases: ' + str(counts))
    for row in chosen:
        folder = destination / row['tag']
        folder.mkdir(parents=True, exist_ok=True)
        origin = Path(row.pop('source_folder'))
        for name in ('input.cir', 'project.json', 'abstract-export.json', 'download.json'):
            shutil.copy2(origin / name, folder / name)
        entry = read(folder / 'download.json')['entry']
        preview = 'https://analog-canvas.tokenzhang.com/api/gallery/' + row['source_id'] + '/preview.svg?v=' + entry['previewRevision'] + '&render=formula-label-v5'
        (folder / 'gt.svg').write_bytes(fetch(preview))
        row.update(folder=row['tag'], source=str(folder / 'input.cir'), title=entry['name'],
            source_url='https://analog-canvas.tokenzhang.com/?entry='+row['source_id'], preview_url=preview,
            size_bin='01-05' if row['device_count'] <= 5 else '06-10' if row['device_count'] <= 10 else '11-15' if row['device_count'] <= 15 else '16-20',
            sha256=file_hash(folder / 'input.cir'))
        row['files'] = {f.name: file_hash(f) for f in sorted(folder.iterdir()) if f.is_file()}
    save(destination / 'manifest.json', {'format': 'n2s-rsi-supplement-v1',
        'mechanism': ('A verified normal drawing can be delayed by fruitless recovery of another candidate' if args.problem == 'recovery-cost'
                      else 'Fixed vertical supply lead can oppose a real pin; supplementary active/passive/source counterexamples protect existing valid lead geometry'),
        'selection': 'SHA256 '+args.problem+'-v1 ranking in archived public screening catalog; size/type strata, no layout or routing outcomes',
        'role_note': 'Mixed cases exercise routing risk; small/active-only cases are counterexamples and transfer checks, not known failures',
        'main_manifest_sha256': file_hash(args.dataset / 'manifest.json'),
        'split_sha256': file_hash(args.experiment / 'split.json'), 'cases': chosen, 'excluded': excluded})
    print(json.dumps([(c['tag'], c['device_count'], c['role']) for c in chosen]))


if __name__ == '__main__':
    main()
