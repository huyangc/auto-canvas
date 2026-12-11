"""GT/baseline/actual C2/C3/winner review, without new layout or routing."""
import argparse
import base64
from html import escape
import json
from pathlib import Path
import subprocess
import sys

from rsi_experiment import read, save, file_hash, digest
from rsi_layout_routing import frozen_inputs, protocol_at
from rsi_measure import checked_audit


def picture(path):
    if not path or not Path(path).is_file():
        return '<p>没有已验证的展示产物；不以其他运行替代。</p>'
    return '<img src="data:image/svg+xml;base64,'+base64.b64encode(Path(path).read_bytes()).decode()+'">'


def metrics(value):
    return ' / '.join(str(value.get(k,'未知')) for k in ('wirelength','crossings','bends')) if value else '未知'


def build(args):
    root=args.experiment.resolve(); protocol=protocol_at(root)
    if Path(args.name).name!=args.name:raise ValueError('Use a directory name')
    if len(args.pair)!=len(set(args.pair)):raise ValueError('Repeated comparison pair')
    out=root/args.name
    if out.exists():raise ValueError('Do not overwrite a reviewed report')
    out.mkdir()
    html=['<!doctype html><meta charset="utf-8"><title>耦合模板先导实验</title>',
          '<style>body{font:16px/1.6 Microsoft YaHei,sans-serif;margin:24px;color:#203040}main{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:12px}article{border:1px solid #bdcbd8;padding:12px}img{width:100%;height:550px;object-fit:contain}pre{white-space:pre-wrap}table{border-collapse:collapse}td,th{border:1px solid #ddd;padding:10px}section{margin:32px 0}.warn{background:#fff4dc;padding:16px}</style>',
          '<h1>中间模块耦合：先导实验，尚未启用</h1>',
          '<p class="warn">全部为同参新跑，GT未作为算法输入。每行保留同次候选2/3及最终结果；展示失败单列。',
          '已有100例与发现集试验均为已见证据，不宣称独立泛化。50例按家族隔离的补充样例尚未运行。</p>',
          '<p>数值顺序：信号线长 / 交叉 / 折角。时间为实际整图运行秒数，导出候选展示的时间另记。',
          '几何合法不等于美观改善。本页不是策略通过验收的声明。</p>']
    rows=[]
    for pair in args.pair:
        before,after=pair.split(',')
        a,b=(read(root/'runs'/label/'request-plan.json') for label in (before,after))
        if a['cases']!=b['cases'] or a.get('supplement_sha256')!=b.get('supplement_sha256'):
            raise ValueError('Comparison case roster differs')
        for plan in (a,b):
            if plan.get('protocol_sha256')!=file_hash(root/'protocol.json'):
                raise ValueError('Comparison protocol changed')
            if plan.get('supplement') and file_hash(plan['supplement'])!=plan.get('supplement_sha256'):
                raise ValueError('Comparison supplement changed')
        inputs=frozen_inputs(protocol,a.get('supplement'))
        for tag in a['cases']:
            folder=root/'runs'/after/tag/'attempt-01'
            old=root/'runs'/before/tag/'attempt-01'
            original,current=read(old/'experiment-record.json'),read(folder/'experiment-record.json')
            audits={}
            for path in (old,folder):
                audit=read(path/'independent-audit.json')
                if audit['record_sha256']!=file_hash(path/'experiment-record.json'):
                    raise ValueError('Stale independent audit')
                checked=checked_audit(path/'experiment-record.json',read(path/'experiment-record.json'),audit,protocol)
                if checked.get('status')=='pending':
                    raise ValueError('Stale independent audit: '+checked.get('reason',''))
                audits[str(path)]=checked
            gt=Path(inputs[tag]['source']).with_name('gt.svg')
            if not a.get('supplement'):
                manifest=read(Path(protocol['manifest']))
                reference=next(c for c in manifest['cases'] if c['tag']==tag)
                recorded=reference['files']['gt.svg']
                expected=recorded['sha256'] if isinstance(recorded,dict) else recorded
                reference_path=Path(protocol['manifest']).parent/reference['folder']/'gt.svg'
                if gt.resolve()!=reference_path.resolve() or file_hash(gt)!=expected:
                    raise ValueError('Frozen GT reference changed: '+tag)
            # Formal export has nested transactional staging paths; keep the
            # report portion short enough for ordinary Windows path limits.
            identity=tag+'-'+digest([before,after,tag])[:8]
            dest=out/identity;log_path=out/(identity+'-export.log')
            tool=Path(protocol['baseline_engine'])/'tools/rsi_candidate_review.py'
            command=[sys.executable,'-X','utf8','-B',str(tool),'--archive',str(folder/'candidates/manifest.json'),
                     '--out-dir',str(dest),'--gt',str(gt),'--flow-result',str(folder/'flow-result.json'),'--title',tag]
            result=subprocess.run(command,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,text=True,encoding='utf8')
            log_path.write_text(result.stdout,encoding='utf8')
            if result.returncode:
                review=dict(candidates={n:dict(status='export_failed',reason='See '+log_path.name)
                                        for n in ('2','3')})
                review_hash=None
            else:
                review=read(dest/'review.json')
                review_hash=file_hash(dest/'review.json')
            row=dict(tag=tag,baseline_label=before,current_label=after,
                     baseline=dict(record=str(old/'experiment-record.json'),metrics=original.get('metrics'),seconds=original['total_seconds']),
                     current=dict(record=str(folder/'experiment-record.json'),metrics=current.get('metrics'),seconds=current['total_seconds']),
                     candidates=review['candidates'],review_sha256=review_hash,
                     export_exit_code=result.returncode,export_log=log_path.name,export_log_sha256=file_hash(log_path))
            for side,path in (('baseline',old),('current',folder)):
                audit=audits[str(path)]
                row[side]['audit_sha256']=file_hash(path/'independent-audit.json')
                row[side]['geometry_and_readability']={k:audit.get(k) for k in
                    ('status','width','height','canvas_area','device_count','visible_pin_count',
                     'label_clarity','wire_research','research_scene_validation')}
            if current.get('placement'):
                saved=read(current['placement']);packing=saved.get('passive_skeleton',{})
                row['template']=packing.get('coupled_templates')
                row['expansions']=packing.get('expansions',[])
                row['template_attempts']=packing.get('module_spacing',{}).get('attempts',[])
            rows.append(row)
            target=dest.name+'/index.html' if (dest/'index.html').is_file() else log_path.name
            html.append('<section><h2>'+escape(tag)+'</h2><p><a href="'+target+'">候选独立复验及完整状态</a></p><main>')
            html.append('<article><b>GT</b>'+picture(gt)+'</article>')
            html.append('<article><b>冻结基线</b><p>'+metrics(original.get('metrics'))+'<br>'+str(round(original['total_seconds'],2))+' s<br>'+escape(audits[str(old)]['status'])+'</p>'+picture(original.get('formal_svg') if audits[str(old)]['status']=='valid' else None)+'</article>')
            for number in ('2','3'):
                c=review['candidates'].get(number,{})
                html.append('<article><b>同次候选'+number+'</b><p>'+metrics(c.get('metrics'))+'</p>'+picture(c.get('formal_svg'))+
                            '<p>'+escape(str(c.get('status','未执行')))+'<br>'+escape(str(c.get('reason','')))+'</p></article>')
            html.append('<article><b>最终选图</b><p>'+metrics(current.get('metrics'))+'<br>'+str(round(current['total_seconds'],2))+' s<br>'+escape(audits[str(folder)]['status'])+'</p>'+picture(current.get('formal_svg') if audits[str(folder)]['status']=='valid' else None)+'</article></main>')
            html.append('<details><summary>尺寸、绕行和独立评价（缺失项保持未知）</summary><pre>'+escape(json.dumps(
                {s:row[s]['geometry_and_readability'] for s in ('baseline','current')},ensure_ascii=False,indent=2))+'</pre></details>')
            html.append('<details><summary>模板采用、回退与空间预留记录</summary><pre>'+escape(json.dumps({k:row.get(k) for k in ('template','template_attempts','expansions')},ensure_ascii=False,indent=2))+'</pre></details></section>')
            print('REVIEW',tag,flush=True)
    save(out/'comparison.json',dict(version='coupled-pilot-review-v1',protocol_sha256=file_hash(root/'protocol.json'),
        no_sa_or_astar=True,experimental_default='off',cases=rows))
    (out/'index.html').write_text(''.join(html),encoding='utf8')
    print(out/'index.html')


if __name__=='__main__':
    p=argparse.ArgumentParser(__doc__);p.add_argument('--experiment',type=Path,required=True)
    p.add_argument('--pair',action='append',required=True);p.add_argument('--name',required=True)
    build(p.parse_args())
