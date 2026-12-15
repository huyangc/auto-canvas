import { createEmptyProject, createRoutePath } from "@icm/model";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { expect, it, vi } from "vitest";
import { draftingGroups } from "../src/drafting-groups.js";
import { followDraftingGroups } from "../src/follow-drafting-groups.js";
import { placement } from "../src/geometry.js";
import * as transactions from "../src/transaction.js";
import { compileCircuitV2 } from "../src/v2/motif-compiler.js";
import { connect, makePart, type Part } from "../src/v2/topology-graph.js";
import { constraints } from "../src/v2/topology-constraints.js";
import { preserveNotes } from "../src/v2/topology-notes.js";
import { circuit } from "./document-fixture.js";

const resolver = createProjectSymbolResolver(
  createEmptyProject("guards", "Guards"),
  builtInSymbols,
);

function framed(offset: number, gap: number) {
  const doc = circuit(
    { a: "port", b: "port" },
    { upper: ["a.P"], lower: ["b.P"] },
  );
  const center = { x: offset + gap, y: 0 };
  doc.drafting = {
    objects: [
      {
        id: "frame",
        kind: "rectangle",
        locked: false,
        zIndex: 0,
        anchor: { kind: "free", position: center },
        center,
        width: 80,
        height: 80,
        rotation: 0,
        lineStyle: "solid",
      },
    ],
  };
  for (const [i, instance] of doc.instances.entries()) {
    const y = i ? 20 : -20;
    const netId = i ? "lower" : "upper";
    instance.placement = placement(offset - 150, y);
    const junctionId = "end-" + netId;
    doc.junctions.push({
      id: junctionId,
      netId,
      position: { x: offset - 40, y },
      role: "route-anchor",
    });
    doc.routes.push(
      createRoutePath({
        id: "stub-" + netId,
        netId,
        start: { kind: "terminal", instanceId: instance.id, pinName: "P" },
        end: { kind: "junction", junctionId },
        bends: [],
        modes: ["manual"],
      }),
    );
  }
  return doc;
}

it("matches open wire ends to the source frame after any local caption translation", () => {
  const source = framed(0, 0);
  const prior = framed(100, 0);
  const notes = preserveNotes(prior, resolver, source);
  expect(notes.readable(framed(130, 0))).toBe(true);
  expect(notes.readable(framed(100, 10))).toBe(false);
  // Even if the working drawing was already separated, the source is authoritative.
  const detached = framed(100, 10);
  expect(preserveNotes(detached, resolver, source).readable(detached)).toBe(
    false,
  );
});

it.each([1, 2])(
  "stops a failed joint seat without starting a new preview after replay %i",
  (limit) => {
    const doc = framed(0, 0);
    const groups = draftingGroups(doc, resolver);
    expect(groups[0]?.owner).toBeDefined();
    const base = { edits: [], diagnostics: [], groups: [] };
    const trial = {
      ...base,
      edits: [
        {
          kind: "move_instance" as const,
          instanceId: "missing",
          position: { x: 0, y: 10 },
        },
      ],
    };
    const preview = vi.spyOn(transactions, "preview");
    try {
      const result = followDraftingGroups(
        doc,
        resolver,
        base,
        trial,
        groups,
        undefined,
        () => preview.mock.calls.length >= limit,
      );
      expect(result).toBe(base);
      expect(preview).toHaveBeenCalledTimes(limit);
    } finally {
      preview.mockRestore();
    }
  },
);

it("protects the same centred T when its stem reaches another junction on that net", () => {
  const doc = circuit(
    { a: "resistor", b: "resistor", c: "resistor", d: "resistor" },
    { bus: ["a.1", "b.1", "c.1", "d.1"] },
  );
  const compiled = compileCircuitV2(doc, resolver, { engine: "v2" });
  if ("error" in compiled) throw Error(compiled.error.message);
  const ir = compiled;
  function layout(upper: number, lower: number, shift: number) {
    const top = { x: shift, y: 0 },
      bottom = { x: shift, y: 200 };
    const parts = new Map<string, Part>();
    const lines = [[top, bottom]];
    for (const [id, node, dx] of [
      ["a", top, -100],
      ["b", top, upper],
      ["c", bottom, -100],
      ["d", bottom, lower],
    ] as const) {
      const instance = ir.instances.get(id);
      if (!instance) throw Error("Missing resistor");
      const pin = makePart(instance, placement(0, 0))?.pins.get("1");
      if (!pin) throw Error("Missing pin");
      const end = { x: node.x + dx, y: node.y };
      const part = makePart(instance, placement(end.x - pin.x, end.y - pin.y));
      if (!part) throw Error("Missing placed resistor");
      parts.set(id, part);
      lines.push([node, end]);
    }
    const graph = connect(ir, parts, [
      {
        netId: "bus",
        polylines: lines,
        junctions: [top, bottom],
        octilinear: [],
      },
    ]);
    if (!graph) throw Error("Missing two-tap tree");
    return graph;
  }
  const before = layout(100, 130, 0);
  const guards = constraints(
    ir,
    before,
    {
      tag: "tee",
      placements: new Map([...before.parts].map(([id, p]) => [id, p.at])),
      addedMarkers: [],
      reservedLabelBoxes: [],
      proxyEnergy: 0,
    },
    resolver,
  );
  expect(guards.leads(layout(100, 130, 70))).toBe(true);
  expect(guards.leads(layout(100, 100, 0))).toBe(true);
  expect(guards.leads(layout(130, 100, 0))).toBe(false);
});
