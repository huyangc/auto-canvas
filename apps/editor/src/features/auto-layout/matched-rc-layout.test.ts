import { readFileSync } from "node:fs";
import { diagnoseVisualQuality } from "@icm/derived";
import { executeTransaction } from "@icm/edit-engine";
import { parseProject, serializeProject } from "@icm/project-protocol";
import { expect, it } from "vitest";
import { defaultLayoutSearch, planAutoLayout } from "@icm/auto-layout";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import {
  netlistPresentation,
  presentationChange,
} from "../../../../../packages/auto-layout/src/netlist-presentation.js";
import { seriesRcReading } from "../../../../../packages/auto-layout/src/series-rc-reading.js";
import { seriesRcAlignment } from "../../../../../packages/auto-layout/src/series-rc-layout.js";
import {
  auditRouting,
  floatingPins,
  missingConnections,
} from "../../../../../packages/auto-layout/src/routing-audit.js";
import {
  equivalentTerminals,
  preview,
} from "../../../../../packages/auto-layout/src/transaction.js";
import { runAutoLayout } from "./auto-layout-core";
import type { AutoLayoutWorkerMessage } from "./auto-layout-protocol";
import { netlistOnly } from "./netlist-layout";
import { importNetlistProject } from "./netlist-import.test-support";

async function importFixture(filename: string) {
  const text = readFileSync(
    new URL("./fixtures/" + filename, import.meta.url),
    "utf8",
  );
  const project = await importNetlistProject(text, filename);
  const source = project.documents.find((d) => d.netlist?.name === "dut");
  if (!source) throw Error("Missing DUT in " + filename);
  return { project, source };
}

async function editorDrawing(filename: string) {
  const { project, source } = await importFixture(filename);
  expect(netlistOnly(source)).toBe(true);
  const messages: AutoLayoutWorkerMessage[] = [];
  runAutoLayout(
    {
      type: "plan",
      runId: 1,
      project,
      documentIds: [source.id],
      ...(netlistOnly(source) ? { presentation: "netlist" as const } : {}),
    },
    (message) => {
      if (message.type !== "progress") messages.push(message);
    },
  );
  const [message] = messages;
  if (message?.type !== "result")
    throw Error(
      message?.type === "failed" ? message.message : "No worker result",
    );
  const plan = message.results[0]!.result;
  expect(plan.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
  const resolver = createProjectSymbolResolver(project, builtInSymbols);
  const applied = executeTransaction(
    source,
    {
      documentId: source.id,
      expectedRevision: source.revision,
      transactionId: "matched-rc",
      actor: { kind: "agent", id: "auto-layout" },
      edits: plan.edits,
    },
    { symbolResolver: resolver },
  );
  if (!applied.ok || !applied.applied)
    throw Error(JSON.stringify(applied.diagnostics));
  const reopened = parseProject(
    serializeProject({
      ...project,
      documents: project.documents.map((d) =>
        d.id === source.id ? applied.document : d,
      ),
    }),
  );
  const final = reopened.documents.find((d) => d.id === source.id)!;
  const symbols = createProjectSymbolResolver(reopened, builtInSymbols);
  // R165 may redraw an existing VDD Cell Pin with a supply symbol. Check
  // that conversion independently, then compare the routed terminal groups.
  const presented = netlistPresentation(source, resolver).document;
  expect(presentationChange(source, presented, resolver)).toBeUndefined();
  expect(equivalentTerminals(presented, final, symbols)).toBe(true);
  expect(floatingPins(final, symbols)).toHaveLength(0);
  expect(missingConnections(final, symbols)).toBe(0);
  expect(seriesRcAlignment(final, symbols)).toEqual({
    opportunities: 2,
    aligned: 2,
  });
  return { final, symbols };
}

// These offsets come from #204 running the same fresh Cell via the editor
// worker. The neutral fixture already had two short wires; the bent fixture
// had R1/C1 at one bend and nine grids, and an untouched R2/C2 pin contact.
it.each([
  {
    filename: "parallel-rc.cir",
    anchors: [
      ["R1", -40, -30],
      ["C1", -40, 30],
      ["R2", -90, -30],
      ["C2", -90, 30],
    ],
    spacing: 6,
  },
  {
    filename: "bent-parallel-rc.cir",
    anchors: [
      ["R2", -60, -40],
      ["C2", -60, 0],
    ],
    spacing: 4,
  },
] as const)(
  "retains the readable twin after the editor imports $filename",
  async ({ filename, anchors, spacing }) => {
    const { final, symbols } = await editorDrawing(filename);
    const pose = (id: string) =>
      final.instances.find((i) => i.id === id)!.placement!;
    const host = pose("R3").position;
    for (const [id, dx, dy] of anchors)
      expect(pose(id)).toEqual({
        position: { x: host.x + dx, y: host.y + dy },
        rotation: 0,
        mirror: "none",
      });
    expect(seriesRcReading(final, symbols).branches).toMatchObject([
      { resistor: "R1", bends: 0, spacingGrid: spacing },
      { resistor: "R2", bends: 0, spacingGrid: spacing },
    ]);
    expect(auditRouting(final, symbols)).toMatchObject({
      crossings: 0,
      bends: 1,
      unsafeProblems: [],
    });
  },
  30_000,
);

// Full default-worker replay and save/reopen took 48 s on the Linux CI runner.
it("keeps the matched RC and the output port when the editor repairs the other RC", async () => {
  const { final, symbols } = await editorDrawing("cross-output-rc.cir");
  const pose = (id: string) =>
    final.instances.find((i) => i.id === id)?.placement;
  const supply = final.netlist!.terminals.find((t) => t.name === "VDD")!;
  expect(
    final.instances.find((i) => supply.interfaceInstanceIds.includes(i.id))
      ?.symbolId,
  ).toBe("vdd-port");
  const output = final.netlist!.terminals.find((t) => t.name === "outN")!;
  // #204 in netlist mode had one R1/C1 bend over 19 grids. R2/C2 and
  // outN retain their poses relative to each other, including pin facing.
  const port = pose(output.interfaceInstanceIds[0]!)!;
  expect(port).toMatchObject({ rotation: 90, mirror: "horizontal" });
  expect(pose("R2")).toEqual({
    position: { x: port.position.x - 100, y: port.position.y - 100 },
    rotation: 270,
    mirror: "none",
  });
  expect(pose("C2")).toEqual({
    position: { x: port.position.x - 30, y: port.position.y - 100 },
    rotation: 90,
    mirror: "horizontal",
  });
  expect(seriesRcReading(final, symbols).branches).toMatchObject([
    { resistor: "R1", bends: 0, spacingGrid: 4 },
    { resistor: "R2", bends: 0, spacingGrid: 7 },
  ]);
  expect(
    diagnoseVisualQuality(final, symbols).filter(
      (d) => d.code === "VISUAL_TERMINAL_DEPARTURE",
    ),
  ).toEqual([]);
  expect(auditRouting(final, symbols)).toMatchObject({
    crossings: 0,
    bends: 5,
    unsafeProblems: [],
  });
}, 90_000);

it("retains the eight-grid reference when the plain planner receives the parallel RC drawing", async () => {
  const { project, source } = await importFixture("parallel-rc.cir");
  const resolver = createProjectSymbolResolver(project, builtInSymbols);
  const plan = planAutoLayout(source, resolver, {
    search: defaultLayoutSearch(source),
  });
  const replay = preview(source, resolver, plan.edits);
  if (!replay.ok) throw Error(JSON.stringify(replay.diagnostics));
  const final = replay.document;
  const pose = (id: string) =>
    final.instances.find((i) => i.id === id)!.placement!;
  const host = pose("R3").position;
  expect(pose("R1")).toMatchObject({
    position: { x: host.x - 60, y: host.y - 30 },
    rotation: 0,
    mirror: "none",
  });
  expect(pose("C1")).toMatchObject({
    position: { x: host.x - 60, y: host.y + 50 },
    rotation: 0,
    mirror: "none",
  });
  expect(seriesRcReading(final, resolver).branches).toMatchObject([
    { resistor: "R1", bends: 0, spacingGrid: 8 },
    { resistor: "R2", bends: 0, spacingGrid: 8 },
  ]);
  expect(auditRouting(final, resolver)).toMatchObject({
    crossings: 0,
    bends: 0,
    unsafeProblems: [],
  });
}, 30_000);
