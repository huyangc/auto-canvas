"""Check captured diagrams, pinned anonymizations and ballots independently of the candidate judge."""
from __future__ import annotations

import json
from pathlib import Path

from .evidence import check, digest, packed
from .judge import policy
from .material import data_root
from .trial import frozen

HERE = Path(__file__).parent/"locks"


def receipts(root):
    readings = []
    for name, letters in (("test", "AB"), ("development", "A"), ("validation","A"),("trace","AB")):
        for r in letters:
            readings.extend(f"reading/{name}/{r}{end}" for end in ("-key.json", ".txt"))
    evidence = ["source-check.json","refit-check.json","decision-lock.json",
                "reading/trace/omitted.json","inputs.json",*readings]
    evidence.extend((data_root(root)/"controls"/(split+".jsonl.gz")).relative_to(root).as_posix()
                    for split in ("pilot","validation","test"))
    return {k:digest((root/k).read_bytes()) for k in evidence}


def require(root):
    check(receipts(root)==json.loads((HERE/"panels.json").read_bytes()),
          "study receipt changed, keep new observations in a separate evaluation")
    lock = dict(row.split() for row in (HERE/"r30.txt").read_text().splitlines() if len(row.split())==2)
    cfg = policy("r30")
    check(lock["R3.0"] == cfg["id"], "R3.0 is no longer the frozen policy")
    check(lock["decision-lock.json"] == digest((root/"decision-lock.json").read_bytes()),
          "changed package lock")
    frozen(root,cfg)
    return cfg


def protocol(root):
    from .blind import schedule, test_pairs
    from .ballot import panel
    cfg = require(root)
    pin = (HERE/"r30.txt").read_text()
    for name in ("development","validation"):
        _, stats = panel(root,name,"A")
        check(name+" "+stats["pair_hash"] in pin,"changed development ballots")
    selection = test_pairs(root,cfg)
    for letter in "AB":
        f = root/"reading"/"test"/(letter+"-key.json")
        check(f.read_bytes() == packed(schedule(root,selection,"test",letter)),
              "held-out pair selection changed")
    return dict(protocol=digest((HERE/"panels.json").read_bytes().replace(b"\r\n",b"\n")),
                policy=cfg["id"], pairs=len(selection), receipts=len(receipts(root)))
