"""Read-only inventory and GT/archived drawing sheets; never run placement.

The coarse center-distance descriptors help choose investigations. They are
not frozen readability metrics or proof of a layout improvement.
"""
from __future__ import annotations

import argparse
import base64
from collections import Counter
from html import escape
from pathlib import Path
from statistics import median
import sys

from rsi_experiment import file_hash, read, save


def _image(path):
    if path is None:
        return '<p>未生成有效图；保留失败记录。</p>'
    return '<img src="data:image/svg+xml;base64,' + base64.b64encode(Path(path).read_bytes()).decode() + '">'


def _center(data, name):
    value = data['placement'][name]
    grid = data.get('layout_grid', {})
    local = value.get('local_offset', (0, 0))
    # Match Placement.pos_of: guest offsets and active pin-alignment dx are
    # additive. Logical cells alone do not locate inserted passive modules.
    x = grid['column_x'][value['col']] if 'column_x' in grid else 150 * value['col'] + 75
    y = grid['row_y'][value['row']] if 'row_y' in grid else 150 * value['row'] + 75
    return x + value.get('dx', 0) + local[0], y + local[1]


def inventory(experiment, archived_summary, output):
    experiment, output = Path(experiment), Path(output)
    if output.exists():
        raise ValueError('Use a fresh survey directory')
    protocol = read(experiment/'protocol.json')
    manifest_path = Path(protocol['manifest'])
    if file_hash(manifest_path) != protocol['manifest_sha256']:
        raise ValueError('Dataset changed')
    manifest = read(manifest_path)
    previous = {r['tag']: r['after'] for r in read(archived_summary)['cases']}
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
    from netlist2schematic.netlist.netlist_core import parse_netlist
    rows = []
    for case in manifest['cases']:
        tag = case['tag']; info = protocol['inputs'][tag]
        if file_hash(info['source']) != info['sha256']:
            raise ValueError('Input changed: '+tag)
        devices = parse_netlist(info['source'], cell=info['cell'])
        classes = Counter(d['cls'] for d in devices.values())
        side = previous[tag]; path = Path(side['record'])
        if file_hash(path) != side['record_sha256']:
            raise ValueError('Archived request changed: '+tag)
        request = read(path)
        data = read(request['placement']) if side['audit'].get('status') == 'valid' else {}
        groups = data.get('passive_skeleton', {}).get('plan', {}).get('groups', [])
        kinds = Counter(s['kind'] for s in data.get('structs', []))
        active = classes['MOS']+classes['BJT']
        family = ('passive_source_network' if not active else 'bjt_branches' if classes['BJT']
            else 'resonant_cross_coupled' if kinds['cross_coupled'] and any(d['type']=='L' for d in devices.values())
            else 'paired_active_branches' if any('differential_pair' in k or 'latch' in k for k in kinds)
            else 'mixed_active_attachments' if classes['PASSIVE'] else 'other_active')
        outliers = []
        if data:
            axes = data['layout_grid']
            gaps = [b-a for axis in axes.values() if isinstance(axis, list)
                    for a,b in zip(axis,axis[1:]) if isinstance(a,(int,float)) and isinstance(b,(int,float)) and b>a]
            pitch = median(gaps) if gaps else 150
            for group in groups:
                hosts = sorted({t[0] for ts in group['anchors'].values() for t in ts if t[0] in data['placement']})
                guests = [n for n in group['members'] if n in data['placement']]
                if not hosts or not guests:
                    continue
                hx, hy = zip(*(_center(data,n) for n in hosts))
                centers = [_center(data,n) for n in guests]
                distance = max(max(min(hx)-x, x-max(hx), 0)+max(min(hy)-y,y-max(hy),0) for x,y in centers)
                if distance > pitch*1.5:
                    outliers.append(dict(members=guests,hosts=hosts,role=group['role'],
                                         center_distance=distance,pitch=pitch))
        row = dict(tag=tag,title=case['title'],family=family,classes=dict(classes),
            count=len(devices),active=active,structures=dict(kinds),source=info['source'],
            gt=str(manifest_path.parent/case['folder']/'gt.svg'),record=str(path),
            native=request.get('placement'),svg=request.get('formal_svg') if data else None,
            status=side['audit']['status'],metrics=data.get('metrics'),
            candidate=data.get('candidate_id'),seconds=request.get('total_seconds'),
            branch_metrics=data.get('layout_branches',{}).get('current'),
            branch_applied=data.get('layout_branches',{}).get('applied'),
            unassigned=data.get('layout_branches',{}).get('plan',{}).get('coverage',{}).get('unassigned_devices'),
            module_roles=dict(Counter(g['role'] for g in groups)),module_outliers=outliers,
            module_plan_applied=data.get('passive_skeleton',{}).get('applied'),
            layout_grid=data.get('layout_grid'),placement=data.get('placement'))
        if file_hash(row['gt']) != case['files']['gt.svg']:
            raise ValueError('GT changed: '+tag)
        rows.append(row)
    output.mkdir(parents=True)
    report = dict(version='layout-inventory-v1',protocol_sha256=file_hash(experiment/'protocol.json'),
        historical_summary_sha256=file_hash(archived_summary),no_new_generation=True,
        interpretation='Previously seen historical images for investigation; center distances are descriptors only.',
        counts=dict(total=len(rows),families=dict(Counter(r['family'] for r in rows)),
                    with_distant_modules=sum(bool(r['module_outliers']) for r in rows)),cases=rows)
    save(output/'inventory.json',report)
    ordered=sorted(rows,key=lambda r:(r['family'],-len(r['module_outliers']),-r['count'],r['tag']))
    links=[]
    for batch in range(0,len(ordered),4):
        filename=f'sheet-{batch//4+1:02d}.html'
        links.append((filename,[r['tag'] for r in ordered[batch:batch+4]]))
        body=['<!doctype html><meta charset="utf-8"><style>body{font:15px system-ui;margin:12px}section{height:388px;border-bottom:1px solid #aaa}h2{font-size:16px;margin:5px} .pair{display:grid;grid-template-columns:1fr 1fr;gap:12px;height:332px}figure{margin:0;min-width:0}img{width:100%;height:305px;object-fit:contain}figcaption{font-size:13px}</style>']
        for r in ordered[batch:batch+4]:
            body.append('<section><h2>'+escape(r['tag']+' · '+r['family']+' · '+str(r['count'])+'器件 · '+str(r['metrics']))+'</h2><div class="pair"><figure><figcaption>GT（连接仍以网表为准）</figcaption>'+_image(r['gt'])+'</figure><figure><figcaption>上一轮开启结果：用于选题，不冒充本轮新生成</figcaption>'+_image(r['svg'])+'</figure></div></section>')
        (output/filename).write_text(''.join(body),encoding='utf8')
    (output/'index.html').write_text('<!doctype html><meta charset="utf-8"><h1>100例布局调查</h1><p>只读历史结果，不计本轮策略收益。</p><ul>'+''.join('<li><a href="'+p+'">'+escape(', '.join(tags))+'</a></li>' for p,tags in links)+'</ul>',encoding='utf8')
    print(report['counts'])
    for r in rows:
        if r['module_outliers']:
            print(r['tag'],r['family'],'outliers',len(r['module_outliers']))
    return report


if __name__ == '__main__':
    p=argparse.ArgumentParser(__doc__)
    p.add_argument('--experiment',type=Path,required=True)
    p.add_argument('--archived-summary',type=Path,required=True)
    p.add_argument('--out-dir',type=Path,required=True)
    a=p.parse_args();inventory(a.experiment,a.archived_summary,a.out_dir)
