"""End-to-end acceptance of the local instrument, without running any algorithm search."""
from __future__ import annotations

from collections import Counter
import json
from zipfile import ZipFile

from . import aggregate, bias, delivery, lab_book, reference, replay, rounds
from .evidence import check, digest, packed
from .material import compressed
from .protocol import BASE
from .release import HERE, checkup, champion, challenger, hashes, read

PACKAGE = HERE/"locks/distribution.json"


def collection(study, marker, tag):
    pin = study/"lab"/(marker+".json")
    _,body = rounds.opening(pin)
    revision, pop = rounds.builtin(study,tag)
    check(body["A"]==revision==BASE and pop.keys()==body["cases"].keys(), "missing registrations")
    root = study if tag=="regression" else study/"transfer"
    counts, timing, previous = Counter(),0.,Counter()
    for k,item in pop.items():
        record = body["cases"][k]
        check(all(record[x]==v for x,v in item.items()), "unbound source "+k)
        counts["registered"]+=1
        if "failure" in item:
            check(digest(rounds.circuit(study,item))==item["netlist"],"stale failed input")
            counts["failed"]+=1
            continue
        with ZipFile(root/"pools"/(k+".zip")) as z:
            tree=json.loads(z.read("pool.json"))
            proof=record["bound"]["proof"]
            check(tree["id"]==k and tree["generator"]==BASE and
                  digest(z.read("input.cir"))==proof["netlist"]==item["netlist"],"registration mismatch")
            check(tree["incumbent"]["svg"]==proof["svg"],"wrong finish bound")
        counts.update(delivered=1,alternatives=len(tree["candidates"]),
                      verified_drafts=sum("drawing" in x for x in tree["candidates"]),
                      bound_finishes=sum(bool(x.get("final")) for x in tree["candidates"]),
                      outside_shortlist=int(tree["winner"] is None))
        previous.update(tree["replay"])
        timing+=tree["elapsed"]
    return dict(archive=tag,counts=dict(counts),previous_agreement=dict(previous),
                offline_collection_sum_seconds=round(timing,2))


def countercheck(study):
    total,groups = {},[]
    for group in ("pin299","pin250","reserve49"):
        _, records = rounds.opening(study/"lab"/(group+".json"))
        total[group]=records["cases"]
    seen={q["id"] for m,q,_ in lab_book.samples(study) if m=="field/finished"}
    old={row["id"] for row in compressed(study/"crossover/pairs.gz")}
    check(not seen & old and seen | old == total["pin250"].keys(),"invalid transfer split")
    check(not set(total["pin250"]).intersection(total["reserve49"]) and
          {**total["pin250"],**total["reserve49"]}==total["pin299"],"incomplete transfer split")
    for k in ("pin250","reserve49"):
        batch=total[k]
        groups.append(dict(id=k,registered=len(batch),baseline_failures=sum(
            "failure" in x for x in batch.values())))
    return groups


def verify(study):
    info = checkup(study)
    lock = read(PACKAGE)
    hashes(study,lock["files"])
    registry = lab_book.verify(study)
    check(packed(reference.summarize(study,champion()))==packed(read(study/"reference-r31.json")),
          "GT family scale drift")
    pop = [collection(study,*args) for args in (("pin352","regression"),("pin299","field"))]
    reserve=countercheck(study)
    actual=aggregate.replay(study,"historic")
    frozen=aggregate.replay(study,"crossover")
    reference_counts=actual["results"]["decision"]["counts"]
    check({k:v for k,v in frozen.items() if k!="cases"}==read(study/"lab/cross.json"),
          "cross-version result changed")
    draft=delivery.inspect_pool(study,"X008")
    check(packed(draft)==packed(read(study/"lab/X008.json")), "sketch order or verdict changed")
    sample=study/"demo"
    public = rounds.assess(study,sample/"pin.json",sample/"new","captured-alternatives")
    check(packed(public)==packed(read(sample/"round.json")), "candidate demo changed")
    key=read(sample/"deck/seal.json")
    hashes(sample/"deck",key["payload"]["files"])
    check(key==rounds.sealed_payload(key["payload"]) and key["sha256"]==read(sample/"key.json")["seal"]
          and key["payload"]["observations"]==public["observed"],"unrelated survey")
    result=replay.test(study,challenger("r32"))
    check(packed(result)==packed(read(study/"lab/r32.json")), "fixed pairs changed")
    evaluation=bias.evidence(study,challenger("r32"))
    check(packed(evaluation)==packed(read(study/"lab/bias-v2.json")), "coverage analysis changed")
    visual=evaluation["panels"]
    return dict(verified=True, algorithm=BASE, evaluator=info["id"], version=info["version"],
                evidence=registry["files"]["lab/matched.jsonl.gz"], gt=info["reference_n"], cohorts=pop,
                subsequent=reserve, history=reference_counts,
                actual_example=dict(id=draft["id"],original=draft["incumbent"],
                                    recommended=draft["shadow_result"],
                                    delta=draft["comparison"]["judge"]["delta"]),
                primary=visual["field/finished/random"]["current"]["performance"],
                cross_version=visual["C"]["current"]["flags"],
                selector=result["switches"]["current"],
                launch_permission=False, changes_generator=False)
