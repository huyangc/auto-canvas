import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { it, expect, vi } from "vitest";
import { parseProject } from "@icm/project-protocol";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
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
