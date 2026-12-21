"""Judge actual terminals and visible geometry. Do not trust an engine's score."""

from __future__ import annotations

from dataclasses import dataclass
from functools import lru_cache
import math
import re
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile

from .collect import FILES
from .evidence import check, digest, observer, packed, strict_drawing
from .experiments import card, paired
from .observed import observe
from .reference import position
from .release import champion, parse, read, reference_path
from .revision import order
from .trial import sketch_entries

# Only the following machine-readable reasons justify a directed score.
DIRECT = ("A", "B")
CONTROL = ("seed", "iterations", "source_cell")
SIZE_LIMIT = 64*1024**2


def displayed(blob):
    """Ignore only the known non-painted document title, *after* verifying exact bytes."""
    return re.sub(rb'<title id="schematic-title">[^<]*</title>', b"",
                  blob.replace(b"\r\n",b"\n"),count=1)


@dataclass(frozen=True)
class Finished:
    proof: dict
    params: dict
    observation: dict
    image: bytes

    def inspect(self, cfg=None, *, study=None, detail=False):
        cfg = cfg or champion()
        q = card(self.observation, cfg)
        result = {**compact(q), "proof": self.proof, "params": self.params}
        if study and cfg["id"] == champion()["id"]:
            result["relative_to_gt"] = position(q, _reference(reference_path(study)))
        if detail:
            result.update(card=q, evidence=self.observation)
        return result


@lru_cache(maxsize=2)
def _reference(path):
    return read(path)


def compact(q):
    return {k:q[k] for k in (
        "schema", "policy", "stage", "index", "axes", "state", "coverage", "risks",
        "scope", "verified_final", "task_load", "family", "raw",
    )}


def locate(spec):
    """Use a real flow-result directory, explicit files, or a compact offline bundle."""
    if isinstance(spec, (tuple, list)):
        check(len(spec) == 3, "need placement.json, formal.svg and formal record")
        return tuple(Path(x).resolve(strict=True) for x in spec)
    folder = Path(spec).resolve(strict=True)
    if folder.is_file() and folder.name == "flow-result.json":
        folder = folder.parent
    check(folder.is_dir(), "expected a saved output directory")
    if (folder/"flow-result.json").is_file():
        live = read(folder/"flow-result.json")
        check(live["native_valid"] is True and live["display"]["status"] == "valid",
              "flow did not complete correctly")
        files = (live["native_placement"], live["display"]["primary_svg"], live["display"]["record"])
    else:
        files = FILES
    result = tuple((folder/name).resolve(strict=True) for name in files)
    check(all(p.is_relative_to(folder) for p in result),
          "flow-result references another directory, specify the three verified files explicitly")
    return result


def control(data):
    budget = data.get("time_budget") or {}
    values = {k:data.get(k) for k in CONTROL}
    values.update(limit=budget.get("limit_seconds"), normal=next((
        item.get("requested_seconds") for item in budget.get("stages", [])
        if item.get("stage") in ("normal", "unified_generation")), None))
    for k in ("limit", "normal"):
        x = values[k]
        if x is not None:
            check(type(x) in (int,float) and math.isfinite(x) and x>0., "invalid time control")
    return values


def check_run(a, b, *, experiment=False):
    for name in ("netlist", "cell", "style", "dependencies", "topology"):
        check(a.proof[name] == b.proof[name], "incomparable "+name)
    check(a.params["formal_policy"] == b.params["formal_policy"], "incomparable display policy")
    check(all(v.proof["native_valid"] and v.proof["svg_verified"] for v in (a,b)),
          "unverified data")
    if experiment:
        check(a.params["controls"] == b.params["controls"], "different seeds, iterations or budget")
        complete(a.params)


def complete(params):
    c = params["controls"]
    check(all(type(c[k]) is int for k in ("seed", "iterations"))
          and None not in (c["normal"], c["limit"]), "missing run controls")


def audit(source, spec, *, detail=False, scene=False):
    paths = locate(spec)
    raw = {}
    for p in paths:
        check(p.is_file() and p.stat().st_size <= SIZE_LIMIT, "invalid input file")
        raw[p] = p.read_bytes()
    p, img, side = paths
    data = parse(raw[p])
    meta = parse(raw[side])
    source = Path(source).resolve(strict=True)
    with TemporaryDirectory(prefix="judge-check-") as temp:
        v = strict_drawing(source, p, img, side, temp=temp)
    proof = v.proof
    for path, key in zip(paths, ("placement", "svg", "formal"), strict=True):
        check(digest(raw[path]) == proof[key], "concurrent input change")
    check(proof["cell"] == data.get("source_cell"), "cell mismatch")
    obs = observe(v, "final", detail=detail)
    if scene:
        from .page import page
        obs["page"] = page(v, "final")
    params = dict(controls=control(data), stage=data.get("routing_stage"), formal_policy=meta["policy"],
                  generation_seconds=(data.get("time_budget") or {}).get("elapsed_seconds"))
    check(params["stage"] != "bus_fallback", "bus fallback")
    return Finished(proof, params, obs, raw[img])


def read_zip(base: Path, key: str, tag: str):
    """Read only the four specified records. No extraction to caller-provided paths."""
    check(key.isascii() and key.isalnum(), "invalid record")
    check(tag == "incumbent" or (tag.startswith("alt-") and tag[4:].isdecimal()),
          "invalid drawing identifier")
    with ZipFile(base/"pools"/(key+".zip")) as z:
        names = ["input.cir", *[tag+"/"+k for k in FILES]]
        check(all(z.namelist().count(k) == 1 and z.getinfo(k).file_size <= SIZE_LIMIT
                  for k in names), "missing, repeated or large artifact")
        return [z.read(k) for k in names]


def load_pool_image(base, key, tag, **options):
    blobs = read_zip(base, key, tag)
    with TemporaryDirectory(prefix="judge-drawing-") as tmp:
        path = Path(tmp)
        for f, b in zip(("input.cir", *FILES), blobs, strict=True):
            (path/f).write_bytes(b)
        return audit(path/"input.cir", path, **options)


def rank_explanation(decision):
    return sorted(
        ({"metric":key, "points":v} for key, v in decision["contributions"].items()
         if abs(v)>1e-7), key=lambda t:(-abs(t["points"]),t["metric"]))


def duel(a, b, *, cfg=None, experiment=False, study=None, detail=False):
    check_run(a, b, experiment=experiment)
    cfg = cfg or champion()
    d = paired(card(a.observation, cfg), card(b.observation, cfg), cfg)
    check(d["audited"], "not verified")
    return dict(
        A=a.inspect(cfg, study=study, detail=detail),
        B=b.inspect(cfg, study=study, detail=detail),
        judge=d, drivers=rank_explanation(d),
        same_file=a.proof["svg"] == b.proof["svg"],
        same_picture=displayed(a.image) == displayed(b.image),
        matched_controls=a.params["controls"] == b.params["controls"],
        suggested=d["decision"] if d["decision"] in DIRECT else None,
    )


def inspect_pool(study, key):
    """Recompute from captured evidence. Evaluate finishes *after* the draft recommendation."""
    from .material import lock, verified_pool, data_root
    from .observed import enhanced, feature_store
    from .transfer import inputs, without_source
    from .field import SEAL
    from .release import HERE

    check(key.isascii() and key.isalnum(), "invalid identifier")
    base = study/"transfer" if key.startswith("X") else study
    if base == study:
        meta = lock(base)[key]
        expected = read(study/"decision-lock.json")["alternatives"]
        pins = dict(row.split() for row in (HERE/"locks/r30.txt").read_text().splitlines()
                    if len(row.split())==2)
        check(digest((study/"decision-lock.json").read_bytes()) == pins["decision-lock.json"],
              "decision lock")
    else:
        meta = without_source(inputs(base)[key])
        expected = read(HERE/"locks/field.json")["corpus"]["pools"]
        check(read(SEAL)["config"]["id"] == champion()["id"], "wrong field policy")
    hashes = {p.name:digest(p.read_bytes()) for p in sorted((base/"pools").glob("*.zip"))}
    check(digest(packed(hashes)) == expected, "captured drawings changed")
    reg = read(HERE/"locks/field.json")["corpus"]
    frames = {p.name:digest(p.read_bytes()) for p in feature_store(base).glob("*.gz")}
    expected = reg["previous_additions" if base==study else "extra"]
    check(digest(packed(frames)) == expected, "spatial features changed")
    records = {p.name:digest(p.read_bytes()) for p in data_root(base).glob("*.gz")}
    expected = read(study/"decision-lock.json")["features"] if base==study else reg["material"]
    check(digest(packed(records)) == expected, "initial measurements changed")
    row = verified_pool(base, key, meta)
    derived = enhanced(base, key)
    cfg = champion()
    eligible = []
    for shot, item in zip(row["candidates"], derived["candidates"], strict=True):
        check(shot["rank"] == item["rank"], "changed index")
        check(("drawing" in shot) == ("sketch" in item), "missing draft observation")
        if "sketch" not in item:
            continue
        rec = observe(observer().thaw(shot["drawing"]), "sketch")
        check(packed(rec) == packed(item["sketch"]), "replayed draft drift")
        eligible.append(dict(rank=shot["rank"], ink=shot["ink"], sketch=rec))
    check(packed(eligible)==packed(sketch_entries(derived)), "proposal list changed")
    plan = order(eligible, cfg)
    # The next block may read final images, but cannot change the plan above.
    keeper = load_pool_image(base, key, "incumbent")
    first = plan["first"]
    initial = row["winner"]
    result = dict(id=key, policy=cfg["id"], incumbent=initial, proposal=plan, rows=[],
                  shadow_result=initial, substitution=False, applied_to_engine=False)
    for shot, item in zip(row["candidates"], derived["candidates"], strict=True):
        draft = item.get("sketch")
        result["rows"].append(dict(
            rank=item["rank"], family=item["shape"], draft=card(draft, cfg)["index"] if draft else None,
            final=card(item["finished"], cfg)["index"] if "finished" in item else None,
            checked_finish="finished" in item, image=item.get("svg"),
        ))
    result["unchanged_reason"] = (
        "incumbent_outside_queue" if initial is None else "nothing_to_rank" if first is None
        else "kept_order" if first == initial else None)
    if result["unchanged_reason"] is None:
        tag = row["candidates"][first].get("final")
        if not tag:
            result["unchanged_reason"] = "not_delivered"
        else:
            alt = load_pool_image(base, key, tag)
            proof = duel(keeper, alt, study=study)
            result["comparison"] = proof
            permitted = (not proof["same_picture"] and proof["judge"]["decision"]=="B"
                         and plan["reason"]=="supported_gain")
            result["substitution"] = permitted
            result["shadow_result"] = first if permitted else initial
            result["unchanged_reason"] = None if permitted else "final_did_not_confirm"
    result["current"] = keeper.inspect(study=study)
    return result
