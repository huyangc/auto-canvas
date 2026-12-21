"""Read-only boundary between the frozen engine and the two scoring policies.

No observation is obtained from a candidate's claim about its own quality.
A draft never certifies a finished drawing. Formal replay uses both source
inputs, the native placement and the exact shared-power / typography manifest.
"""
from __future__ import annotations

import functools
import hashlib
import json
import os
import sys
import tempfile
from pathlib import Path
from types import SimpleNamespace

ENGINE = Path(__file__).resolve().parents[2]
RELEASE = "5c79a4438490e043c5e92d0a6ab0ee3e97ab4bee74ce5ef3c6e6d54e0a324814"


def digest(blob):
    return hashlib.sha256(blob).hexdigest()


def packed(obj):
    return json.dumps(obj, ensure_ascii=False, separators=(",", ":"), sort_keys=True,
                      allow_nan=False).encode("utf-8")


def check(val, message):
    if not val:
        raise ValueError(message)


def observer_home():
    val = os.getenv("JUDGE_R21")
    if not val:
        raise ValueError("Set JUDGE_R21 to the frozen R2.1 research folder")
    return Path(val).resolve()


def legacy_home():
    default = ENGINE.parents[1] / ".local/m3-1214/engines/netlist2schematic/tools"
    return Path(os.getenv("N2S_V3_TOOLS", default)).resolve()


@functools.lru_cache(maxsize=1)
def observer():
    root = observer_home()
    base = legacy_home()
    raw = (root / "data/r21-release.json").read_bytes()
    check(digest(raw) == RELEASE, "R2.1 release identity changed")
    for group, mapping in (
        (root, json.loads(raw)["runtime"]),
        (base / "rsi_metrics_v3", json.loads((root / "data/v1-seal.json").read_bytes())["legacy"]),
    ):
        for path, expected in mapping.items():
            check(digest((group / path).read_bytes()) == expected, "observer drift: " + path)
    os.environ["N2S_ENGINE"] = str(ENGINE)
    os.environ["N2S_V3_TOOLS"] = str(base)
    sys.path[:0] = list(map(str, (ENGINE, root, base)))
    from readability.evidence import frozen, m, thaw
    from readability.pairing import equivalent
    from rsi import entry, stable
    from rsi_metrics_v3 import intake
    from netlist2schematic import __file__ as live
    check(Path(live).resolve().is_relative_to(ENGINE), "unexpected solver import")
    check(Path(stable.__file__).resolve().is_relative_to(root), "unexpected scorer import")
    check(Path(intake.__file__).resolve().is_relative_to(base), "unexpected extractor import")
    entry.immutable()
    return SimpleNamespace(frozen=frozen, thaw=thaw, model=m, equiv=equivalent,
                           stable=stable, intake=intake)


def strict_drawing(netlist, placement, svg, manifest, *, temp=None):
    """Audit via actual signal reconstruction, native rules and exact SVG match."""
    api = observer()
    data = api.intake.load_json(placement)
    check(data.get("validation", {}).get("valid") is True, "unaccepted native placement")
    check(not data["validation"].get("violations"), "reported violations")
    meta = api.intake.load_json(manifest)
    check(meta["validation"]["valid"] is True, "formal delivery was not accepted")
    check(digest(Path(svg).read_bytes()) == meta["svg_sha256"], "formal SVG hash mismatch")
    check(digest(Path(placement).read_bytes()) == meta["original_file_sha256"],
          "native snapshot mismatch")
    view = api.intake.load_drawing(netlist, placement, svg, sidecar=manifest, temp_dir=temp)
    check(view.proof.get("native_valid") and view.proof.get("svg_verified"), "audit incomplete")
    check(set(data["placement"]) == set(view.circuit.types), "component inventory differs")
    return view


def from_bytes(source, files, parent=None):
    with tempfile.TemporaryDirectory(prefix="judge-", dir=parent) as name:
        folder = Path(name)
        paths = [folder / k for k in ("input.cir", "layout.json", "view.svg", "formal.json")]
        for path, blob in zip(paths, [source, *files], strict=True):
            path.write_bytes(blob)
        return strict_drawing(*paths, temp=folder)


def draft_drawing(circuit, shot, routes, external):
    """Unlabelled geometry only. The caller verifies real pins and wires first."""
    from netlist2schematic.common.sa_geometry import geometry_symbol

    model = observer().model
    scene = shot.pose.scene
    pl = shot.pose.placement
    c = model.Circuit(
        {v["id"]: v["symbol"] for v in circuit.comps},
        {(v["id"], role): net for v in circuit.comps for role, net in v["nodes"].items()},
        frozenset(scene.power_nets), frozenset(external),
    )
    xy = {device: tuple(pl.pos_of(i)) for device, i in circuit.index.items()}
    at = {(device, role): tuple(pl.pin_world(circuit.index[device], role))
          for device, role in c.net}
    boxes = {}
    for i, comp in enumerate(circuit.comps):
        x, y = xy[comp["id"]]
        geometry = circuit.par.GEO_DOC[geometry_symbol(comp)]["orientations"][pl.orient[i]]
        b = geometry["viewBoxAABB"]
        boxes[comp["id"]] = (x+b["x"], y+b["y"], x+b["x"]+b["width"], y+b["y"]+b["height"])
    return model.Drawing(c, xy, at, boxes,
                         {n: tuple((tuple(a), tuple(b)) for a, b in runs) for n, runs in routes},
                         proof={"scope": "draft"})
