import { tightGaps } from "../src/drawing-guards.js";
import { drawnSeatWriter } from "../src/net-label-seat.js";
import { alignCaptionLines } from "../src/caption-lines.js";
import { preservesDrawingReflections } from "../src/drawing-ports.js";
import {
  compareLabelReadings,
  captionLines,
  captionMargin,
  separated,
  wiresAtInk,
} from "../src/drawing-labels.js";
import { shortenLeads } from "../src/leading-edge.js";
import { improveSignalTracks, refineDrawing } from "../src/signal-tracks.js";
import {
  createLabelClearanceContext,
  NET_LABEL_INK_ABOVE_WIRE,
  resolveRouteGeometry,
  resolveDraftingTextInkBounds,
  resolveDocumentStyleProfile,
  visibleInstanceBounds,
} from "@icm/derived";
import { clearStruckLabels } from "../src/clear-struck-labels.js";
import {
  MAX_SCHEMATIC_EDITS_PER_TRANSACTION,
  executeTransaction,
  type SchematicEdit,
} from "@icm/edit-engine";
import {
  createEmptyDocument,
  createRoutePath,
  routeEndpoints,
  type Rect,
  type DraftingObject,
  type SchematicDocument,
} from "@icm/model";
import { builtInSymbols, InMemorySymbolResolver } from "@icm/symbols";
import { expect, it } from "vitest";
import {
  checkGate0Integrity,
  computeEnergyV2,
  defaultLayoutSearch,
  planAutoLayout,
} from "../src/index.js";
import { placement } from "../src/geometry.js";
import { ruleTrace, tracePlanning } from "../src/rule-trace.js";
import { portSeatCandidates, portSeatReader } from "../src/place-markers.js";
import type { AutoLayoutOptions } from "../src/types.js";
import { circuit } from "./document-fixture.js";

const resolver = new InMemorySymbolResolver(builtInSymbols);

function draw(document: SchematicDocument, options: AutoLayoutOptions = {}) {
  const result = planAutoLayout(document, resolver, {
    engine: "v2",
    search: { seed: 1, evaluations: 2 },
    ...options,
  });
  expect(
    result.diagnostics.filter(
      (d) => d.severity === "error" || d.code === "AUTO_LAYOUT_V2_FALLBACK",
    ),
  ).toEqual([]);
  const final = apply(document, result.edits);
  expect(checkGate0Integrity(document, final, resolver).reasons).toEqual([]);
  return {
    final,
    details: computeEnergyV2(final, resolver).details,
  };
}

function apply(document: SchematicDocument, edits: SchematicEdit[]) {
  const tx = executeTransaction(
    document,
    {
      transactionId: "draw",
      actor: { kind: "agent", id: "test" },
      documentId: document.id,
      expectedRevision: document.revision,
      edits,
    },
    { symbolResolver: resolver },
  );
  expect(tx.applied).toBe(true);
  return tx.document;
}

function twoPorts(document: SchematicDocument) {
  document.netlist = {
    name: "signals",
    formalParameters: [],
    terminals: (["input", "output"] as const).map((direction, i) => ({
      id: "terminal-" + direction,
      name: direction,
      direction,
      netId: i ? "out" : "in",
      interfaceInstanceIds: [direction],
    })),
  };
  return document;
}

it("keeps the intermediate tap on a straight run between two loaded stages", () => {
  const document = twoPorts(
    circuit(
      {
        input: "port",
        output: "port",
        ground: "ground",
        supply: "vdd-port",
        a1: "pmos",
        r1: "resistor",
        b1: "capacitor",
        a2: "pmos",
        r2: "resistor",
        b2: "capacitor",
      },
      {
        gnd: ["ground.0", "r1.1", "b1.2", "r2.1", "b2.2"],
        in: ["input.P", "a1.G"],
        stage1: ["a1.D", "r1.2", "b1.1", "a2.G"],
        out: ["output.P", "a2.D", "r2.2", "b2.1"],
        vdd: ["supply.P", "a1.S", "a2.S"],
      },
    ),
  );
  const { final, details } = draw(document);
  expect(details.crossings).toBe(0);
  expect(details.visibleCorners).toBeLessThanOrEqual(6);
  expect(details.wireLength).toBeLessThanOrEqual(850);
  expect(
    final.routes
      .filter((w) => w.netId === "stage1")
      .every((w) => w.legs.length <= 2),
  ).toBe(true);
}, 15_000);

function feedback() {
  return twoPorts(
    circuit(
      {
        input: "port",
        output: "port",
        ground: "ground",
        a1: "inverter",
        b1: "capacitor",
        f: "resistor",
      },
      {
        gnd: ["ground.0", "b1.2"],
        in: ["input.P", "a1.A", "f.1"],
        out: ["output.P", "a1.Y", "b1.1", "f.2"],
      },
    ),
  );
}

it("centres a lone return symbol under the load without disturbing feedback", () => {
  const { final, details } = draw(feedback());
  const ground = final.instances.find((i) => i.id === "ground")!;
  const load = final.instances.find((i) => i.id === "b1")!;
  expect(ground.placement!.position.x).toBe(load.placement!.position.x);
  expect(final.routes.find((r) => r.netId === "gnd")!.legs).toHaveLength(1);
  expect(details.visibleCorners).toBeLessThanOrEqual(2);
  expect(details.crossings).toBe(0);
});

it("closes spare channels while retaining the straight output and its load", () => {
  const document = twoPorts(
    circuit(
      {
        input: "port",
        output: "port",
        ground: "ground",
        a1: "inverter",
        b1: "resistor",
      },
      {
        gnd: ["ground.0", "b1.2"],
        in: ["input.P", "a1.A"],
        out: ["output.P", "a1.Y", "b1.1"],
      },
    ),
  );
  const { final, details } = draw(document);
  expect(details.crossings).toBe(0);
  expect(details.visibleCorners).toBeLessThanOrEqual(1);
  expect(details.wireLength).toBeLessThanOrEqual(140);
  const point = (id: string) =>
    final.instances.find((i) => i.id === id)!.placement!.position;
  expect(point("output").y).toBe(point("a1").y);
  expect(point("b1").x).toBe(point("ground").x);
  expect(point("output").x - point("b1").x).toBeGreaterThanOrEqual(
    2 * document.presentation.grid,
  );
});

it("removes a staircase on the feedback line without adding a crossing", () => {
  const document = twoPorts(
    circuit(
      {
        input: "port",
        output: "port",
        g: "ground",
        a1: "opamp",
        b1: "nmos",
        supply: "vdd-port",
        p1: "resistor",
        r1: "resistor",
        l1: "resistor",
        c1: "capacitor",
        s1: "capacitor",
      },
      {
        in: ["input.P", "a1.IN+", "c1.2"],
        out: ["output.P", "b1.D", "p1.2", "l1.1", "s1.1"],
        vss: ["g.0", "b1.S", "r1.2", "s1.2"],
        f1: ["a1.IN-", "r1.1", "l1.2"],
        q1: ["a1.OUT", "b1.G", "c1.1"],
        vdd: ["supply.P", "p1.1"],
      },
    ),
  );
  const { final, details } = draw(document);
  expect(details.crossings).toBeLessThanOrEqual(1);
  expect(details.visibleCorners).toBeLessThanOrEqual(12);
  expect(
    final.routes
      .filter((w) => w.netId === "f1")
      .every((w) => w.legs.length <= 4),
  ).toBe(true);
  expect(details.wireLength).toBeLessThanOrEqual(1120);
}, 15_000);

function namedOutput(offset: number) {
  const { final } = draw(
    twoPorts(
      circuit(
        { input: "port", output: "port", a1: "inverter" },
        { in: ["input.P", "a1.A"], out: ["output.P", "a1.Y"] },
      ),
    ),
  );
  const wire = final.routes.find((w) => w.netId === "out")!;
  const { from, to, address } = resolveRouteGeometry(final, resolver, wire)!
    .segments[0]!;
  const document = structuredClone(final);
  document.annotations.push({
    id: "sense",
    kind: "net-label",
    netId: "out",
    binding: { kind: "net-name", netId: "out" },
    anchor: {
      kind: "route",
      routeId: wire.id,
      legId: address.legId,
      t: 0.5,
      normalOffset: offset,
      direction: "forward",
      orientation: "horizontal",
      fallbackPosition: { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 },
    },
    alignment: "middle",
    rotation: 0,
    locked: false,
  });
  document.connectivityEvidence.push({
    id: "claim",
    kind: "name-claim",
    name: "S",
    netId: "out",
    scope: "local",
    owner: { kind: "net-label", annotationId: "sense" },
  });
  return document;
}
it.each([
  ["v1", -8],
  ["v2", 5],
  // The centreline misses the visible text, but the edge of the
  // conductor clips it. Both sides have to clear the full stroke.
  ["v2", 0],
  ["v2", 11],
] as const)(
  "clears the name on its own wire on %s at offset %i without losing the output anchor",
  (engine, offset) => {
    const document = namedOutput(offset);
    if (offset === 0 || offset === 11) {
      const ctx = createLabelClearanceContext(document, resolver);
      const box = ctx.measure(document.annotations[0]!).inkBounds;
      expect(ctx.wiresAt(box)).toEqual([]);
    }
    const { final, details } = draw(document, { engine });
    expect(details.labelClearance).toBe(0);
    const label = final.annotations.find((a) => a.id === "sense")!;
    const labels = createLabelClearanceContext(final, resolver);
    const ink = labels.measure(label).inkBounds;
    const gap = NET_LABEL_INK_ABOVE_WIRE;
    expect(
      labels.wiresAt({
        x: ink.x - gap,
        y: ink.y - gap,
        width: ink.width + 2 * gap,
        height: ink.height + 2 * gap,
      }),
    ).toEqual([]);
    expect(label.binding).toEqual(document.annotations[0]!.binding);
    expect(label.anchor.kind).toBe("route");
    if (label.anchor.kind !== "route") return;
    const { routeId, legId } = label.anchor;
    const wire = final.routes.find((w) => w.id === routeId)!;
    expect(wire.netId).toBe("out");
    expect(wire.legs.some((l) => l.id === legId)).toBe(true);
  },
);

it("keeps the inverter name on the same side of the feedback wire as the inverter", () => {
  const document = structuredClone(draw(feedback()).final);
  const p = document.instances.find((i) => i.id === "a1")!.placement!.position;
  // The V2 fixture can put the feedback path above or below the
  // inverter. Start the V1 label check across that same return.
  const feedbackY = document.instances.find((i) => i.id === "f")!.placement!
    .position.y;
  const dy = feedbackY > p.y ? 15 : -15;
  document.annotations.push({
    id: "name",
    kind: "instance-label",
    content: { runs: [{ kind: "text", value: "U1" }] },
    anchor: {
      kind: "object",
      objectId: "a1",
      localOffset: { x: 45, y: dy },
      fallbackPosition: { x: p.x + 45, y: p.y + dy },
    },
    alignment: "middle",
    rotation: 0,
    locked: false,
  });
  const centre = (b: Rect) => ({ x: b.x + b.width / 2, y: b.y + b.height / 2 });
  const between = (d: SchematicDocument) => {
    const ctx = createLabelClearanceContext(d, resolver);
    const label = d.annotations.find((a) => a.id === "name")!;
    const body = visibleInstanceBounds(d, resolver).find(
      (i) => i.id === "a1",
    )!.bounds;
    expect(ctx.clearAt(label)).toBe(true);
    return ctx.crossings(centre(ctx.measure(label).inkBounds), centre(body));
  };
  expect(between(document).length).toBeGreaterThan(0);
  const { final } = draw(document, { engine: "v1" });
  expect(between(final)).toEqual([]);
  expect(final.annotations.find((a) => a.id === "name")!.anchor).toMatchObject({
    kind: "object",
    objectId: "a1",
  });
});

function labelledFeedback(value: string) {
  const document = structuredClone(draw(feedback()).final);
  const p = document.instances.find((i) => i.id === "f")!.placement!.position;
  document.annotations.push({
    id: "tagf",
    kind: "instance-label",
    content: { runs: [{ kind: "text", value }] },
    anchor: {
      kind: "object",
      objectId: "f",
      localOffset: { x: 0, y: 25 },
      fallbackPosition: { x: p.x, y: p.y + 25 },
    },
    alignment: "middle",
    rotation: 0,
    locked: false,
  });
  return document;
}

it("keeps a short resistor name closer to the resistor than to the inverter", () => {
  const document = labelledFeedback("R1");
  const { final } = draw(document, { engine: "v1" });
  const ctx = createLabelClearanceContext(final, resolver);
  const label = final.annotations.find((a) => a.id === "tagf")!;
  expect(ctx.clearAt(label)).toBe(true);
  expect(label.anchor).toMatchObject({ kind: "object", objectId: "f" });
  const ink = ctx.measure(label).inkBounds;
  const distance = (id: string) => {
    const box = visibleInstanceBounds(final, resolver).find(
      (b) => b.id === id,
    )!.bounds;
    return Math.hypot(
      Math.max(0, box.x - ink.x - ink.width, ink.x - box.x - box.width),
      Math.max(0, box.y - ink.y - ink.height, ink.y - box.y - box.height),
    );
  };
  expect(distance("f")).toBeLessThan(distance("a1"));
});

it("keeps a long reference next to its resistor and clear of conductors", () => {
  const document = labelledFeedback("R_FEEDBACK1");
  const { final, details } = draw(document, { engine: "v1" });
  expect(details.labelClearance).toBe(0);
  expect(final.annotations[0]).toMatchObject({
    kind: "instance-label",
    content: document.annotations[0]!.content,
    anchor: { kind: "object", objectId: "f" },
  });
});

it("straightens a sideways departure when both terminals already face each other", () => {
  const document = twoPorts(
    circuit(
      {
        input: "port",
        output: "port",
        sup: "vdd-port",
        a: "nmos",
        b: "nmos",
        tail: "resistor",
        l: "pmos",
        r: "pmos",
        driver: "nmos",
        pull: "pmos",
        tailground: "ground",
        ground: "ground",
      },
      {
        in: ["input.P", "a.G"],
        out: ["output.P", "b.G", "driver.D", "pull.D"],
        vss: ["tail.2", "driver.S", "tailground.0", "ground.0"],
        vdd: ["sup.P", "l.S", "r.S", "pull.S"],
        common: ["a.S", "b.S", "tail.1"],
        left: ["a.D", "l.D", "l.G", "pull.G"],
        mid: ["b.D", "r.D", "r.G", "driver.G"],
      },
    ),
  );
  for (const objectId of ["tailground", "ground"])
    document.connectivityEvidence.push({
      id: "claim-" + objectId,
      kind: "name-claim",
      netId: "vss",
      name: "0",
      scope: "global",
      powerDomain: "ground",
      owner: { kind: "power-marker", objectId },
    });
  const { final, details } = draw(document);
  expect(details.crossings).toBeLessThanOrEqual(2);
  expect(details.visibleCorners).toBeLessThanOrEqual(12);
  const returns = final.routes.filter((w) => w.netId === "vss");
  expect(returns).toHaveLength(2);
  expect(returns.every((w) => w.legs.length === 1)).toBe(true);
}, 15_000);

it.each([false, true])(
  "leaves space round a feedback amplifier when shortening leads (capacitive coupling %s)",
  (coupled) => {
    const source = twoPorts(
      circuit(
        {
          input: "port",
          output: "port",
          a1: "opamp",
          b1: "resistor",
          ...(coupled ? { c1: "capacitor" } : {}),
        },
        {
          in: ["input.P", "a1.IN+", ...(coupled ? ["c1.2"] : [])],
          out: ["output.P", "a1.IN-", "b1.2"],
          q1: ["a1.OUT", "b1.1", ...(coupled ? ["c1.1"] : [])],
        },
      ),
    );
    const { final, details } = draw(source);
    const boxes = visibleInstanceBounds(final, resolver);
    const amp = boxes.find((b) => b.id === "a1")!.bounds;
    const feedback = boxes.find((b) => b.id === "b1")!.bounds;
    const room = source.presentation.grid * 0.75;
    // The return resistor and the remote legs to the output both
    // pass above the triangle. Neither should hug its upper edge.
    expect(amp.y - feedback.y - feedback.height).toBeGreaterThanOrEqual(room);
    for (const route of final.routes) {
      if (
        route.netId !== "out" ||
        routeEndpoints(route).some(
          (e) => e.kind === "terminal" && e.instanceId === "a1",
        )
      )
        continue;
      for (const { from, to } of resolveRouteGeometry(final, resolver, route)!
        .segments) {
        if (
          Math.max(from.x, to.x) < amp.x ||
          Math.min(from.x, to.x) > amp.x + amp.width
        )
          continue;
        expect(amp.y - Math.max(from.y, to.y)).toBeGreaterThanOrEqual(room);
      }
    }
    expect(details.visibleCorners).toBeLessThanOrEqual(coupled ? 7 : 3);
    expect(details.wireLength).toBeLessThanOrEqual(coupled ? 500 : 230);
    expect(details.crossings).toBeLessThanOrEqual(coupled ? 1 : 0);
    if (!coupled)
      expect(final.routes.find((w) => w.netId === "in")!.legs).toHaveLength(1);
  },
);

it("pulls a straight input lead away from a crossing without a detour", () => {
  const document = twoPorts(
    circuit(
      {
        input: "port",
        output: "port",
        g: "ground",
        x1: "nmos",
        x2: "nmos",
        l2: "capacitor",
        x3: "nmos",
        l3: "capacitor",
        x4: "nmos",
        l4: "capacitor",
        r: "resistor",
      },
      {
        in: ["input.P", "x1.G"],
        out: ["output.P", "x4.D", "l4.1", "r.2"],
        vss: ["g.0", "x1.S", "x2.S", "l2.2", "x3.S", "l3.2", "x4.S", "l4.2"],
        n1: ["x1.D", "x2.G", "r.1"],
        n2: ["x2.D", "l2.1", "x3.G"],
        n3: ["x3.D", "l3.1", "x4.G"],
      },
    ),
  );
  const { final, details } = draw(document);
  expect(details.crossings).toBeLessThanOrEqual(3);
  expect(details.visibleCorners).toBeLessThanOrEqual(29);
  const lead = final.routes.find((w) => w.netId === "in")!;
  expect(lead.legs).toHaveLength(1);
  const { from, to } = resolveRouteGeometry(final, resolver, lead)!
    .segments[0]!;
  expect(Math.hypot(from.x - to.x, from.y - to.y)).toBeGreaterThanOrEqual(
    2 * document.presentation.grid,
  );
}, 30000);

function supplyDivider() {
  const circuitWithSupply = circuit(
    { rail: "vdd-port", ra: "resistor", rb: "resistor", ground: "ground" },
    { vdd: ["rail.P", "ra.1"], out: ["ra.2", "rb.1"], g: ["rb.2", "ground.0"] },
  );
  circuitWithSupply.netlist = {
    name: "power",
    formalParameters: [],
    terminals: [
      {
        id: "supply",
        name: "VPWR",
        direction: "input",
        netId: "vdd",
        interfaceInstanceIds: ["rail"],
      },
    ],
  };
  const doc = structuredClone(draw(circuitWithSupply).final);
  const point = doc.instances.find((i) => i.id === "rail")?.placement?.position;
  if (!point) throw new Error("missing supply");
  doc.annotations.push({
    id: "ref",
    kind: "power-label",
    netId: "vdd",
    binding: { kind: "cell-terminal-name", terminalId: "supply" },
    anchor: {
      kind: "object",
      objectId: "rail",
      localOffset: { x: 10, y: 5 },
      fallbackPosition: { x: point.x + 10, y: point.y + 5 },
    },
    alignment: "start",
    rotation: 270,
    locked: false,
  });
  return doc;
}

it.each(["v1", "v2"] as const)(
  "clears a rotated power caption while retaining the marker and terminal on %s",
  (engine) => {
    const doc = supplyDivider();
    const { final, details } = draw(doc, { engine });
    expect(details.labelClearance).toBe(0);
    expect(final.annotations).toMatchObject([
      {
        id: "ref",
        kind: "power-label",
        netId: "vdd",
        binding: { kind: "cell-terminal-name", terminalId: "supply" },
        anchor: { kind: "object", objectId: "rail" },
      },
    ]);
  },
);

it("shortens a loaded ladder without separating its resistor row or ports", () => {
  const document = twoPorts(
    circuit(
      {
        input: "port",
        output: "port",
        g: "ground",
        x1: "resistor",
        x2: "resistor",
        l2: "capacitor",
        x3: "resistor",
        l3: "capacitor",
        r: "resistor",
      },
      {
        in: ["input.P", "x1.1"],
        out: ["output.P", "x3.2", "l3.1", "r.2"],
        vss: ["g.0", "l2.2", "l3.2"],
        n1: ["x1.2", "x2.1", "r.1"],
        n2: ["x2.2", "l2.1", "x3.1"],
      },
    ),
  );
  const { final, details } = draw(document);
  const rows = (symbol: string) =>
    new Set(
      final.instances
        .filter((i) => i.symbolId === symbol)
        .map((i) => i.placement?.position.y),
    );
  expect(rows("resistor").size).toBe(1);
  expect(rows("port").size).toBe(1);
  expect(details.wireLength).toBeLessThanOrEqual(710);
  expect(details.visibleCorners).toBeLessThanOrEqual(6);
});

function extendedOutput() {
  const doc = namedOutput(0);
  const end = doc.instances.find((i) => i.id === "output")?.placement;
  const a = doc.annotations[0];
  if (!end || !a) throw new Error("missing output");
  end.position.x += 140;
  a.rotation = 90;
  a.anchor = {
    kind: "free",
    position: { x: end.position.x - 30, y: end.position.y - 12 },
  };
  return doc;
}

it("keeps a free vertical label with its output when the run gets shorter", () => {
  const doc = extendedOutput();
  expect(checkGate0Integrity(doc, doc, resolver).ok).toBe(true);
  const { final, details } = draw(doc, { engine: "v1" });
  expect(details.labelClearance).toBe(0);
  expect(final.annotations).toMatchObject([
    {
      kind: "net-label",
      rotation: 90,
      anchor: { kind: "free" },
      binding: { kind: "net-name", netId: "out" },
    },
  ]);
  expect(final.annotations[0]?.anchor).not.toEqual(doc.annotations[0]?.anchor);
  expect(final.connectivityEvidence).toEqual(doc.connectivityEvidence);
});

it("leaves an already ambiguous free label at its authored position", () => {
  const doc = extendedOutput();
  const a = doc.annotations[0];
  if (!a || a.anchor.kind !== "free") throw new Error("missing name");
  a.anchor.position.y += 100;
  const { final } = draw(doc, { engine: "v1" });
  expect(final.annotations).toEqual(doc.annotations);
});

function parallelLoad() {
  return twoPorts(
    circuit(
      {
        input: "port",
        output: "port",
        ground: "ground",
        supply: "vdd-port",
        a1: "nmos",
        r1: "resistor",
        b1: "capacitor",
      },
      {
        gnd: ["ground.0", "a1.S", "b1.2"],
        in: ["input.P", "a1.G"],
        out: ["output.P", "a1.D", "r1.2", "b1.1"],
        vdd: ["supply.P", "r1.1"],
      },
    ),
  );
}

it("keeps the pitch of a parallel load with its host while closing channels", () => {
  const document = parallelLoad();
  const { final } = draw(document);
  const at = (id: string) =>
    final.instances.find((i) => i.id === id)?.placement?.position;
  const host = at("a1"),
    load = at("b1");
  if (!host || !load) throw new Error("Expected both parallel devices");
  // This placed stage has a seven-grid channel-to-load pitch. It may
  // move as a unit, even when the drain lead has spare length.
  const grid = final.presentation.grid;
  expect([load.x - host.x, load.y - host.y]).toEqual([7 * grid, 2 * grid]);
});

it("separates nearly touching wires from different feedback loops", () => {
  const document = twoPorts(
    circuit(
      {
        input: "port",
        output: "port",
        a1: "opamp",
        b1: "inverter",
        a2: "opamp",
        b2: "inverter",
        a3: "opamp",
        b3: "inverter",
      },
      {
        in: ["input.P", "a1.IN+"],
        out: ["output.P", "a3.IN-", "b3.Y"],
        stage1: ["a1.IN-", "b1.Y", "a2.IN+"],
        q1: ["a1.OUT", "b1.A"],
        stage2: ["a2.IN-", "b2.Y", "a3.IN+"],
        q2: ["a2.OUT", "b2.A"],
        q3: ["a3.OUT", "b3.A"],
      },
    ),
  );
  const { details } = draw(document);
  expect(details.collinearAbutments).toBe(0);
  expect(details.crossings).toBe(0);
  expect(details.visibleCorners).toBeLessThanOrEqual(11);
  expect(details.wireLength).toBeLessThanOrEqual(960);
});

it("keeps a centred shunt between two mirrored resistive arms", () => {
  const document = twoPorts(
    circuit(
      {
        input: "port",
        output: "port",
        g: "ground",
        x1: "resistor",
        l1: "resistor",
        x2: "resistor",
      },
      {
        in: ["input.P", "x1.1"],
        out: ["output.P", "x2.2"],
        vss: ["g.0", "l1.2"],
        n1: ["x1.2", "l1.1", "x2.1"],
      },
    ),
  );
  const { final, details } = draw(document);
  const x = (id: string) => {
    const p = final.instances.find((i) => i.id === id)?.placement;
    if (!p) throw new Error("Missing resistor");
    return p.position.x;
  };
  expect(x("x1") + x("x2")).toBe(2 * x("l1"));
  expect(final.junctions.find((j) => j.netId === "n1")?.position.x).toBe(
    x("l1"),
  );
  expect(details.crossings).toBe(0);
  expect(details.visibleCorners).toBeLessThanOrEqual(4);
  expect(details.wireLength).toBeLessThanOrEqual(290);
});

it("keeps a long transistor name clear of the capacitor on its right", () => {
  const document = structuredClone(draw(parallelLoad()).final);
  const position = document.instances.find((i) => i.id === "a1")?.placement
    ?.position;
  if (!position) throw new Error("Expected a loaded transistor");
  document.annotations.push({
    id: "name",
    kind: "instance-label",
    content: { runs: [{ kind: "text", value: "M_INPUT" }] },
    anchor: {
      kind: "object",
      objectId: "a1",
      localOffset: { x: 0, y: 25 },
      fallbackPosition: { x: position.x, y: position.y + 25 },
    },
    alignment: "middle",
    rotation: 0,
    locked: false,
  });
  const { final, details } = draw(document, { engine: "v1" });
  expect(details.labelClearance).toBe(0);
  expect(details.labelOwnerDistance).toBe(0);
  expect(final.annotations).toMatchObject([
    {
      id: "name",
      kind: "instance-label",
      anchor: { kind: "object", objectId: "a1" },
      content: document.annotations[0]?.content,
    },
  ]);
});

it("leaves caller-owned positions and labels editable after a full search", () => {
  const document = namedOutput(5);
  const saved = structuredClone(document);
  const { final } = draw(document);
  expect(document).toEqual(saved);
  const anchor = document.annotations[0]?.anchor;
  if (anchor?.kind !== "route") throw new Error("Missing output label");
  anchor.normalOffset = 10;
  expect(
    document.instances.every((i) => !Object.isFrozen(i.placement?.position)),
  ).toBe(true);
  expect(final.annotations[0]?.anchor).not.toEqual(anchor);
});

it("retains reproducible port seats when a feedback branch moves", () => {
  const { final: doc } = draw(feedback());
  const { final } = draw(doc, { engine: "v1" });
  for (const id of ["input", "output"]) {
    const seats = portSeatCandidates(final, resolver, id, false, false);
    const port = final.instances.find((i) => i.id === id)!;
    expect(seats.map((s) => s.position)).toContainEqual(
      port.placement?.position,
    );
  }
}, 30000);

it("omits round trips when a repeated search returns to the same placement", () => {
  const { final: doc } = draw(feedback());
  const { final } = draw(doc, { engine: "v1" });
  const plan = planAutoLayout(final, resolver, {
    engine: "v1",
    search: { seed: 1, evaluations: 2 },
  });
  const replayed = apply(final, plan.edits);
  expect(replayed.instances).toEqual(final.instances);
  expect(plan.edits.filter((edit) => edit.kind === "move_instance")).toEqual(
    [],
  );
  expect(checkGate0Integrity(final, replayed, resolver).reasons).toEqual([]);
}, 30000);

it("traces the adopted slide and compacted pitch separately on a placed drawing", () => {
  // An RC ladder leaves space for both passes without breaking a port seat.
  const { final: doc } = draw(
    twoPorts(
      circuit(
        {
          input: "port",
          output: "port",
          ground: "ground",
          a1: "resistor",
          b1: "capacitor",
          a2: "resistor",
          b2: "capacitor",
        },
        {
          gnd: ["ground.0", "b1.2", "b2.2"],
          in: ["input.P", "a1.1"],
          stage1: ["a1.2", "b1.1", "a2.1"],
          out: ["output.P", "a2.2", "b2.1"],
        },
      ),
    ),
  );
  const options: AutoLayoutOptions = {
    engine: "v1",
    search: { seed: 1, evaluations: 2 },
  };
  const optimized = planAutoLayout(doc, resolver, options);
  const trace = ruleTrace(optimized);
  expect(trace?.R182).toMatchObject({ ran: 1, adopted: 1 });
  expect(trace?.R183).toMatchObject({ ran: 1, adopted: 1 });
  expect(planAutoLayout(doc, resolver, options).edits).toEqual(optimized.edits);
  const off = planAutoLayout(doc, resolver, {
    ...options,
    ablate: new Set(["R182", "R183"]),
  });
  expect(ruleTrace(off)?.R182.ran).toBe(0);
  expect(ruleTrace(off)?.R183.ran).toBe(0);
  expect(off.edits).not.toEqual(optimized.edits);
}, 30000);

it("finishes a placed drawing with both implicit and explicit default search", () => {
  const { final: doc } = draw(feedback());
  const direct = planAutoLayout(doc, resolver);
  const posted = planAutoLayout(doc, resolver, {
    search: defaultLayoutSearch(doc),
  });
  expect(ruleTrace(posted)?.R183.ran).toBe(1);
  expect(ruleTrace(direct)?.R183.ran).toBe(1);
  expect(direct.edits).toEqual(posted.edits);
}, 30000);

it("honours quick mode and fixed positions before proposing any finishing moves", () => {
  const { final: doc } = draw(feedback());
  for (const options of [
    { search: { seed: 1, evaluations: 0 } },
    {
      search: { seed: 1, evaluations: 2 },
      fixedInstanceIds: new Set(["input"]),
    },
  ]) {
    const plan = planAutoLayout(doc, resolver, { engine: "v1", ...options });
    expect(plan.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    const trace = ruleTrace(plan);
    expect(trace?.R182.ran).toBe(0);
    expect(trace?.R183.ran).toBe(0);
    expect(trace?.R184.ran).toBe(0);
  }
}, 30000);

it("keeps label repair independently switchable in the legacy engine", () => {
  const document = namedOutput(-8);
  const options: AutoLayoutOptions = {
    engine: "v1",
    search: { seed: 1, evaluations: 2 },
  };
  const enabled = planAutoLayout(document, resolver, options);
  expect(ruleTrace(enabled)?.R184).toMatchObject({ ran: 1, adopted: 1 });
  const off = planAutoLayout(document, resolver, {
    ...options,
    ablate: new Set(["R184"]),
  });
  expect(ruleTrace(off)?.R184.ran).toBe(0);
  expect(off.edits).not.toEqual(enabled.edits);
});

it.each([
  [30, 270],
  [90, 0],
] as const)(
  "fits a free net name between tracks at pitch %i without stealing a neighbour's name",
  (pitch, rotation) => {
    const source = createEmptyDocument("lanes", "Parallel tracks");
    const edits: SchematicEdit[] = [];
    for (const [netId, x, next, height] of [
      ["left", 50, 100 - pitch, 180],
      ["out", 230, 100, 100],
      ["right", 400, 100 + pitch, 180],
    ] as const) {
      const terminals = [1, 2].map((k) => {
        const id = netId + k;
        const y = 200 + (k === 1 ? -1 : 1) * height;
        source.instances.push({
          id,
          symbolId: "resistor",
          placement: { position: { x, y }, rotation: 0, mirror: "none" },
        });
        edits.push({
          kind: "move_instance",
          instanceId: id,
          position: { x: next, y },
        });
        return { instanceId: id, pinName: k === 1 ? "2" : "1" };
      });
      source.nets.push({ id: netId, terminals });
      source.routes.push(
        createRoutePath({
          id: "track-" + netId,
          netId,
          start: { kind: "terminal", ...terminals[0]! },
          end: { kind: "terminal", ...terminals[1]! },
          bends: [],
          modes: ["manual"],
        }),
      );
    }
    source.annotations.push({
      id: "name",
      kind: "net-label",
      netId: "out",
      binding: { kind: "net-name", netId: "out" },
      anchor: { kind: "free", position: { x: 235, y: 197 } },
      alignment: "start",
      rotation: 0,
      locked: false,
    });
    source.connectivityEvidence.push({
      id: "claim",
      kind: "name-claim",
      name: "OUTPUT",
      netId: "out",
      scope: "local",
      owner: { kind: "net-label", annotationId: "name" },
    });
    const final = apply(source, edits);
    expect(
      checkGate0Integrity(source, final, resolver).introducedLabelOwnership,
    ).toBe(1);
    const repaired = clearStruckLabels(
      source,
      resolver,
      { result: { edits, groups: [], diagnostics: [] }, final },
      () => false,
      source,
      0,
    );
    const replay = apply(source, repaired.result.edits);
    expect(checkGate0Integrity(source, replay, resolver).reasons).toEqual([]);
    expect(replay.annotations[0]).toMatchObject({
      rotation,
      anchor: { kind: "free" },
      binding: source.annotations[0]!.binding,
    });
    expect(replay.connectivityEvidence).toEqual(source.connectivityEvidence);
    expect(replay.routes).toEqual(final.routes);
  },
);

it("uses room opened by one slide to straighten a second stage", () => {
  const source = twoPorts(
    circuit(
      {
        input: "port",
        output: "port",
        a1: "opamp",
        c1: "capacitor",
        a2: "opamp",
        c2: "capacitor",
      },
      {
        in: ["input.P", "a1.IN+", "c1.2"],
        out: ["output.P", "a2.IN-", "a2.OUT", "c2.1"],
        stage1: ["a1.IN-", "a1.OUT", "c1.1", "a2.IN+", "c2.2"],
      },
    ),
  );
  const { details } = draw(source);
  expect(details.crossings).toBe(0);
  expect(details.visibleCorners).toBeLessThanOrEqual(9);
  // Leave the interstage tap one pitch above the first amplifier.
  expect(details.wireLength).toBeLessThanOrEqual(610);
});

it("takes a shorter slide when pulling a port all the way in would crowd its neighbour", () => {
  const source = twoPorts(
    circuit(
      {
        input: "port",
        output: "port",
        g: "ground",
        x1: "nmos",
        l1: "capacitor",
        x2: "nmos",
      },
      {
        in: ["input.P", "x1.G"],
        out: ["output.P", "x2.D"],
        vss: ["g.0", "x1.S", "l1.2", "x2.S"],
        n1: ["x1.D", "l1.1", "x2.G"],
      },
    ),
  );
  const { final, details } = draw(source);
  const lead = final.routes.find((w) => w.netId === "out")!;
  const run = resolveRouteGeometry(final, resolver, lead)!.segments.find(
    (s) => s.from.y === s.to.y,
  )!;
  const span = Math.abs(run.to.x - run.from.x);
  expect(span).toBeLessThanOrEqual(4 * source.presentation.grid);
  expect(span).toBeGreaterThanOrEqual(2 * source.presentation.grid);
  expect(details.wireLength).toBeLessThanOrEqual(440);
  expect(details.visibleCorners).toBeLessThanOrEqual(6);
  expect(details.crossings).toBeLessThanOrEqual(1);
});

function mixedInputs() {
  const source = circuit(
    { a: "port", b: "port-filled", u: "opamp", z: "port", f: "resistor" },
    {
      in: ["a.P", "u.IN-", "f.1"],
      ref: ["b.P", "u.IN+"],
      out: ["z.P", "u.OUT", "f.2"],
    },
  );
  source.netlist = {
    name: "signals",
    formalParameters: [],
    terminals: ["in", "ref", "out"].map((netId, i) => ({
      id: "terminal-" + netId,
      name: netId,
      direction: i === 2 ? ("output" as const) : ("input" as const),
      netId,
      interfaceInstanceIds: [["a", "b", "z"][i]!],
    })),
  };
  return source;
}

it("checks many port positions against the same candidates as independent searches", () => {
  const { final } = draw(mixedInputs());
  const query = portSeatReader(final, resolver);
  const ports = final.instances.filter((i) =>
    ["port", "port-filled"].includes(i.symbolId),
  );
  expect(ports.length).toBeGreaterThan(1);
  for (const i of [...ports, ...ports.slice().reverse()]) {
    const choices = portSeatCandidates(final, resolver, i.id, false, false);
    expect(choices.length).toBeGreaterThan(0);
    for (const { position } of choices)
      expect(query(i.id, position)).toBe(true);
    expect(query(i.id, { x: -9999, y: -9999 })).toBe(false);
    const at = i.placement!.position;
    expect(query(i.id, at)).toBe(
      choices.some((s) => s.position.x === at.x && s.position.y === at.y),
    );
  }
}, 30000);

it("rejects local port seats on a facing join before considering the edges", () => {
  const d = circuit(
    { top: "resistor", bottom: "resistor", tap: "port" },
    { signal: ["top.2", "bottom.1", "tap.P"] },
  );
  const positions = [placement(10, 0), placement(10, 140), placement(-100, 50)];
  d.instances.forEach((part, i) => {
    part.placement = positions[i]!;
  });
  const blocked = { x: 10, y: 40 };
  const seats = (allowBlocked: boolean) =>
    portSeatCandidates(d, resolver, "tap", allowBlocked, false).map(
      (s) => s.position,
    );
  expect(seats(true)).toContainEqual(blocked);
  const legal = seats(false);
  expect(legal).not.toContainEqual(blocked);

  const query = portSeatReader(d, resolver);
  expect(query("tap", blocked)).toBe(false);
  expect(legal.some((p) => p.y === 70)).toBe(true);
  expect(legal.some((p) => p.y === 20 || p.y === 120)).toBe(true);
  for (const p of legal) expect(query("tap", p)).toBe(true);
  expect(query("tap", blocked)).toBe(false);
  expect(seats(false)).toEqual(legal);
});

it("keeps hollow and filled inputs on the same side in one column", () => {
  const { final, details } = draw(mixedInputs());
  const at = (id: string) =>
    final.instances.find((i) => i.id === id)!.placement!.position;
  expect(at("a").x).toBe(at("b").x);
  expect(at("a").x).toBeLessThan(at("u").x);
  expect(at("a").y).not.toBe(at("b").y);
  expect(details.crossings).toBe(0);
  expect(details.visibleCorners).toBeLessThanOrEqual(2);
});

it("straightens the receiving gate when the feedback tap trades an elbow between arms", () => {
  const source = twoPorts(
    circuit(
      {
        input: "port",
        output: "port",
        g: "ground",
        x1: "nmos",
        x2: "nmos",
        l2: "resistor",
        x3: "nmos",
        l3: "resistor",
        r: "resistor",
      },
      {
        in: ["input.P", "x1.G"],
        out: ["output.P", "x3.D", "l3.1", "r.2"],
        vss: ["g.0", "x1.S", "x2.S", "l2.2", "x3.S", "l3.2"],
        n1: ["x1.D", "x2.G", "r.1"],
        n2: ["x2.D", "l2.1", "x3.G"],
      },
    ),
  );
  const { final, details } = draw(source);
  const receiving = final.routes.find(
    (w) =>
      w.netId === "n1" &&
      routeEndpoints(w).some(
        (e) =>
          e.kind === "terminal" && e.instanceId === "x2" && e.pinName === "G",
      ),
  );
  expect(receiving?.legs).toHaveLength(1);
  expect(details.crossings).toBeLessThanOrEqual(2);
  expect(details.visibleCorners).toBeLessThanOrEqual(17);
  expect(details.wireLength).toBeLessThanOrEqual(1210);
}, 15_000);

it.each([
  { x: -20, upper: 15, lower: 15, reach: 1 },
  { x: 5, upper: 22, lower: -5, reach: 2 },
])(
  "lifts misplaced input names without breaking the shared column at offset $x",
  ({ x, upper, lower, reach }) => {
    const { final: source } = draw(mixedInputs());
    const edits: SchematicEdit[] = ["a", "b"].map((id) => {
      const p = source.instances.find((i) => i.id === id)!.placement!.position;
      const y = id === "a" ? upper : lower;
      return {
        kind: "upsert_schematic_annotation",
        annotation: {
          id: "name" + id,
          kind: "instance-label",
          content: {
            runs: [{ kind: "text", value: id === "a" ? "IN" : "REF" }],
          },
          anchor: {
            kind: "object",
            objectId: id,
            localOffset: { x, y },
            fallbackPosition: { x: p.x + x, y: p.y + y },
          },
          alignment: "end",
          rotation: 0,
          locked: false,
        },
      };
    });
    const final = apply(source, edits);
    const cleared = clearStruckLabels(
      source,
      resolver,
      { final, result: { edits, groups: [], diagnostics: [] } },
      () => false,
      source,
      0,
    );
    const replay = apply(source, cleared.result.edits);
    const ctx = createLabelClearanceContext(replay, resolver);
    const seat = (id: string) =>
      ctx.measure(replay.annotations.find((a) => a.id === "name" + id)!)
        .position;
    const first = seat("a"),
      second = seat("b");
    const at = source.instances.find((i) => i.id === "a")!.placement!.position;
    expect(first.x).toBe(second.x);
    expect(Math.abs(first.y - at.y)).toBeLessThan(
      reach * source.presentation.grid,
    );
    expect(ctx.visible.every((a) => ctx.clearAt(a))).toBe(true);
    expect(checkGate0Integrity(source, replay, resolver).reasons).toEqual([]);
  },
);

it("moves a branch along the load lead while retaining the elbow at the resistor", () => {
  const source = twoPorts(
    circuit(
      {
        input: "port",
        output: "port",
        g: "ground",
        x1: "nmos",
        l1: "resistor",
        x2: "nmos",
        l2: "resistor",
        r: "resistor",
      },
      {
        in: ["input.P", "x1.G", "r.1"],
        out: ["output.P", "x2.D", "l2.1", "r.2"],
        vss: ["g.0", "x1.S", "l1.2", "x2.S", "l2.2"],
        n1: ["x1.D", "l1.1", "x2.G"],
      },
    ),
  );
  const { final, details } = draw(source);
  const tap = final.junctions.find((j) => j.netId === "n1");
  const branch = (id: string) =>
    final.routes.find(
      (w) =>
        w.netId === "n1" &&
        routeEndpoints(w).some(
          (e) => e.kind === "terminal" && e.instanceId === id,
        ),
    );
  expect(tap).toBeDefined();
  expect(branch("x2")?.legs).toHaveLength(1);
  expect(tap?.position.y).toBe(
    final.instances.find((i) => i.id === "x2")!.placement!.position.y,
  );
  expect(branch("l1")?.legs).toHaveLength(2);
  expect(details.crossings).toBe(0);
  expect(details.visibleCorners).toBeLessThanOrEqual(15);
  expect(details.wireLength).toBeLessThanOrEqual(740);
});

it.each(["existing", "added", "moved"])(
  "keeps the chosen label beside its original point through normalization (%s junction)",
  (mode) => {
    const source = circuit(
      { a: "resistor", b: "resistor" },
      { n: ["a.1", "b.2"] },
    );
    for (const i of source.instances)
      i.placement = {
        position: { x: i.id === "a" ? 70 : 230, y: 40 },
        rotation: 90,
        mirror: "none",
      };
    source.junctions = [
      { id: "m", position: { x: 150, y: 40 }, netId: "n", role: "branch" },
    ];
    const mid = { kind: "junction" as const, junctionId: "m" };
    const one = createRoutePath({
      id: "one",
      netId: "n",
      start: { kind: "terminal", instanceId: "a", pinName: "1" },
      end: mid,
      bends: [],
      modes: ["manual"],
    });
    const two = createRoutePath({
      id: "two",
      netId: "n",
      start: mid,
      end: { kind: "terminal", instanceId: "b", pinName: "2" },
      bends: [],
      modes: ["manual"],
    });
    source.routes = [one, two];
    source.annotations = [
      {
        id: "sense",
        kind: "net-label",
        netId: "n",
        binding: { kind: "net-name", netId: "n" },
        anchor: {
          kind: "route",
          routeId: one.id,
          legId: one.legs[0]!.id,
          t: 0.5,
          normalOffset: mode === "added" ? 5 : -5,
          direction: "forward",
          orientation: "horizontal",
          fallbackPosition: { x: 120, y: mode === "added" ? 45 : 35 },
        },
        alignment: "middle",
        rotation: 0,
        locked: false,
      },
    ];
    source.connectivityEvidence = [
      {
        id: "claim",
        kind: "name-claim",
        name: "S",
        netId: "n",
        scope: "local",
        owner: { kind: "net-label", annotationId: "sense" },
      },
    ];
    const edits: SchematicEdit[] = [
      { kind: "move_instance", instanceId: "b", position: { x: 250, y: 40 } },
    ];
    if (mode === "moved") {
      source.junctions[0]!.position.x = 160;
      edits.push({
        kind: "move_junction",
        junctionId: "m",
        position: { x: 150, y: 40 },
      });
      edits.push(
        { kind: "set_route_path", route: one },
        { kind: "set_route_path", route: two },
      );
    }
    if (mode === "added") {
      const seat = source.annotations[0]!;
      source.routes = [
        createRoutePath({
          id: one.id,
          netId: "n",
          start: one.start,
          end: routeEndpoints(two)[1],
          bends: [],
          modes: ["manual"],
        }),
      ];
      source.junctions = [];
      source.annotations = [
        { ...seat, anchor: { kind: "free", position: { x: 120, y: 35 } } },
      ];
      edits.push({
        kind: "add_junction",
        junctionId: "m",
        netId: "n",
        position: { x: 150, y: 40 },
      });
      edits.push(
        { kind: "set_route_path", route: one },
        { kind: "set_route_path", route: two },
        { kind: "upsert_schematic_annotation", annotation: seat },
      );
    }
    const final = apply(source, edits);
    // The transaction preserves explicitly added junctions. It rejoins
    // old ones, including those moved during this transaction.
    expect(final.routes).toHaveLength(mode === "added" ? 2 : 1);
    expect(computeEnergyV2(final, resolver).details.labelClearance).toBe(1);
    const cleared = clearStruckLabels(
      source,
      resolver,
      { result: { edits, groups: [], diagnostics: [] }, final },
      () => false,
      source,
      0,
    );
    const after = apply(source, cleared.result.edits);
    expect(computeEnergyV2(after, resolver).details.labelClearance).toBe(0);
    expect(after.annotations[0]!.anchor).toMatchObject({
      kind: "route",
      fallbackPosition: { x: 120 },
    });
    expect(after.routes).toEqual(final.routes);
    expect(checkGate0Integrity(source, after, resolver).reasons).toEqual([]);
  },
);

it("retains the first drawn leg in a proposal that merges a detour", () => {
  const source = circuit(
    { a: "resistor", b: "resistor", c: "resistor" },
    { n: ["a.1", "b.2"] },
  );
  for (const i of source.instances)
    i.placement = {
      position:
        i.id === "c"
          ? { x: 140, y: 210 }
          : { x: i.id === "a" ? 70 : 280, y: 40 },
      rotation: i.id === "c" ? 0 : 90,
      mirror: "none",
    };
  const route = createRoutePath({
    id: "lead",
    netId: "n",
    start: { kind: "terminal", instanceId: "a", pinName: "1" },
    end: { kind: "terminal", instanceId: "b", pinName: "2" },
    bends: [
      { x: 130, y: 40 },
      { x: 130, y: 90 },
      { x: 210, y: 90 },
      { x: 210, y: 40 },
    ],
    modes: ["auto", "auto", "auto", "auto", "auto"],
  });
  route.legs[0]!.id = "retained-leg";
  source.routes = [route];
  const edits: SchematicEdit[] = [{ kind: "set_route_path", route }];
  const final = apply(source, edits);
  expect(final.routes[0]?.legs[0]?.id).toBe("retained-leg");
  const shorter = improveSignalTracks(
    source,
    resolver,
    { edits, diagnostics: [], groups: [] },
    final,
    () => false,
    source,
    0,
    "R182",
  );
  const updates = shorter.result.edits
    .slice(edits.length)
    .flatMap((e) => (e.kind === "set_route_path" ? [e.route] : []));
  expect(updates.length).toBeGreaterThan(0);
  for (const updated of updates)
    expect(updated.legs[0]?.id).toBe("retained-leg");
  expect(shorter.final.routes[0]?.legs).toHaveLength(1);
  expect(
    checkGate0Integrity(source, apply(source, shorter.result.edits), resolver)
      .reasons,
  ).toEqual([]);
});

function namedGateWire(name: string, span: number, offset: number) {
  const source = circuit({ a: "nmos", b: "nmos" }, { n: ["a.G", "b.G"] });
  for (const i of source.instances)
    i.placement = {
      position: { x: 110 + (i.id === "a" ? -span / 2 : span / 2), y: 40 },
      rotation: 0,
      mirror: i.id === "a" ? "horizontal" : "none",
    };
  const route = createRoutePath({
    id: "link",
    netId: "n",
    start: { kind: "terminal", instanceId: "a", pinName: "G" },
    end: { kind: "terminal", instanceId: "b", pinName: "G" },
    bends: [],
    modes: ["manual"],
  });
  source.routes = [route];
  const legId = route.legs[0]!.id;
  const binding = { kind: "net-name" as const, netId: "n" };
  source.annotations = [
    {
      id: "sense",
      kind: "net-label",
      netId: "n",
      binding,
      anchor: {
        kind: "route",
        routeId: route.id,
        legId,
        t: 0.5,
        normalOffset: offset,
        direction: "forward",
        orientation: "horizontal",
        fallbackPosition: { x: 110, y: 40 + offset },
      },
      alignment: "middle",
      rotation: 0,
      locked: false,
    },
  ];
  source.connectivityEvidence = [
    {
      id: "claim",
      kind: "name-claim",
      name,
      netId: "n",
      scope: "local",
      owner: { kind: "net-label", annotationId: "sense" },
    },
  ];
  return { source, route, legId, binding };
}

it.each([
  ["S", 0],
  ["LongSense", 270],
] as const)(
  "keeps %s on the same short leg and turns only when the name cannot fit",
  (name, rotation) => {
    const { source, route, legId, binding } = namedGateWire(name, 80, 5);
    const edits: SchematicEdit[] = [{ kind: "set_route_path", route }];
    const final = apply(source, edits);
    expect(computeEnergyV2(final, resolver).details.labelClearance).toBe(1);
    const cleared = clearStruckLabels(
      source,
      resolver,
      { result: { edits, groups: [], diagnostics: [] }, final },
      () => false,
      source,
      0,
    );
    const after = apply(source, cleared.result.edits);
    expect(computeEnergyV2(after, resolver).details.labelClearance).toBe(0);
    expect(after.annotations[0]).toMatchObject({
      binding,
      rotation,
      anchor: { kind: "route", routeId: route.id, legId },
    });
    expect(after.routes).toEqual(final.routes);
    expect(checkGate0Integrity(source, after, resolver).reasons).toEqual([]);
  },
);

it.each(["single", "locked", "group", "pre-existing", "wider span"])(
  "only lifts a newly struck, isolated drafting caption within the existing span (%s)",
  (mode) => {
    const source = circuit(
      { a: "resistor", b: "resistor" },
      { n: ["a.1", "b.2"] },
    );
    for (const i of source.instances)
      i.placement = {
        position: {
          x: i.id === "a" ? 70 : 250,
          y: mode === "pre-existing" ? 40 : 50,
        },
        rotation: 90,
        mirror: "none",
      };
    // Without a part above the wire, lifting the topmost text
    // would increase the calibrated drawing span.
    if (mode !== "wider span")
      source.instances.push({
        id: "c",
        symbolId: "resistor",
        placement: { position: { x: 30, y: 20 }, rotation: 0, mirror: "none" },
      });
    const route = createRoutePath({
      id: "link",
      netId: "n",
      start: { kind: "terminal", instanceId: "a", pinName: "1" },
      end: { kind: "terminal", instanceId: "b", pinName: "2" },
      bends: [],
      modes: ["manual"],
    });
    source.routes = [route];
    const note: Extract<DraftingObject, { kind: "text" }> = {
      id: "caption",
      kind: "text",
      zIndex: 0,
      locked: mode === "locked",
      rotation: 0,
      alignment: "middle",
      typographyToken: "label",
      content: { runs: [{ kind: "text", value: "X" }] },
      anchor: { kind: "free", position: { x: 160, y: 40 } },
    };
    source.drafting = { objects: [note] };
    if (mode === "group")
      source.drafting.objects.push({
        ...note,
        id: "near",
        anchor: { kind: "free", position: { x: 174, y: 40 } },
      });
    const edits: SchematicEdit[] = [
      { kind: "move_instance", instanceId: "a", position: { x: 70, y: 40 } },
      { kind: "move_instance", instanceId: "b", position: { x: 250, y: 40 } },
      { kind: "set_route_path", route },
    ];
    const final = apply(source, edits);
    const ink = (d: SchematicDocument) => {
      const ctx = createLabelClearanceContext(d, resolver);
      const text = d.drafting!.objects[0]!;
      if (text.kind !== "text") throw new Error("Missing free text");
      return resolveDraftingTextInkBounds(d, resolver, text, ctx.routing);
    };
    // Its baseline is tangent to the centre line but inside the wire stroke.
    expect(ink(final).y + ink(final).height).toBeCloseTo(40);
    expect(
      createLabelClearanceContext(final, resolver).wiresAt(ink(final)),
    ).toEqual([]);
    const done = refineDrawing(
      source,
      resolver,
      { edits, groups: [], diagnostics: [] },
      final,
      () => false,
    );
    const after = apply(source, done.result.edits);
    expect(after.routes).toEqual(final.routes);
    expect(after.instances).toEqual(final.instances);
    expect(computeEnergyV2(after, resolver)).toEqual(
      computeEnergyV2(final, resolver),
    );
    expect(checkGate0Integrity(source, after, resolver).reasons).toEqual([]);
    if (mode !== "single") {
      expect(after.drafting).toEqual(final.drafting);
      return;
    }
    expect(ink(after).y + ink(after).height).toBeLessThanOrEqual(38.0001);
    expect(after.drafting?.objects).toEqual([
      { ...note, anchor: { kind: "free", position: { x: 160, y: 38 } } },
    ]);
  },
);

function crossingWires() {
  const d = circuit(
    { a: "resistor", b: "resistor", c: "resistor", d: "resistor" },
    { across: ["a.1", "b.2"], down: ["c.2", "d.1"] },
  );
  for (const i of d.instances) {
    const across = i.id === "a" || i.id === "b";
    i.placement = {
      position: across
        ? { x: i.id === "a" ? 70 : 250, y: 120 }
        : { x: 160, y: i.id === "c" ? 30 : 210 },
      rotation: across ? 90 : 0,
      mirror: "none",
    };
  }
  d.routes = d.nets.map(({ id, terminals }) =>
    createRoutePath({
      id: "wire-" + id,
      netId: id,
      start: { kind: "terminal", ...terminals[0]! },
      end: { kind: "terminal", ...terminals[1]! },
      bends: [],
      modes: ["manual"],
    }),
  );
  return d;
}

it("tests the drawn bridge above a crossing without turning it into a connection", () => {
  const d = crossingWires();
  const box = { x: 162, y: 116, width: 0.5, height: 0.75 };
  const gap = { x: 162, y: 119.9, width: 0.5, height: 0.2 };
  const outside = { x: 164, y: 115.8, width: 0.3, height: 0.2 };
  const plain = wiresAtInk(createLabelClearanceContext(d, resolver));
  expect(plain(box)).toEqual([]);
  expect(plain(gap)).toEqual(["wire-across"]);
  d.presentation.crossingStyle = "hop";
  const ctx = createLabelClearanceContext(d, resolver);
  const ink = wiresAtInk(ctx);
  expect(ctx.wiresAt(box)).toEqual([]);
  expect(ink(box)).toEqual(["wire-across"]);
  expect(ink(gap)).toEqual([]);
  expect(ink(outside)).toEqual([]);
  expect(ink({ x: 159, y: 116, width: 2, height: 1 })).toEqual([
    "wire-across",
    "wire-down",
  ]);
  expect(ctx.wiresAt(gap)).toEqual(["wire-across"]);
  expect(computeEnergyV2(d, resolver).details.crossings).toBe(1);
});

it.each(["same net", "VDD rail"])(
  "keeps the straight span at a crossing with no hop (%s)",
  (mode) => {
    const d = crossingWires();
    d.presentation.crossingStyle = "hop";
    const across = d.routes[0]!;
    if (mode === "same net") {
      const vertical = d.nets.pop()!;
      d.nets[0]!.terminals.push(...vertical.terminals);
      d.routes[1]!.netId = across.netId;
    } else {
      across.presentation = "power-rail";
      d.instances.push({
        id: "supply",
        symbolId: "vdd-port",
        placement: {
          position: { x: 100, y: 120 },
          rotation: 0,
          mirror: "none",
        },
      });
      d.nets[0]!.terminals.push({ instanceId: "supply", pinName: "P" });
      d.connectivityEvidence.push({
        id: "supply-claim",
        kind: "name-claim",
        name: "VDD",
        scope: "global",
        netId: across.netId,
        powerDomain: "vdd",
        owner: { kind: "power-marker", objectId: "supply" },
      });
    }
    const ctx = createLabelClearanceContext(d, resolver);
    const over = { x: 162, y: 116, width: 0.5, height: 1 };
    expect(ctx.drawnWiresAt(over)).toEqual([]);
    expect(ctx.drawnWiresAt({ ...over, y: 119.5 })).toEqual([across.id]);
    expect(wiresAtInk(ctx)(over)).toEqual([]);
  },
);

it.each([-2, -3])(
  "checks a route label above a hop at offset %i without guessing an ambiguous original owner",
  (offset) => {
    const source = crossingWires();
    source.presentation.crossingStyle = "hop";
    const route = source.routes[0]!;
    source.annotations = [
      {
        id: "sense",
        kind: "net-label",
        netId: route.netId,
        binding: { kind: "net-name", netId: route.netId },
        anchor: {
          kind: "route",
          routeId: route.id,
          legId: route.legs[0]!.id,
          t: 0.55,
          normalOffset: offset,
          direction: "forward",
          orientation: "horizontal",
          fallbackPosition: { x: 167, y: 120 + offset },
        },
        alignment: "middle",
        rotation: 0,
        locked: false,
      },
    ];
    source.connectivityEvidence = [
      {
        id: "claim",
        kind: "name-claim",
        name: "S",
        netId: route.netId,
        scope: "local",
        owner: { kind: "net-label", annotationId: "sense" },
      },
    ];
    const edits: SchematicEdit[] = [{ kind: "set_route_path", route }];
    const final = apply(source, edits);
    const ctx = createLabelClearanceContext(final, resolver);
    const box = ctx.measure(final.annotations[0]!).inkBounds;
    expect(ctx.wiresAt(box)).toEqual([]);
    expect(box.x).toBeGreaterThan(160.8);
    expect(box.x).toBeLessThan(163.5);
    expect(box.y + box.height).toBeCloseTo(120 + offset);
    expect(wiresAtInk(ctx)(box)).toEqual(["wire-across"]);
    const repaired = clearStruckLabels(
      source,
      resolver,
      { result: { edits, groups: [], diagnostics: [] }, final },
      () => false,
      source,
      0,
    );
    const after = apply(source, repaired.result.edits);
    const next = createLabelClearanceContext(after, resolver);
    const seat = next.measure(after.annotations[0]!).inkBounds;
    // Two units above its wire the label has a unique owner. At three,
    // it is closer to the vertical wire in the source. Leave that name alone.
    if (offset === -3) {
      expect(after).toEqual(final);
      return;
    }
    expect(seat).not.toEqual(box);
    expect(wiresAtInk(next)(seat)).toEqual([]);
    expect(after.routes).toEqual(final.routes);
    expect(after.annotations[0]!.anchor).toMatchObject({
      kind: "route",
      routeId: route.id,
      legId: route.legs[0]!.id,
    });
    expect(checkGate0Integrity(source, after, resolver).reasons).toEqual([]);
  },
);

it.each(["bare end", "pin join"])(
  "stops the printed stroke at the flat cap of a wire (%s)",
  (kind) => {
    const d = crossingWires();
    // At a pin the renderer adds a separate miter across the end of
    // the lead. A bare end at a junction has no such extra stroke.
    if (kind === "bare end") {
      const ctx = createLabelClearanceContext(d, resolver);
      d.routes = d.routes.map((route) => {
        const [start, end] = ctx.routing.routes
          .get(route.id)!
          .centerline.map((position, index) => {
            const id = "end-" + route.id + "-" + index;
            d.junctions.push({
              id,
              position,
              netId: route.netId,
              role: "branch",
            });
            return { kind: "junction" as const, junctionId: id };
          });
        return createRoutePath({
          id: route.id,
          netId: route.netId,
          start: start!,
          end: end!,
          bends: [],
          modes: ["manual"],
        });
      });
      d.instances = [];
      for (const net of d.nets) net.terminals = [];
    }
    const ctx = createLabelClearanceContext(d, resolver);
    const ink = wiresAtInk(ctx);
    const across = ctx.routing.routes.get("wire-across")!.centerline;
    const down = ctx.routing.routes.get("wire-down")!.centerline;
    for (const [points, id] of [
      [across, "wire-across"],
      [down, "wire-down"],
    ] as const) {
      for (const [end, other] of [
        [points[0]!, points[1]!],
        [points[1]!, points[0]!],
      ] as const) {
        const probe = (along: number) => ({
          x:
            end.x +
            (end.x === other.x ? 0.2 : along * Math.sign(other.x - end.x)) -
            0.05,
          y:
            end.y +
            (end.y === other.y ? 0.2 : along * Math.sign(other.y - end.y)) -
            0.05,
          width: 0.1,
          height: 0.1,
        });
        expect(ink(probe(0.25))).toEqual([id]);
        expect(ink(probe(-0.25))).toEqual(kind === "bare end" ? [] : [id]);
        expect(ink(probe(-1.8))).toEqual([]);
        expect(ink(probe(0))).toEqual([id]);
      }
    }
  },
);

it("uses the displayed arch and the opening below it for a caption sightline", () => {
  const d = crossingWires();
  const box = (y: number) => ({ x: 161.5, y: y - 0.5, width: 1, height: 1 });
  const above = box(115),
    inside = box(119),
    below = box(122);
  const plain = createLabelClearanceContext(d, resolver);
  expect(separated(plain, above, inside)).toBe(false);
  expect(separated(plain, inside, below)).toBe(true);
  d.presentation.crossingStyle = "hop";
  const ctx = createLabelClearanceContext(d, resolver);
  expect(separated(ctx, above, inside)).toBe(true);
  expect(separated(ctx, inside, above)).toBe(true);
  expect(separated(ctx, inside, below)).toBe(false);
  expect(separated(ctx, below, inside)).toBe(false);
  expect(ctx.crossings({ x: 162, y: 119 }, { x: 162, y: 122 })).toEqual([
    "wire-across",
  ]);
});

it.each([
  ["dashed", 6, 10],
  ["dotted", 2, 5],
] as const)(
  "ignores a %s gap on the sightline but keeps the diagnostic centreline",
  (lineStyle, on, period) => {
    const d = crossingWires();
    const route = d.routes[0]!;
    route.styleOverride = { lineStyle };
    const ctx = createLabelClearanceContext(d, resolver);
    const a = ctx.routing.routes.get(route.id)!.centerline[0]!;
    for (const span of [
      on - 0.5,
      on,
      on + 0.5,
      period - 0.5,
      period,
      period + 0.5,
    ]) {
      const x = a.x + span;
      const from = { x: x - 1, y: a.y - 4 },
        to = { x: x + 1, y: a.y + 4 };
      const expected = span > on && span < period ? [] : [route.id];
      expect(ctx.crossings(from, to)).toEqual([route.id]);
      expect(ctx.drawnCrossings(from, to)).toEqual(expected);
      expect(ctx.drawnCrossings(to, from)).toEqual(expected);
      expect(ctx.drawnCrossings(from, { x, y: a.y })).toEqual([]);
    }
  },
);

it("continues the sightline dash phase around a bend", () => {
  const d = crossingWires(),
    route = d.routes[0]!;
  const [start, end] = routeEndpoints(route);
  const a = createLabelClearanceContext(d, resolver).routing.routes.get(
    route.id,
  )!.centerline[0]!;
  const x = a.x + 13;
  d.routes[0] = createRoutePath({
    id: route.id,
    netId: route.netId,
    start,
    end,
    bends: [
      { x, y: a.y },
      { x, y: a.y + 20 },
      { x: x + 25, y: a.y + 20 },
      { x: x + 25, y: a.y },
    ],
    modes: ["manual", "manual", "manual", "manual", "manual"],
    styleOverride: { lineStyle: "dashed" },
  });
  const ctx = createLabelClearanceContext(d, resolver);
  const hits = (dy: number) =>
    ctx.drawnCrossings({ x: x - 2, y: a.y + dy }, { x: x + 2, y: a.y + dy });
  expect(hits(2)).toEqual([route.id]);
  expect(hits(5)).toEqual([]);
  expect(hits(8)).toEqual([route.id]);
});

it.each([1, -1])(
  "counts only painted parts of a hop and continues the dash past it (direction %i)",
  (dir) => {
    const d = crossingWires();
    d.presentation.crossingStyle = "hop";
    const route = d.routes[0]!;
    const [left, right] = routeEndpoints(route);
    d.routes[0] = createRoutePath({
      id: route.id,
      netId: route.netId,
      start: dir > 0 ? left : right,
      end: dir > 0 ? right : left,
      bends: [],
      modes: ["manual"],
      styleOverride: { lineStyle: "dashed" },
    });
    const ctx = createLabelClearanceContext(d, resolver);
    const a = ctx.routing.routes.get(route.id)!.centerline[0]!;
    // The hop over x=160 consumes 4π units from the end of the first straight.
    const lead = Math.abs(160 - a.x) - 4;
    const hit = (x: number) => ctx.drawnCrossings({ x, y: 114 }, { x, y: 121 });
    for (const phase of [3.5, 8.5]) {
      const distance = (phase + 10 - (lead % 10)) % 10;
      const expected = phase < 6 ? [route.id] : [];
      expect(hit(160 - dir * 4 * Math.cos(distance / 4))).toEqual(expected);
      const tail = 10 + ((phase + 10 - ((lead + 4 * Math.PI) % 10)) % 10);
      expect(hit(160 + dir * (4 + tail))).toEqual(expected);
    }
    // A chord just above the wire can meet two gaps, or a gap followed
    // by paint. A cap exactly on the sightline is also visible.
    expect(lead % 10).toBe(6);
    const chord = (s: number) => {
      const y = 120 - 4 * Math.sin(s / 4);
      return ctx.drawnCrossings(
        { x: 160 - dir * 5, y },
        { x: 160 + dir * 5, y },
      );
    };
    expect(chord(2)).toEqual(["wire-down"]);
    expect(chord(3.5)).toEqual([route.id, "wire-down"]);
    for (const s of [4, 10])
      expect(hit(160 - dir * 4 * Math.cos(s / 4))).toEqual([route.id]);
  },
);

it("tests the curved stroke by radius instead of padding its bounding box", () => {
  const d = crossingWires();
  d.presentation.crossingStyle = "hop";
  const ctx = createLabelClearanceContext(d, resolver);
  const ink = wiresAtInk(ctx);
  const box = (r: number) => ({
    x: 160 + r / Math.SQRT2 - 0.01,
    y: 120 - r / Math.SQRT2 - 0.01,
    width: 0.02,
    height: 0.02,
  });
  const w = resolveDocumentStyleProfile(d.presentation).strokes.wire / 2;
  expect(ink(box(4))).toEqual(["wire-across"]);
  expect(ink(box(4 + 1.2 * w))).toEqual([]);
  expect(ink(box(4 - 1.2 * w))).toEqual([]);
  expect(ink(box(4 + 0.85 * w))).toEqual(["wire-across"]);
  expect(ink(box(4 - 0.85 * w))).toEqual(["wire-across"]);
});

it("keeps a label in the gap after a flat-ended dash clear of the painted stroke", () => {
  const d = crossingWires();
  const route = d.routes[0]!;
  route.styleOverride = { lineStyle: "dashed" };
  const ctx = createLabelClearanceContext(d, resolver);
  const ink = wiresAtInk(ctx);
  const a = ctx.routing.routes.get(route.id)!.centerline[0]!;
  const box = (x: number) => ({
    x: a.x + x,
    y: a.y - 0.2,
    width: 0.5,
    height: 0.4,
  });
  expect(ink(box(5))).toEqual([route.id]);
  expect(ink(box(6.3))).toEqual([]);
  expect(ink(box(9.75))).toEqual([route.id]);
  expect(ctx.wiresAt(box(6.3))).toEqual([route.id]);
});

it("turns a long route name touched by the wire edge only, keeping its leg and the other captions", () => {
  const { source, route, legId, binding } = namedGateWire("LongSense", 140, -4);
  route.documentStyle = { wireStrokeScale: 2 };
  // Four fixed notes leave room for the present name but block horizontal
  // shifts away from the wire. Its descender stops just above the centreline.
  const objects: DraftingObject[] = [];
  for (const x of [76, 144])
    for (const y of [19, 59]) {
      objects.push({
        id: "note-" + objects.length,
        kind: "text",
        zIndex: objects.length,
        locked: true,
        rotation: 0,
        alignment: "middle",
        typographyToken: "label",
        content: { runs: [{ kind: "text", value: "X" }] },
        anchor: { kind: "free", position: { x, y } },
      });
    }
  source.drafting = { objects };
  const edits: SchematicEdit[] = [{ kind: "set_route_path", route }];
  const final = apply(source, edits);
  const ctx = createLabelClearanceContext(final, resolver);
  const name = final.annotations[0]!;
  expect(ctx.clearAt(name)).toBe(true);
  expect(wiresAtInk(ctx)(ctx.measure(name).inkBounds)).toEqual([route.id]);
  const fresh = clearStruckLabels(
    source,
    resolver,
    { result: { edits, groups: [], diagnostics: [] }, final },
    () => false,
    source,
    0,
  );
  const after = apply(source, fresh.result.edits);
  const next = createLabelClearanceContext(after, resolver);
  const moved = after.annotations[0]!;
  expect(moved).toMatchObject({
    binding,
    rotation: 270,
    anchor: { kind: "route", routeId: route.id, legId },
  });
  expect(wiresAtInk(next)(next.measure(moved).inkBounds)).toEqual([]);
  expect(after.drafting).toEqual(final.drafting);
  expect(after.routes).toEqual(final.routes);
  expect(computeEnergyV2(after, resolver)).toEqual(
    computeEnergyV2(final, resolver),
  );
  expect(checkGate0Integrity(source, after, resolver).reasons).toEqual([]);
});

it.each(["x", "y"] as const)(
  "pulls in a leading %s margin without shifting the drawing origin",
  (axis) => {
    const horizontal = axis === "x";
    const source = circuit(
      { one: "resistor", two: "resistor" },
      { n: horizontal ? ["one.1", "two.2"] : ["one.2", "two.1"] },
    );
    const at = (n: number) => ({
      x: horizontal ? n : 100,
      y: horizontal ? 100 : n,
    });
    for (const i of source.instances)
      i.placement = {
        position: at(i.id === "one" ? 90 : 330),
        rotation: horizontal ? 90 : 0,
        mirror: "none",
      };
    const route = createRoutePath({
      id: "link",
      netId: "n",
      start: { kind: "terminal", ...source.nets[0]!.terminals[0]! },
      end: { kind: "terminal", ...source.nets[0]!.terminals[1]! },
      bends: [],
      modes: ["manual"],
    });
    const edits: SchematicEdit[] = [
      { kind: "move_instance", instanceId: "one", position: at(100) },
      { kind: "move_instance", instanceId: "two", position: at(340) },
      { kind: "set_route_path", route },
    ];
    const final = apply(source, edits);
    const baseline = computeEnergyV2(final, resolver);
    const isolate = (skip: boolean, stopped = () => false) =>
      tracePlanning(
        new Set(["R182", "R183", ...(skip ? ["R185"] : [])]),
        () =>
          refineDrawing(
            source,
            resolver,
            { edits, groups: [], diagnostics: [] },
            final,
            stopped,
            source,
            0,
          ).result,
        () => undefined,
      );
    const result = isolate(false);
    const after = apply(source, result.edits);
    expect(after.instances[0]?.placement?.position).toEqual(at(100));
    expect(after.instances[1]?.placement?.position[axis]).toBeLessThan(340);
    // More than one slide is needed. Keep the outside position and
    // leave the two pin ends exactly two grid steps apart.
    expect(after.instances[1]?.placement?.position[axis]).toBe(
      100 + 40 + 2 * source.presentation.grid,
    );
    expect(computeEnergyV2(after, resolver).details.wireLength).toBeLessThan(
      baseline.details.wireLength,
    );
    expect(after.routes).toEqual(final.routes);
    expect(checkGate0Integrity(source, after, resolver).ok).toBe(true);
    expect(ruleTrace(result)?.R185).toMatchObject({ ran: 1, adopted: 1 });
    expect(isolate(true).edits).toEqual(edits);
    expect(isolate(false, () => true).edits).toEqual(edits);

    // The leading part is already in place. A label set after another
    // part moved, but before its own move, is still in its original frame.
    const placed = structuredClone(source);
    placed.instances[0]!.placement!.position = at(100);
    const label: SchematicEdit = {
      kind: "upsert_schematic_annotation",
      annotation: {
        id: "first",
        kind: "instance-label",
        content: { runs: [{ kind: "text", value: "A" }] },
        anchor: {
          kind: "object",
          objectId: "one",
          localOffset: horizontal ? { x: 0, y: -20 } : { x: -20, y: 0 },
          fallbackPosition: horizontal ? { x: 100, y: 80 } : { x: 80, y: 100 },
        },
        rotation: 0,
        alignment: "middle",
        locked: false,
      },
    };
    const es = [edits[1]!, label, edits[2]!];
    const seated = apply(placed, es);
    const shifted = tracePlanning(
      new Set(["R182", "R183", "R184", "R186"]),
      () =>
        refineDrawing(
          placed,
          resolver,
          { edits: es, groups: [], diagnostics: [] },
          seated,
          () => false,
        ).result,
      () => undefined,
    );
    const replay = apply(placed, shifted.edits);
    expect(replay.instances[1]?.placement?.position[axis]).toBeLessThan(340);
    expect(replay.annotations).toEqual(seated.annotations);
  },
);

it.each(["x", "y"] as const)(
  "brings a shared text axis closer to its owners as a unit (%s)",
  (axis) => {
    const column = axis === "x";
    const source = circuit(
      { a: "resistor", b: "resistor", neighbour: "resistor" },
      {},
    );
    for (const i of source.instances) {
      const u = i.id === "neighbour" ? 150 : 100,
        v = i.id === "b" ? 240 : 100;
      i.placement = {
        position: column ? { x: u, y: v } : { x: v, y: u },
        rotation: column ? 0 : 90,
        mirror: "none",
      };
    }
    // A neighbouring resistor is closer to the first reference than its
    // own symbol. Moving just that reference would break the shared line.
    const edits: SchematicEdit[] = source.instances.slice(0, 2).map((i) => {
      const { x, y } = i.placement!.position,
        localOffset = column ? { x: 22, y: 4 } : { x: 0, y: 29 };
      return {
        kind: "upsert_schematic_annotation",
        annotation: {
          id: "name-" + i.id,
          kind: "instance-label",
          content: { runs: [{ kind: "text", value: i.id }] },
          anchor: {
            kind: "object",
            objectId: i.id,
            localOffset,
            fallbackPosition: { x: x + localOffset.x, y: y + localOffset.y },
          },
          alignment: column ? "start" : "middle",
          rotation: 0,
          locked: false,
        },
      };
    });
    const final = apply(source, edits);
    const isolate = (
      es = edits,
      skip = false,
      stop = () => false,
      reserved = 0,
    ) =>
      tracePlanning(
        new Set(["R182", "R183", "R184", "R185", ...(skip ? ["R186"] : [])]),
        () =>
          refineDrawing(
            source,
            resolver,
            { edits: es, groups: [], diagnostics: [] },
            apply(source, es),
            stop,
            source,
            reserved,
          ).result,
        () => undefined,
      );
    function positions(d: SchematicDocument) {
      const ctx = createLabelClearanceContext(d, resolver);
      const bounds = visibleInstanceBounds(d, resolver).map((b) => b.bounds);
      return ctx.visible.map((a, i) => {
        expect(ctx.clearAt(a)).toBe(true);
        const { inkBounds, position } = ctx.measure(a);
        expect(ctx.wireInkAt(inkBounds)).toEqual([]);
        return {
          coord: position[axis],
          margin: captionMargin(inkBounds, bounds[i]!, bounds),
        };
      });
    }
    const old = positions(final);
    expect(old[0]!.margin).toBeLessThan(0);
    expect(old[1]!.margin).toBeGreaterThan(0);
    const result = isolate();
    const after = apply(source, result.edits);
    const seats = positions(after);
    expect(seats[0]!.margin).toBeGreaterThanOrEqual(
      final.presentation.grid / 5,
    );
    expect(seats[0]!.coord).toBeLessThan(old[0]!.coord);
    expect(seats[1]!.coord).toBe(seats[0]!.coord);
    expect(after.instances).toEqual(final.instances);
    expect(computeEnergyV2(after, resolver)).toEqual(
      computeEnergyV2(final, resolver),
    );
    expect(checkGate0Integrity(source, after, resolver).reasons).toEqual([]);
    expect(ruleTrace(result)?.R186).toMatchObject({ ran: 1, adopted: 1 });
    expect(isolate(edits, true).edits).toEqual(edits);
    expect(isolate(edits, false, () => true).edits).toEqual(edits);
    expect(
      isolate(
        edits,
        false,
        () => false,
        MAX_SCHEMATIC_EDITS_PER_TRANSACTION - edits.length - 1,
      ).edits,
    ).toEqual(edits);
    const held = structuredClone(edits);
    const b = held[1]!;
    if (b.kind !== "upsert_schematic_annotation")
      throw new Error("missing second caption");
    b.annotation.locked = true;
    expect(isolate(held).edits).toEqual(held);
  },
);

function nameAt(
  i: SchematicDocument["instances"][number],
  localOffset: { x: number; y: number },
  alignment: "start" | "middle" = "middle",
  locked = false,
): SchematicEdit {
  const { x, y } = i.placement!.position;
  return {
    kind: "upsert_schematic_annotation",
    annotation: {
      id: "name-" + i.id,
      kind: "instance-label",
      content: { runs: [{ kind: "text", value: i.id }] },
      anchor: {
        kind: "object",
        objectId: i.id,
        localOffset,
        fallbackPosition: { x: x + localOffset.x, y: y + localOffset.y },
      },
      alignment,
      rotation: 0,
      locked,
    },
  };
}

it.each([
  ["R184", clearStruckLabels],
  ["R186", alignCaptionLines],
] as const)(
  "%s leaves a clear name across a dash gap and fixes a genuinely interrupted view",
  (rule, refine) => {
    const group = rule === "R186";
    const source = circuit(
      {
        a: "resistor",
        b: "resistor",
        c: "resistor",
        ...(group ? { d: "resistor" } : {}),
      },
      { wire: ["a.1", "b.2"] },
    );
    for (const [j, i] of source.instances.entries())
      i.placement = {
        position: { x: [70, 350, 160, 260][j]!, y: j < 2 ? 120 : 90 },
        rotation: 90,
        mirror: "none",
      };
    source.routes = [
      createRoutePath({
        id: "crossbar",
        netId: "wire",
        start: { kind: "terminal", instanceId: "a", pinName: "1" },
        end: { kind: "terminal", instanceId: "b", pinName: "2" },
        bends: [],
        modes: ["manual"],
        styleOverride: { lineStyle: "dashed" },
      }),
    ];
    // The two name positions are clear of all ink. Only the second
    // sightline cuts the painted part of the wire at y=120.
    for (const x of [-3, 3]) {
      const edits = source.instances
        .slice(2)
        .map((i) => nameAt(i, { x, y: 48 }));
      const final = apply(source, edits);
      const ctx = createLabelClearanceContext(final, resolver);
      for (const a of ctx.visible) expect(ctx.clearAt(a)).toBe(true);
      const next = refine(
        source,
        resolver,
        { result: { edits, groups: [], diagnostics: [] }, final },
        () => false,
        source,
        0,
      );
      const after = apply(source, next.result.edits);
      if (x < 0) expect(next.result.edits).toEqual(edits);
      else
        for (const a of after.annotations) {
          if (a.anchor.kind !== "object") throw Error("lost caption owner");
          expect(a.anchor.fallbackPosition.y).toBeLessThan(120);
        }
      expect(after.annotations).toHaveLength(edits.length);
      expect(after.routes).toEqual(final.routes);
      expect(checkGate0Integrity(source, after, resolver).ok).toBe(true);
    }
  },
);

it.each(["x", "y"] as const)(
  "keeps both guides at an L corner when moving a shared %s coordinate",
  (axis) => {
    const column = axis === "x";
    const source = circuit(
      { a: "resistor", b: "resistor", c: "resistor", neighbour: "resistor" },
      {},
    );
    for (const i of source.instances) {
      const u = i.id === "neighbour" ? 150 : i.id === "c" ? 300 : 100;
      const v = i.id === "b" ? 240 : 100;
      i.placement = {
        position: column ? { x: u, y: v } : { x: v, y: u },
        rotation: column ? 0 : 90,
        mirror: "none",
      };
    }
    // A-B can move together. A also lines up with C, which cannot move.
    const edits = source.instances
      .slice(0, 3)
      .map((i) =>
        nameAt(
          i,
          column ? { x: 22, y: 4 } : { x: 0, y: 29 },
          column ? "start" : "middle",
          i.id === "c",
        ),
      );
    const final = apply(source, edits);
    const result = alignCaptionLines(
      source,
      resolver,
      { result: { edits, groups: [], diagnostics: [] }, final },
      () => false,
      source,
      0,
    );
    const after = apply(source, result.result.edits);
    function guides(doc: SchematicDocument) {
      const ctx = createLabelClearanceContext(doc, resolver);
      return captionLines(doc, ctx).lines.map((l) => ({
        axis: l.axis,
        ids: l.members.map((a) => a.id),
      }));
    }
    expect(guides(final)).toEqual([
      { axis: "x", ids: ["name-a", column ? "name-b" : "name-c"] },
      { axis: "y", ids: ["name-a", column ? "name-c" : "name-b"] },
    ]);
    expect(guides(after)).toEqual(guides(final));
    const coordinate = (doc: SchematicDocument) => {
      const ctx = createLabelClearanceContext(doc, resolver);
      return ctx.measure(doc.annotations[0]!).position[axis];
    };
    expect(coordinate(after)).toBeLessThan(coordinate(final));
    expect(after.annotations[2]).toEqual(final.annotations[2]);
    expect(checkGate0Integrity(source, after, resolver).ok).toBe(true);
  },
);

it("has no positive-area ink contact with an empty caption box", () => {
  const d = crossingWires();
  const ctx = createLabelClearanceContext(d, resolver);
  for (const [width, height] of [
    [0, 1],
    [1, 0],
    [0, 0],
  ] as const)
    expect(ctx.wireInkAt({ x: 160, y: 120, width, height })).toEqual([]);
});

// A short lead on either side of a long channel couples the devices:
// shortening the middle span with just one of them would only lengthen
// its other lead. A third device tests transitive propagation.
it.each(["x", "y"] as const)(
  "carries short leads along %s through several devices",
  (axis) => {
    const horizontal = axis === "x";
    const ends = (l: string, r: string) =>
      horizontal ? [l + ".1", r + ".2"] : [l + ".2", r + ".1"];
    const source = circuit(
      {
        a: "resistor",
        b: "resistor",
        c: "resistor",
        d: "resistor",
        e: "resistor",
        f: "resistor",
      },
      {
        ab: ends("a", "b"),
        bc: ends("b", "c"),
        cd: ends("c", "d"),
        de: ends("d", "e"),
        ef: ends("e", "f"),
      },
    );
    const at = (t: number) => ({
      x: horizontal ? t : 100,
      y: horizontal ? 100 : t,
    });
    const initial = [100, 160, 220, 420, 480, 540];
    const edits: SchematicEdit[] = [];
    for (const [i, part] of source.instances.entries()) {
      const here = initial[i]!;
      part.placement = {
        position: at(here - 10),
        rotation: horizontal ? 90 : 0,
        mirror: "none",
      };
      edits.push({
        kind: "move_instance",
        instanceId: part.id,
        position: at(here),
      });
    }
    for (const net of source.nets)
      edits.push({
        kind: "set_route_path",
        route: createRoutePath({
          id: "wire-" + net.id,
          netId: net.id,
          start: { kind: "terminal", ...net.terminals[0]! },
          end: { kind: "terminal", ...net.terminals[1]! },
          bends: [],
          modes: ["manual"],
        }),
      });
    const final = apply(source, edits);
    const finish = (off: boolean, stop = () => false, reserved = 0) =>
      tracePlanning(
        new Set([
          "R182",
          "R183",
          "R184",
          "R185",
          "R186",
          ...(off ? ["R187"] : []),
        ]),
        () =>
          refineDrawing(
            source,
            resolver,
            { edits, groups: [], diagnostics: [] },
            final,
            stop,
            source,
            reserved,
          ).result,
        () => undefined,
      );
    const result = finish(false);
    const after = apply(source, result.edits);
    const coord = after.instances.map((i) => i.placement!.position[axis]);
    expect(coord.slice(0, 3)).toEqual(initial.slice(0, 3));
    expect(coord[3]!).toBeLessThan(initial[3]!);
    // Each proposed slide is at most six grid steps. Finish this longer
    // corridor in successive steps, stopping at the two-grid lead.
    const grid = source.presentation.grid;
    expect(initial[3]! - coord[3]!).toBeGreaterThan(6 * grid);
    expect(coord[3]! - coord[2]!).toBe(40 + 2 * grid);
    expect(initial[3]! - coord[3]!).toBeLessThanOrEqual(18 * grid);
    expect(coord.slice(3)).toEqual([coord[3], coord[3]! + 60, coord[3]! + 120]);
    expect(after.routes).toEqual(final.routes);
    const before = computeEnergyV2(final, resolver),
      now = computeEnergyV2(after, resolver);
    expect(now.details.wireLength).toBe(
      before.details.wireLength - (initial[3]! - coord[3]!),
    );
    expect(now.total).toBeLessThan(before.total);
    expect(checkGate0Integrity(source, after, resolver).ok).toBe(true);
    expect(ruleTrace(result)?.R187).toMatchObject({ ran: 1, adopted: 1 });
    expect(finish(true).edits).toEqual(edits);
    expect(finish(false, () => true).edits).toEqual(edits);
    expect(
      finish(
        false,
        () => false,
        MAX_SCHEMATIC_EDITS_PER_TRANSACTION - edits.length,
      ).edits,
    ).toEqual(edits);
    const locked = structuredClone(edits);
    const route = locked.find((e) => e.kind === "set_route_path")!;
    route.route.legs[0]!.mode = "locked";
    const held = apply(source, locked);
    expect(
      refineDrawing(
        source,
        resolver,
        { edits: locked, groups: [], diagnostics: [] },
        held,
        () => false,
      ).result.edits,
    ).toEqual(locked);
  },
);

it.each(["object", "route"] as const)(
  "moves the %s fallback with its target across an empty channel",
  (kind) => {
    const source = circuit(
      { a: "resistor", b: "resistor", c: "resistor" },
      { n: ["a.1", "b.2"], m: ["b.1", "c.2"] },
    );
    const edits: SchematicEdit[] = [];
    for (const [i, part] of source.instances.entries()) {
      const x = [100, 360, 460][i]!;
      part.placement = {
        position: { x: x - 10, y: 100 },
        rotation: 90,
        mirror: "none",
      };
      edits.push({
        kind: "move_instance",
        instanceId: part.id,
        position: { x, y: 100 },
      });
    }
    source.routes = source.nets.map((net) =>
      createRoutePath({
        id: "wire-" + net.id,
        netId: net.id,
        start: { kind: "terminal", ...net.terminals[0]! },
        end: { kind: "terminal", ...net.terminals[1]! },
        bends: [],
        modes: ["manual"],
      }),
    );
    for (const route of source.routes)
      edits.push({ kind: "set_route_path", route });
    const wire = source.routes[1]!;
    if (kind === "route") {
      source.connectivityEvidence = [
        {
          id: "claim",
          kind: "name-claim",
          name: "m",
          netId: "m",
          scope: "local",
          owner: { kind: "net-label", annotationId: "sense" },
        },
      ];
      source.annotations = [
        {
          id: "sense",
          kind: "net-label",
          netId: "m",
          binding: { kind: "net-name", netId: "m" },
          anchor: {
            kind: "route",
            routeId: wire.id,
            legId: wire.legs[0]!.id,
            t: 0.5,
            normalOffset: -10,
            direction: "forward",
            orientation: "horizontal",
            fallbackPosition: { x: 400, y: 90 },
          },
          rotation: 0,
          alignment: "middle",
          locked: false,
        },
      ];
    } else {
      source.annotations = [
        {
          id: "name",
          kind: "instance-label",
          content: { runs: [{ kind: "text", value: "B" }] },
          anchor: {
            kind: "object",
            objectId: "b",
            localOffset: { x: 0, y: 25 },
            fallbackPosition: { x: 350, y: 125 },
          },
          rotation: 0,
          alignment: "middle",
          locked: false,
        },
      ];
    }
    const annotation = structuredClone(source.annotations[0]!);
    const { anchor } = annotation;
    if (anchor.kind === "free") throw new Error("expected a bound annotation");
    anchor.fallbackPosition.x += 10;
    edits.push({ kind: "upsert_schematic_annotation", annotation });
    const final = apply(source, edits);
    expect(final.annotations[0]).toEqual(annotation);
    const result = tracePlanning(
      new Set(["R182", "R184", "R185", "R186", "R187"]),
      () =>
        refineDrawing(
          source,
          resolver,
          { edits, groups: [], diagnostics: [] },
          final,
          () => false,
        ).result,
      () => undefined,
    );
    expect(ruleTrace(result)?.R183.adopted).toBe(1);
    const after = apply(source, result.edits);
    const dx = after.instances[1]!.placement!.position.x - 360;
    expect(dx).toBeLessThan(0);
    // The route caption protects the entire second leg. Without it,
    // the right-hand device can also close its own gap independently.
    if (kind === "route")
      expect(after.instances[2]!.placement!.position.x).toBe(460 + dx);
    else
      expect(after.instances[2]!.placement!.position.x).toBeLessThan(460 + dx);
    expect(after.annotations).toEqual([
      {
        ...annotation,
        anchor: {
          ...anchor,
          fallbackPosition: {
            ...anchor.fallbackPosition,
            x: anchor.fallbackPosition.x + dx,
          },
        },
      },
    ]);
    expect(checkGate0Integrity(source, after, resolver).ok).toBe(true);
  },
);

it.each(["parallel", "single", "ground"] as const)(
  "keeps a shared signal feed with its parallel RC branches (%s)",
  (connection) => {
    const rail = connection === "ground";
    // A long feed shares a bus with the two readable branches. Pulling
    // on the short tail would move only the feed, leaving the RC elements
    // and even the entire private traces untouched.
    const source = circuit(
      {
        one: "resistor",
        two: "resistor",
        shunt: "capacitor",
        load: connection !== "single" ? "capacitor" : "resistor",
        fork: "resistor",
        feed: "resistor",
        tail: "resistor",
        ...(rail ? { supply: "ground" } : {}),
      },
      {
        bus: [
          ...(rail ? ["supply.0"] : []),
          "one.1",
          "two.1",
          "fork.2",
          "feed.1",
        ],
        bridge: ["feed.2", "tail.1"],
        left: ["one.2", "shunt.1"],
        right: ["two.2", "load.1"],
        tie: ["shunt.2", "load.2"],
      },
    );
    const poses = [
      placement(100, 140),
      placement(170, 140),
      placement(100, 220),
      placement(170, 220),
      placement(260, 100),
      placement(260, 250),
      placement(260, 310),
      { ...placement(30, 120), rotation: 90 as const },
    ];
    source.instances.forEach((part, index) => {
      part.placement = poses[index]!;
    });
    const edits: SchematicEdit[] = [];
    for (const net of source.nets)
      for (let i = 1; i < net.terminals.length; i++)
        edits.push({
          kind: "set_route_path",
          route: createRoutePath({
            id: "wire-" + net.id + i,
            netId: net.id,
            start: { kind: "terminal", ...net.terminals[i - 1]! },
            end: { kind: "terminal", ...net.terminals[i]! },
            bends: [],
            modes: ["manual"],
          }),
        });
    const final = apply(source, edits);
    expect(checkGate0Integrity(source, final, resolver).reasons).toEqual([]);
    const drawing = { result: { edits, groups: [], diagnostics: [] }, final };
    const after = shortenLeads(
      source,
      resolver,
      drawing,
      () => false,
      source,
      0,
      "R187",
    );
    const pos = (id: string) =>
      after.final.instances.find((i) => i.id === id)!.placement!.position;
    const gap = pos("feed").y - pos("one").y;
    if (connection === "parallel") expect(gap).toBe(110);
    else expect(gap).toBeLessThan(110);
    expect(pos("tail").y - pos("feed").y).toBe(60);
    expect(checkGate0Integrity(source, after.final, resolver).reasons).toEqual(
      [],
    );
  },
);

it.each([0, 90] as const)(
  "keeps reflected port and device pairs on the same axis at %i degrees",
  (turn) => {
    const source = circuit(
      {
        neg: "nmos",
        pos: "nmos",
        left: "port",
        right: "port-filled",
        u: "resistor",
        v: "resistor",
        tail: "resistor",
      },
      {
        a: ["neg.D", "left.P", "u.2"],
        b: ["pos.D", "right.P", "v.2"],
        power: ["u.1", "v.1"],
        source: ["neg.S", "pos.S", "tail.1"],
        gate: ["neg.G", "pos.G"],
      },
    );
    source.netlist = {
      name: "pair",
      formalParameters: [],
      terminals: ["a", "b"].map((id, i) => ({
        id,
        name: id,
        direction: "output",
        netId: id,
        interfaceInstanceIds: [i === 0 ? "left" : "right"],
      })),
    };
    const axis = turn ? "y" : "x";
    const place = (x: number, y: number, mirror = false) => ({
      ...placement(
        turn ? -y : x,
        turn ? x : y,
        mirror ? (turn ? "vertical" : "horizontal") : "none",
      ),
      rotation: turn,
    });
    const seats = [
      place(-70, 0),
      place(70, 0, true),
      place(-90, -90),
      place(90, -90, true),
      place(-60, -90),
      place(60, -90, true),
      place(0, 70),
    ];
    source.instances.forEach((i, index) => {
      i.placement = seats[index]!;
    });
    const displaced = (
      doc: SchematicDocument,
      offsets: Record<string, number>,
    ) => {
      const result = structuredClone(doc);
      for (const i of result.instances)
        i.placement!.position[axis] += offsets[i.id] ?? 0;
      return result;
    };
    const check = (a: SchematicDocument, b: SchematicDocument) =>
      preservesDrawingReflections(a, b, resolver);
    const imperfect = displaced(source, { right: 20 });
    expect(check(source, imperfect)).toBe(false);
    expect(check(imperfect, displaced(imperfect, { right: 10 }))).toBe(false);
    expect(check(imperfect, source)).toBe(true);
    expect(check(source, displaced(source, { right: -10, left: 10 }))).toBe(
      true,
    );
    expect(check(source, displaced(source, { tail: 20 }))).toBe(false);
    // The topology continues to identify the devices without a Cell interface.
    const bare = structuredClone(source);
    delete bare.netlist;
    bare.instances = bare.instances.filter(
      (i) => i.symbolId === "nmos" || i.symbolId === "resistor",
    );
    for (const net of bare.nets)
      net.terminals = net.terminals.filter((t) => t.pinName !== "P");
    expect(check(bare, displaced(bare, { v: 10 }))).toBe(false);
    expect(check(bare, displaced(bare, { u: 10, v: -10 }))).toBe(true);
    expect(
      check(
        bare,
        displaced(bare, { neg: 10, pos: 10, u: 10, v: 10, tail: 10 }),
      ),
    ).toBe(true);
  },
);

function detouredRows(rows: number, caption = false) {
  const source = circuit({}, {});
  function add(id: string, x: number, y: number) {
    source.instances.push({
      id,
      symbolId: "resistor",
      placement: { position: { x, y }, rotation: 90, mirror: "none" },
    });
  }
  const edits: SchematicEdit[] = [];
  for (let i = 0; i < rows; i++) {
    const y = 100 + 140 * i;
    add("a" + i, 70, y);
    add("b" + i, 280, y);
    const left = { instanceId: "a" + i, pinName: "1" };
    const right = { instanceId: "b" + i, pinName: "2" };
    source.nets.push({ id: "n" + i, terminals: [left, right] });
    const via = y + (caption ? 110 : 40);
    const route = createRoutePath({
      id: "wire" + i,
      netId: "n" + i,
      start: { kind: "terminal", ...left },
      end: { kind: "terminal", ...right },
      bends: [
        { x: 130, y },
        { x: 130, y: via },
        { x: 210, y: via },
        { x: 210, y },
      ],
      modes: ["auto", "auto", "auto", "auto", "auto"],
    });
    source.routes.push(route);
    edits.push({ kind: "set_route_path", route });
  }
  if (caption) {
    // R's name sits in the direct channel at y=100, closer to its
    // neighbour than to R. The bottom row fixes the drawing envelope.
    add("R", 170, 170);
    add("bottom", 70, 300);
    add("neighbour", 170, 130);
    edits.push(
      nameAt(
        source.instances.find((i) => i.id === "R")!,
        { x: 0, y: -66 },
      ),
    );
  }
  const final = apply(source, edits);
  const run = (skip = false, reserved = 0, stop = () => false) =>
    tracePlanning(
      new Set(["R183", "R185", "R187", "R186", ...(skip ? ["R188"] : [])]),
      () =>
        refineDrawing(
          source,
          resolver,
          { edits, groups: [], diagnostics: [] },
          final,
          stop,
          source,
          reserved,
        ).result,
      () => undefined,
    );
  return { source, edits, final, run };
}

it("revisits a blocked channel after its caption moves out of the way", () => {
  const { source, run, final, edits } = detouredRows(1, true);
  const blocked = run(true);
  const cleared = apply(source, blocked.edits);
  expect(cleared.routes).toEqual(final.routes);
  expect(cleared.annotations).not.toEqual(final.annotations);
  expect(ruleTrace(blocked)?.R184).toMatchObject({ ran: 1, adopted: 1 });
  const result = run();
  const after = apply(source, result.edits);
  expect(after.routes[0]?.legs).toHaveLength(1);
  expect(after.instances).toEqual(cleared.instances);
  expect(after.annotations).toEqual(cleared.annotations);
  expect(checkGate0Integrity(source, after, resolver).ok).toBe(true);
  expect(computeEnergyV2(after, resolver).total).toBeLessThan(
    computeEnergyV2(cleared, resolver).total,
  );
  expect(ruleTrace(result)?.R188).toMatchObject({ ran: 1, adopted: 1 });
  const full = run(
    false,
    MAX_SCHEMATIC_EDITS_PER_TRANSACTION - blocked.edits.length,
  );
  expect(full.edits).toEqual(blocked.edits);
  expect(ruleTrace(full)?.R188.ran).toBe(0);
  expect(run(false, 0, () => true).edits).toEqual(edits);
});

it("bounds the finishing sweep and skips it without an intervening change", () => {
  const { source, run } = detouredRows(11);
  const bent = (result: ReturnType<typeof run>) =>
    apply(source, result.edits).routes.filter((r) => r.legs.length > 1).length;
  expect(bent(run(true))).toBe(4);
  expect(bent(run())).toBe(1);
  const single = detouredRows(1);
  const done = single.run();
  const straight = apply(single.source, done.edits);
  const stable = tracePlanning(
    new Set(["R183", "R185", "R187"]),
    () =>
      refineDrawing(
        single.source,
        resolver,
        done,
        straight,
        () => false,
        single.source,
        0,
      ).result,
    () => undefined,
  );
  expect(stable.edits).toEqual(done.edits);
  expect(ruleTrace(stable)?.R188.ran).toBe(0);
});

it("matches the full port pose even when a different facing fits the same point", () => {
  const d = circuit({ a: "resistor", tap: "port" }, { sig: ["a.1", "tap.P"] });
  d.instances[0]!.placement = placement(70, 40);
  d.instances[1]!.placement = placement(150, 40);
  const choices = portSeatCandidates(d, resolver, "tap", false, false);
  const query = portSeatReader(d, resolver);
  expect(choices.length).toBeGreaterThan(0);
  for (const seat of choices) {
    expect(query("tap", seat)).toBe(true);
    for (const mirror of ["none", "horizontal"] as const)
      for (const rotation of [0, 90, 180, 270] as const) {
        const turned = { ...seat, rotation, mirror };
        expect(query("tap", turned)).toBe(
          choices.some(
            (s) =>
              s.rotation === rotation &&
              s.mirror === mirror &&
              s.position.x === seat.position.x &&
              s.position.y === seat.position.y,
          ),
        );
      }
  }
});

it("measures the true diagonal clearance inside the segment bounding box", () => {
  const d = crossingWires();
  const wire = d.routes[0]!;
  d.routes = [wire];
  const left = d.instances[0]!.placement!;
  const right = d.instances[1]!.placement!;
  const [start, end] = resolveRouteGeometry(d, resolver, wire)!.centerline;
  const dx = end!.x - start!.x;
  right.position.y = left.position.y + dx;
  const c = d.instances[2]!;
  const { bounds } = visibleInstanceBounds(d, resolver).find(
    (b) => b.id === c.id,
  )!;
  // Put the upper right corner eight units above y = x + k in
  // coordinate difference. Expanding both axes by four touches it.
  c.placement!.position.x += start!.x + 50 - bounds.x - bounds.width;
  c.placement!.position.y += start!.y + 58 - bounds.y;
  const key = JSON.stringify(["wire", c.id, wire.id]);
  expect(tightGaps(d, resolver, () => false)?.get(key)).toBeCloseTo(4);
  const far = structuredClone(d);
  far.instances[2]!.placement!.position.y += 20;
  expect(tightGaps(far, resolver, () => false)?.has(key)).toBe(false);
});

it("preserves the exact parameter of an unchanged leg on write", () => {
  const { source } = namedGateWire("S", 220, 5);
  const a = source.annotations[0]!;
  if (a.anchor.kind !== "route") throw Error("expected a route");
  const ctx = createLabelClearanceContext(source, resolver);
  const write = drawnSeatWriter(source, resolver, [], source, ctx);
  for (const t of [0, 93 / 180, 1 / 7, 2 / 3, 0.1, 0.9, 1]) {
    const seat = { ...a, anchor: { ...a.anchor, t } };
    expect(write(seat)).toEqual(seat);
  }
});

it("does not trade away a clear sightline for a legacy strike in a dash gap", () => {
  const d = crossingWires();
  d.routes = [d.routes[0]!];
  d.routes[0]!.styleOverride = { lineStyle: "dashed" };
  const owner = d.instances[2]!;
  owner.placement = placement(160, 70);
  const place = (x: number, y: number) => {
    const edit = nameAt(owner, { x: x - 160, y: y - 70 });
    if (edit.kind !== "upsert_schematic_annotation")
      throw Error("expected a name");
    edit.annotation.content = { runs: [{ kind: "text", value: "." }] };
    return apply(d, [edit]);
  };
  const before = place(158, 123);
  const after = place(164, 141);
  const ctx = createLabelClearanceContext(before, resolver);
  const caption = ctx.visible[0]!;
  expect(ctx.findingsAt(caption).struck).toEqual(["wire-across"]);
  expect(ctx.wireInkAt(ctx.measure(caption).inkBounds)).toEqual([]);
  expect(compareLabelReadings(before, after, resolver)).toBe("worse");
});

it("permits a stroke-edge repair while the caption still has one closest owner", () => {
  const d = crossingWires();
  d.routes = [d.routes[0]!];
  d.routes[0]!.documentStyle = { wireStrokeScale: 2 };
  const owner = d.instances[2]!;
  owner.placement = placement(160, 70);
  d.instances[3]!.placement = placement(160, 260);
  const place = (y: number) => apply(d, [nameAt(owner, { x: 0, y: y - 70 })]);
  const atWire = place(120);
  const layout = createLabelClearanceContext(atWire, resolver);
  const box = layout.measure(layout.visible[0]!).inkBounds;
  // Clearance of up to one unit to a stroke with 1.6 units of half-width.
  const before = place(119 - Math.floor(box.y + box.height - 120)),
    after = place(141);
  const ctx = createLabelClearanceContext(before, resolver);
  const caption = ctx.visible[0]!;
  expect(ctx.findingsAt(caption).struck).toEqual([]);
  expect(ctx.wireInkAt(ctx.measure(caption).inkBounds)).toEqual([
    "wire-across",
  ]);
  const clear = createLabelClearanceContext(after, resolver);
  expect(clear.wireInkAt(clear.measure(clear.visible[0]!).inkBounds)).toEqual(
    [],
  );
  expect(clear.drawnCrossings({ x: 160, y: 135 }, { x: 160, y: 70 })).toEqual([
    "wire-across",
  ]);
  expect(compareLabelReadings(before, after, resolver)).toBe("clearer");
});

it.each([false, true])(
  "uses the painted collinear interval along the open sightline (reversed %s)",
  (reverse) => {
    const d = crossingWires();
    const route = d.routes[0]!;
    d.routes = [route];
    const origin = resolveRouteGeometry(d, resolver, route)!.centerline[0]!;
    const point = (x: number) => ({ x: origin.x + x, y: origin.y });
    const span = (lo: number, hi: number): [typeof origin, typeof origin] =>
      reverse ? [point(hi), point(lo)] : [point(lo), point(hi)];
    const solid = createLabelClearanceContext(d, resolver);
    expect(solid.crossings(...span(7, 9))).toEqual([]);
    expect(solid.drawnCrossings(...span(7, 9))).toEqual([route.id]);
    expect(solid.drawnCrossings(...span(-5, 0))).toEqual([]);
    expect(solid.drawnCrossings(...span(3, 3))).toEqual([]);
    route.styleOverride = { lineStyle: "dashed" };
    const dashed = createLabelClearanceContext(d, resolver);
    expect(dashed.drawnCrossings(...span(6, 10))).toEqual([]);
    expect(dashed.drawnCrossings(...span(7, 11))).toEqual([route.id]);
    expect(dashed.drawnCrossings(...span(-3, 1))).toEqual([route.id]);
    expect(dashed.drawnCrossings(...span(-3, 200))).toEqual([route.id]);
  },
);

it("can turn a blocked net name in place without changing its attachment", () => {
  const { source, route } = namedGateWire("LongSense", 80, -8);
  const edits: SchematicEdit[] = [{ kind: "set_route_path", route }];
  const final = apply(source, edits);
  const name = final.annotations[0]!;
  const ctx = createLabelClearanceContext(final, resolver);
  expect(ctx.clearAt(name)).toBe(false);
  const turned = {
    ...name,
    rotation: 270 as const,
    alignment: "start" as const,
  };
  expect(ctx.clearAt(turned)).toBe(true);
  expect(ctx.wireInkAt(ctx.measure(turned).inkBounds)).toEqual([]);
  const plan = clearStruckLabels(
    source,
    resolver,
    { result: { edits, groups: [], diagnostics: [] }, final },
    () => false,
    source,
    0,
  );
  const after = apply(source, plan.result.edits);
  expect(after.annotations[0]!.rotation).toBe(270);
  expect(after.annotations[0]!.anchor).toEqual(name.anchor);
  expect(after.routes).toEqual(final.routes);
  expect(checkGate0Integrity(source, after, resolver).ok).toBe(true);
});
