import {
  buildDocumentDerivedContext,
  diagnoseVisualQuality,
} from "@icm/derived";
import { routeEndpoints } from "@icm/model";
import { expect, it } from "vitest";
import { defaultLayoutSearch, planAutoLayout } from "@icm/auto-layout";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { seriesRcReading } from "../../../../../packages/auto-layout/src/series-rc-reading.js";
import { auditRouting } from "../../../../../packages/auto-layout/src/routing-audit.js";
import { preview } from "../../../../../packages/auto-layout/src/transaction.js";
import { editorDrawing, importFixture } from "./matched-rc.test-support";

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
it("preserves the matched RC pose and gives its output port a straight lead", async () => {
  const { final, symbols } = await editorDrawing("cross-output-rc.cir");
  const pose = (id: string) =>
    final.instances.find((i) => i.id === id)?.placement;
  const supply = final.netlist!.terminals.find((t) => t.name === "VDD")!;
  expect(
    final.instances.find((i) => supply.interfaceInstanceIds.includes(i.id))
      ?.symbolId,
  ).toBe("vdd-port");
  const output = final.netlist!.terminals.find((t) => t.name === "outN")!;
  // Anchor the already-readable RC to its unchanged load. The port can
  // occupy a different station on the same output net.
  const load = pose("I2")!.position;
  expect(pose("R2")).toEqual({
    position: { x: load.x + 80, y: load.y },
    rotation: 270,
    mirror: "none",
  });
  expect(pose("C2")).toEqual({
    position: { x: load.x + 150, y: load.y },
    rotation: 90,
    mirror: "horizontal",
  });
  const ctx = buildDocumentDerivedContext(final, symbols);
  const leads = ctx.routesByNetId
    .get(output.netId)!
    .filter((route) =>
      routeEndpoints(route).some(
        (e) =>
          e.kind === "terminal" &&
          output.interfaceInstanceIds.includes(e.instanceId),
      ),
    );
  expect(leads).toHaveLength(1);
  const points = ctx.routingGeometry.routes.get(leads[0]!.id)!.centerline;
  expect(points).toHaveLength(2);
  const [a, b] = [points[0]!, points[1]!];
  expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeLessThanOrEqual(
    3 * final.presentation.grid,
  );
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
    bends: 3,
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
