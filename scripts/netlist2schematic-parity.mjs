// Build the importer and bridge first with:
// pnpm --filter @icm/render-svg... --filter @icm/netlist2schematic-bridge... build
// Extract "git archive c7cdc221 integrations" under tmp/ and
// pass --adapter tmp/n2s-adapter/integrations/auto_canvas_huyangc.
import { execFileSync } from "node:child_process";
import {
  readFileSync,
  mkdirSync,
  writeFileSync,
  mkdtempSync,
  rmSync,
} from "node:fs";
import { join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { format } from "prettier";
import { bundleImportDisplay } from "./lib/import-display-bundle.mjs";
import {
  parseProject,
  serializeProject,
} from "../packages/project-protocol/dist/index.js";
import { importSpiceSources } from "../packages/spice/dist/index.js";
import { withProjectComponentDefinitions } from "../packages/symbols/dist/index.js";
import { snapshotDocument } from "../packages/netlist2schematic-bridge/dist/index.js";

const { values } = parseArgs({ options: { adapter: { type: "string" } } });
if (!values.adapter)
  throw new Error("Pass --adapter <extracted auto_canvas_huyangc directory>");
const adapter = resolve(values.adapter),
  python = process.env.AUTO_CANVAS_N2S_PYTHON || "python3";
const { prepareImportSources, withImportedInstanceDisplays } = await import(
  pathToFileURL(await bundleImportDisplay()).href
);
const engine = resolve("engines/netlist2schematic");
const fixtures = "packages/netlist2schematic-bridge/test/fixtures";
const cases = [
  "native-rc-filters",
  "native-common-source",
  "native-rlc-filter",
  "sky130-ota-5t-gain40-pm60-noise50uv-pvt",
  "formal-port",
  "constrained-rc",
];
const oracle = `
from pathlib import Path
import importlib.util,json,sys
adapter,engine,folder,stage=map(Path,sys.argv[1:])
spec=importlib.util.spec_from_file_location("oracle",adapter/"profile.py")
oracle=importlib.util.module_from_spec(spec)
spec.loader.exec_module(oracle)
snapshot=json.loads((folder/"snapshot.json").read_bytes())
try:
    profile=oracle.compile_snapshot(snapshot)
except ValueError as e:
    if folder.name!="constrained-rc": raise
    profile={"error":str(e)}
else:
    if folder.name=="constrained-rc": raise AssertionError("expected refusal")
    report=oracle.stage_engine(engine,stage,profile)
    (folder/"symbol-geometry.json.golden").write_bytes((stage/"symbol-geometry.json").read_bytes())
    if folder.name=="formal-port":
        (folder/"symbol-geometry.sha256").write_bytes((report["geometry_sha256"]+"\\n").encode("ascii"))
(folder/"profile.json").write_text(json.dumps(profile,ensure_ascii=False,indent=2)+"\\n",encoding="utf-8")
`;
for (const name of cases) {
  const folder = join(fixtures, name);
  mkdirSync(folder, { recursive: true });
  const bytes =
    name === "formal-port"
      ? Buffer.from(
          "* Formal signal input and output\n.subckt filter vin vout\nR1 vin vout 1k\nC1 vout 0 1n\n.ends filter\n.end\n",
        )
      : readFileSync(
          join(
            "netlists",
            name === "constrained-rc" ? "native-rc-filters" : name,
            "circuit.spi",
          ),
        );
  const sources = [{ path: "circuit.spi", bytes }];
  const prepared = prepareImportSources(sources);
  const result = await importSpiceSources(
    prepared.inputs,
    "circuit.spi",
    {},
    {
      namingProfile: "native",
      originalSources: sources,
      builtInBodies: prepared.builtInBodies,
    },
  );
  if (!result.successful || !result.project)
    throw new Error(JSON.stringify(result.diagnostics));
  const raw = structuredClone(
    withProjectComponentDefinitions(
      withImportedInstanceDisplays(result.project),
    ),
  );
  const doc =
    raw.documents.find((d) =>
      d.instances.some(
        (i) =>
          i.symbolId === "resistor" ||
          i.netlist?.binding?.deviceClass === "mos",
      ),
    ) ?? raw.documents.find((d) => d.instances.length);
  if (!doc) throw new Error("Expected a populated fixture Document");
  if (name === "formal-port") {
    const resistor = raw.componentDefinitions?.find(
      ({ symbol }) => symbol.id === "resistor",
    );
    if (!resistor) throw new Error("Expected a captured resistor symbol");
    resistor.symbol.viewBox = {
      ...resistor.symbol.viewBox,
      x: -0.5,
      width: 25,
    };
  }
  if (name === "constrained-rc")
    doc.constraints.push({
      id: "constraint-rc",
      kind: "align-x",
      objectIds: doc.instances.slice(0, 2).map((i) => i.id),
      locked: true,
    });
  const path = join(folder, "project.icproj.json");
  const source = await format(serializeProject(raw), { filepath: path });
  writeFileSync(path, source);
  const snapshot = snapshotDocument(
    parseProject(source),
    doc.id,
    Buffer.from(source),
    path.split(sep).join("/"),
  );
  writeFileSync(
    join(folder, "snapshot.json"),
    await format(JSON.stringify(snapshot), { parser: "json" }),
  );
  const temp = mkdtempSync(resolve("tmp/t226-golden-"));
  try {
    execFileSync(
      python,
      ["-B", "-c", oracle, adapter, engine, folder, join(temp, "engine")],
      { stdio: "inherit" },
    );
    // Keep the staged geometry verbatim, including Python's float spelling.
    const path = join(folder, "profile.json");
    writeFileSync(
      path,
      await format(readFileSync(path, "utf8"), { filepath: path }),
    );
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
