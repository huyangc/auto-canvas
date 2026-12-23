"""Inner loop: seal the incumbent before evaluating challengers, without regenerating the lot."""
from __future__ import annotations

import json
import math
from pathlib import Path
import re
from tempfile import TemporaryDirectory

from .aggregate import SCHEMA, row, summary
from .delivery import audit, check_run, complete, displayed, load_pool_image, read_zip
from .evidence import check, digest, packed
from .experiments import card, paired
from .material import lock
from .protocol import BASE
from .release import HERE, R31, champion, hashes, read
from .transfer import inputs

CONTRACT = "n2s-locked-round-1"


def case_id(k):
    check(isinstance(k,str) and re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,95}", k)
          and not k.endswith("."), "case ID must be a short portable file stem")
    return k


def version_tag(value):
    check(isinstance(value,str) and value == value.strip() and 0<len(value)<=120
          and value.isprintable(), "missing revision")
    return value


def sealed_payload(body):
    return {"sha256":digest(packed(body)), "payload":body}


def opening(pin):
    file = read(pin)
    check(set(file) == {"sha256","payload"} and digest(packed(file["payload"])) == file["sha256"],
          "round fingerprint mismatch")
    body = file["payload"]
    check(body["contract"] == CONTRACT and body["standard"] == champion()["id"],
          "incompatible round")
    check(body["cases"],"empty lot")
    return file["sha256"],body


def _at(where, val):
    if isinstance(val, list):
        return [str((where/path).resolve()) for path in val]
    return str((where/val).resolve())


def builtin(study, dataset, keys=None):
    a = dataset=="regression"
    check(a or dataset=="field", "unknown panel")
    base = study if a else study/"transfer"
    pop = lock(base) if a else inputs(base)
    if keys is not None:
        check(keys and set(keys) <= set(pop) and len({k.casefold() for k in keys})==len(keys),
              "invalid case selection")
    if a:
        pins = dict(row.split() for row in (HERE/"locks/r30.txt").read_text().splitlines()
                    if len(row.split())==2)
        hashes(study,{"decision-lock.json":pins["decision-lock.json"]})
        expected = read(study/"decision-lock.json")["alternatives"]
        failed = []
    else:
        frozen = read(HERE/"locks/field.json")["corpus"]
        expected,failed = frozen["pools"], frozen["failed"]
        check(digest(packed({p.name:digest(p.read_bytes())
                             for p in (base/"failures").glob("*.json")})) == frozen["audit"],
              "failed captures changed")
    material = {p.name:digest(p.read_bytes()) for p in (base/"pools").glob("*.zip")}
    check(digest(packed(material))==expected, "changed baseline")
    cases = {}
    for k in sorted(pop if keys is None else keys):
        t = pop[k]
        c = dict(id=k, pool=dataset, netlist=t["source"], n=t["devices"])
        if k in failed:
            c.update(failure=read(base/"failures"/(k+".json"))["reason"], controls=dict(
                source_cell=t["cell"],seed=t["seed"],iterations=t["iterations"],normal=120.,limit=720.))
        else:
            c.update(zip_hash=material[k+".zip"])
        cases[k] = c
    return BASE,cases


def external(path):
    data = read(path)
    check(set(data)=={"baseline","cases"} and isinstance(data["cases"],list),
          "expected baseline revision and a list of cases")
    cases = {}
    for item in data["cases"]:
        k = case_id(item["id"])
        check(k not in cases, "duplicate ID")
        source = _at(path.parent,item["source"])
        c = dict(id=k, source=source, netlist=digest(Path(source).read_bytes()))
        if "failure" in item:
            check("base" not in item and item["failure"], "failure must replace baseline")
            complete(item)
            c.update(failure=item["failure"],controls=item["controls"])
        else:
            c["base"] = _at(path.parent,item["base"])
        cases[k] = c
    check(cases and len({k.casefold() for k in cases})==len(cases), "empty or colliding ID")
    return version_tag(data["baseline"]),cases


def base_of(study, item):
    mode = item.get("pool")
    check(mode in ("field","regression"),"unknown dataset")
    return study/"transfer" if mode=="field" else study


def circuit(study, item):
    if "pool" in item:
        base = base_of(study,item)
        if "failure" in item:
            txt = inputs(base)[item["id"]]["text"].encode()
        else:
            txt = read_zip(base,item["id"],"incumbent")[0]
        return txt
    return Path(item["source"]).read_bytes()


def incumbent(study,item, *, scene=False):
    key = item["id"]
    if "pool" in item:
        base = base_of(study,item)
        check(digest((base/"pools"/(key+".zip")).read_bytes())==item["zip_hash"],
              "changed source archive")
        return load_pool_image(base,key,"incumbent",scene=scene)
    return audit(item["source"], item["base"], scene=scene)


def snapshot(artifact):
    complete(artifact.params)
    return dict(params=artifact.params, proof=artifact.proof, measures=digest(packed(artifact.observation)))


def freeze(study, *, cases=None, dataset=None, keys=None):
    check((cases is None) != (dataset is None), "choose one dataset")
    check(not keys or dataset, "--only requires a built-in dataset")
    base,pop = external(cases.resolve()) if cases else builtin(study,dataset,keys)
    for k,item in pop.items():
        if "failure" not in item:
            value = incumbent(study,item)
            check(value.proof["netlist"]==item["netlist"], "netlist mismatch: "+k)
            pop[k].update(n=value.observation["scope"]["devices"], bound=snapshot(value))
        else:
            check(digest(circuit(study,item))==item["netlist"],"failed baseline changed")
    return sealed_payload(dict(contract=CONTRACT, standard=R31, A=base, cases=pop,
                               dataset=dataset or "manual", subsample=bool(keys)))


def prepare_sources(study, pin, dest):
    """Optional small .cir files for a separate engine checkout. No historical answers exported."""
    fingerprint,body = opening(pin)
    check(not dest.exists(), "input target already exists")
    rows = []
    for k,item in body["cases"].items():
        check("pool" in item, "external inputs stay with their original includes")
        raw = circuit(study,item)
        check(digest(raw)==item["netlist"],"source changed")
        p = case_id(k)+".cir"
        cfg = item["controls"] if "failure" in item else item["bound"]["params"]["controls"]
        rows.append((p,raw,dict(id=k,file=p,**cfg)))
    receipt = dict(round=fingerprint, data=[row[2] for row in rows])
    dest.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=dest.parent) as tmp:
        local = Path(tmp)/"inputs"
        local.mkdir()
        for p,raw,_ in rows:
            (local/p).write_bytes(raw)
        (local/"settings.json").write_bytes(packed(receipt))
        local.rename(dest)
    return dict(count=len(rows), round=fingerprint)


def _proposal(spec, src, raw, *, scene):
    if src:
        return audit(src, spec, scene=scene)
    with TemporaryDirectory(prefix="judge-net-") as tmp:
        p = Path(tmp)/"input.cir"
        p.write_bytes(raw)
        return audit(p,spec,scene=scene)


def match(study, item, spec, *, scene=False):
    """Never label a failed confirmation a win. Keep every enrolled input."""
    k = case_id(item["id"])
    cfg = champion()
    info = dict(id=k, n=item.get("n"), A_delivered="failure" not in item, B_delivered=False)
    net = circuit(study,item)
    check(digest(net)==item["netlist"], "frozen source changed: "+k)
    a = None
    if info["A_delivered"]:
        a = incumbent(study,item,scene=scene)
        snap = snapshot(a)
        if scene:
            snap["measures"] = digest(packed({k:v for k,v in a.observation.items() if k!="page"}))
        check(snap == item["bound"], "incumbent proof or observation changed: "+k)
    try:
        b = _proposal(spec, item.get("source"), net, scene=scene)
        check(b.proof["netlist"]==item["netlist"], "candidate source mismatch")
        info.update(B_delivered=True)
    except Exception as e:
        msg = str(e)
        reason = ("missing" if isinstance(e,FileNotFoundError) else
                  "bus" if "bus fallback" in msg.lower() else "audit_error")
        return dict(**info, status="candidate_"+reason, issue=type(e).__name__+": "+msg[:240]),a,None
    try:
        complete(b.params)
        if not a:
            check(item["controls"] == b.params["controls"], "unmatched budget")
            return dict(**info, status="recovered", proof=b.proof, original=item["failure"]),None,b
        check_run(a,b,experiment=True)
        q1,q2 = [card(v.observation,cfg) for v in (a,b)]
        d = paired(q1,q2,cfg)
        r = row(k,q1,q2,d,*([v.proof[key] for v in (a,b)] for key in ("metrics","svg")),
                [v.params["stage"] for v in (a,b)])
        r["proof"] = [v.proof["placement"] for v in (a,b)]
        r["timing"] = [v.params["generation_seconds"] for v in (a,b)]
        if not r["same"] and displayed(a.image) == displayed(b.image):
            check(d["decision"] not in ("A","B"), "same appearance produced a preference")
            r.update(same=True, metadata_only=True)
        r.update(A_delivered=True, B_delivered=True)
        return r,a,b
    except Exception as exc:
        return dict(**info, status="incomparable",issue=type(exc).__name__+": "+str(exc)[:240]),a,b


def assess(study, pin, folder, version):
    fingerprint, body = opening(pin)
    check(version_tag(version)!=body["A"], "use a distinct solver revision")
    check(folder.is_dir(),"need new output folder with one subdirectory per case")
    folded = {k.casefold() for k in body["cases"]}
    rows = []
    for k,item in body["cases"].items():
        check(item["id"]==k, "input replacement")
        row,_,_ = match(study,item,folder/case_id(k))
        rows.append(row)
    digest_comparison = digest(packed(rows))
    stats = summary(rows)
    issues = [t["id"] for t in rows if t["A_delivered"] and not t["B_delivered"]]
    ignored = sorted(p.name for p in folder.iterdir() if p.is_dir() and p.name.casefold() not in folded)
    times = [t["timing"] for t in rows if "timing" in t and all(
             type(v) in (int,float) and math.isfinite(v) and v>=0 for v in t["timing"])]
    durations = dict(n=len(times), reported_seconds=[math.fsum(col) for col in zip(*times)],
                     timing_claim=False)
    return dict(schema=SCHEMA,mode="algorithm",pin=fingerprint,observed=digest_comparison,
                standard=body["standard"],A=body["A"],B=version,new_failures=issues,
                ignored=ignored,results=stats,cases=rows,timing=durations,release=False)
