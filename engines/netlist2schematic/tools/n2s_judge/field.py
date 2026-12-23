"""Prospective, family-disjoint, paired assessment with a frozen sampling rule."""
from __future__ import annotations

from argparse import ArgumentParser
from collections import Counter
from itertools import combinations
import json
from pathlib import Path

from .blind import key, masked, schedule
from .evidence import check, digest, packed
from .history import cached
from .material import archive, case, data_root, lock, rows
from .observed import enhanced, feature_store, feature_key
from .provenance import require
from .revision import rules, order
from .transfer import inputs, LOCK
from .trial import result, sketch_entries
from .protocol import BASE

HERE = Path(__file__).parent
SEAL = HERE/"locks"/"r31.json"
STRATA = ("random","vs-current","vs-r30","vs-r21")
STUDY = "field"
POLICY = "r31"
SAMPLE = 100
SECONDARY = 36


def select(row,cfg,previous):
    """Draft-only evidence until the 'finish' line. The winner must already exist."""
    baseline = result(row, previous)
    proposal = order(sketch_entries(row),cfg)
    answer = dict(id=row["id"],family=baseline.get("family"),status=baseline["status"],
                  selected={("r30" if k=="r3" else k):v for k,v in baseline["selected"].items()},
                  eligible=baseline.get("eligible",[]), strategy=proposal)
    # Finish line. The first verified drawing is the only allowed fallback.
    alternative = proposal["first"]
    hit = alternative in answer["eligible"]
    old = baseline["incumbent"]
    answer["selected"]["r31"] = alternative if hit and old is not None else old
    answer["fallback"] = not hit and old is not None
    return answer


def identities(root):
    homes = lock(root)
    meta = {r["id"]:r for r in rows(archive("data/r21-gallery.csv"))}
    blocked = {x["family"] for x in cached(root)} | {r["family"] for r in homes.values()}
    blocked |= {x["family"] for x in meta.values() if x["partition"]!="holdout"}
    population = inputs(root/"transfer")
    values = {row["family"] for row in population.values()}
    check(len(values) == len(population) == 299 and not values & blocked, "sample leakage")
    for item in population.values():
        ref = meta[item["gt"]]
        check(ref["state"]=="full" and ref["family"]==item["family"] and 5<=item["devices"]<=24,
              "off-population sample")
    return population


def _sha(files):
    return digest(packed({f.name:digest(f.read_bytes()) for f in sorted(files)}))


def source():
    ms = ["field.py","transfer.py","prospect.py","abstract.mjs","composition.py","observed.py",
          "rebind.py","revision.py","fit_next.py","TRANSFER.md","DECISION31.md"]
    return {f:digest((HERE/f).read_bytes().replace(b"\r\n",b"\n")) for f in ms}


def prepare(root):
    require(root)
    pop = identities(root)
    return dict(registry=LOCK,size=len(pop),algorithm=BASE,config=rules("r31"),
                sources=source(),features=feature_key(),
                previous_configs={k:rules(k)["id"] for k in ("r30","p4","p5")},
                family_calibration=digest((root/"calibration31.json").read_bytes()),
                field_study=STUDY,primary=SAMPLE,secondary=SECONDARY)


def confirm_code(root):
    check(SEAL.read_bytes().strip()==packed(prepare(root)), "study rules or registry changed")


def corpus(root):
    base = root/"transfer"
    pop = identities(root)
    failures = set()
    for file in (base/"failures").glob("*.json"):
        f = json.loads(file.read_bytes())
        check(f["status"]=="failed" and f["id"]==file.stem, "failed capture identity")
        failures.add(f["id"])
    keys = set(pop)-failures
    check(keys|failures==set(pop), "extra circuit")
    check(set(f.stem for f in (base/"pools").glob("*.zip")) == keys, "incomplete pool")
    check({f.name for f in data_root(base).glob("*.gz")} == {k+".jsonl.gz" for k in keys},
          "original readings missing")
    check({f.stem for f in feature_store(base).glob("*.gz")} == keys, "missing additions")
    return dict(n=len(keys),failed=sorted(failures),
                audit=_sha((base/"failures").glob("*.json")),
                pools=_sha((base/"pools").glob("*.zip")),
                material=_sha(data_root(base).glob("*.gz")),
                previous_additions=_sha(feature_store(root).glob("*.gz")),
                extra=_sha(feature_store(base).glob("*.gz")))


def decisions(root):
    base = root/"transfer"
    previous,cfg = rules("r30"),rules(POLICY)
    for k,expected in inputs(base).items():
        if (base/"failures"/(k+".json")).exists():
            continue
        row = enhanced(base,k)
        t = select(row,cfg,previous)
        check(t["family"] is None or expected["family"] == t["family"], "circuit replacement")
        yield t


def select_pairs(base, records):
    options = []
    comparisons = {s:[] for s in STRATA}
    pairs = {}
    for t in records:
        if t["status"]!="comparison":
            continue
        k = t["id"]
        row = case(base,k)
        seen,alias = {},{}
        for i in t["eligible"]:
            item = row["candidates"][i]
            alias[i] = seen.setdefault(item["svg"], i)
        if len(seen) < 2:
            continue
        a,b = min(combinations(sorted(seen.values()),2),
                  key=lambda p:key((k,*p),"field-r31/choose-pair"))
        options.append((k,a,b))
        for other in ("current","r30","r21"):
            a,b = sorted(alias[t["selected"][s]] for s in (other,"r31"))
            if a!=b:
                comparisons["vs-"+other].append((k,a,b))
    check(len(options)>=SAMPLE,"not enough eligible pairs")
    comparisons["random"] = sorted(options,key=lambda x:key(x[0],"field-r31/family"))[:SAMPLE]
    comparisons["vs-r21"] = sorted(comparisons["vs-r21"],
                                    key=lambda x:key(x[0],"field-r31/prior"))[:SECONDARY]
    for group, tuples in comparisons.items():
        for k,a,b in tuples:
            pairs.setdefault((k,a,b),dict(id=k,a=a,b=b,groups=[]))["groups"].append(group)
    return list(pairs.values())


def generate(root, *, draw=False):
    confirm_code(root)
    base = root/"transfer"
    registry = corpus(root)
    records = list(decisions(root))
    pairs = select_pairs(base,records)
    cfg = dict(corpus=registry,cases=len(records),status=dict(Counter(x["status"] for x in records)),
               pairs=digest(packed(pairs)),n=len(pairs),
               coverage=dict(Counter(g for t in pairs for g in t["groups"])),
               calls=digest(packed(records)),
               forms={side:digest(packed(schedule(base,pairs,STUDY,side))) for side in "AB"})
    if draw:
        masked(base,pairs,STUDY,"AB")
    return cfg


def main():
    cli = ArgumentParser(description=__doc__)
    cli.add_argument("root",type=Path)
    cli.add_argument("action",choices=("lock","render","check"))
    args = cli.parse_args()
    root = args.root.resolve()
    if args.action=="lock":
        data = prepare(root)
        if not SEAL.exists():
            with SEAL.open("xb") as f:
                f.write(packed(data)+b"\n")
        confirm_code(root)
        print(data["config"]["id"])
    else:
        evidence = generate(root,draw=args.action=="render")
        file = HERE/"locks"/"field.json"
        if args.action=="render" and not file.exists():
            with file.open("xb") as f:
                f.write(packed(evidence)+b"\n")
        check(packed(evidence)==file.read_bytes().strip(),"different questions")
        print(evidence)


if __name__=="__main__":
    main()
