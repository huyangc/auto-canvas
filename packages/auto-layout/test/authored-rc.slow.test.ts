import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { it, expect, vi } from "vitest";
import { createRoutePath, routeEnd } from "@icm/model";
import { rebuildRoutePath } from "@icm/edit-engine";
import { placement } from "../src/geometry.js";
import { circuit } from "./document-fixture.js";
import { parseProject } from "@icm/project-protocol";
import {
  builtInSymbols,
  createProjectSymbolResolver,
  InMemorySymbolResolver,
} from "@icm/symbols";
import * as finalDrafting from "../src/drafting-interface.js";
import * as rcSeats from "../src/series-rc-layout.js";
import type { AutoLayoutResult } from "../src/types.js";
import { defaultLayoutSearch, planAutoLayout } from "../src/index.js";
import { equivalentTerminals, preview } from "../src/transaction.js";
import {
  auditRouting,
  floatingPins,
  missingConnections,
} from "../src/routing-audit.js";
import { seriesRcReading } from "../src/series-rc-reading.js";
import { sourceRcGroupsUntouched } from "../src/series-rc-source.js";

// A controlled edit of the #204 compensated-amplifier project. The complete
// input already has four recognized transistor groups and one straight RC.
// A fresh global redraw alone loses that side and produces two bent traces.
function authored() {
  const bytes = readFileSync(
    new URL("./fixtures/authored-mixed-rc.icproj.json.gz", import.meta.url),
  );
  const project = parseProject(gunzipSync(bytes).toString("utf8"));
  return {
    doc: project.documents.find((d) => d.netlist?.name === "dut")!,
    resolver: createProjectSymbolResolver(project, builtInSymbols),
  };
}

it.each(["1k", "1000"])(
  "keeps persisted groups and the left RC when the right resistance reads %s",
  (value) => {
    const { doc, resolver } = authored();
    doc.instances.find((i) => i.id === "R1")!.netlist!.parameters.value = "1k";
    doc.instances.find((i) => i.id === "R2")!.netlist!.parameters.value = value;
    const read = (d: typeof doc) =>
      seriesRcReading(d, resolver).branches.map((b) => [
        b.resistor,
        b.bends,
        b.spacingGrid,
      ]);
    expect(read(doc)).toEqual([
      ["R1", 0, 6],
      ["R2", 1, 6],
    ]);
    const plan = planAutoLayout(doc, resolver, {
      search: defaultLayoutSearch(doc),
    });
    expect(plan.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    const replay = preview(doc, resolver, plan.edits);
    expect(replay.ok).toBe(true);
    if (!replay.ok) return;
    const after = replay.document;
    expect(read(after)).toEqual([
      ["R1", 0, 6],
      ["R2", 0, 6],
    ]);
    const relativePose = (d: typeof doc, id: string) => {
      const p = d.instances.find((i) => i.id === id)!.placement!;
      const host = d.instances.find((i) => i.id === "M3")!.placement!.position;
      return [
        p.position.x - host.x,
        p.position.y - host.y,
        p.rotation,
        p.mirror,
      ];
    };
    for (const id of ["R1", "C1"])
      expect(relativePose(after, id)).toEqual(relativePose(doc, id));
    expect(after.layoutGroups).toEqual(doc.layoutGroups);
    expect(auditRouting(after, resolver).crossings).toBeLessThanOrEqual(
      auditRouting(doc, resolver).crossings,
    );
    expect(auditRouting(after, resolver).unsafeProblems).toEqual([]);
    expect(floatingPins(after, resolver)).toEqual([]);
    expect(missingConnections(after, resolver)).toBe(0);
    expect(equivalentTerminals(doc, after, resolver)).toBe(true);
  },
  300_000,
);

it("requires matching unlocked group IDs, kinds and membership for source repair", () => {
  const { doc, resolver } = authored();
  expect(sourceRcGroupsUntouched(doc, resolver)).toBe(true);
  const group = doc.layoutGroups[0]!;
  for (const replacement of [
    { ...group, locked: true },
    { ...group, kind: "custom" as const },
    { ...group, id: "unrecognized" },
    { ...group, objectIds: ["R1", group.objectIds[1]!] },
    { ...group, objectIds: [group.objectIds[0]!, group.objectIds[0]!] },
  ])
    expect(
      sourceRcGroupsUntouched(
        { ...doc, layoutGroups: [replacement] },
        resolver,
      ),
    ).toBe(false);
});

it.each([0, 2])(
  "keeps the authored drawing if the search deadline expires after %i checks",
  (checks) => {
    const { doc, resolver } = authored();
    const search = { ...defaultLayoutSearch(doc), deadline: 5 };
    let reads = 0;
    const clock = vi
      .spyOn(Date, "now")
      .mockImplementation(() => (++reads > checks ? 10 : 0));
    try {
      const plan = planAutoLayout(doc, resolver, { search });
      expect(plan.edits).toEqual([]);
      expect(plan.diagnostics.filter((d) => d.severity === "error")).toEqual(
        [],
      );
    } finally {
      clock.mockRestore();
    }
  },
);

it.each(["leg", "annotation"] as const)(
  "reports an authored route %s lock under default and exhausted searches",
  (lock) => {
    const { doc, resolver } = authored();
    const route = doc.routes[0]!;
    const leg = route.legs[0]!;
    if (lock === "leg") leg.mode = "locked";
    else
      doc.annotations.push({
        id: "locked-route-name",
        kind: "net-label",
        netId: route.netId,
        binding: { kind: "net-name", netId: route.netId },
        anchor: {
          kind: "route",
          routeId: route.id,
          legId: leg.id,
          direction: "forward",
          orientation: "horizontal",
          t: 0.5,
          normalOffset: 0,
          fallbackPosition: { x: 0, y: 0 },
        },
        rotation: 0,
        alignment: "middle",
        locked: true,
      });
    for (const extra of [{}, { deadline: 0 }]) {
      const plan = planAutoLayout(doc, resolver, {
        search: { ...defaultLayoutSearch(doc), ...extra },
      });
      expect(plan).toMatchObject({
        edits: [],
        diagnostics: [
          expect.objectContaining({ rule: "R2", severity: "error" }),
        ],
      });
    }
  },
  30_000,
);

it.each([
  "planner error",
  "invalid replay",
  "floating wire",
  "changed terminal partition",
  "wire through component",
  "valid redraw",
] as const)(
  "checks the authored fallback after a %s at final processing",
  (kind) => {
    const doc = circuit(
      { ra: "resistor", ca: "capacitor", rb: "resistor", cb: "capacitor" },
      {
        upper: ["ra.1", "rb.1"],
        lower: ["ca.2", "cb.2"],
        a: ["ra.2", "ca.1"],
        b: ["rb.2", "cb.1"],
      },
    );
    for (const i of doc.instances)
      i.placement = placement(
        i.id.endsWith("a") ? 100 : 300,
        i.id.startsWith("r") ? 100 : 170,
      );
    for (const net of doc.nets) {
      const [a, b] = net.terminals;
      const bends =
        net.id === "b"
          ? [
              { x: 320, y: 120 },
              { x: 320, y: 150 },
            ]
          : [];
      doc.routes.push(
        createRoutePath({
          id: "wire-" + net.id,
          netId: net.id,
          start: { kind: "terminal", ...a! },
          end: { kind: "terminal", ...b! },
          bends,
          modes: [...bends.map(() => "manual" as const), "manual"],
        }),
      );
    }
    const resolver = new InMemorySymbolResolver(builtInSymbols);
    // Exercise the public fallback path with no viable local candidate.
    // Supply the final processor's result to isolate its delivery boundary.
    const result: AutoLayoutResult = { edits: [], groups: [], diagnostics: [] };
    if (kind === "planner error")
      result.diagnostics.push({
        code: "AUTO_LAYOUT_RULE_UNSATISFIED",
        severity: "error",
        rule: "R10",
        message: "Could not redraw",
      });
    if (kind === "invalid replay")
      result.edits.push({
        kind: "remove_route_geometry",
        routeId: "no-such-route",
      });
    if (kind === "floating wire")
      result.edits.push({
        kind: "remove_route_geometry",
        routeId: "wire-upper",
      });
    if (kind === "changed terminal partition") {
      result.edits.push(
        { kind: "merge_nets", targetNetId: "upper", sourceNetId: "lower" },
        {
          kind: "set_route_path",
          route: createRoutePath({
            id: "bridge",
            netId: "upper",
            start: { kind: "terminal", instanceId: "ra", pinName: "1" },
            end: { kind: "terminal", instanceId: "ca", pinName: "2" },
            bends: [
              { x: 50, y: 80 },
              { x: 50, y: 190 },
            ],
            modes: ["manual", "manual", "manual"],
          }),
        },
      );
      const probe = preview(doc, resolver, result.edits);
      expect(probe.ok).toBe(true);
      if (probe.ok) {
        expect(floatingPins(probe.document, resolver)).toEqual([]);
        expect(missingConnections(probe.document, resolver)).toBe(0);
        expect(equivalentTerminals(doc, probe.document, resolver)).toBe(false);
      }
    }
    if (kind === "wire through component" || kind === "valid redraw") {
      const route = doc.routes.find(
        (r) => r.netId === (kind === "valid redraw" ? "b" : "upper"),
      )!;
      const bends =
        kind === "valid redraw"
          ? []
          : [
              { x: 80, y: 80 },
              { x: 80, y: 170 },
              { x: 280, y: 170 },
              { x: 280, y: 80 },
            ];
      result.edits.push({
        kind: "set_route_path",
        route: rebuildRoutePath(route, route.start, routeEnd(route), bends, [
          ...bends.map(() => "manual" as const),
          "manual",
        ]),
      });
      const probe = preview(doc, resolver, result.edits);
      if (!probe.ok) throw Error(JSON.stringify(probe.diagnostics));
      if (kind === "valid redraw")
        expect(seriesRcReading(probe.document, resolver).totalBends).toBe(0);
      else
        expect(
          auditRouting(probe.document, resolver).unsafeProblems.length,
        ).toBeGreaterThan(0);
    }
    const local = vi.spyOn(rcSeats, "seriesRcPlacements").mockReturnValue([]);
    const search = new AbortController();
    const finished = vi
      .spyOn(finalDrafting, "preserveDraftingInterfaces")
      .mockImplementation(() => {
        // Leave this exact result for the final gate, without another reroute.
        search.abort();
        return result;
      });
    try {
      const plan = planAutoLayout(doc, resolver, {
        search: {
          ...defaultLayoutSearch(doc),
          evaluations: 1,
          signal: search.signal,
        },
      });
      expect(local).toHaveBeenCalled();
      expect(finished).toHaveBeenCalled();
      if (kind === "valid redraw") expect(plan).toEqual(result);
      else expect(plan).toEqual({ edits: [], groups: [], diagnostics: [] });
    } finally {
      local.mockRestore();
      finished.mockRestore();
    }
  },
  30000,
);

it("surfaces an authored group's ownership conflict before fallback", () => {
  const { doc, resolver } = authored();
  doc.layoutGroups = [
    { ...doc.layoutGroups[0]!, kind: "custom", objectIds: ["R1", "R2"] },
  ];
  expect(sourceRcGroupsUntouched(doc, resolver)).toBe(false);
  const plan = planAutoLayout(doc, resolver, {
    search: { ...defaultLayoutSearch(doc), evaluations: 1 },
  });
  expect(plan).toMatchObject({
    edits: [],
    diagnostics: expect.arrayContaining([
      expect.objectContaining({ rule: "R5", severity: "error" }),
    ]),
  });
}, 30_000);
