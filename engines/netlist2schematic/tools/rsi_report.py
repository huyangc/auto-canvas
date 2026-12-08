"""Static GT/baseline/experiment evidence page, without running the algorithms."""
from __future__ import annotations
import argparse
import base64
from collections import Counter
from html import escape
from pathlib import Path
import statistics

from rsi_experiment import read, save, file_hash
from rsi_measure import checked_audit


def records(root, labels):
    result = {}
    protocol = read(root/'protocol.json')
    for label in labels:
        for path in sorted((root/'runs'/label).glob('*/attempt-*/experiment-record.json')):
            row = read(path)
            audit = path.parent/'independent-audit.json'
            row['audit'] = checked_audit(path,row,read(audit),protocol) if audit.is_file() else {'status':'pending'}
            result.setdefault(row['tag'], row)
    return result


def picture(path):
    if not path or not Path(path).is_file():
        return '<p class="missing">没有完整合法图</p>'
    data = base64.b64encode(Path(path).read_bytes()).decode('ascii')
    return '<img loading="lazy" src="data:image/svg+xml;base64,'+data+'">'


def valid(row):
    return bool(row and row.get('audit', {}).get('status') == 'valid')


def main():
    p = argparse.ArgumentParser(__doc__)
    p.add_argument('--experiment', required=True, type=Path)
    p.add_argument('--baseline', required=True)
    p.add_argument('--candidate', required=True)
    p.add_argument('--out-dir', required=True, type=Path)
    p.add_argument('--supplement', type=Path)
    p.add_argument('--cases', help='Optional fixed display roster; not an optimization input')
    args = p.parse_args()
    protocol = read(args.experiment/'protocol.json')
    if file_hash(protocol['manifest']) != protocol['manifest_sha256']:
        raise ValueError('Frozen report dataset manifest changed')
    manifest = read(protocol['manifest'])
    before = records(args.experiment, args.baseline.split(','))
    after = records(args.experiment, args.candidate.split(','))
    cases, html = [], []
    roster=[(c,Path(protocol['manifest']).parent,False) for c in manifest['cases']]
    if args.supplement:
        roster.extend((c,args.supplement.parent,True) for c in read(args.supplement)['cases'])
    selected=set(args.cases.split(',')) if args.cases else None
    for case,source_root,supplement in roster:
        tag = case['tag']
        if selected is not None and tag not in selected:continue
        a, b = before.get(tag), after.get(tag)
        if not a and not b:
            continue
        same_svg = bool(valid(a) and valid(b) and file_hash(a['formal_svg']) == file_hash(b['formal_svg']))
        info = {'tag':tag, 'size_bin':case['size_bin'], 'supplement':supplement, 'baseline':a, 'candidate':b,
                'svg_identical':same_svg, 'paired': bool(a and b),
                'quality_note':'identical verified formal SVG' if same_svg else 'requires metric coverage / visual review'}
        cases.append(info)
        gt = source_root/case['folder']/'gt.svg'
        panels = [('<span>人工参考 GT</span>', picture(gt))]
        for name, row in [('冻结基线',a), ('实验版',b)]:
            metrics = (row or {}).get('audit',{}).get('metrics', {})
            caption = name+' · '+(f"{row['total_seconds']:.2f}s" if row and 'total_seconds' in row else '未运行')
            if metrics:
                caption += f" · 线长 {metrics['wirelength']:g} / 交叉 {metrics['crossings']} / 折角 {metrics['bends']}"
            panels.append((escape(caption),picture(row['formal_svg']) if valid(row) else '<p class="missing">'+escape((row or {}).get('status','未运行'))+'</p>'))
        html.append('<section id="'+escape(tag,quote=True)+'"><h2>'+escape(tag+' · '+case.get('title',case.get('source_id','')))+
            ('（独立补充集）' if supplement else '')+'</h2><p>'+escape(
            f"{case['device_count']} 个器件 · "+('正式 SVG 字节完全一致；耗时单独比较' if same_svg else '未宣称审美优胜，需检查覆盖与实际图对'))+'</p><div class="grid">'+''.join(
            '<figure><figcaption>'+title+'</figcaption>'+image+'</figure>' for title,image in panels)+'</div></section>')
    paired = [c for c in cases if c['paired']]
    counts = {'paired_cases':len(paired), 'baseline_valid':sum(valid(c['baseline']) for c in paired),
              'candidate_valid':sum(valid(c['candidate']) for c in paired),
              'identical_formal_svg':sum(c['svg_identical'] for c in paired)}
    args.out_dir.mkdir(parents=True, exist_ok=True)
    save(args.out_dir/'comparison.json', {'version':'rsi-evidence-page-v1','status':'experiment_not_production',
        'counts':counts, 'protocol_sha256':file_hash(args.experiment/'protocol.json'), 'cases':cases})
    page='''<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>N2S RSI 实验对照</title>
<style>body{font:15px/1.6 system-ui, sans-serif;margin:28px;color:#1c2833;background:#f5f6f8}
h1{font-size:26px}h2{font-size:19px}section{padding:18px;background:white;margin:24px 0;border:1px solid #d8dce1;border-radius:10px}
.grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px}figure{margin:0;border:1px solid #d9dee3}figcaption{padding:10px;background:#edf1f5}
img{width:100%;height:500px;object-fit:contain;background:#fff}.missing{padding:50px 16px;color:#934330}code{font-size:13px}</style>
<h1>Netlist2Schematic：冻结基线与实验版</h1>
<p>同一网表、种子、资源和 120 秒总上限；串行运行。只改引擎，未修改生产默认策略。GT 只用于视觉参考，不作为布局输入。</p>'''
    page += '<p>'+escape(str(counts))+'</p><p>原生图、正式供电合并图均独立复验。未知评价项不记零；只凭指标不自动宣称更美观。未运行或失败的图保留状态。</p>'
    page += ''.join(html)+'</html>'
    (args.out_dir/'index.html').write_text(page, encoding='utf-8')
    print(args.out_dir/'index.html')


if __name__ == '__main__':
    main()
