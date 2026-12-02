import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { defaultLayoutSearch, planAutoLayout } from "@icm/auto-layout";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { seriesRcReading } from "../../../../../packages/auto-layout/src/series-rc-reading.js";
import { seriesRcAlignment } from "../../../../../packages/auto-layout/src/series-rc-layout.js";
import { auditRouting } from "../../../../../packages/auto-layout/src/routing-audit.js";
import {
  equivalentTerminals,
  preview,
} from "../../../../../packages/auto-layout/src/transaction.js";
import { importNetlistProject } from "./netlist-import.test-support";

// The untouched twin has a short visible wire in the first fixture and a
// facing pin contact in the second. Its offsets from the external load are
// taken from the #204 default drawing.
it.each([
  {
    name: "parallel-rc",
    anchor: [
      ["R1", -60, -30],
      ["C1", -60, 50],
    ],
    spacing: 8,
    bends: 0,
  },
  {
    name: "bent-parallel-rc",
    anchor: [
      ["R2", -60, -40],
      ["C2", -60, 0],
    ],
    spacing: 4,
    bends: 1,
  },
] as const)(
  "preserves the successful twin and finishes $name",
  async ({ name, anchor, spacing, bends }) => {
    const spice = readFileSync(
      new URL(`./fixtures/${name}.cir`, import.meta.url),
      "utf8",
    );
    const project = await importNetlistProject(spice, name + ".cir");
    const source = project.documents.find((d) => d.netlist?.name === "dut")!;
    const resolver = createProjectSymbolResolver(project, builtInSymbols);
    const plan = planAutoLayout(source, resolver, {
      search: defaultLayoutSearch(source),
    });
    expect(plan.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    const replay = preview(source, resolver, plan.edits);
    expect(replay.ok).toBe(true);
    if (!replay.ok) return;
    const final = replay.document;
    const pose = (id: string) =>
      final.instances.find((i) => i.id === id)!.placement!;
    const host = pose("R3").position;
    for (const [id, dx, dy] of anchor) {
      expect(pose(id)).toMatchObject({
        position: { x: host.x + dx, y: host.y + dy },
        rotation: 0,
        mirror: "none",
      });
    }
    expect(seriesRcReading(final, resolver).branches).toMatchObject([
      { resistor: "R1", bends: 0, spacingGrid: spacing },
      { resistor: "R2", bends: 0, spacingGrid: spacing },
    ]);
    expect(seriesRcAlignment(final, resolver)).toEqual({
      opportunities: 2,
      aligned: 2,
    });
    expect(equivalentTerminals(source, final, resolver)).toBe(true);
    expect(auditRouting(final, resolver)).toMatchObject({
      crossings: 0,
      bends,
      unsafeProblems: [],
    });
  },
  30_000,
);
