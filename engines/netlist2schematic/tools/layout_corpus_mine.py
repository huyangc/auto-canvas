"""GT-relative motif observations and provenance, never generation coordinates.

Repeated typed electrical motifs are observations, not automatic judgements of
beauty. Discovery/support counts and an untouched supplemental family split
are recorded separately. No algorithm weights/defaults are learned here.
"""
import argparse
from collections import Counter, defaultdict
from copy import deepcopy
from html import escape
import json
from math import hypot
from pathlib import Path
from statistics import median
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from rsi_experiment import digest, read, save, file_hash, family_groups, typed_graph
from layout_corpus_support import graph_key, equivalent
from netlist2schematic.netlist.netlist_core import parse_netlist, to_document
from netlist2schematic.recognition.circuit_structures import analyze_structures
from netlist2schematic.recognition.transistor_topology import common_kind
from netlist2schematic.common.sa_common import load_local
from netlist2schematic.plugins.passive_skeleton.plan import compile_plan

ACTIVE = frozenset(('nmos', 'pmos', 'npn', 'pnp'))
CHANNELS = {'nmos': ('D', 'S'), 'pmos': ('D', 'S'), 'npn': ('C', 'E'), 'pnp': ('C', 'E')}
CONTROL = {'nmos': 'G', 'pmos': 'G', 'npn': 'B', 'pnp': 'B'}
LABELS = {'paired_inputs': '共同尾部输入对', 'current_mirror': '镜像参考与输出支路',
          'paired_continuations': '对应支路的逐级延伸',
          'direct_stack': '唯一直接导通串接', 'folded_core': '折叠核心候选',
          'internal_series': '主支路内插模块', 'local_feedback': '本地控制端返回模块',
          'cross_branch': '跨有源支路模块', 'control_bridge': '控制端桥接模块',
          'tail_attachment': '端部附件（保持原策略）', 'unanchored_module': '无有源宿主模块'}


def frozen_regression_cases(regression):
    cases = read(regression)['cases']
    for case in cases:
        recorded = case['files']['input.cir']
        expected = recorded['sha256'] if isinstance(recorded, dict) else recorded
        source = regression.parent/case['folder']/'input.cir'
        if file_hash(source) != expected:
            raise ValueError('Frozen regression netlist changed: '+case['tag'])
    return cases


def freeze_split(root, manifest, devices, regression):
    target = root/'family-split.json'
    if target.exists():
        split = read(target)
        if split['manifest_sha256'] != file_hash(root/'manifest.json'):
            raise ValueError('Corpus split belongs to different data')
        if split.get('regression_manifest_sha256') != file_hash(regression):
            raise ValueError('Corpus split used a different regression for family isolation')
        frozen_regression_cases(regression)
        return split
    cases = [dict(tag=c['id'], size_bin=c['size_bin']) for c in manifest['cases']]
    inventories = dict(devices)
    regression_ids = []
    for case in frozen_regression_cases(regression):
        tag = 'regression:' + case['tag']
        file = regression.parent/case['folder']/'input.cir'
        inventories[tag] = parse_netlist(file, cell=case['cell'])
        cases.append(dict(tag=tag, size_bin=case['size_bin']))
        regression_ids.append(tag)
    groups, evidence = family_groups(cases, inventories)
    family = {tag: 'F-' + digest(sorted(g))[:12] for g in groups for tag in g}
    eligible = [g for g in groups if not any(t in regression_ids for t in g)]
    eligible.sort(key=lambda g: digest(['supplement-v1', sorted(g)]))
    supplement = []
    # Keep >=500 discovery examples. Hold out complete operational families;
    # family size, never a GT coordinate or routing result, decides allocation.
    allowance = max(0, len(devices)-500)
    for group in eligible:
        if len(supplement)+len(group) <= allowance:
            supplement += group
    if not supplement:
        raise ValueError('No independent supplemental family; extend corpus')
    result = dict(version='coupled-family-split-v1', manifest_sha256=file_hash(root/'manifest.json'),
        regression_manifest=str(regression), regression_manifest_sha256=file_hash(regression),
        discovery=sorted(set(devices)-set(supplement)), supplement=sorted(supplement),
        families=groups, family_of=family, evidence=evidence,
        rule='RLC-relaxed exact port graph, optionally one dangling passive removed; whole families isolated',
        limitation='Operational topology families; does not prove isolation of every functional analogue',
        allocated_before_layout_measurement=True)
    save(target, result)
    return result


def context(devices, audit):
    doc = to_document(devices)
    comps, nets = doc['components'], doc['nets']
    parts = {c['id']: c for c in comps}
    pins = {(t['device'], t['pin']): tuple(t['at']) for t in audit['terminals']}
    centers = {n: tuple(p['position']) for n,p in audit['placements'].items()}
    lengths = []
    for name, c in parts.items():
        if c['symbol'] in CHANNELS:
            a,b = (pins[(name,p)] for p in CHANNELS[c['symbol']])
            length = hypot(a[0]-b[0],a[1]-b[1])
            if length > 0: lengths.append(length)
    scale_basis = 'median_real_transistor_channel_pin_span'
    if not lengths:
        scale_basis = 'median_nonzero_real_device_pin_span'
        for name,c in parts.items():
            ps = [pins[(name,p)] for p in c['nodes']]
            span = max((hypot(a[0]-b[0],a[1]-b[1]) for a in ps for b in ps),default=0)
            if span > 0: lengths.append(span)
    return comps, nets, parts, pins, centers, median(lengths) if lengths else 1., scale_basis


def module_motif(group, parts):
    live = [net for net in group['ends'] if group['anchors'][net]]
    if len(live) < 2:
        return 'tail_attachment' if live else 'unanchored_module'
    if group['role'] in ('conduction_inline', 'capacitive_inline', 'source_inline'):
        return 'internal_series'
    first, second = [group['anchors'][n] for n in group['ends']]
    # Feedback means a visible control-return topology; no claim of loop sign.
    for a,p in first:
        for b,q in second:
            s = parts[a]['symbol']
            if a == b and s in ACTIVE and ((p == CONTROL[s] and q in CHANNELS[s]) or
                                           (q == CONTROL[s] and p in CHANNELS[s])):
                return 'local_feedback'
    if any(p == CONTROL.get(parts[n]['symbol']) for side in (first,second) for n,p in side):
        return 'control_bridge'
    return 'cross_branch'


def tree_leaves(node):
    return [node] if node['kind']=='part' else [leaf for child in node['children'] for leaf in tree_leaves(child)]


def observations(devices, audit, par):
    comps,nets,parts,pins,centers,H,basis=context(devices,audit)
    structs=analyze_structures(devices)
    plan=compile_plan(par,devices,comps,nets,structs)
    rows=[];seen=set()
    def add(kind,names,evidence,**values):
        key=(kind,tuple(sorted(names)))
        if key in seen:return
        seen.add(key)
        rows.append(dict(kind=kind,members=list(names),evidence=evidence,scale=H,scale_basis=basis,**values))
    for r in structs:
        common=common_kind(r['kind'])
        if common in ('differential_pair','current_mirror') and len(r['devices'])==2:
            a,b=r['devices'];pa,pb=centers[a],centers[b]
            kind='paired_inputs' if common=='differential_pair' else 'current_mirror'
            sa,sb=parts[a]['symbol'],parts[b]['symbol']
            if sa not in ACTIVE or sb not in ACTIVE:continue
            cp1,cp2=pins[(a,CONTROL[sa])],pins[(b,CONTROL[sb])]
            # Gate/base side from real terminal geometry, invariant to translation.
            dx=pa[0]-pb[0]
            outward=(cp1[0]-pa[0])*dx>0 and (cp2[0]-pb[0])*dx<0 if dx else None
            add(kind,[a,b],'existing_typed_motif_not_independent_function_ground_truth',
                row_error_H=abs(pa[1]-pb[1])/H,width_H=abs(dx)/H,
                controls_outward=outward,roles=r.get('roles',{}))
            for port in CHANNELS[sa]:
                if port not in parts[b]['nodes']:continue
                extension=[]
                for owner in (a,b):
                    net=parts[owner]['nodes'][port]
                    terminals=[(n,p) for n,p in nets[net] if p in CHANNELS.get(parts[n]['symbol'],())]
                    candidates=[(n,p) for n,p in terminals if n!=owner and n not in (a,b)]
                    if par.power_marker_sym(net) or len(terminals)!=2 or len(candidates)!=1:break
                    extension.append(candidates[0])
                if len(extension)!=2 or extension[0][0]==extension[1][0]:continue
                (aa,pp),(bb,qq)=extension
                if pp!=qq or parts[aa]['symbol']!=parts[bb]['symbol']:continue
                upper_dx=centers[aa][0]-centers[bb][0]
                add('paired_continuations',[a,b,aa,bb],'confirmed_pair_and_unique_corresponding_channel_extensions',
                    branch_order_conflict=dx*upper_dx<0 if dx and upper_dx else None,
                    ports=[[[a,port],[aa,pp]],[[b,port],[bb,qq]]],
                    midpoint_shift_H=abs((pa[0]+pb[0]-centers[aa][0]-centers[bb][0])/2)/H)
        elif common=='folded_core':
            branches=r.get('layout',{}).get('branches',[])
            spread=[(max(centers[n][0] for n in branch)-min(centers[n][0] for n in branch))/H
                    for branch in branches if branch and all(n in centers for n in branch)]
            add('folded_core',r['devices'],'existing_folded_topology_requires_role_review',
                branch_column_spans_H=spread,roles=r.get('roles',{}))
    for net,terminals in nets.items():
        channels=[(n,p) for n,p in terminals if p in CHANNELS.get(parts[n]['symbol'],())]
        if par.power_marker_sym(net) or len(channels)!=2:continue
        (a,p),(b,q)=channels
        if a==b or parts[a]['symbol']!=parts[b]['symbol']:continue
        if {p,q} != set(CHANNELS[parts[a]['symbol']]):continue
        pa,pb=pins[(a,p)],pins[(b,q)]
        add('direct_stack',[a,b],'unique_same_polarity_channel_continuation',
            pin_alignment_H=abs(pa[0]-pb[0])/H,height_H=abs(pa[1]-pb[1])/H,
            ports=[[a,p],[b,q]],control_taps=[t for t in terminals if t not in channels])
    for g in plan['groups']:
        kind=module_motif(g,parts);names=g['members'];leaves=tree_leaves(g['module'])
        axes=[]
        for leaf in leaves:
            name=leaf['device'];ps=list(parts[name]['nodes']);a,b=pins[(name,ps[0])],pins[(name,ps[1])]
            dx,dy=abs(a[0]-b[0]),abs(a[1]-b[1]);axes.append('horizontal' if dy<1e-6 else 'vertical' if dx<1e-6 else 'oblique')
        shape=axes[0] if len(set(axes))==1 else 'elbow_or_mixed'
        host_points=[[pins[tuple(t)] for t in g['anchors'][net]] for net in g['ends']]
        attachment=sum(min(abs(centers[n][0]-p[0])+abs(centers[n][1]-p[1])
                           for pts in host_points for p in pts) for n in names)/len(names)/H if any(host_points) else None
        # A host set is preserved in full. The measured interface is its extent;
        # no nearest-host selection is used to fabricate a unique owner.
        shared={n for n,p in g['anchors'][g['ends'][0]]}&{n for n,p in g['anchors'][g['ends'][1]]}
        add(kind,names,'native_boundary_ports_and_lossless_series_parallel_tree',
            module_kind=g['module']['kind'],module_signature=g['module_signature'],
            role=g['role'],ends=g['ends'],anchors=g['anchors'],module=g['module'],
            shape=shape,part_axes=axes,member_count=len(names),
            source_members=[n for n in names if parts[n]['symbol'] in ('current-source','voltage-source')],
            center_to_nearest_host_H=attachment,
            host_count=[len(ts) for ts in g['anchors'].values()],shared_host_count=len(shared),
            width_H=(max(centers[n][0] for n in names)-min(centers[n][0] for n in names))/H,
            height_H=(max(centers[n][1] for n in names)-min(centers[n][1] for n in names))/H)
    return dict(observations=rows,unresolved_modules=plan.get('skipped',[]),
                structural_ambiguities=plan.get('ambiguous_families',[]),
                scale=H,scale_basis=basis,raw_structure_count=len(structs))


def quantiles(values):
    values=sorted(float(v) for v in values if v is not None)
    if not values:return None
    return dict(n=len(values),min=values[0],p25=values[int((len(values)-1)*.25)],median=median(values),
                p75=values[int((len(values)-1)*.75)],max=values[-1])


def mine(args):
    root=args.corpus.resolve();manifest=read(root/'manifest.json')
    output=root/'mining-v1'
    if output.exists():raise ValueError('Use an unmined frozen corpus; do not overwrite a published study')
    devices={}
    for c in manifest['cases']:
        folder=root/c['folder']
        for name,expected in c['files'].items():
            if file_hash(folder/name)!=expected:raise ValueError('Frozen case changed: '+c['id'])
        devices[c['id']]=parse_netlist(folder/'input.cir',cell=c['cell'])
    split=freeze_split(root,manifest,devices,args.regression.resolve())
    output.mkdir()
    par=load_local('place_and_route','place-and-route.py')
    cases={c['id']:c for c in manifest['cases']};rows=[];buckets=defaultdict(list)
    for number,key in enumerate(split['discovery'],1):
        audit=read(root/cases[key]['folder']/'input-audit.json')
        value=observations(devices[key],audit,par)
        row=dict(id=key,family=split['family_of'][key],**value)
        rows.append(row)
        for observation in value['observations']:
            buckets[observation['kind']].append(dict(id=key,family=row['family'],**observation))
        if number%50==0:print('MINED',number,flush=True)
    summary={}
    for kind,items in buckets.items():
        metrics={key:quantiles(i.get(key) for i in items) for key in
            ('row_error_H','width_H','height_H','pin_alignment_H','center_to_nearest_host_H','midpoint_shift_H')}
        metrics={k:v for k,v in metrics.items() if v is not None}
        representative=sorted(items,key=lambda i:(cases[i['id']]['device_count'],i['id'],i['members']))
        signatures=Counter(str(i.get('module_signature')) for i in items if i.get('module_signature'))
        summary[kind]=dict(observations=len(items),support_drawings=len({i['id'] for i in items}),
            support_families=len({i['family'] for i in items}),
            shapes=dict(Counter(i['shape'] for i in items if 'shape' in i)),
            branch_orders=dict(Counter(str(i['branch_order_conflict']) for i in items if 'branch_order_conflict' in i)),
            distributions=metrics,module_variants=len(signatures),
            representatives=[dict(id=i['id'],members=i['members']) for i in representative[:6]])
    report=dict(version='gt-layout-motifs-v1',manifest_sha256=file_hash(root/'manifest.json'),
        split_sha256=file_hash(root/'family-split.json'),discovery_count=len(rows),
        untouched_supplement_count=len(split['supplement']),
        notes=['Typed recognizer candidates are not independently labelled functionality.',
               'GT coordinates are used only for descriptive statistics, never generation.',
               'Frequency is not a proof of beauty or applicability to every new drawing.',
               'H is measured symbol pin span per drawing, not a learned global grid.'],
        summary=summary,cases=rows)
    save(output/'observations.json',report)
    # The report links original native assets. Visual samples are attached by
    # the separate review exporter after reviewing this statistical inventory.
    body=['<!doctype html><meta charset="utf-8"><title>GT布局范式统计</title>',
        '<style>body{font:16px/1.7 Microsoft YaHei,sans-serif;max-width:1250px;margin:32px auto;color:#203040}table{border-collapse:collapse;width:100%}td,th{border:1px solid #ddd;padding:10px}pre{white-space:pre-wrap}section{margin:32px 0}</style>',
        '<h1>批量GT布局范式：描述性证据</h1><p>目录条目、独立拓扑与范式观察分别计数。已分析 '+str(len(rows))+
        ' 例；另有 '+str(len(split['supplement']))+' 例按操作性拓扑家族隔离，本轮未读取其布局统计。</p>',
        '<p>这些是现有端口识别器产生的结构候选，须结合原图复核。频率不等于美观评分，也不等于识别准确率。</p>',
        '<table><tr><th>范式</th><th>观察数</th><th>支持图数</th><th>独立家族数</th><th>模块形状</th></tr>']
    for kind,v in sorted(summary.items()):
        body.append('<tr><td>'+LABELS[kind]+'</td>'+''.join('<td>'+str(v[k])+'</td>' for k in
            ('observations','support_drawings','support_families'))+'<td>'+escape(str(v['shapes']))+'</td></tr>')
    body.append('</table>')
    for kind,v in sorted(summary.items()):
        body.append('<section><h2>'+LABELS[kind]+'</h2><pre>'+escape(json.dumps(v,ensure_ascii=False,indent=2))+'</pre></section>')
    body.append('<p><a href="observations.json">完整观察及端口证据</a> · <a href="../family-split.json">家族划分</a> · <a href="../progress.json">全部筛选与拒绝记录</a></p>')
    (output/'index.html').write_text(''.join(body),encoding='utf8')
    print(json.dumps(dict(discovery=len(rows),supplement=len(split['supplement']),summary=summary),ensure_ascii=False),flush=True)


if __name__=='__main__':
    p=argparse.ArgumentParser(__doc__);p.add_argument('--corpus',type=Path,required=True)
    p.add_argument('--regression',type=Path,required=True);mine(p.parse_args())
