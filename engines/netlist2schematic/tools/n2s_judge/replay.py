"""Outer loop: freeze image pairs, replay competing policies and keep every abstention."""

from __future__ import annotations

from collections import Counter, defaultdict
import math

from .ballot import interval, preference
from .delivery import DIRECT
from .evidence import check, digest, packed
from .experiments import card, joint, paired
from .judge import r21_projection
from .lab_book import REGISTRY, samples
from .release import champion, read

STAGES = ("direction", "decision", "strong")


def ratio(x, n):
    return x/n if n else None


def performance(rows, name, *, label="target", intervals=True):
    """Conditional agreement, coverage and an abstention-aware utility are separate."""
    targets = [r for r in rows if r[label] in DIRECT]
    acted = [r for r in targets if r.get(name) in DIRECT]
    tied = [r for r in rows if r[label]=="T"]
    correct = sum(t[name] == t[label] for t in acted)
    n = len(acted)
    clear = len(targets)
    gain = 2*correct-n
    cols = sorted({t[label] for t in rows})
    return dict(total=len(rows), clear=clear, hit=correct, both=n, miss=n-correct,
                agreement=ratio(correct,n), abstain=clear-n, coverage=ratio(n,clear),
                net=gain, net_per_clear=ratio(gain,clear),
                close=len(tied), forced=sum(t.get(name) in DIRECT for t in tied),
                interval=interval(correct,n) if intervals else None,
                confusion={k:dict(Counter(str(t.get(name)) for t in rows if t[label]==k))
                           for k in cols})


def measure_pair(features, policy, mode=None):
    a,b = (card(v,policy) for v in features)
    result = paired(a,b,policy,equivalent=mode in ("terminals","isomorphic"))
    if mode is not None:
        check(mode in ("terminals","isomorphic") or not result["direction"],
              "unequal graphs in preference panel")
    return result


def geometry(feat):
    raw = feat["raw"]
    if None in (raw["length"], raw["crossings"], raw["bends"]):
        return None
    return -(raw["length"]*40.+144*raw["crossings"]+52*raw["bends"])


def coded(section, v, views, policies):
    """Map records back to the *image*, not the rank of an equivalent proposal."""
    first,second = views
    key = v["id"]
    row = dict(id=key, ordinal=v.get("ordinal"), section=section, family=first["family"],
               target=v["target"], size=first["scope"]["devices"], groups=v.get("groups",[]),
               status=v.get("status","matched"))
    results = {name:measure_pair(views,cfg,v.get("mode")) for name,cfg in policies.items()}
    for name,d in results.items():
        row.update({name+"_"+attr:d.get(attr) for attr in STAGES})
        row[name+"_delta"] = d.get("delta")
        row[name+"_why"] = d["reasons"]
    row.update(always_A="A", always_B="B", geometry=preference(*map(geometry,views)))
    row["r21"] = preference(*(r21_projection(q) if q["stage"]=="sketch" else q["r21"] for q in views))
    if "selected" in v:
        row["order"] = preference(-v["a"],-v["b"])
        images = next(iter(v["readers"].values()))["images"]
        for name,fingerprint in v["selected"].items():
            row[name+"_chosen"] = "AB"[images.index(fingerprint)] if fingerprint in images else None
    for reader,item in v.get("readers",{}).items():
        row["reader_"+reader] = item["vote"]
    return row


def subsets(data):
    result = defaultdict(list)
    for r in data:
        s = r["section"]
        result[s].append(r)
        if s.startswith(("test/","field/")):
            for g in r["groups"]:
                result[s+"/"+g].append(r)
    return result


def switches(rows, method, old="current"):
    result = Counter()
    for row in rows:
        retained = row[old+"_chosen"]
        proposed = row[method+"_chosen"]
        check({retained,proposed} == set(DIRECT), "not the same switched images")
        target = row["target"]
        label = "win" if target == proposed else "loss" if target == retained else target
        result[label] += 1
    w,m = result["win"], result["loss"]
    return dict(n=len(rows), **result, rate=ratio(w,w+m), interval=interval(w,w+m))


def sign(n_up, n_down):
    """Two-sided conditional exact sign statistic, omitting ties."""
    n = n_up+n_down
    if not n:
        return None
    return min(1., 2*sum(math.comb(n,k) for k in range(min(n_up,n_down)+1))/(2**n))


def change(rows, old, new, *, distinct=False):
    shift = joint([{**r,"decision":r[old]} for r in rows],
                  [{**r,"decision":r[new]} for r in rows])
    if distinct:
        shift["p_on_common_calls"] = sign(shift["gain"],shift["loss"])
    return shift


def fixed_groups(root, policy):
    configs = dict(current_judge=champion(), proposed=policy)
    return subsets([coded(name,v,data,configs) for name,v,data in samples(root)])


def summarize(group, rows, *, detail=False):
    independent = len({v["family"] for v in rows}) == len(rows)
    internal = group.startswith(("test/", "field/", "development/", "validation/"))
    measures = ["r21", "geometry"] + ["always_A","always_B"]
    if internal:
        measures.append("order")
    for prefix in ("current_judge_", "proposed_"):
        measures.extend(prefix+t for t in STAGES)
    r = dict(n=len(rows), distinct_families=independent,
             opinions=dict(Counter(t["target"] for t in rows)),
             metrics={k:performance(rows,k,intervals=independent) for k in measures})
    for reader in ("reader_A","reader_B"):
        if all(reader in v for v in rows):
            r[reader] = {k:performance(rows,k,label=reader,intervals=independent)
                         for k in ("current_judge_decision","proposed_decision")}
    for col in STAGES:
        r["paired_"+col] = change(rows,"current_judge_"+col,"proposed_"+col,distinct=independent)
    for col in ("decision","strong"):
        # A judge can look much better by answering only easy questions.
        # Always give the earlier methods those very same questions as well.
        chosen = [q for q in rows if q["current_judge_"+col] in DIRECT and q["target"] in DIRECT]
        r["same_"+col] = {k:performance(chosen,k,intervals=independent) for k in measures}
    diffs = [q for q in rows if q["proposed_decision"] != q["current_judge_decision"]]
    r["changed"] = len(diffs)
    if detail:
        r["diff"] = diffs
    return r


def test(root, policy, *, detail=False):
    groups = fixed_groups(root,policy)
    tests = ("human/whole","human/controlled","human/direction",
             "test/finished/random","test/sketch/random","T",
             "field/finished/random","field/sketch/random","C")
    cells = {k:summarize(k,groups[k],detail=detail) for k in tests}
    report = dict(
        standard=champion(), challenger=policy, panels=cells,
        evidence=read(REGISTRY)["files"]["lab/matched.jsonl.gz"],
        switches={v:switches(groups["field/finished/vs-"+v],"r31",v)
                  for v in ("current","r30","r21")},
        rotation="replay_fixed_holdouts", apply=False,
        require="Reserve new families, repeat controls, inspect disagreements and retime before promotion.",
    )
    report["observed_differences"] = {}
    for k in tests:
        q = cells[k]["metrics"]
        base = q["current_judge_decision"]
        other = q["proposed_decision"]
        report["observed_differences"][k] = dict(
            called=other["both"]-base["both"], errors=other["miss"]-base["miss"],
            net=other["net"]-base["net"], forced=other["forced"]-base["forced"])
    return report


def evidence_key(features):
    return digest(packed(features))
