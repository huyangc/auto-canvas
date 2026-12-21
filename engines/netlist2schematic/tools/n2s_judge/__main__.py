"""Audited, offline R3.1 journal for the two evaluation loops."""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import sys

from . import aggregate, bias, delivery, fresh, replay, rounds
from .evidence import check, digest, packed
from .release import activate, challenger, checkup, read, runtime, save


def commands():
    cli = argparse.ArgumentParser(
        description="R3.1 evaluation only. Never edits a solver, drawing, rating or existing report.")
    cli.add_argument("--study", type=Path, default=os.getenv("JUDGE_DIR"),
                     help="external study folder with runtime and sealed evidence")
    main = cli.add_subparsers(dest="action",required=True)
    def cmd(name, help):
        p = main.add_parser(name,help=help)
        p.add_argument("--out",type=Path,help="write all fields to a NEW JSON file, default stdout")
        return p
    cmd("doctor","verify evaluation code, topology and GT references")
    cmd("verify","verify the sealed study, aggregates and example on this machine")
    p = cmd("bias","check directional imbalance and abstentions on the registered panels")
    p.add_argument("--proposal",default="r32",help="also audit a judge-loop candidate")
    cmd("pack","copy the small authenticated runtime from the reference research folders")
    for cmp in (False,True):
        p = cmd("compare","compare two actual formal drawings") if cmp else cmd(
            "score","audit and score a delivered formal drawing")
        p.add_argument("source",type=Path,help="original source netlist")
        p.add_argument("artifacts",nargs="+",help="flow folders OR placement, SVG and formal JSON per side")
        p.add_argument("--detail",action="store_true",help="add local causes, pins, nets and geometry")
        if cmp:
            p.add_argument("--strict", action="store_true",help="also require equal experimental controls")
    p = cmd("pool","check a captured shortlist, propose using sketches, then verify both real finishes")
    p.add_argument("id",help="e.g. X008")
    p = cmd("history","replay generator comparisons without re-running any solver")
    p.add_argument("lot",choices=("historic","crossover"))
    p.add_argument("--summary",action="store_true")
    p = cmd("judge-loop","compare rules on the SAME pinned preference panels")
    p.add_argument("proposal",help="r30, r32 or a JSON file tagged with a new version")
    p.add_argument("--detail",action="store_true", help="include all changed judgement records")
    p = cmd("freeze","audit and pin a baseline for a new generator iteration")
    select = p.add_mutually_exclusive_group(required=True)
    select.add_argument("--cases",type=Path,help="explicit registry of incumbent inputs")
    select.add_argument("--lot",choices=("regression","field"))
    p.add_argument("--only",nargs="+",help="registered IDs for a small, explicitly marked pilot")
    p = cmd("inputs","write only .cir inputs and settings for a separate solver checkout")
    p.add_argument("pin",type=Path)
    p.add_argument("directory",type=Path)
    p = cmd("algorithm-loop","audit and compare one folder of new outputs to the pinned baseline")
    p.add_argument("pin",type=Path)
    p.add_argument("outputs",type=Path)
    p.add_argument("--revision",required=True,help="new solver commit or experiment name")
    p = cmd("blind","bind predictions and prepare two counterbalanced offline review forms")
    p.add_argument("pin",type=Path)
    p.add_argument("outputs",type=Path)
    p.add_argument("experiment",type=Path,help="algorithm-loop JSON")
    p.add_argument("dest",type=Path)
    p.add_argument("--proposal",default="r32",help="challenger version to seal before seeing opinions")
    p.add_argument("--sample",type=int,default=100)
    p = cmd("sheet","read up to three masked questions as pixels only (needs Node and Playwright)")
    p.add_argument("form",type=Path)
    p.add_argument("--start",type=int,default=1,help="one-based question number")
    p.add_argument("--rows",type=int,default=3)
    p.add_argument("--png",type=Path,help="new preview; otherwise base64 to stdout")
    p = cmd("resolve","decode independently supplied votes for the registered predictions")
    p.add_argument("deck",type=Path)
    p.add_argument("answers",nargs="+",type=Path)
    p.add_argument("--seal",required=True,help="digest published before reviewing")
    p.add_argument("--kind",required=True,choices=("human","AI","fixture"))
    p = cmd("revisit","try a future rule against an already resolved panel, never as unseen data")
    p.add_argument("deck",type=Path)
    p.add_argument("record",type=Path,help="frozen output of resolve")
    p.add_argument("--fingerprint",required=True,help="SHA-256 saved when resolving the answers")
    p.add_argument("--proposal",required=True,help="r30, r32 or a versioned rule JSON")
    return cli


def run(args):
    check(args.study is not None, "use --study before the command, or set JUDGE_DIR")
    study = args.study.resolve(strict=True)
    if args.out:
        check(not args.out.exists(), "choose a NEW output file")
    task = args.action
    if task=="sheet":
        from .sheet import sheet
        check(not args.out, "pipe pixels directly or use --png")
        return sheet(args.form,args.start,args.rows,args.png)
    if task=="pack":
        return runtime(study/"runtime",study)
    activate(study)
    if task=="doctor":
        return checkup(study)
    if task=="verify":
        from .verify import verify
        return verify(study)
    if task in ("score","compare"):
        n = 1 if task=="score" else 2
        items = args.artifacts
        check(len(items) in (n,n*3), "supply one folder or three files for each drawing")
        specs = items if len(items)==n else [items[j:j+3] for j in range(0,len(items),3)]
        audited = [delivery.audit(args.source,q,detail=args.detail) for q in specs]
        if task=="score":
            return audited[0].inspect(study=study, detail=args.detail)
        return delivery.duel(*audited, study=study, detail=args.detail, experiment=args.strict)
    if task=="pool":
        return delivery.inspect_pool(study,args.id)
    if task=="history":
        data = aggregate.replay(study,args.lot)
        if args.summary:
            del data["cases"]
        return data
    if task=="judge-loop":
        return replay.test(study,challenger(args.proposal),detail=args.detail)
    if task=="bias":
        return bias.evidence(study,challenger(args.proposal))
    if task=="freeze":
        return rounds.freeze(study,cases=args.cases,dataset=args.lot,keys=args.only)
    if task=="inputs":
        return rounds.prepare_sources(study,args.pin,args.directory)
    if task=="algorithm-loop":
        return rounds.assess(study,args.pin,args.outputs,args.revision)
    if task=="blind":
        return fresh.collect(study,args.pin,args.outputs,read(args.experiment),
                             args.dest,challenger(args.proposal),sample=args.sample)
    if task=="resolve":
        return fresh.resolve(args.deck,args.seal,args.answers,args.kind)
    if task=="revisit":
        return fresh.revisit(args.deck,args.record,args.fingerprint,challenger(args.proposal))
    raise ValueError("unrecognized experiment")


def main():
    args = commands().parse_args()
    try:
        result = run(args)
        save(args.out,result)
        if args.out:
            message = {"saved":str(args.out)}
            if args.action == "algorithm-loop":
                message.update(new_failures=result["new_failures"], outcomes=result["results"]["results"])
            if args.action in ("freeze","blind"):
                message.update(fingerprint=result.get("sha256") or result["seal"])
            if args.action=="resolve":
                message.update(fingerprint=digest(args.out.read_bytes()),kind=result["kind"],
                               sample=result["sample"],notes=result["notes"])
            sys.stdout.buffer.write(packed(message)+b"\n")
        if args.action == "algorithm-loop" and set(result["results"]["results"])-{"paired","recovered"}:
            return 3
        return 0
    except Exception as e:
        error = dict(status="invalid", step=args.action, error=type(e).__name__, message=str(e)[:500])
        sys.stderr.buffer.write(packed(error)+b"\n")
        return 2


if __name__ == "__main__":
    sys.exit(main())
