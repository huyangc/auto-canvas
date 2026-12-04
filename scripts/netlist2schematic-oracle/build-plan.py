"""Generate the fixture plan with the unmodified upstream adapter."""

import importlib.util
import json
from pathlib import Path
import sys

adapter, folder = map(Path, sys.argv[1:])
spec = importlib.util.spec_from_file_location("oracle_adapter", adapter / "__init__.py")
package = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = package
spec.loader.exec_module(package)
from oracle_adapter.native_plan import build_plan


def load(name):
    return json.loads((folder / name).read_bytes())


snapshot = load("snapshot.json")
plan = build_plan(snapshot, load("profile.json"), load("engine-wire-plan.json"))
plan["nativeModelVersion"] = snapshot["nativeModelVersion"]
(folder / "native-plan.json.golden").write_bytes(
    (json.dumps(plan, ensure_ascii=False, indent=2) + "\n").encode()
)
