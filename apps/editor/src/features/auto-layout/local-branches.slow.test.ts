import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { defaultLayoutSearch, planAutoLayout } from "@icm/auto-layout";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { netlistSymmetry } from "../../../../../packages/auto-layout/src/readability-netlist-symmetry.js";
import { readingProfile } from "../../../../../packages/auto-layout/src/reading-profile.js";
import { auditRouting } from "../../../../../packages/auto-layout/src/routing-audit.js";
import { seriesRcReading } from "../../../../../packages/auto-layout/src/series-rc-reading.js";
import { seriesRcAlignment } from "../../../../../packages/auto-layout/src/series-rc-layout.js";
import {
  equivalentTerminals,
  preview,
} from "../../../../../packages/auto-layout/src/transaction.js";
import { editorDrawing } from "./matched-rc.test-support";
import { importNetlistProject } from "./netlist-import.test-support";

// Exercise the editor importer, default search budget, finalist selection and
// applied edits together. The proposal-only tests cannot catch a finalist
// silently losing straight wires or falling back to its original placement.
it.each([
  ["compensated-amplifier", "extended_23"],
  ["folded-ota", "extended_24"],
] as const)(
  "keeps the finished local branches on %s",
  async (name, id) => {
    const text = readFileSync(
      new URL(`./fixtures/${name}.cir`, import.meta.url),
      "utf8",
    );
    const project = await importNetlistProject(text, id + ".cir", (model) => {
      const type = model.toLowerCase();
      return type === "nmos" || type === "pmos" ? type : null;
    });
    const source = project.documents.find(
      (doc) => doc.netlist?.name === "dut",
    )!;
    const resolver = createProjectSymbolResolver(project, builtInSymbols);
    const plan = planAutoLayout(source, resolver, {
      search: defaultLayoutSearch(source),
    });
    expect(plan.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    const applied = preview(source, resolver, plan.edits);
    expect(applied.ok).toBe(true);
    if (!applied.ok) return;
    const final = applied.document;
    expect(equivalentTerminals(source, final, resolver)).toBe(true);
    const audit = auditRouting(final, resolver);
    expect(audit.unsafeProblems).toEqual([]);
    expect(audit.crossings).toBeLessThanOrEqual(
      name === "compensated-amplifier" ? 15 : 13,
    );
    if (name === "compensated-amplifier") {
      // #205 already solves this input through the plain planning entry point.
      expect(audit.bends).toBeLessThanOrEqual(27);
      expect(
        readingProfile(final, resolver).signalCrossings,
      ).toBeLessThanOrEqual(9);
      expect(seriesRcAlignment(final, resolver)).toEqual({
        opportunities: 2,
        aligned: 2,
      });
    } else {
      expect(readingProfile(final, resolver).branchTracing).toEqual({
        opportunities: 4,
        violations: 0,
      });
    }
  },
  300_000,
);

// #205 needed its second ordinary candidate on extended_18. An early
// reflected candidate displaced it and lengthened both straight traces.
it.each([
  {
    input: "extended_23.cir",
    fixture: "compensated-amplifier.cir",
    crossings: 21,
    bends: 29,
    symmetry: 2,
  },
  {
    input: "extended_18.cir",
    fixture: "extended_18.cir",
    crossings: 12,
    bends: 21,
    symmetry: 0,
  },
])(
  "draws both RC branches from the raw editor netlist $input",
  async ({ input, fixture, crossings, bends, symmetry }) => {
    const { final, symbols } = await editorDrawing(fixture, input);
    const { branches } = seriesRcReading(final, symbols);
    expect(
      branches.map(({ resistor, capacitor, bends }) => [
        resistor,
        capacitor,
        bends,
      ]),
    ).toEqual([
      ["R1", "C1", 0],
      ["R2", "C2", 0],
    ]);
    for (const branch of branches)
      expect(branch.spacingGrid).toBeLessThanOrEqual(6);
    const audit = auditRouting(final, symbols);
    expect(audit.unsafeProblems).toEqual([]);
    expect(audit.crossings).toBeLessThanOrEqual(crossings);
    expect(audit.bends).toBeLessThanOrEqual(bends);
    expect(netlistSymmetry(final, symbols).violations).toBeLessThanOrEqual(
      symmetry,
    );
  },
  300_000,
);
