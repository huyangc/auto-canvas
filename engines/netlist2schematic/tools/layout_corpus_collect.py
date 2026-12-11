"""Freeze public gallery, export supported native GT, deduplicate typed graphs.

No production import, layout or A*. Full raw catalog and every screened outcome
remain available. The official read-only Abstract exporter is an explicit,
hashed external research dependency, never a production adapter modification.
"""
import argparse
from collections import Counter, defaultdict
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
import queue
import re
import shutil
import subprocess
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

from rsi_experiment import read, save, file_hash, typed_graph
from layout_corpus_support import audit_export, size_bin, stratified_order, graph_key, equivalent

BASE = 'https://analog-canvas.tokenzhang.com'
VERSION = 'gt-layout-corpus-v1'


def fetch(url):
    for attempt in range(4):
        try:
            request = urllib.request.Request(url, headers={'User-Agent': 'AnalogCanvas-layout-research/1.0'})
            with urllib.request.urlopen(request, timeout=25) as response:
                return response.read()
        except (urllib.error.URLError, TimeoutError) as error:
            if isinstance(error, urllib.error.HTTPError) and error.code not in (408, 429, 500, 502, 503, 504):
                raise
            if attempt == 3:
                raise
            time.sleep(2 ** attempt)


def catalog(root):
    target = root / 'catalog.json'
    if target.exists():
        result = read(target)
        for page in result['pages']:
            if file_hash(root / page['path']) != page['sha256']:
                raise ValueError('Frozen catalog page changed')
        return result
    folder = root / 'catalog-pages'
    folder.mkdir(parents=True, exist_ok=True)
    query, entries, seen, pages, totals = {'limit': '100'}, {}, set(), [], []
    started = datetime.now(timezone.utc).isoformat()
    for number in range(1, 401):
        url = BASE + '/api/gallery?' + urllib.parse.urlencode(query)
        path = folder / ('%04d.json' % number)
        if not path.exists():
            path.write_bytes(fetch(url))
        page = read(path)
        pages.append(dict(path=path.relative_to(root).as_posix(), sha256=file_hash(path), url=url))
        if page.get('total') is not None:
            totals.append(page['total'])
        for entry in page['entries']:
            if entry['id'] in entries and entries[entry['id']]['previewRevision'] != entry['previewRevision']:
                raise ValueError('Gallery revision changed across pagination: ' + entry['id'])
            entries.setdefault(entry['id'], entry)
        cursor = page.get('nextCursor')
        if number % 20 == 0 or not cursor:
            print('CATALOG', number, len(entries), flush=True)
        if not cursor:
            break
        if cursor in seen:
            raise ValueError('Repeated catalog cursor')
        seen.add(cursor)
        query['cursor'] = cursor
    else:
        raise ValueError('Catalog safety limit reached; not a complete snapshot')
    sources = root / 'sources.json'
    if not sources.exists():
        sources.write_bytes(fetch(BASE + '/api/gallery/sources'))
    result = dict(version=VERSION, started_utc=started, finished_utc=datetime.now(timezone.utc).isoformat(),
        traversal_complete=True, reported_totals=totals, entry_count=len(entries),
        sources_sha256=file_hash(sources), pages=pages, entries=list(entries.values()),
        limitation='Cursor snapshot during a changing public catalog; not a claim to include later uploads.')
    save(target, result)
    return result


class Exporter:
    def __init__(self, dependency, logfile):
        self.root = dependency
        env = read(dependency / 'provenance/environment.json')
        self.script = dependency / 'tools/gallery_abstract_export.mjs'
        self.bundle = dependency / 'runtime/abstract-api.mjs'
        self.stderr = logfile.open('a', encoding='utf8')
        command = [env['node_path'], str(self.script), 'serve', str(dependency),
                   str(dependency / 'runtime'), str(self.bundle)]
        self.process = subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
            stderr=self.stderr, text=True, encoding='utf8', creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
        self.lines = queue.Queue()
        def consume():
            for line in self.process.stdout:
                self.lines.put(line)
            self.lines.put(None)
        threading.Thread(target=consume, daemon=True).start()

    def export(self, path):
        self.process.stdin.write(json.dumps({'input': str(path)}) + '\n')
        self.process.stdin.flush()
        try:
            line = self.lines.get(timeout=30)
        except queue.Empty as error:
            raise RuntimeError('Exporter response timeout; stop, do not reuse a misaligned stream') from error
        if line is None:
            raise RuntimeError('Exporter exited')
        return json.loads(line)

    def close(self):
        self.process.stdin.close()
        try:
            self.process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            self.process.terminate()
            self.process.wait(timeout=5)
        self.stderr.close()


def collect(args):
    root = args.output.resolve()
    root.mkdir(parents=True, exist_ok=True)
    listing = catalog(root)
    if (root / 'manifest.json').exists():
        raise ValueError('Corpus already frozen; use a new output directory')
    seed = 'coupled-layout-corpus-20261211-v1'
    config = dict(version=VERSION, seed=seed, target=args.target, catalog_sha256=file_hash(root/'catalog.json'),
        quotas={'01-05': 80, '06-10': 125, '11-15': 125, '16-20': 125, '21-40': 100, '41-80': 45},
        exporter_root=str(args.exporter_root.resolve()),
        exporter_sha256=file_hash(args.exporter_root/'tools/gallery_abstract_export.mjs'),
        bundle_sha256=file_hash(args.exporter_root/'runtime/abstract-api.mjs'),
        parser_sha256=file_hash(Path(__file__).resolve().parents[1]/'netlist2schematic/netlist/netlist_core.py'),
        collector_sha256=file_hash(__file__), validator_sha256=file_hash(Path(__file__).with_name('layout_corpus_support.py')),
        cache_roots=[str(p.resolve()) for p in args.cache],
        exclusion='AI-marked entries and unsupported/hierarchical/ambiguous visible connectivity recorded separately',
        layout_routing_executed=False, gt_coordinates_used_for_generation=False)
    config_path = root / 'collection-config.json'
    if config_path.exists() and read(config_path) != config:
        raise ValueError('Collection configuration changed; keep prior attempt and use a new directory')
    save(config_path, config)
    progress_path = root / 'progress.json'
    progress = read(progress_path) if progress_path.exists() else dict(screened=[], selected=[])
    done = {row['id'] for row in progress['screened']}
    graphs, counts = defaultdict(list), Counter(c['size_bin'] for c in progress['selected'])
    from netlist2schematic.netlist.netlist_core import parse_netlist
    for c in progress['selected']:
        path = root / c['folder']
        for name, expected in c['files'].items():
            if file_hash(path/name) != expected:
                raise ValueError('Previously accepted case changed: ' + c['id'])
        graph = typed_graph(parse_netlist(path/'input.cir', cell=c['cell']))
        graphs[graph_key(graph)].append((c['id'], graph))
    worker = Exporter(args.exporter_root.resolve(), root/'exporter.log')
    try:
        for entry in stratified_order(listing['entries'], seed):
            if len(progress['selected']) >= args.target:
                break
            identifier = entry['id']
            if identifier in done:
                continue
            row = dict(id=identifier, listed_count=entry.get('componentCount'), title=entry['name'])
            try:
                if not re.fullmatch(r'[A-Za-z0-9_-]+', identifier):
                    raise ValueError('unsafe_id')
                if entry.get('aiGenerated'):
                    raise ValueError('marked_ai_generated')
                listed = size_bin(entry.get('componentCount', 0))
                if listed not in config['quotas']:
                    raise ValueError('listed_size_outside_sampling_range')
                if counts[listed] >= config['quotas'][listed]:
                    row.update(status='not_sampled', reason='listed_size_quota_full')
                    progress['screened'].append(row)
                    continue
                folder = root/'cases'/identifier
                folder.mkdir(parents=True, exist_ok=True)
                raw = folder/'download.json'
                if not raw.exists():
                    for cache in args.cache:
                        candidate = cache/identifier/'download.json'
                        if candidate.is_file() and read(candidate).get('entry', {}).get('previewRevision') == entry['previewRevision']:
                            shutil.copy2(candidate, raw)
                            break
                    else:
                        raw.write_bytes(fetch(BASE+'/api/gallery/'+identifier+'?download=1'))
                payload = read(raw)
                if payload['entry']['previewRevision'] != entry['previewRevision']:
                    raise ValueError('source_changed_after_catalog_snapshot')
                project = folder/'project.json'
                if not project.exists():
                    project.write_text(payload['projectText'], encoding='utf8')
                elif project.read_text(encoding='utf8') != payload['projectText']:
                    raise ValueError('cached_original_project_changed')
                export_path = folder/'abstract-export.json'
                if not export_path.exists():
                    save(export_path, worker.export(project))
                export = read(export_path)
                if export.get('netlist'):
                    (folder/'input.cir').write_text(export['netlist'], encoding='utf8')
                devices, audit = audit_export(export, read(project), folder/'input.cir')
                save(folder/'input-audit.json', audit)
                actual = audit['size_bin']
                if actual not in config['quotas'] or counts[actual] >= config['quotas'][actual]:
                    raise ValueError('actual_size_quota_full_or_outside')
                graph = typed_graph(devices)
                key = graph_key(graph)
                duplicate = next((old for old, other in graphs[key] if equivalent(graph, other)), None)
                if duplicate:
                    row.update(status='duplicate_topology', duplicate_of=duplicate, topology_hash=key)
                else:
                    info = dict(id=identifier, title=entry['name'], cell=export['cell'],
                        folder=folder.relative_to(root).as_posix(), topology_hash=key,
                        source_url=BASE+'/?entry='+identifier, entry=payload['entry'],
                        preview_url=BASE+'/api/gallery/'+identifier+'/preview.svg?v='+entry['previewRevision']+'&render=formula-label-v5',
                        source_prefix=identifier.split('-')[0],
                        **{k:audit[k] for k in ('device_count','device_types','device_classes','profile','size_bin','passive_fraction','connection_complexity')},
                        files={name:file_hash(folder/name) for name in
                               ('download.json','project.json','abstract-export.json','input.cir','input-audit.json')})
                    progress['selected'].append(info)
                    graphs[key].append((identifier, graph))
                    counts[actual] += 1
                    row.update(status='accepted', actual_count=len(devices), topology_hash=key)
                    if len(progress['selected']) % 10 == 0:
                        print('ACCEPTED', len(progress['selected']), dict(counts), flush=True)
            except (ValueError, KeyError, StopIteration, urllib.error.URLError, TimeoutError) as error:
                row.update(status='excluded', reason=type(error).__name__+': '+str(error)[:900])
            progress['screened'].append(row)
            done.add(identifier)
            save(progress_path, progress)
    finally:
        worker.close()
    save(progress_path, progress)
    if len(progress['selected']) < args.target:
        raise ValueError('Insufficient unique supported cases: '+str(dict(counts)))
    save(root/'manifest.json', dict(version=VERSION, collection_config_sha256=file_hash(config_path),
        catalog_sha256=file_hash(root/'catalog.json'), selection_record_sha256=file_hash(progress_path),
        count=len(progress['selected']), size_bins=dict(counts),
        profiles=dict(Counter(c['profile'] for c in progress['selected'])),
        deduplication='typed device/port/net graph, WL prefilter plus exact isomorphism; values/names ignored',
        cohort='discovery pool; independent supplemental families allocated before extracting layout statistics',
        cases=progress['selected']))
    print('FROZEN', len(progress['selected']), 'topology-distinct supported drawings; no layout run', flush=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(__doc__)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--exporter-root', type=Path, required=True)
    parser.add_argument('--cache', type=Path, action='append', default=[])
    parser.add_argument('--target', type=int, default=550)
    args = parser.parse_args()
    if not 500 <= args.target <= 600:
        parser.error('Initial bounded study accepts 500..600 unique cases')
    collect(args)
