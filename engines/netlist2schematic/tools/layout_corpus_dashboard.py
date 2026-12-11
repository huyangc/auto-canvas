"""Write the study overview directly as UTF-8, without a shell text pipeline."""
import argparse
from html import escape
from pathlib import Path

from rsi_experiment import read


def render(catalog, manifest, split, progress, comparison, *, atlas='atlas-v2', review='review-v2'):
    for name in (atlas,review):
        if Path(name).name!=name:raise ValueError('Use a report directory name')
    cases=comparison['cases']
    def total(side,key):
        values=[(r[side].get('metrics') or {}).get(key) for r in cases]
        return format(sum(values),'g') if all(v is not None for v in values) else '未知'
    rows=''.join('<tr><td>'+label+'</td><td>'+total('baseline',key)+'</td><td>'+total('current',key)+'</td></tr>'
                 for key,label in [('wirelength','信号线长'),('crossings','交叉'),('bends','折角')])
    return f'''<!doctype html>
<html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>有源骨架与中间模块：图库研究</title>
<style>body{{font:18px/1.75 "Microsoft YaHei","Noto Sans CJK SC",sans-serif;max-width:1050px;margin:40px auto;padding:0 20px;color:#203040}}h1{{font-size:28px}}h2{{font-size:22px}}a{{color:#1465ad}}section{{border:1px solid #cbd5df;border-radius:8px;padding:22px;margin:20px 0}}.note{{background:#fff5df}}table{{border-collapse:collapse;width:100%}}td,th{{border-bottom:1px solid #d6dfe7;padding:10px;text-align:left}}.small{{font-size:15px;color:#506070}}</style></head>
<body><h1>从大量GT归纳可扩展布局范式</h1>
<section class="note"><strong>阶段结论：大规模归纳已完成；首个模板原型未达到默认启用条件。</strong>
<p>现有默认流程保持不变。连续实验未获得整体收益，本阶段停止扩展该原型，保留源码与全部对照证据。识别成功和合法出图，不等于美观改善。</p></section>
<section><h2>一、数据与GT证据</h2>
<p>公开目录 <strong>{len(catalog['entries']):,}</strong> 条，检查 {len(progress['screened']):,} 条，接纳 {len(manifest['cases'])} 个拓扑去重后的可解析样例。
其中 {len(split['discovery'])} 例用于归纳；另有 {len(split['supplement'])} 例按操作性拓扑家族隔离，尚未用于布局实验。原100例仍是已见回归集。</p>
<p><a href="corpus/mining-v1/{escape(atlas)}/index.html">打开GT范式图册、变体与反例</a> · <a href="corpus/mining-v1/index.html">查看批量统计</a> · <a href="corpus/progress.json">查看全部筛选记录</a></p>
<p class="small">样本以MOS为主，BJT及纯无源证据较少；当前采集链未接纳黑盒运放。家族划分是可复现的拓扑定义，不证明所有功能相似图均已隔离。</p></section>
<section><h2>二、实际布局对照</h2>
<p>本轮共 {len(cases)} 张定向先导例，包含已见回归图和发现集图。均重新生成同参基线，保留GT、同次实际候选2、候选3和最终选图。</p>
<table><thead><tr><th>合计指标</th><th>冻结基线</th><th>实验原型</th></tr></thead><tbody>{rows}</tbody></table>
<p><a href="{escape(review)}/index.html">打开五栏对照</a> · <a href="{escape(review)}/comparison.json">指标、尺寸、绕行和验收状态</a> · <a href="template-eligibility-final-v3.json">模板适用清单</a></p>
<p class="small">这些是机制先导例，不是总体成功率估计。缺失指标保持未知；候选正式展示失败单列，不用其他运行的图替代。</p></section>
<section><h2>三、值得保留的设计认识</h2>
<p>中间模块需要同时考虑两端所有宿主、真实接入方向和可用通道，不能只把RC贴近某一只MOS。
横排、竖排和折形应作为不同变体；公共行距扩大时，还应保护旁边已经规整的主支路。已有主列与尾部附件能力继续保留。</p>
<p>本轮只修改 netlist2schematic，未修改网页或适配器，也未合入 main。原始数据、版本、哈希、拒绝原因和失败记录均保留。</p></section>
</body></html>
'''


def build(root):
    html=render(read(root/'corpus/catalog.json'),read(root/'corpus/manifest.json'),
                read(root/'corpus/family-split.json'),read(root/'corpus/progress.json'),
                read(root/'review-v2/comparison.json'))
    (root/'index.html').write_text(html,encoding='utf-8',newline='\n')
    print(root/'index.html')


if __name__=='__main__':
    p=argparse.ArgumentParser(__doc__);p.add_argument('--experiment',type=Path,required=True)
    build(p.parse_args().experiment.resolve())
