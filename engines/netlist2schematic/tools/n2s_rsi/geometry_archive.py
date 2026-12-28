"""Re-measure only registered development images. Do not impute a missing scene."""

from __future__ import annotations

from functools import lru_cache
from zipfile import ZipFile

from n2s_judge import delivery
from n2s_judge.evidence import check, digest, from_bytes
from . import rubric, signals, solver


def used(configs):
    return any(cfg.get("schema") == rubric.SCHEMA for cfg in configs.values())


def _read(scene, image):
    source, *files = scene
    check(digest(files[1]) == image, "wrong drawing for spatial evidence")
    v = from_bytes(source, files)
    check(v.proof["svg"] == image, "spatial audit changed")
    return v.proof["topology"], signals.geometry(v)


@lru_cache(maxsize=512)
def _primary(study, case, image, cross):
    pool = study / "transfer"
    with ZipFile(pool / "pools" / (case + ".zip")) as z:
        if cross:
            with ZipFile(study / "crossover" / (case + ".zip")) as alt:
                raw = [z.read("input.cir"), *[alt.read(k) for k in delivery.FILES]]
        else:
            folders = [name.split("/")[0] for name in z.namelist()
                       if name.endswith("/view.svg") and digest(z.read(name)) == image]
            check(folders, "no primary spatial evidence")
            raw = delivery.read_zip(pool, case, folders[0])
    return _read(raw, image)


def _add(obs, row):
    check(obs["topology"] == row[0], "spatial evidence for another terminal graph")
    return {**obs, "spatial": row[1]}


def primary(study, group, item, views):
    if group not in {"C", "field/finished"}:
        return views
    images = next(iter(item["readers"].values()))["images"]
    return [_add(o, _primary(study, item["id"], stamp, group == "C" and i == 0))
            for i, (stamp, o) in enumerate(zip(images, views, strict=True))]


@lru_cache(maxsize=2)
def _cohort(study):
    from .model import cohorts

    return cohorts(study)


@lru_cache(maxsize=2500)
def _scene(db, study, basis, key, image):
    item = _cohort(study)[key]
    if basis == "study":
        from n2s_judge import rounds

        data = delivery.read_zip(rounds.base_of(study, item), key, "incumbent")
    else:
        rec = db.read(basis + "/cases/" + key)
        data = [solver.source(study, item), *(solver.decoded(t) for t in rec["native"])]
    return _read(data, image)


def history(db, state, rid, key, entry):
    obs = entry["inputs"]
    if rid not in state.runs or state.runs[rid]["axis"] != "algorithm" or all("spatial" in t for t in obs):
        # Old anonymous external pairs lack native files. Keep those features unknown.
        return obs
    run = state.runs[rid]
    reference = run["before"]["algorithm"]
    left = reference.get("native_basis", reference["basis"])
    right = run["meta"].get("confirm", rid)
    return [_add(q, _scene(db, state.study, basis, key, stamp))
            for q, basis, stamp in zip(obs, (left, right), entry["images"], strict=True)]
