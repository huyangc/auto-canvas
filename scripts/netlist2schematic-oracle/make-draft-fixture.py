"""Rebuild the RC draft from the saved pose, using only its fixed pin stubs."""

import argparse
from hashlib import sha256
import importlib.util
import json
from pathlib import Path
import shutil
import sys

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--adapter", type=Path, required=True)
parser.add_argument("--run", type=Path, required=True, help="RC planDocument output")
parser.add_argument("--fixture", type=Path, required=True)
parser.add_argument("--out", type=Path, required=True)
args = parser.parse_args()
stage = args.run / "private/engine"
sys.path.insert(0, str(stage.resolve()))
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "packages/netlist2schematic-bridge/python"))
spec = importlib.util.spec_from_file_location("oracle_adapter", args.adapter / "__init__.py")
package = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = package
spec.loader.exec_module(package)
from drafts import make_draft
from oracle_adapter.native_plan import build_plan
from netlist2schematic.common.sa_saved import load_placement
from netlist2schematic.routing.routing_rules import RoutingOptions

_, _, par, placement, comps, nets, index = load_placement(
    args.run / "engine-result/layout-input-placement.json"
)
profile = json.loads((args.fixture / "profile.json").read_bytes())
snapshot = json.loads((args.fixture / "snapshot.json").read_bytes())
# The saved candidate pipeline contains wall-clock metrics. No historical
# routes, timings or checkpoints participate in a fixed-stub draft.
context = placement, comps, nets, index, {}
wire = make_draft(par, context, None, profile, RoutingOptions(), "2")
wire["source_hash"] = profile["source"]["sha256"]
plan = build_plan(snapshot, profile, wire, allow_draft=True)
plan["nativeModelVersion"] = snapshot["nativeModelVersion"]
args.out.mkdir(parents=True, exist_ok=True)
for name in ("snapshot.json", "project.icproj.json"):
    shutil.copyfile(args.fixture / name, args.out / name)
for name, value in (("draft-wire-plan.json", wire), ("native-plan.json", plan)):
    raw = (json.dumps(value, ensure_ascii=False, indent=2) + "\n").encode()
    (args.out / name).write_bytes(raw)
    if name == "native-plan.json":
        # Preserve the upstream byte oracle across repository JSON formatting.
        (args.out / "native-plan.sha256").write_text(sha256(raw).hexdigest() + "\n")
