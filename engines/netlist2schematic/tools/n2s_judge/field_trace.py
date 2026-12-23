"""Repeat the registered two-form path probe on all new evaluation switches."""
from __future__ import annotations

import json
from zipfile import ZipFile

from . import field, trace
from .ballot import typed_answers
from .evidence import check, digest, packed
from .material import case, read_final


def design(root):
    field.confirm_code(root)
    base = root / "transfer"
    pairs = field.select_pairs(base, list(field.decisions(root)))
    lock = json.loads((field.HERE/"locks"/"field.json").read_bytes())
    check(digest(packed(pairs)) == lock["pairs"], "changed set of trials")
    changed, omitted = [], []
    for t in pairs:
        if "vs-current" not in t["groups"]:
            continue
        k = t["id"]
        row = case(base,k)
        slots = [t["a"], t["b"]]
        shots = [row["candidates"][s] for s in slots]
        with ZipFile(base/"pools"/(k+".zip")) as z:
            item = trace.question([read_final(z,s,base) for s in shots], k)
        if item is None:
            omitted.append(k)
            continue
        changed.append(dict(id=k,rank=slots,svg=[s["svg"] for s in shots],
                            group="changed",**item))
    return {"changed":changed}, omitted


def prepare(root):
    base = root / "transfer"
    folder = base / "reading" / "trace"
    folder.mkdir(exist_ok=True, parents=True)
    groups, omitted = design(root)
    trace.write_once(folder / "omitted.json", omitted)
    print("Traceable",len(groups["changed"]), "omitted", len(omitted),flush=True)
    for letter in "AB":
        mask = trace.forms(groups,letter)
        trace.write_once(folder/(letter+"-key.json"), mask)
        trace.render(trace.present(base,letter,mask))


def analyze(root):
    base = root / "transfer"
    folder = base / "reading" / "trace"
    pairs = {}
    trials = {t["id"]:t for t in field.decisions(root)}
    for reader in "AB":
        mask = json.loads((folder/(reader+"-key.json")).read_bytes())
        answers = typed_answers(folder/(reader+".txt"),tuple(trace.LETTERS+"U"))
        check(set(mask)==set(answers),"missing probe")
        for num,t in mask.items():
            k, side = t["id"], t["side"]
            right = trace.answer(base,t)
            candidate = case(base,k)["candidates"]
            sha = t["svg"][side]
            modes = [n for n,i in trials[k]["selected"].items()
                     if i is not None and candidate[i]["svg"]==sha]
            who, = set(modes) & {"current","r31"}
            by = pairs.setdefault(k,{})
            check(who not in by,"unbalanced probe")
            marked = answers[num][0]
            by[who] = dict(reader=reader,num=num,choice=marked,right=right,ok=marked==right,
                           path_cost=t["path_cost"][side],svg=sha)
    for a in pairs.values():
        check(set(a)=={"current","r31"} and {v["reader"] for v in a.values()}==set("AB"),
              "imbalanced readers")
    return dict(pairs=pairs,omitted=json.loads((folder/"omitted.json").read_bytes()))
