"""Illustrate frozen discovery evidence; never inspect supplemental geometry.

Preview selection covers motif/shape variants and high-residual counterexamples.
Numbers describe typed recognizer candidates, not reviewed circuit functionality.
"""
import argparse
from collections import Counter
from datetime import datetime, timezone
from html import escape
import json
import os
from pathlib import Path
from xml.etree import ElementTree

from layout_corpus_collect import fetch
from layout_corpus_mine import LABELS
from rsi_experiment import read, save, file_hash


def select_examples(report, cases):
    selected = {}
    for kind in report['summary']:
        rows = [dict(id=c['id'], **o) for c in report['cases']
                for o in c['observations'] if o['kind'] == kind]
        shapes = sorted({o.get('shape', 'port_relation') for o in rows})
        for shape in shapes:
            candidates = [o for o in rows if o.get('shape', 'port_relation') == shape]
            # Prefer a small understandable circuit, with a composite module
            # when available. No file/instance/net naming decisions are used.
            ordered = sorted(candidates, key=lambda o: (-min(o.get('member_count', 1), 3),
                             cases[o['id']]['device_count'], o['id'], o['members']))
            if ordered:
                selected.setdefault(ordered[0]['id'], []).append(dict(reason=shape, evidence=ordered[0]))
        metric = next((m for m in ('pin_alignment_H', 'row_error_H', 'midpoint_shift_H')
                       if any(m in o for o in rows)), None)
        if metric:
            outlier = max(rows, key=lambda o: (o.get(metric, 0), o['id']))
            if outlier.get(metric, 0) > 0:
                selected.setdefault(outlier['id'], []).append(dict(reason='nonuniversal_alignment', evidence=outlier))
    return selected


def build(root, name='atlas'):
    report_path = root/'mining-v1/observations.json'
    report, manifest = read(report_path), read(root/'manifest.json')
    if (report.get('manifest_sha256')!=file_hash(root/'manifest.json') or
            report.get('split_sha256')!=file_hash(root/'family-split.json')):
        raise ValueError('Atlas observations belong to a different frozen corpus/split')
    cases = {c['id']: c for c in manifest['cases']}
    chosen = select_examples(report, cases)
    split=read(root/'family-split.json');catalog=read(root/'catalog.json')
    assert not (set(chosen) & set(split['supplement']))
    if Path(name).name!=name:raise ValueError('Use an atlas directory name')
    out = root/'mining-v1'/name
    out.mkdir(exist_ok=True)
    previews = out/'previews'; previews.mkdir(exist_ok=True)
    provenance = []
    previous = read(out/'evidence.json') if (out/'evidence.json').exists() else None
    frozen = {r['id']: r for r in previous['previews']} if previous else {}
    for key in sorted(chosen):
        path = previews/(key+'.svg')
        url = cases[key]['preview_url']
        if key in frozen and (not path.is_file() or file_hash(path) != frozen[key]['sha256']):
            raise ValueError('Frozen preview changed: '+key)
        if not path.exists():
            data = fetch(url)
            if ElementTree.fromstring(data).tag.split('}')[-1] != 'svg':
                raise ValueError('Preview did not return SVG: '+key)
            path.write_bytes(data)
        provenance.append(dict(id=key, url=url, revision=cases[key]['entry']['previewRevision'],
                               sha256=file_hash(path), path=path.relative_to(out).as_posix()))
        print('ATLAS', key, flush=True)
    save(out/'evidence.json', dict(version='coupled-atlas-v1',
         generated_utc=datetime.now(timezone.utc).isoformat(), observations_sha256=file_hash(report_path),
         examples=chosen, previews=provenance, review_status='automatic_selection_pending_visual_review'))
    html = ['<!doctype html><meta charset="utf-8"><title>有源骨架与模块：GT证据图册</title>',
            '<style>body{font:16px/1.65 Microsoft YaHei,sans-serif;margin:30px;color:#203040}h1,h2{line-height:1.3}section{border:1px solid #ccd6df;margin:24px 0;padding:20px}img{width:100%;height:440px;object-fit:contain;background:white}pre{white-space:pre-wrap;overflow-wrap:anywhere}table{border-collapse:collapse}td,th{padding:9px;border:1px solid #ddd}.grid{display:grid;grid-template-columns:3fr 2fr;gap:24px}details{margin:8px 0}</style>',
            '<h1>有源骨架＋中间模块：批量GT证据图册</h1>',
            '<p>完整目录'+format(len(catalog['entries']),',')+'条；冻结'+str(len(cases))+'个可解析独立拓扑。其中'+str(len(split['discovery']))+'例用于归纳，'+str(len(split['supplement']))+'例按操作性拓扑家族隔离，未参与本页。',
            '原100例是已见回归集。图册选择形状变体和对齐残差反例，不能代表每个原图均美观。</p>',
            '<p>这些是端口拓扑产生的候选关系，非人工逐图标定。GT频率不是最优性或识别准确率。',
            '当前导出/解析链未接纳黑盒运放；MOS样例占多数，BJT与纯无源证据较少。</p>',
            '<table><tr><th>关系</th><th>观察 / 支持图 / 家族</th><th>相对布局分布</th></tr>']
    for kind, stat in report['summary'].items():
        html.append('<tr><td>'+LABELS[kind]+'</td><td>'+str(stat['observations'])+' / '+
                    str(stat['support_drawings'])+' / '+str(stat['support_families'])+'</td><td>'+
                    escape(json.dumps(stat['shapes'] or stat['branch_orders'], ensure_ascii=False))+'</td></tr>')
    html.append('</table><p>H为各原图的真实有源导通引脚间距中位数，仅用于描述相对尺度。'
                '<a href="../index.html">完整分布</a> · <a href="evidence.json">来源、端口与预览哈希</a></p>')
    for key, observations in chosen.items():
        case = cases[key]
        source = Path(os.path.relpath(root/case['folder'],out)).as_posix()+'/'
        html.append('<section id="'+escape(key)+'"><h2>'+escape(key)+' · '+escape(case['title'])+'</h2><div class="grid">'
                    '<a href="previews/'+escape(key)+'.svg"><img loading="lazy" src="previews/'+escape(key)+'.svg"></a><div>')
        for item in observations:
            obs=item['evidence']
            html.append('<h3>'+LABELS[obs['kind']]+'</h3><p>成员：'+escape(', '.join(obs['members']))+
                        '；选择原因：'+escape(item['reason'])+'</p><details><summary>完整端口、模块树及测量证据</summary><pre>'+
                        escape(json.dumps(obs, ensure_ascii=False, indent=2))+'</pre></details>')
        html.append('<p><a href="'+source+'input.cir">原导出网表</a> · <a href="'+source+'project.json">原生项目</a></p>'
                    '<details><summary>网表</summary><pre>'+escape((root/case['folder']/'input.cir').read_text(encoding='utf8'))+
                    '</pre></details></div></div></section>')
    (out/'index.html').write_text(''.join(html), encoding='utf8')
    print(json.dumps(dict(examples=len(chosen), page=str(out/'index.html')), ensure_ascii=False))


if __name__ == '__main__':
    parser=argparse.ArgumentParser(__doc__);parser.add_argument('--corpus',type=Path,required=True)
    parser.add_argument('--name',default='atlas')
    args=parser.parse_args();build(args.corpus.resolve(),args.name)
