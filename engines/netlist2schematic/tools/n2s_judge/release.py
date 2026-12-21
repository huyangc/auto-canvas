"""A versioned, local instrument. Read no candidate-supplied ranking or code."""

from __future__ import annotations

import functools
import json
import os
import sys
from pathlib import Path
from tempfile import TemporaryDirectory

from .evidence import (
    ENGINE, RELEASE, check, digest, legacy_home, observer, observer_home, packed,
)
from .revision import rules

HERE = Path(__file__).parent
R31 = "a747ab097baa7bf086291ad95135323f5d96b3dc517dd2c5da08986cff623452"
R32 = "b95c350703de4d2851adbaacf6b1685c8905b7582580c20c29c685ba2b998953"
REFERENCE = "reference-r31.json"
METRICS = "R3.1"


def _unique(items):
    row = dict(items)
    check(len(row) == len(items), "duplicate JSON field")
    return row


def parse(raw):
    """Reject nonfinite JSON (including 1e999) and duplicated fields."""
    result = json.loads(raw, object_pairs_hook=_unique)
    packed(result)
    return result


def read(path):
    return parse(Path(path).read_bytes())


def save(path, data):
    """No overwrites. Publish complete bytes only, even for evidence pins."""
    if path is None:
        sys.stdout.buffer.write(packed(data)+b"\n")
        return
    path = Path(path).resolve()
    path.parent.mkdir(parents=True, exist_ok=True)
    check(not path.exists(), "already exists, choose a new version: "+str(path))
    raw = packed(data)+b"\n"
    with TemporaryDirectory(dir=path.parent) as name:
        stage = Path(name)/"ready"
        stage.write_bytes(raw)
        # hard-link creation fails atomically if a concurrent runner used this name
        os.link(stage, path)


def hashes(root, mapping):
    for f, sig in mapping.items():
        check((root/f).resolve().is_relative_to(root.resolve()), "unsafe path: "+f)
        check(digest((root/f).read_bytes()) == sig, "file fingerprint changed: "+f)


def reference_path(study):
    p = study/REFERENCE
    if not p.exists():
        p = observer_home()/REFERENCE
    expected = read(HERE/"locks/vintage.json")[REFERENCE]
    check(digest(p.read_bytes()) == expected, "wrong GT reference revision")
    return p


def runtime(dest, study):
    """One small self-contained copy of the historical *code*, not the 9k gallery."""
    check(not dest.exists(), "choose an unused runtime folder")
    source = observer_home()
    file = source/"data/r21-release.json"
    check(digest(file.read_bytes()) == RELEASE, "observer release changed")
    group = read(file)["runtime"]
    hashes(source, group)
    legacy = legacy_home()/"rsi_metrics_v3"
    prior = read(source/"data/v1-seal.json")["legacy"]
    hashes(legacy, prior)
    sources = {k:source/k for k in group}
    sources["data/r21-release.json"] = file
    sources.update({"rsi_metrics_v3/"+k:legacy/k for k in prior})
    sources[REFERENCE] = reference_path(study)
    dest.parent.mkdir(exist_ok=True, parents=True)
    with TemporaryDirectory(dir=dest.parent) as name:
        tmp = Path(name)/"runtime"
        for key, src in sources.items():
            dst = tmp/key
            dst.parent.mkdir(parents=True, exist_ok=True)
            dst.write_bytes(src.read_bytes())  # includes original line endings
        hashes(tmp, group)
        hashes(tmp/"rsi_metrics_v3", prior)
        tmp.rename(dest)
    return dict(root=str(dest), files=len(sources), bytes=sum(f.stat().st_size for f in sources.values()))


def activate(study=None):
    """For normal use only the runtime needs to be present, no earlier run is consulted."""
    if study is not None:
        pack = study/"runtime"
        if (pack/"data/r21-release.json").is_file():
            os.environ.update(JUDGE_R21=str(pack), N2S_V3_TOOLS=str(pack))
    observer()
    return champion()


@functools.lru_cache(maxsize=1)
def _frozen():
    cfg = rules("r31")
    check(cfg["id"] == R31 and cfg == read(HERE/"locks/r31.json")["config"],
          "R3.1 implementation drift; create and audit a new version")
    return packed(cfg)


def champion():
    return json.loads(_frozen())


def challenger(spec):
    """A challenger has a separate ID. It cannot change the production of a scorecard."""
    from .challenger import variant
    from .revision import configure

    if spec == "r32":
        cfg = variant("joint")
        check(cfg["id"] == R32, "R3.2 experiment changed")
    elif spec == "r30":
        cfg = rules("r30")
        check(cfg["id"] == champion()["parent"], "R3.0 implementation drift")
    else:
        patch = read(Path(spec))
        label = patch.get("version", "")
        reserved = {read(f)["version"].strip().casefold() for f in (HERE/"policies").glob("*.json")}
        reserved.add(variant("joint")["version"].strip().casefold())
        check(isinstance(label, str) and label == label.strip()
              and label.casefold() not in reserved and not label.casefold().startswith("r3.2"),
              "provide a fresh, unambiguous challenger version")
        current = read(HERE/"policies/r31.json")
        check(set(patch) <= set(current), "unrecognized parameter")
        opts = {**current, **patch}
        check(opts["version"] != current["version"], "provide a new version")
        check(any(v != current.get(k) for k, v in opts.items() if k != "version"),
              "empty challenger")
        cfg = configure(opts)
    check(cfg["id"] != R31, "champion cannot be its own challenger")
    return cfg


def checkup(study):
    from .measure import signature
    from .protocol import BASE
    from .observed import feature_key

    cfg = activate(study)
    path = reference_path(study)
    ref = read(path)
    check(ref["policy"] == cfg["id"], "reference not bound to R3.1")
    return dict(version=METRICS, id=cfg["id"], observer=RELEASE, feature=feature_key(),
                measure=signature(), reference_n=ref["n"], reference=digest(path.read_bytes()),
                topology=digest((ENGINE/"netlist2schematic/routing/routing_rules.py").read_bytes()),
                reference_solver=BASE, python=sys.version.split()[0], changes_generator=False)
