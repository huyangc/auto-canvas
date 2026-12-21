"""Make the fixed paired instrument once. The generator is never invoked here."""
from __future__ import annotations

from collections import Counter
from pathlib import Path
from zipfile import ZipFile
import json

from . import exchange_trial, field, field_trace, provenance, trace
from .ballot import panel
from .evidence import check, digest, observer, packed
from .material import compressed, dump_zipped, read_final
from .observed import enhanced
from .page import page
from .page_study import development
from .release import HERE, champion, hashes, read, save
from .trial import result

LOCKS = HERE/"locks"
REGISTRY = LOCKS/"lab.json"


def check_study(root):
    """Reference checks that need the full research archives (only for regeneration)."""
    one = provenance.protocol(root)
    field.confirm_code(root)
    for file in ("responses31", "trace31"):
        hashes(root/"transfer"/"reading", read(LOCKS/(file+".json")))
    for file in ("vintage", "reader-t", "reader-c"):
        hashes(root, read(LOCKS/(file+".json")))
    two = field.generate(root)
    check(two == read(LOCKS/"field.json"), "field registry mismatch")
    c = exchange_trial.analyze(root)
    check(packed(c) == packed(read(root/"crossover/report.json")), "crossover results differ")
    return dict(first=one, later=two, crossover=c)


def original(root):
    """Always identify actual final artifacts by hash, even when the ranks alias."""
    for section, v, features in development(root):
        actual = v.get("readers")
        if section.startswith("human/"):
            yield section, v, features
            continue
        k = v["id"]
        if section == "T":
            yield section, v, features
            continue
        choices = enhanced(root,k)
        entries = [choices["candidates"][v[key]] for key in ("a","b")]
        imgs = [t["svg"] for t in entries]
        check(all(x["images"] == imgs for x in actual.values()), "reference views changed")
        old = result(choices, field.rules("r30"))
        linked = {n:choices["candidates"][j]["svg"] for n, j in old["selected"].items()}
        yield section, {**v, "selected":linked}, features


def transfer(root):
    base = root/"transfer"
    questions, _ = panel(base, "field", "AB")
    choices = {t["id"]:t for t in field.decisions(root)}
    api = observer()
    cache = {}
    for v in questions:
        k = v["id"]
        entry = enhanced(base, k)
        options = [entry["candidates"][v[s]] for s in ("a", "b")]
        check(all([x["svg"] for x in options] == r["images"] for r in v["readers"].values()),
              "visual record drift")
        with ZipFile(base/"pools"/(k+".zip")) as z:
            src = json.loads(z.read("pool.json"))
            for t in options:
                i = t["rank"]
                if (k,i) in cache:
                    continue
                scene = read_final(z,t,root)
                sketch = api.thaw(src["candidates"][i]["drawing"])
                check(scene.proof["topology"] == t["finished"]["topology"] == t["sketch"]["topology"],
                      "changed graph")
                cache[k,i] = {"finished":page(scene,"final"), "sketch":page(sketch,"sketch")}
        linked = {n:entry["candidates"][i]["svg"] for n,i in choices[k]["selected"].items()}
        for which in ("sketch", "finished"):
            features = [{**t[which], "page":cache[k,t["rank"]][which]} for t in options]
            yield "field/"+which, {**v, "selected":linked}, features


def versions(root):
    reviews, receipt = panel(root, "crossover", "C")
    xref = {r["id"]:r for r in reviews}
    for t in compressed(root/"crossover"/"pairs.gz"):
        if t["status"] != "paired" or t["images"][0] == t["images"][1]:
            continue
        v = xref[t["id"]]
        check(t["images"] == v["readers"]["C"]["images"], "wrong comparison")
        yield "C",v,[t["a"],t["b"]]


def resolved(root):
    for group in (original, transfer, versions):
        yield from group(root)


def panel_path(root):
    return root/"lab"/"matched.jsonl.gz"


def verify(root):
    locked = read(REGISTRY)
    hashes(root, locked["files"])
    check(champion()["id"] == locked["policy"], "mixed experiment")
    return locked


def samples(root):
    verify(root)
    for row in compressed(panel_path(root)):
        yield row


def build(root):
    receipt = check_study(root)
    print("Checked pinned studies", flush=True)
    extra = root/"lab"/"check.json"
    receipt.update(
        groups={key:panel(base,folder,readers)[1] for key,base,folder,readers in (
            ("test",root,"test","AB"),("field",root/"transfer","field","AB"),
            ("vintage",root,"vintage","T"))},
        pin_initial=trace.read(root), pin_transfer=field_trace.analyze(root))
    if extra.is_file():
        check(packed(read(extra)) == packed(receipt), "prior check changed")
    else:
        save(extra, receipt)
    path = panel_path(root)
    if not path.exists():
        dump_zipped(path,resolved(root))
    sections = Counter(t[0] for t in compressed(path))
    check((sections["C"], sections["T"], sections["field/finished"],sections["test/finished"])
          == (78,102,159,152), "missing preference records")
    pin = dict(
        policy=champion()["id"], sections=dict(sections),
        files={str(f.relative_to(root).as_posix()):digest(f.read_bytes()) for f in
               (path,extra,root/"historic"/"matched.gz",root/"crossover"/"pairs.gz",
                root/"reference-r31.json",root/"interventions.json")})
    if not REGISTRY.is_file():
        save(REGISTRY,pin)
    check(verify(root) == pin, "changed replication file")
    return pin


if __name__ == "__main__":
    import sys
    print(build(Path(sys.argv[1])))
