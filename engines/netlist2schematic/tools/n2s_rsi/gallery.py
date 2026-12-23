"""Locally render the matching manual drawing, never a solver or reader input."""

from __future__ import annotations

import gzip
import os
from pathlib import Path
from subprocess import SubprocessError

from n2s_judge.evidence import check, digest, packed
from n2s_judge.plates import viewport
from n2s_judge.release import parse, read

from . import model, solver, storage, web

# Frozen assignment of 602 cohort IDs to one-document GT project hashes.
# Only a short local index is needed. Drawings and identifiers stay outside Git.
ASSIGNMENT = "3719edc301fe3e921a59da8f20d18f9f29f3a2264fbd0bde45da770a919fc068"


def project(folder, name):
    source = folder / (name + ".json.gz")
    check(source.resolve().parent == folder, "invalid GT path")
    with gzip.open(source) as src:
        raw = src.read(16 * 1024**2)
        check(not src.read(1), "oversized GT")
    return raw


def index(study, ids_file, folder, out):
    ids = {key.split("/")[-1]: v for key, v in read(ids_file).items()}
    extra = read(study / "transfer" / "inputs.json")["rows"]
    ids.update({k: r["gt"] for k, r in extra.items()})
    records = {}
    for k in sorted(model.cohorts(study)):
        name = ids[k]
        records[k] = [name, digest(project(folder.resolve(), name))]
    check(model.fingerprint(records) == ASSIGNMENT, "different manual drawing set or case mapping")
    storage.atomic(out, gzip.compress(packed(records), mtime=0))
    return dict(verified=len(records), assignment=ASSIGNMENT)


def populate(cards):
    file, folder = os.getenv("N2S_RSI_GALLERY_INDEX"), os.getenv("N2S_RSI_GALLERY")
    if not cards or not (file and folder):
        return
    try:
        assignments = parse(gzip.decompress(Path(file).read_bytes()))
        check(model.fingerprint(assignments) == ASSIGNMENT, "different GT index")
        rows = []
        for card in cards:
            key = card["key"]
            name, sha = assignments[key]
            image = project(Path(folder).resolve(), name)
            check(digest(image) == sha, "GT fingerprint changed")
            rows.append(dict(id=key, raw=solver.encoded(image)))
        results = web.node_batch(rows, 20, reference=True)
        for card, result in zip(cards, results, strict=True):
            name, sha = assignments[card["key"]]
            if result.get("digest") != sha or result["id"] != card["key"]:
                card["gt_issue"] = "绘图不可用"
                continue
            w, h = viewport(solver.decoded(result["image"]))[2:]
            card["gt"] = dict(w=w, h=h, src="data:image/svg+xml;base64," + result["image"], name=name)
    except (ValueError, KeyError, TypeError, OSError, EOFError, SubprocessError):
        # The reference is an optional aid. A rendering fault must not modify a verdict.
        for card in cards:
            if "gt" not in card:
                card["gt_issue"] = "参考图或指纹不可用"
