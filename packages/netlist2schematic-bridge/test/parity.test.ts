import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve, sep } from "node:path";
import { describe, expect, it } from "vitest";
import { parseProject } from "@icm/project-protocol";
import {
  snapshotDocument,
  compileSnapshot,
  stageEngine,
  type Snapshot,
} from "../src/index.js";

const fixtures = join(import.meta.dirname, "fixtures");
const engine = resolve(
  import.meta.dirname,
  "../../../engines/netlist2schematic",
);
describe.each(readdirSync(fixtures))("%s Python parity", (name) => {
  const folder = join(fixtures, name);
  it("recreates the snapshot and the Python compiler output", () => {
    const path = join(folder, "project.icproj.json"),
      bytes = readFileSync(path);
    const expected: Snapshot = JSON.parse(
      readFileSync(join(folder, "snapshot.json"), "utf8"),
    );
    const snapshot = snapshotDocument(
      parseProject(bytes.toString("utf8")),
      expected.documentId,
      bytes,
      relative(process.cwd(), path).split(sep).join("/"),
    );
    expect(snapshot).toEqual(expected);
    const golden = JSON.parse(
      readFileSync(join(folder, "profile.json"), "utf8"),
    );
    if (name === "constrained-rc") {
      expect(() => compileSnapshot(snapshot)).toThrowError(
        new Error(golden.error),
      );
      return;
    }
    const profile = compileSnapshot(snapshot);
    expect(profile).toEqual(golden);
    if (name === "formal-port") expect(profile.ports).toHaveLength(2);
    const tmp = mkdtempSync(join(tmpdir(), "n2s-parity-")),
      stage = join(tmp, "engine");
    try {
      const report = stageEngine(engine, stage, profile);
      expect(readFileSync(join(stage, "layout-input.cir"), "utf8")).toBe(
        golden.netlist,
      );
      const geometry = readFileSync(
        join(folder, "symbol-geometry.json.golden"),
      );
      expect(readFileSync(join(stage, "symbol-geometry.json"))).toEqual(
        geometry,
      );
      if (name === "formal-port") {
        // The captured resistor has a fractional origin and integral extent.
        expect(geometry.toString("utf8")).toContain('"width": 25.0');
        expect(report.geometry_sha256).toBe(
          readFileSync(join(folder, "symbol-geometry.sha256"), "utf8").trim(),
        );
      }
      expect(() => stageEngine(engine, stage, profile)).toThrow(
        "Engine staging directory must be new",
      );
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

it("matches Python case folding for supply names and fullmatch for SPICE aliases", () => {
  const snapshot: Snapshot = JSON.parse(
    readFileSync(join(fixtures, "native-rc-filters/snapshot.json"), "utf8"),
  );
  const names = ["out\n", "in", "Vſſ!"];
  const logicalNets = snapshot.logicalNets.map((group, i) => ({
    ...group,
    name: names[i]!,
  }));
  expect(compileSnapshot({ ...snapshot, logicalNets }).net_names).toEqual({
    "net-232eaf9b4907ccf7": "n_78a18d30cb56",
    "net-3cc118a1672a4767": "in",
    "net-89e480092dc336ed": "vss!",
  });
});
