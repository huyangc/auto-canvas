"""Build a portable audit gallery from original files. No generator search, no network.

The CLI and grading loops do not depend on this builder. Missing/modified source
materials are fatal here; no screenshot substitution and no sampling from the winners.
"""
from __future__ import annotations

import argparse
from collections import Counter
import csv
import json
from pathlib import Path
from tempfile import TemporaryDirectory

from . import aggregate, bias, replay, revision
from .delivery import displayed
from .evidence import check, digest, packed
from .exchange_trial import images
from .fresh import encode_svg
from .lab_book import samples, verify
from .material import compressed
from .observed import enhanced
from .paired_example import view
from .plates import image, viewport
from .release import HERE, champion, challenger, read
from .replay import coded

PANELS = {"field/finished":"field", "test/finished":"first", "human/whole":"human"}


def point(q):
    return dict(index=q["index"], axes=q["axes"], scope=q["scope"]["devices"],
                risks=q["risks"], coverage=q["coverage"], trace=q["task_load"],
                raw=q["raw"], tails=q.get("composition",{}).get("tails",[]))


class Archive:
    def __init__(self):
        self.pages = {}
        self.rows = []
        self.cfg = champion()
        self.rules = dict(j=self.cfg, trial=challenger("r32"), prior=challenger("r30"))

    def add(self, section, v, measures, drawings, *, sketch=None, stages=None):
        k = v["id"]
        stamps = [digest(data) for data in drawings]
        readers = v.get("readers",{})
        for rd in readers.values():
            check(stamps == rd["images"], "unbound opinion")
        for stamp,data in zip(stamps,drawings,strict=True):
            if stamp not in self.pages:
                self.pages[stamp] = [*viewport(data)[2:], encode_svg(data)]
        policy = {name:cfg for name,cfg in self.rules.items() if
                  name!="trial" or all("page" in t for t in measures)}
        row = coded(section,v,measures,policy)
        if sketch:
            prev = coded(section,v,sketch,dict(j=self.cfg))
            row.update(draft=prev["j_decision"],draft_delta=prev["j_delta"])
        cards = [revision.evaluate(t,self.cfg) for t in measures]
        call = revision.compare(*cards,self.cfg,equivalent=v.get("mode") in ("isomorphic","terminals"))
        check(row["j_decision"] == call["decision"],"different call")
        same = displayed(drawings[0]) == displayed(drawings[1])
        check(not same or call["decision"] not in ("A","B"), "equal image got vote")
        row.update(images=stamps, same=same, points=list(map(point,cards)), call=call, stages=stages,
                   slots=[v.get("a"),v.get("b")], opinions=[
                       {n:r[n] for n in ("number","vote","reason","appearance")} for r in readers.values()])
        self.rows.append(row)


def original_pairs(root,library,earlier,bindings):
    gallery = Archive()
    sketches = {}
    votes = {}
    registry = {r["id"]:r for r in csv.DictReader(bindings.read_text(encoding="utf-8-sig").splitlines())}
    for group,v,obs in samples(root):
        k = v["id"]
        if group in ("T","C"):
            votes[group,k] = v,obs
        if group.endswith("/sketch"):
            sketches[group.split("/")[0],v["ordinal"]] = obs
        if group not in PANELS:
            continue
        section = PANELS[group]
        if section=="human":
            gt, = (library/"frozen"/"inputs").glob(k+"-*.svg")
            alg, = (library/"results"/"runs"/("c"+k[1:])/"720").glob("*-formal.svg")
            pair = [gt.read_bytes(),alg.read_bytes()]
            check([digest(b) for b in pair]==[registry[k][n] for n in ("gt","algorithm")],
                  "human images not matched")
            gallery.add(section,v,obs,pair)
        else:
            site = root/"transfer" if section=="field" else root
            entry = enhanced(site,k)["candidates"]
            pair = [image(site,k,entry[v[x]]["final"],entry[v[x]]["svg"]) for x in ("a","b")]
            gallery.add(section,v,obs,pair,sketch=sketches[group.split("/")[0],v["ordinal"]])
    print("verified original evaluations",len(gallery.rows),flush=True)
    archives = read(root/"historic/input.json")["rows"]
    for group,loc in (("C","crossover/pairs.gz"),("T","historic/matched.gz")):
        for i,t in enumerate(compressed(root/loc),1):
            k = t["id"]
            if group=="T" and i%50==0:
                print("rechecked historical render",i,flush=True)
            if t["status"]!="paired":
                gallery.rows.append(dict(id=k, section=group, error=t["error"]))
                continue
            if group=="T":
                svg = view(root,earlier,archives[k],k)[1]
                check(digest(svg)==t["left"],"changed re-render")
                pair = [svg,image(root,k,"incumbent",t["right"])]
            else:
                pair = images(root,k,t["images"])
            v,records = votes.pop((group,k),(dict(id=k,target="unread"),[t["a"],t["b"]]))
            gallery.add(group,v,records,pair,stages=t["stages"])
            if group=="T":
                check(gallery.rows[-1]["call"]==t["compare"],"altered decision")
    check(not votes,"missing opinions")
    return gallery


def reduced(x):
    if isinstance(x, dict):
        return {k:reduced(t) for k,t in x.items()}
    if isinstance(x, (list,tuple)):
        return [reduced(t) for t in x]
    return round(x,6) if isinstance(x,float) else x


def build(root, folder, args):
    token = verify(root)
    ark = original_pairs(root,args.library,args.earlier,args.bindings)
    rows = ark.rows
    check(Counter(t["section"] for t in rows) == dict(field=159,first=152,human=23,T=352,C=120),
          "unexpected missing or duplicate comparisons")
    for k in ("r30","r32"):
        trial = replay.test(root,challenger(k))
        if k=="r32":
            check(packed(trial)==packed(read(root/"lab/r32.json")), "new results differ from release")
    historic = {x:aggregate.replay(root,x)["results"] for x in ("historic","crossover")}
    report = dict(ledger=token, history=historic, experiment=trial, pairs=rows,
                  registry=read(root/"lab/check.json")["groups"],
                  controls=read(root/"interventions.json")["counts"])
    folder.mkdir(exist_ok=True,parents=True)
    payload = dict(stats=encode_svg(packed(reduced(report))), pages=ark.pages)
    (folder/"payload.json").write_bytes(packed(payload))
    print("all rows",len(rows),"unique images",len(ark.pages),flush=True)


def publish(root,folder):
    payload = read(folder/"payload.json")
    check(set(payload)=={"stats","pages"},"unexpected asset")
    # Recalculate the equal-cost diagnostic. It only changes the report;
    # no retrospective confidence rule is a selectable policy.
    audit = bias.evidence(root,challenger("r32"))
    payload["budgets"] = {k:v["same_budget"] for k,v in audit["panels"].items()}
    raw = packed(payload)
    check(b"<" not in raw, "HTML in encoded appendix")
    html = (HERE/"atlas.html").read_bytes()
    marker = b"@@EMBEDDED@@"
    check(html.count(marker)==1, "bad template")
    final = html.replace(marker,raw)
    temp = folder/"atlas.pending"
    temp.write_bytes(final)
    temp.replace(root/"index.html")
    print("index.html",len(final),digest(final))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root",type=Path)
    parser.add_argument("--library",type=Path,required=True)
    parser.add_argument("--earlier",type=Path,required=True)
    parser.add_argument("--bindings",type=Path,required=True)
    opt = parser.parse_args()
    with TemporaryDirectory(dir=opt.root) as temp:
        build(opt.root,Path(temp),opt)
        publish(opt.root,Path(temp))


if __name__ == "__main__":
    main()
