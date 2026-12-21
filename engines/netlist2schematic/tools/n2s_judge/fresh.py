"""Collect independent visual evidence. Score before revealing any ballot.

Only material already delivered through the audit can be used; a reviewer sees
no generator, rank, summary, score or feedback on individual answers. Nothing
here calls a remote endpoint or treats generated numbers as visual opinions.
"""
from __future__ import annotations

import base64
from collections import Counter
import gzip
from pathlib import Path
from tempfile import TemporaryDirectory

from .ballot import panel
from .bias import budget, paired_audits
from .delivery import DIRECT, displayed
from .evidence import check, digest, packed
from .material import dump_zipped, compressed
from .plates import viewport
from .release import HERE, champion, parse, read, save, hashes
from .replay import coded, summarize
from .rounds import match, opening, sealed_payload, case_id


def sortkey(topic, item):
    return digest(packed([topic,item]))


def separate_controls(primary, extra, seed):
    """A reverse control must not be next to the item it is checking.

    Pick gaps in a fixed shuffled order of ordinary questions. Inserting more
    controls into these gaps can only increase the final separation.
    """
    count = len(primary)
    limit = min((count+2)//2, max(3,count//4))
    order = sorted(primary,key=lambda v:sortkey(seed,v["id"]))
    positions = {v["id"]:i for i,v in enumerate(order)}
    check(len(positions)==count,"duplicate visual question")
    gaps = [[] for _ in range(count+1)]
    for v in extra:
        pos = positions[v["id"]]
        possible = [g for g in range(count+1) if max(pos+1-g,g-pos)>=limit]
        put = min(possible,key=lambda g:(len(gaps[g]),sortkey(seed,[v["id"],g])))
        gaps[put].append(v)
    result = []
    for i,v in enumerate(order):
        result.extend(gaps[i])
        result.append(v)
    return result+gaps[-1]


def balanced(entries, who, seed):
    """One primary question per family plus counters and shams; no score-dependent sampling."""
    check(entries and len(entries)<=5000,"requires 1 to 5000 comparisons per deck")
    first = sorted(entries, key=lambda v:sortkey(seed,v["id"]))
    raw = [dict(id=v["id"],images=v["images"],a=0,b=1,ordinal=n,groups=["new"],
                swap=bool(n%2) != (who=="B")) for n,v in enumerate(first)]
    controls = sorted(raw,key=lambda v:sortkey("check-"+seed,v["id"]))
    m = min(10,max(1,len(raw)//10))
    samples = raw + [{**x,"repeat":True,"swap":not x["swap"]} for x in controls[:m]]
    for v in controls[-min(len(raw),max(1,min(4,m))):]:
        i = int(v["swap"])
        samples.append({**v, "identical":True, "images":[v["images"][i]]*2, "a":i,"b":i})
    samples = separate_controls(raw,samples[len(raw):],"form-"+who+seed)
    display = {}
    for n,v in enumerate(samples,1):
        ids = [v["a"],v["b"]]
        if v["swap"]:
            ids.reverse()
        display[who+str(n).zfill(3)] = dict(v, left=ids[0],right=ids[1],
                                           images=v["images"][::-1] if v["swap"] else v["images"])
    return display


def encode_svg(blob):
    return base64.b64encode(gzip.compress(blob,compresslevel=4,mtime=0)).decode("ascii")


def masked_html(path, index, pictures, who):
    """Opaque random-looking image references within a form. Use only as img, never inline markup."""
    assets = {}
    form = []
    for number, item in index.items():
        pair = []
        for fingerprint in item["images"]:
            uuid = sortkey(who, fingerprint)[:20]
            if uuid not in assets:
                s = pictures[fingerprint]
                check(digest(s)==fingerprint, "unexpected appearance")
                assets[uuid] = [*viewport(s)[2:],encode_svg(displayed(s))]
            pair.append(uuid)
        form.append([number,*pair])
    data = dict(assets=assets,form=form,reader=who,formHash=digest(packed(index)))
    page = (HERE/"form.html").read_bytes()
    check(page.count(b"__BLOB__")==1,"form template")
    with path.open("xb") as f:
        f.write(page.replace(b"__BLOB__",packed(data)))


def collect(study,pin,folder,observed,dest,opponent,*,sample=100):
    check(not dest.exists(),"use an unused deck name")
    token,body = opening(pin)
    check(observed["pin"]==token and observed["mode"]=="algorithm" and
          observed["standard"]==champion()["id"], "changed experiment")
    data = observed["cases"]
    check(set(t["id"] for t in data)==set(body["cases"]) and len(data)==len(body["cases"])
          and digest(packed(data))==observed["observed"],"different case registry")
    check(1<=sample<=5000, "invalid sample")
    # Reconstruct every result, including all recorded failures. A missing or
    # replaced diagram cannot quietly change which families enter the queue.
    tags = {}
    salt = "future/"+token
    for r in sorted(data,key=lambda x:sortkey(salt,x["id"])):
        if r.get("status")=="paired" and not r["same"]:
            tags.setdefault(r["family"],r["id"])
    selected = sorted(tags.values(),key=lambda k:sortkey("pick/"+salt,k))[:sample]
    if not selected:
        raise ValueError("no distinct, jointly audited images")
    features,images,raw = [],{},[]
    for row in data:
        k = case_id(row["id"])
        y,a,b = match(study,body["cases"][k],folder/k,scene=(k in selected))
        check(packed(y)==packed(row),"observation changed when binding forms: "+k)
        if k not in selected:
            continue
        names = []
        for v in (a,b):
            names.append(v.proof["svg"])
            images[names[-1]] = v.image
        raw.append(dict(id=k,images=names))
        f = [v.observation for v in (a,b)]
        rec = coded("new",dict(id=k, target=""), f,dict(current_judge=champion(), proposed=opponent))
        features.append(dict(inputs=f,id=k,images=names,prediction=rec))
    check(len(features)==len(selected),"missing answers")
    dest.parent.mkdir(exist_ok=True, parents=True)
    with TemporaryDirectory(dir=dest.parent) as temp:
        root = Path(temp)/"new"
        root.mkdir()
        packets = root/"reading"/"comparison"
        packets.mkdir(parents=True)
        dump_zipped(root/"features.gz",features)
        files = ["features.gz"]
        for reader in "AB":
            idx = balanced(raw,reader,salt)
            f = packets/(reader+"-key.json")
            save(f,idx)
            page = root/(reader+".html")
            masked_html(page,idx,images,reader)
            files.extend([page.name,f.relative_to(root).as_posix()])
        meta = dict(selection=selected,registered=len(data),eligible=len(tags),parent=token,
                    observations=observed["observed"],challenger=opponent,
                    judge=champion()["id"],files={k:digest((root/k).read_bytes()) for k in files})
        seal = sealed_payload(meta)
        save(root/"seal.json",seal)
        root.rename(dest)
    return dict(seal=seal["sha256"],sample=len(selected), eligible=len(tags),population=len(data),
                note="Keep seal before viewing. Give each reader only their own standalone HTML.")


def _bound(deck,fingerprint):
    f = read(deck/"seal.json")
    check(f["sha256"]==fingerprint==digest(packed(f["payload"])), "deck seal mismatch")
    meta = f["payload"]
    check(meta["judge"]==champion()["id"],"prior standard missing")
    hashes(deck,meta["files"])
    rows = {r["id"]:r for r in compressed(deck/"features.gz")}
    check(len(rows)==len(meta["selection"]) and set(rows)==set(meta["selection"]), "missing features")
    return meta, rows


def resolve(deck,fingerprint,answers,kind):
    """Conditions for an additional independent test come from the research design."""
    check(kind in ("AI","human","fixture"), "missing reader provenance")
    meta,rows = _bound(deck,fingerprint)
    labels = []
    check(len(answers) in (1,2),"requires one or two form responses")
    with TemporaryDirectory(prefix="judge-ballot-") as name:
        base = Path(name)/"reading"/"comparison"
        base.mkdir(parents=True)
        for p in answers:
            a = read(p)
            who = a["reader"]
            check(who in ("A","B") and who not in labels, "duplicated form")
            labels.append(who)
            key = read(deck/"reading"/"comparison"/(who+"-key.json"))
            check(a["formHash"] == digest(packed(key)) and set(a["answers"]) == set(key),
                  "incomplete or unrelated ballot")
            save(base/(who+"-key.json"),key)
            lines = []
            for n,r in a["answers"].items():
                check(r["vote"] in ("L","R","T","U"),"invalid preference")
                reason = " ".join(str(r.get("reason","")).split())[:600]
                lines.append(n+" "+r["vote"]+" "+reason)
            (base/(who+".txt")).write_text("\n".join(lines),encoding="utf8")
        result,receipt = panel(Path(name),"comparison","".join(sorted(labels)))
    q = []
    for v in result:
        pair = rows[v["id"]]
        check(pair["images"]==next(iter(v["readers"].values()))["images"],"answer drift")
        item = coded("new",dict(id=pair["id"],target=""),pair["inputs"],
                     dict(current_judge=champion(),proposed=meta["challenger"]))
        check(packed(pair["prediction"])==packed(item), "predictions changed after exposure")
        q.append({**item,**v,"human":kind=="human",
                  **{"reader_"+k:t["vote"] for k,t in v["readers"].items()}})
    score = summarize("new",q,detail=True)
    notes = []
    if len(labels)<2:
        notes.append("single_form")
    for who in labels:
        stats = receipt[who]
        if stats["identical_tie"]<stats["identical"] or stats["stable"]<.80*stats["repeats"]:
            notes.append("inconsistent_controls."+who)
    if kind=="fixture":
        notes.append("engineering_test_only")
    decided = [t for t in q if t["target"] in DIRECT]
    signed = lambda t: 1 if t=="B" else -1 if t=="A" else 0
    evidence = sum(signed(t["target"]) for t in decided)
    on_all = sum(signed(t["current_judge_decision"]) for t in q)
    if on_all*evidence < 0:
        notes.append("aggregate_direction_disagrees")
    checks = paired_audits(q)
    if kind != "fixture":
        notes.extend(checks["current"]["flags"])
    return dict(deck=fingerprint,kind=kind,forms=receipt,sample=len(q),summary=score,notes=notes,
                version=meta["challenger"]["version"],aggregate_votes=evidence,judge_net=on_all,
                by_direction=checks,
                same_budget=budget(q,{k:v["inputs"] for k,v in rows.items()}),
                release=False,source=meta["parent"],observations=meta["observations"],
                opinions=dict(Counter(t["target"] for t in q)), pairs=q)


def revisit(deck, record, fingerprint, candidate):
    """Retrospective outer-loop replay. A seen panel never becomes a new test."""
    raw = record.read_bytes()
    check(digest(raw)==fingerprint, "different frozen ballot result")
    r = parse(raw)
    meta,rows = _bound(deck,r["deck"])
    check(r["source"]==meta["parent"] and r["observations"]==meta["observations"],
          "answers bound to another experiment")
    check(r["kind"] in ("human","AI","fixture") and r["release"] is False,
          "unregistered resolution")
    seen = set(r["forms"]) & {"A","B"}
    check(seen and len(rows)==len(r["pairs"])==r["sample"] and
          set(rows)=={v["id"] for v in r["pairs"]}, "incomplete panel")
    q = []
    for v in r["pairs"]:
        row = rows[v["id"]]
        check(set(v["readers"])==seen and all(t["images"]==row["images"]
              for t in v["readers"].values()), "unmatched drawing pair or reader")
        labels = {t["vote"] for t in v["readers"].values()}
        expected = next(iter(labels)) if len(labels)==1 else "split"
        check(v["target"]==expected and labels <= {"A","B","U","T"}, "changed consensus")
        # The incumbent's judgement must agree with its pre-vote prediction.
        new = coded("replay", v, row["inputs"], dict(current_judge=champion(), proposed=candidate))
        check(all(new[k]==val for k,val in row["prediction"].items()
                  if k.startswith("current_judge_")), "incumbent drift")
        q.append(new)
    check(Counter(t["target"] for t in q)==r["opinions"], "changed opinions")
    return dict(source=r["source"],receipt=fingerprint,deck=r["deck"],kind=r["kind"],
                sample=len(q),registered_opponent=meta["challenger"]["id"],
                frozen=meta["judge"],proposal=candidate,original_controls=r["forms"],
                original_warnings=r["notes"],opinions=r["opinions"],
                summary=summarize("replay",q,detail=True),by_direction=paired_audits(q),
                same_budget=budget(q,{k:v["inputs"] for k,v in rows.items()}),
                phase="previously_seen",independent=False,release=False)
