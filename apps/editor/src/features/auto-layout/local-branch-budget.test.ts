import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { defaultLayoutSearch, planAutoLayout } from "@icm/auto-layout";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import * as rc from "../../../../../packages/auto-layout/src/series-rc-layout.js";
import { preview } from "../../../../../packages/auto-layout/src/transaction.js";
import { importNetlistProject } from "./netlist-import.test-support";

async function withExtraBranches(file: string, branches: string) {
  const netlist = readFileSync(
    new URL("./fixtures/" + file, import.meta.url),
    "utf8",
  ).replace(".ends dut", branches + "\n.ends dut");
  const project = await importNetlistProject(netlist, file);
  return {
    source: project.documents.find((doc) => doc.netlist?.name === "dut")!,
    resolver: createProjectSymbolResolver(project, builtInSymbols),
  };
}

// A third series RC leaves work to do after a successful partial placement.
// Observe the actual finished documents and remaining allowances passed to
// the generator; the spy delegates to the real placement and routing pipeline.
it.each([
  {
    file: "cross-output-rc.cir",
    resistor: "inN",
    capacitor: "outN",
    alignedBefore: [0, 2],
    limits: [3, 4],
  },
  {
    file: "bent-parallel-rc.cir",
    resistor: "a",
    capacitor: "d",
    alignedBefore: [1, 2],
    limits: [4, 2],
  },
])(
  "bounds the RC phases when importing $file with one additional branch",
  async ({ file, resistor, capacitor, alignedBefore, limits }) => {
    const { source, resolver } = await withExtraBranches(
      file,
      `R6 ${resistor} aux 3k\nC3 aux ${capacitor} 2p`,
    );
    const seats = vi.spyOn(rc, "seriesRcPlacements");
    try {
      const plan = planAutoLayout(source, resolver, {
        search: defaultLayoutSearch(source),
        presentation: "netlist",
      });
      expect(
        seats.mock.calls.map(
          ([doc, symbols]) => rc.seriesRcAlignment(doc, symbols).aligned,
        ),
      ).toEqual(alignedBefore);
      expect(seats.mock.calls.map(([, , remaining]) => remaining)).toEqual(
        limits,
      );
      const applied = preview(source, resolver, plan.edits);
      expect(applied.ok).toBe(true);
      if (applied.ok) {
        const final = rc.seriesRcAlignment(applied.document, resolver);
        expect(final.opportunities).toBe(3);
        expect(final.aligned).toBeGreaterThanOrEqual(2);
      }
    } finally {
      seats.mockRestore();
    }
  },
  // This checks how many RC candidates were tried. Full-suite Linux CI
  // took 94 s to complete the cross-output replay with the extra branch.
  150_000,
);

it("spends the remaining mixed RC trials on an ungrouped authored redraw", async () => {
  // A second pair of parallel branches gives the netlist planner three
  // aligned RCs. Opening that finished drawing takes the authored repair
  // path before the global redraw falls back to one aligned branch.
  const { source, resolver } = await withExtraBranches(
    "bent-parallel-rc.cir",
    "R6 a aux 3k\nC3 aux b 2p\nR8 a aux2 7k\nC4 aux2 b 5p",
  );
  const first = planAutoLayout(source, resolver, {
    search: defaultLayoutSearch(source),
    presentation: "netlist",
  });
  const replay = preview(source, resolver, first.edits);
  expect(replay.ok).toBe(true);
  if (!replay.ok) return;
  const drawing = replay.document;
  expect(drawing.layoutGroups).toEqual([]);
  expect(rc.seriesRcAlignment(drawing, resolver)).toEqual({
    opportunities: 4,
    aligned: 3,
  });

  const seats = vi.spyOn(rc, "seriesRcPlacements");
  try {
    const redraw = planAutoLayout(drawing, resolver, {
      search: defaultLayoutSearch(drawing),
    });
    expect(seats.mock.calls[0]?.[0]).toBe(drawing);
    expect(seats.mock.results[0]?.value).toHaveLength(2);
    expect(
      seats.mock.calls.map(([doc, symbols, remaining]) => [
        rc.seriesRcAlignment(doc, symbols).aligned,
        remaining,
      ]),
    ).toEqual([
      [3, 4],
      [1, 2],
    ]);
    expect(redraw.diagnostics.filter((d) => d.severity === "error")).toEqual(
      [],
    );
  } finally {
    seats.mockRestore();
  }
}, 90_000);
