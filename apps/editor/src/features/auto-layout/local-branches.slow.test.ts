import { readFileSync } from "node:fs";
import {
  buildDocumentDerivedContext,
  buildEndpointObjectLookup,
  resolveEndpointConnection,
  createLabelClearanceContext,
  visibleInstanceBounds,
  diagnoseLabelClearance,
} from "@icm/derived";
import { routeEndpoints } from "@icm/model";
import { expect, it, vi } from "vitest";
import { defaultLayoutSearch, planAutoLayout } from "@icm/auto-layout";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { netlistSymmetry } from "../../../../../packages/auto-layout/src/readability-netlist-symmetry.js";
import { parallelWireClearance } from "../../../../../packages/auto-layout/src/parallel-wire-clearance.js";
import { straightTrace } from "../../../../../packages/auto-layout/src/readability-tasks.js";
import { readingProfile } from "../../../../../packages/auto-layout/src/reading-profile.js";
import { auditRouting } from "../../../../../packages/auto-layout/src/routing-audit.js";
import { seriesRcReading } from "../../../../../packages/auto-layout/src/series-rc-reading.js";
import * as rcLayouts from "../../../../../packages/auto-layout/src/series-rc-layout.js";
import { planAutoLayout as planWithLimit } from "../../../../../packages/auto-layout/src/auto-layout.js";

import {
  equivalentTerminals,
  preview,
} from "../../../../../packages/auto-layout/src/transaction.js";
import { editorDrawing, importFixture } from "./matched-rc.test-support";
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
      expect(rcLayouts.seriesRcAlignment(final, resolver)).toEqual({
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
    crossings: 9,
    bends: 9,
    symmetry: 2,
  },
  {
    input: "extended_18.cir",
    fixture: "extended_18.cir",
    crossings: 7,
    bends: 9,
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
    const ctx = buildDocumentDerivedContext(final, symbols);
    const terminal = (name: string) =>
      final.netlist!.terminals.find((t) => t.name === name)!;
    if (input === "extended_18.cir") {
      expect(
        parallelWireClearance(final, symbols).closeOverlapGrid,
      ).toBeLessThanOrEqual(49);
      const at = (id: string) => ctx.instancesById.get(id)!.placement!.position;
      const left = at("M1"),
        right = at("M2"),
        tail = at("I1");
      const grid = final.presentation.grid;
      expect(left.y).toBe(right.y);
      expect((left.x + right.x) / 2).toBe(tail.x);
      expect(Math.abs(right.x - left.x)).toBeLessThan(26 * grid);
      expect(Math.abs(tail.y - left.y)).toBeLessThanOrEqual(10 * grid);
      const lookup = buildEndpointObjectLookup(final);
      for (const [resistor, transistor] of [
        ["R1", "M1"],
        ["R2", "M2"],
      ] as const) {
        const tip = (instanceId: string, pinName: string) =>
          resolveEndpointConnection(
            final,
            symbols,
            { kind: "terminal", instanceId, pinName },
            lookup,
          )!.contactPoint;
        const a = tip(resistor, "1"),
          b = tip(transistor, "G");
        const net = final.nets.find((n) =>
          n.terminals.some(
            (t) => t.instanceId === transistor && t.pinName === "G",
          ),
        )!;
        expect(
          straightTrace(
            a,
            b,
            final.routes.filter((r) => r.netId === net.id),
            final,
            symbols,
            lookup,
          ),
        ).toBe(true);
        expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeLessThanOrEqual(3 * grid);
      }
      const labels = createLabelClearanceContext(final, symbols);
      const symbolsOnSheet = visibleInstanceBounds(final, symbols);
      const portBody = (name: string) =>
        symbolsOnSheet.find((s) =>
          terminal(name).interfaceInstanceIds.includes(s.id),
        )!.bounds;
      for (const [name, host] of [
        ["Vin1", "C1"],
        ["Vin2", "C2"],
      ] as const) {
        const port = terminal(name);
        const caption = labels.visible.find(
          (a) =>
            a.binding?.kind === "cell-terminal-name" &&
            a.binding.terminalId === port.id,
        )!;
        const ink = labels.measure(caption).inkBounds;
        const distance = (box: typeof ink) =>
          Math.hypot(
            ink.x + ink.width / 2 - box.x - box.width / 2,
            ink.y + ink.height / 2 - box.y - box.height / 2,
          );
        expect(distance(portBody(name))).toBeLessThan(
          distance(portBody(name === "Vin1" ? "Vin2" : "Vin1")),
        );
        const routes = ctx.routesByNetId.get(port.netId)!;
        expect(routes).toHaveLength(1);
        const route = routes[0]!;
        expect(
          routeEndpoints(route)
            .map((e) => e.kind === "terminal" && e.instanceId)
            .sort(),
        ).toEqual([port.interfaceInstanceIds[0], host].sort());
        expect(
          ctx.routingGeometry.routes.get(route.id)!.centerline,
        ).toHaveLength(2);
      }
    } else {
      // Measure the output wire against each private RC wire separately.
      // A perpendicular local takeoff may have no shared horizontal run.
      const horizontalRuns = (net: string) =>
        ctx.routesByNetId.get(net)!.flatMap((r) =>
          ctx.routingGeometry.routes
            .get(r.id)!
            .segments.filter((s) => s.from.y === s.to.y)
            .map((s) => ({
              y: s.from.y,
              lo: Math.min(s.from.x, s.to.x),
              hi: Math.max(s.from.x, s.to.x),
            })),
        );
      const x = (id: string) =>
        final.instances.find((i) => i.id === id)!.placement!.position.x;
      // Follow the gate nets through the input pair to the two output gates.
      // Either mirror image is valid, but both RCs must stay on their own side.
      const leftToRight = Math.sign(x("M8") - x("M1"));
      for (const input of ["M3", "M4", "M5", "M6"]) {
        for (const device of ["M1", "C1", "R1"])
          expect((x(input) - x(device)) * leftToRight).toBeGreaterThan(0);
        for (const device of ["M8", "C2", "R2"])
          expect((x(device) - x(input)) * leftToRight).toBeGreaterThan(0);
      }
      const lookup = buildEndpointObjectLookup(final);
      const outputRoutes = final.routes.filter(
        (r) => r.netId === terminal("OUTP").netId,
      );
      const tip = (instanceId: string, pinName: string) =>
        resolveEndpointConnection(
          final,
          symbols,
          { kind: "terminal", instanceId, pinName },
          lookup,
        )!.contactPoint;
      for (const [cap, driver] of [
        ["C1", "M1"],
        ["C2", "M8"],
      ] as const) {
        const a = tip(cap, "2");
        const b = tip(driver, "D");
        expect(straightTrace(a, b, outputRoutes, final, symbols, lookup)).toBe(
          true,
        );
        expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeLessThanOrEqual(
          3 * final.presentation.grid,
        );
      }
      expect(parallelWireClearance(final, symbols).closeOverlapGrid).toBe(0);
      const capacitorIds = new Set(branches.map((b) => b.capacitor));
      const captions = new Set(
        final.annotations
          .filter(
            (a) =>
              a.binding?.kind === "instance-reference" &&
              capacitorIds.has(a.binding.instanceId),
          )
          .map((a) => a.id),
      );
      expect(captions.size).toBe(2);
      expect(
        diagnoseLabelClearance(final, symbols).filter(
          (d) =>
            d.code === "VISUAL_LABEL_CLEARANCE" &&
            captions.has(d.objectIds[0]!),
        ),
      ).toEqual([]);
      const output = horizontalRuns(terminal("OUTP").netId);
      for (const { junction } of branches) {
        const gaps = horizontalRuns(junction).flatMap((rc) =>
          output
            .filter(
              (wire) => Math.min(rc.hi, wire.hi) > Math.max(rc.lo, wire.lo),
            )
            .map((wire) => Math.abs(rc.y - wire.y) / final.presentation.grid),
        );
        for (const gap of gaps) expect(gap).toBeGreaterThanOrEqual(2);
      }
    }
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

it.each(["deadline", "abort"] as const)(
  "retains the ordinary RC repair if the optional port search stops (%s)",
  async (stop) => {
    const { project, source } = await importFixture("extended_18.cir");
    const resolver = createProjectSymbolResolver(project, builtInSymbols);
    const controller = new AbortController();
    const clock = vi.spyOn(Date, "now").mockReturnValue(0);
    const planPorts = rcLayouts.planSeriesRcPorts;
    let candidates = 0;
    const proposals = vi
      .spyOn(rcLayouts, "planSeriesRcPorts")
      .mockImplementation((...args) => {
        const candidate = planPorts(...args);
        // On this input the second ordinary RC seat is the first viable one.
        // Stop at the start of its optional port reroute, without wall-clock timing.
        if (candidate && ++candidates === 2) {
          if (stop === "abort") controller.abort();
          else clock.mockReturnValue(5000);
        }
        return candidate;
      });
    try {
      const plan = planWithLimit(source, resolver, {
        presentation: "netlist",
        search: {
          ...defaultLayoutSearch(source),
          ...(stop === "deadline"
            ? { deadline: 5000 }
            : { signal: controller.signal }),
        },
      });
      expect(candidates).toBe(2);
      expect(plan.diagnostics.filter((d) => d.severity === "error")).toEqual(
        [],
      );
      const applied = preview(source, resolver, plan.edits);
      expect(applied.ok).toBe(true);
      if (!applied.ok) return;
      expect(rcLayouts.seriesRcAlignment(applied.document, resolver)).toEqual({
        opportunities: 2,
        aligned: 2,
      });
      expect(
        seriesRcReading(applied.document, resolver).branches.map((b) => [
          b.bends,
          b.spacingGrid,
        ]),
      ).toEqual([
        [0, 6],
        [0, 6],
      ]);
    } finally {
      proposals.mockRestore();
      clock.mockRestore();
    }
  },
  300_000,
);
