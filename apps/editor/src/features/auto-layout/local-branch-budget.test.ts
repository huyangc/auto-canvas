import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { defaultLayoutSearch, planAutoLayout } from "@icm/auto-layout";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import * as rc from "../../../../../packages/auto-layout/src/series-rc-layout.js";
import { preview } from "../../../../../packages/auto-layout/src/transaction.js";
import { importNetlistProject } from "./netlist-import.test-support";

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
    const netlist = readFileSync(
      new URL("./fixtures/" + file, import.meta.url),
      "utf8",
    ).replace(
      ".ends dut",
      `R6 ${resistor} aux 3k\nC3 aux ${capacitor} 2p\n.ends dut`,
    );
    const project = await importNetlistProject(netlist, file);
    const source = project.documents.find(
      (doc) => doc.netlist?.name === "dut",
    )!;
    const resolver = createProjectSymbolResolver(project, builtInSymbols);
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
  90_000,
);
