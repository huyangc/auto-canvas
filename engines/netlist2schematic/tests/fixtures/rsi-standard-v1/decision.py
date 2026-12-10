"""Frozen engineering decision rules for trusted evaluator records.

This is the comparison layer, not a native-output parser or electrical validator.
Run in a trusted harness; never accept optimizer-supplied scores as evidence.
"""
from __future__ import annotations
import argparse
from hashlib import sha256
import json
from math import isfinite
from pathlib import Path

HERE=Path(__file__).resolve().parent
POLICY=json.loads((HERE/'standard.json').read_text(encoding='utf-8'))
EPS=1e-9
STRUCTURAL=('structure_intrusion','leaf_intrusion','shared_control_intrusion','branch_order')


def policy_hash():return sha256((HERE/'standard.json').read_bytes()).hexdigest()


def number(v):return type(v) in (float,int) and isfinite(v) and v>=0


def compare(baseline,candidate,anchor):
    """Records have scope_hash, validated, metrics, relation_values and canvas_area.

    scope_hash must be produced by the trusted runner over original netlist,
    symbols/units, relations, evaluator version, signal scope, timing and style.
    anchor is immutable round zero, preventing chained tolerance drift.
    """
    out={'standard':POLICY['version'],'policy_hash':policy_hash(),
         'classification':None,'better':[],'worse':[],'within_resolution':[],
         'unknown':[],'review_flags':[],'deltas':{},'human_prediction':None}
    if not all(r.get('validated') is True for r in (baseline,candidate,anchor)):
        out.update(classification='invalid',reason='independent validation required');return out
    if not baseline.get('scope_hash') or len({r.get('scope_hash') for r in (baseline,candidate,anchor)})!=1:
        out.update(classification='unknown',reason='input/evaluator/manifest/budget/style scope mismatch');return out
    for name,rule in POLICY['active_metrics'].items():
        parts=[r.get('metrics',{}).get(name,{}) for r in (baseline,candidate,anchor)]
        if all(x.get('state')=='not_applicable' for x in parts):continue
        if any(x.get('state')!='measured' or not number(x.get('value')) for x in parts):
            out['unknown'].append(name);continue
        old,new,zero=[x['value'] for x in parts]
        if rule['kind']=='rate' and any(x>1+EPS for x in (old,new,zero)):
            out['unknown'].append(name);continue
        if rule['kind']=='count' and any(int(x)!=x for x in (old,new,zero)):
            out['unknown'].append(name);continue
        if name in STRUCTURAL:
            maps=[r.get('relation_values',{}).get(name) for r in (baseline,candidate,anchor)]
            if (not all(isinstance(m,dict) and m and all(type(v) in (float,int) and v in (0,1) for v in m.values()) for m in maps)
                    or any(set(m)!=set(maps[0]) for m in maps)
                    or any(abs(sum(m.values())/len(m)-p['value'])>EPS for m,p in zip(maps,parts))):
                out['unknown'].append(name+':relation_identity_audit');continue
        tolerance=max(rule['absolute_tolerance'],rule['relative_tolerance']*zero)
        delta=new-old;out['deltas'][name]={'old':old,'new':new,'round_zero':zero,'difference':delta,'resolution':tolerance}
        if delta < -tolerance-EPS:out['better'].append(name)
        elif delta > tolerance+EPS:out['worse'].append(name)
        else:out['within_resolution'].append(name)
    if out['unknown']:out['classification']='unknown'
    elif out['better'] and out['worse']:out['classification']='tradeoff'
    elif out['better']:out['classification']='win'
    elif out['worse']:out['classification']='loss'
    else:out['classification']='equivalent'
    # Inspect against both references. Counts are not offset by unrelated wins.
    flags=out['review_flags'];triggers=POLICY['review_triggers']
    for tag,reference in [('incumbent',baseline),('round_zero',anchor)]:
        for name in STRUCTURAL:
            old=reference.get('metrics',{}).get(name,{});new=candidate.get('metrics',{}).get(name,{})
            if old.get('state')==new.get('state')=='measured' and number(old.get('value')) and number(new.get('value')) and new['value']>old['value']+EPS:
                flags.append({'reference':tag,'reason':'structural_regression','metric':name})
            old_items=reference.get('relation_values',{}).get(name,{})
            new_items=candidate.get('relation_values',{}).get(name,{})
            if isinstance(old_items,dict) and isinstance(new_items,dict):
                for key in sorted(set(old_items)&set(new_items)):
                    if number(old_items[key]) and number(new_items[key]) and new_items[key]>old_items[key]+EPS:
                        flags.append({'reference':tag,'reason':'new_relation_violation','metric':name,'relation':key})
        for name in ['wire_length_h','wire_bends','wire_crossings','label_jumps']:
            old=reference.get('metrics',{}).get(name,{});new=candidate.get('metrics',{}).get(name,{})
            if old.get('state')!= 'measured' or new.get('state')!='measured' or not number(old.get('value')) or not number(new.get('value')):continue
            x,y=old['value'],new['value'];bad=False
            if name=='wire_length_h':bad=y>triggers['wire_length_ratio_above']*x+EPS
            elif name=='label_jumps':bad=y>x+EPS
            else:
                limit=triggers[name+'_increase_above_max']
                bad=y-x>max(limit['absolute'],limit['relative']*x)+EPS
            if bad:flags.append({'reference':tag,'reason':'large_regression','metric':name,'old':x,'new':y})
        x,y=reference.get('canvas_area'),candidate.get('canvas_area')
        if number(x) and number(y) and x>0 and y>triggers['canvas_area_ratio_above']*x+EPS:
            flags.append({'reference':tag,'reason':'canvas_expansion','metric':'canvas_area','old':x,'new':y})
    return out


def aggregate(cases,expected_case_ids):
    """cases includes all fixed cases, successes, failures and review outcomes.

    Per-case expert approvals are supplied ONLY by the trusted review harness;
    they must bind exact old/new output hashes outside this counting function.
    This must be called for comparisons to round zero AND the incumbent.
    """
    ids=[c['id'] for c in cases]
    if len(ids)!=len(set(ids)) or len(expected_case_ids)!=len(set(expected_case_ids)) or set(ids)!=set(expected_case_ids):
        raise ValueError('Case roster missing, duplicated or changed')
    counts={k:0 for k in ['win','loss','equivalent','tradeoff','unknown','invalid','recovered','new_failure','both_failed']}
    successes=[0,0];buses=[0,0];unreviewed_flags=[];review_overrides=[]
    for case in cases:
        old,new=case['baseline_success'],case['candidate_success']
        if type(old) is not bool or type(new) is not bool:raise ValueError('Success must be an audited boolean')
        successes[0]+=old;successes[1]+=new
        buses[0]+=bool(case.get('baseline_bus'));buses[1]+=bool(case.get('candidate_bus'))
        if not old or not new:
            kind='recovered' if new else 'new_failure' if old else 'both_failed'
            counts[kind]+=1
            if kind=='new_failure' and case.get('expert_flags_approved') is not True:
                unreviewed_flags.append(case['id'])
            continue
        verdict=case['comparison'];kind=verdict['classification']
        if kind not in ('win','loss','equivalent','tradeoff','unknown','invalid'):raise ValueError('Unknown comparison decision')
        # Decisions only from actual reviewed image pairs, not optimizer fields.
        approved=case.get('expert_preference')
        if kind in ('win','loss','equivalent','tradeoff') and approved in ('candidate','baseline','equivalent'):
            reviewed={'candidate':'win','baseline':'loss','equivalent':'equivalent'}[approved]
            review_overrides.append({'id':case['id'],'computed':kind,'reviewed':reviewed})
            kind=reviewed
        counts[kind]+=1
        if verdict.get('review_flags') and case.get('expert_flags_approved') is not True:
            unreviewed_flags.append(case['id'])
    comparable=sum(counts[k] for k in ('win','loss','equivalent'))
    decisions=counts['win']+counts['loss']
    win_fraction=counts['win']/decisions if decisions else None
    loss_fraction=counts['loss']/comparable if comparable else None
    reasons=[];limits=POLICY['batch_promotion']
    if successes[1]<successes[0]:reasons.append('success_count_decreased')
    if buses[1]>buses[0]:reasons.append('bus_count_increased')
    if counts['invalid']:reasons.append('invalid_claimed_success')
    if counts['unknown']:reasons.append('unresolved_measurement_coverage')
    if counts['tradeoff']:reasons.append('unreviewed_tradeoff')
    if unreviewed_flags:reasons.append('unreviewed_regression_flags')
    aesthetic_gain=(counts['win']>=limits['minimum_material_wins'] and
                    win_fraction is not None and win_fraction+EPS>=limits['win_fraction_among_wins_and_losses_at_least'] and
                    loss_fraction is not None and loss_fraction<=limits['loss_fraction_among_all_comparable_at_most']+EPS)
    # Reliability-only fixes are legitimate progress, never called beauty wins.
    reliability_gain=successes[1]>successes[0] and counts['loss']==0
    if not aesthetic_gain and not reliability_gain:reasons.append('insufficient_material_gain')
    return {'standard':POLICY['version'],'policy_hash':policy_hash(),'counts':counts,
            'baseline_successes':successes[0],'candidate_successes':successes[1],
            'baseline_bus':buses[0],'candidate_bus':buses[1],
            'win_fraction_excluding_equivalent':win_fraction,'loss_fraction_comparable':loss_fraction,
            'eligible_against_this_reference':not reasons,'reasons':reasons,
            'unreviewed_flag_case_ids':unreviewed_flags,
            'review_overrides':review_overrides,
            'gain_type':'aesthetic' if aesthetic_gain else 'reliability_only' if reliability_gain else 'none',
            'release_note':'also require the other frozen-reference comparison and phase-end visual review; this is not a significance test'}


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('records',type=Path);p.add_argument('--out',type=Path);args=p.parse_args()
    data=json.loads(args.records.read_text(encoding='utf-8'))
    result=compare(data['baseline'],data['candidate'],data['round_zero'])
    output=json.dumps(result,ensure_ascii=False,indent=2,allow_nan=False)
    if args.out:args.out.write_text(output,encoding='utf-8')
    else:print(output)


if __name__=='__main__':main()
