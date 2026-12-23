"""Default symbols travel with the engine. Custom libraries stay explicit."""
from contextlib import redirect_stdout
import io
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch

from netlist2schematic.common import sa_common
from netlist2schematic.flow import run_flow
from netlist2schematic.routing.sa_routing import validate_final_routes


class SavedResourcesTest(TestCase):
    def test_bundle_marker_pins_replay_but_respects_an_explicit_override(self):
        bundle = sa_common.ROOT / "analog-canvas-main"
        with TemporaryDirectory() as tmp, redirect_stdout(io.StringIO()), \
                patch.object(sa_common, "_resource_root", bundle):
            source = Path(tmp) / "divider.cir"
            source.write_text("* divider\nRu vdd mid 20k\nRd mid 0 4k\n.end\n", encoding="utf8")
            out = Path(tmp) / "out"
            run_flow.run(source, analog_canvas_root=bundle, out_dir=out, iterations=20, time_seconds=20)
            path = out / "divider-placement.json"
            missing = Path(tmp) / "missing-symbol-library"
            with patch.dict(os.environ, ANALOG_CANVAS_ROOT=str(missing)):
                saved = run_flow.load_placement(path)[0]
                self.assertIsNone(saved["analog_canvas_root"])
                self.assertEqual(sa_common.resource_root(), bundle.resolve())
                with self.assertRaisesRegex(ValueError, "Symbol definitions not found"):
                    run_flow.load_placement(path, analog_canvas_root=missing)
                # Older records which never declared a library still resolve the environment.
                del saved["analog_canvas_root"]
                path.write_text(json.dumps(saved), encoding="utf8")
                with self.assertRaisesRegex(ValueError, "Symbol definitions not found"):
                    run_flow.load_placement(path)
                run_flow.load_placement(path, analog_canvas_root=bundle)

    def test_round_trip_uses_installed_bundle(self):
        with TemporaryDirectory() as tmp, redirect_stdout(io.StringIO()):
            source = Path(tmp) / "divider.cir"
            source.write_text("* divider\nRu vdd mid 20k\nRd mid 0 4k\n.end\n", encoding="utf8")
            out = Path(tmp) / "out"
            run_flow.run(source, out_dir=out, iterations=20, time_seconds=20)
            path = out / "divider-placement.json"
            data, _, par, pl, _, nets, ix = run_flow.load_placement(path)
            self.assertIsNone(data["analog_canvas_root"])
            _, metrics, proof = validate_final_routes(par, nets, pl, ix, list(data["routes"].items()))
            self.assertTrue(proof["valid"])
            self.assertEqual(metrics, data["metrics"])
            data["analog_canvas_root"] = str(Path(tmp) / "missing-external")
            path.write_text(json.dumps(data), encoding="utf8")
            with self.assertRaisesRegex(ValueError, "Symbol definitions not found"):
                run_flow.load_placement(path)

    def test_external_library_remains_explicit(self):
        with TemporaryDirectory() as tmp, patch.object(sa_common, "_resource_root", Path(tmp)):
            self.assertEqual(sa_common.saved_resource_root(), tmp)
