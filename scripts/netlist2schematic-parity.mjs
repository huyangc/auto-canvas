import { stageOracle } from "./netlist2schematic-oracle/dist-loader.mjs";
// Build the importer and bridge first with:
// pnpm --filter @icm/render-svg... --filter @icm/netlist2schematic-bridge... build
// Extract "git archive c7cdc221 integrations" under tmp/ and
// pass --adapter tmp/n2s-adapter/integrations/auto_canvas_huyangc.
import { execFileSync } from "node:child_process";
import {
  readFileSync,
  existsSync,
  mkdirSync,
  writeFileSync,
  mkdtempSync,
  rmSync,
} from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { format } from "prettier";
import { bundleImportDisplay } from "./lib/import-display-bundle.mjs";
import {
  parseProject,
  serializeProject,
} from "../packages/project-protocol/dist/index.js";
import { importSpiceSources } from "../packages/spice/dist/index.js";
import { executeTransaction } from "../packages/edit-engine/dist/index.js";
import {
  builtInSymbols,
  createProjectSymbolResolver,
  withProjectComponentDefinitions,
} from "../packages/symbols/dist/index.js";
import {
  snapshotDocument,
  planDocument,
  layoutDocument,
} from "../packages/netlist2schematic-bridge/dist/index.js";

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
// A fixed seed reproduces geometry and candidate decisions; the engine also
// records durations and budgets derived from its wall clock. Preserve those
// measurements from the first capture when only the clock fields changed.
const timingKeys = new Set([
  "elapsed_seconds",
  "budget_seconds",
  "deadline_seconds",
  "selected_seconds",
  "requested_seconds",
  "seconds_limit",
  "remaining_seconds",
  "seconds",
  "allocated_seconds",
  "generation_seconds",
]);
function deterministic(text) {
  const wire = JSON.parse(text, (_key, value, context) =>
    typeof value === "number" ? JSON.rawJSON(context.source) : value,
  );
  const pipeline = JSON.stringify(wire.candidate_pipeline, (key, value) =>
    timingKeys.has(key) && JSON.isRawJSON(value) ? null : value,
  );
  return JSON.stringify({ ...wire, candidate_pipeline: pipeline });
}
async function generateDraft(name, run, folder) {
  const draft = join(fixtures, "../draft-fixtures", name);
  execFileSync(
    python,
    [
      "-B",
      "scripts/netlist2schematic-oracle/make-draft-fixture.py",
      "--adapter",
      adapter,
      "--run",
      run,
      "--fixture",
      folder,
      "--out",
      draft,
    ],
    { stdio: "inherit" },
  );
  for (const file of ["draft-wire-plan.json", "native-plan.json"]) {
    const path = join(draft, file);
    writeFileSync(
      path,
      await format(readFileSync(path, "utf8"), { filepath: path }),
    );
  }
}

// The complete RC layout has two-terminal signal routes. Splitting the bent
// route at a styled junction keeps that junction through wire normalization.
async function generateWiredRcDraft(layoutPath, documentId, temp) {
  const project = parseProject(readFileSync(layoutPath, "utf8"));
  const doc = project.documents.find((d) => d.id === documentId);
  const route = doc.routes.find(
    (r) => r.start.instanceId === "R1" && r.start.pinName === "1",
  );
  const result = executeTransaction(
    doc,
    {
      transactionId: "rc-split-signal-route",
      documentId,
      expectedRevision: doc.revision,
      actor: { kind: "human", id: "fixture" },
      edits: [
        {
          kind: "add_junction",
          junctionId: "rc-signal-junction",
          netId: route.netId,
          position: { x: 474, y: 128 },
          styleOverride: { color: "#008000" },
          split: {
            routeId: route.id,
            firstRouteId: "rc-first",
            secondRouteId: "rc-second",
            legId: route.legs[1].id,
          },
        },
      ],
    },
    { symbolResolver: createProjectSymbolResolver(project, builtInSymbols) },
  );
  if (!result.ok) throw new Error(result.error.message);
  const wired = {
    ...project,
    documents: project.documents.map((d) => (d === doc ? result.document : d)),
  };
  const source = await format(serializeProject(wired), { parser: "json" });
  const folder = join(temp, "wired-rc");
  mkdirSync(folder);
  writeFileSync(join(folder, "project.icproj.json"), source);
  const run = join(temp, "wired-run");
  await planDocument({
    project: parseProject(source),
    bytes: Buffer.from(source),
    documentId,
    outDir: run,
    iterations: 2000,
    python,
  });
  for (const [file, artifact] of [
    ["snapshot", "native-snapshot"],
    ["profile", "adapter-profile"],
  ]) {
    writeFileSync(
      join(folder, file + ".json"),
      await format(
        readFileSync(join(run, "private", artifact + ".json"), "utf8"),
        { parser: "json" },
      ),
    );
  }
  await generateDraft("wired-rc-filters", run, folder);
}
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
    if (name === "constrained-rc") continue;
    const run = join(temp, "run");
    const layout = await (
      name === "native-rc-filters" ? layoutDocument : planDocument
    )({
      projectPath: join(folder, "project.icproj.json"),
      outDir: run,
      documentId: doc.id,
      iterations: 2000,
      python,
    });
    if (name === "native-rc-filters") {
      await generateDraft(name, run, folder);
      await generateWiredRcDraft(layout.native_project, doc.id, temp);
    }
    const wirePath = join(folder, "engine-wire-plan.json");
    const wireText = await format(
      readFileSync(join(run, "private/engine-wire-plan.json"), "utf8"),
      { parser: "json" },
    );
    if (
      !existsSync(wirePath) ||
      deterministic(readFileSync(wirePath, "utf8")) !== deterministic(wireText)
    )
      writeFileSync(wirePath, wireText);
    execFileSync(
      python,
      ["-B", "scripts/netlist2schematic-oracle/build-plan.py", adapter, folder],
      { stdio: "inherit" },
    );
    const driver = stageOracle(adapter, temp);
    const validation = join(temp, "report.json");
    const output = resolve(folder, "layout.icproj.json.golden");
    execFileSync(
      process.execPath,
      [
        join(driver, "native.mjs"),
        "apply",
        "--project-root",
        resolve("."),
        "--runtime",
        temp,
        "--input",
        resolve(folder, "project.icproj.json"),
        "--document-id",
        doc.id,
        "--plan",
        resolve(folder, "native-plan.json.golden"),
        "--output",
        output,
        "--svg",
        resolve(folder, "layout.svg.golden"),
        "--report",
        validation,
      ],
      { timeout: 60000 },
    );
    // Record the output path relative to the checkout so no local path is
    // committed; the tests ignore this field.
    const validationGolden = join(folder, "native-validation.json.golden");
    const report = JSON.parse(readFileSync(validation, "utf8"));
    report.output = relative(resolve("."), output).split(sep).join("/");
    writeFileSync(validationGolden, JSON.stringify(report, null, 2) + "\n");
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
