import { createRoutePath, type SchematicDocument } from "@icm/model";
import { builtInSymbols, InMemorySymbolResolver } from "@icm/symbols";
import { expect, it } from "vitest";
import { pinPoints, placement, withPlacements } from "../src/geometry.js";
import { railSeriesColumns } from "../src/rail-series-column.js";
import { circuit } from "./document-fixture.js";

const resolver = new InMemorySymbolResolver(builtInSymbols);
function draw(doc: SchematicDocument) {
  const points = pinPoints(doc, resolver);
  doc.routes = doc.nets.map((net) => {
    const [a, b] = net.terminals;
    const tip = (p: typeof a) =>
      points.find(
        (t) => t.instanceId === p!.instanceId && t.pinName === p!.pinName,
      )!.point;
    const x = tip(a),
      y = tip(b);
    const bends = x.x !== y.x && x.y !== y.y ? [{ x: x.x, y: y.y }] : [];
    return createRoutePath({
      id: "wire-" + net.id,
      netId: net.id,
      start: { kind: "terminal", ...a! },
      end: { kind: "terminal", ...b! },
      bends,
      modes: [...bends.map(() => "manual" as const), "manual"],
    });
  });
}

function fixture(up: boolean) {
  const sign = up ? -1 : 1;
  // Outer/inner resistor pins and the midpoint's member order are reversed
  // between the two polarities. Nothing in the names identifies a rail.
  const doc = circuit(
    {
      host: "capacitor",
      beta: "resistor",
      alpha: "resistor",
      end: up ? "vdd-port" : "ground",
    },
    {
      start: ["host." + (up ? "1" : "2"), "beta." + (up ? "2" : "1")],
      center: up ? ["alpha.2", "beta.1"] : ["beta.2", "alpha.1"],
      finish: ["alpha." + (up ? "1" : "2"), "end." + (up ? "P" : "0")],
    },
  );
  for (const [i, p] of doc.instances.entries())
    p.placement = [
      placement(200, 200),
      placement(330, 200 + sign * 40),
      placement(420, 200 + sign * 90),
      placement(200, 200 + sign * 200),
    ][i]!;
  draw(doc);
  return doc;
}

it.each([false, true])(
  "places the two series resistors toward their actual rail pin (supply=%s)",
  (up) => {
    const doc = fixture(up);
    const plans = [...railSeriesColumns(doc, resolver)];
    expect(plans).toHaveLength(2);
    const plan = plans[0]!;
    expect([...plan.moves.keys()]).toEqual(["beta", "alpha"]);
    const placed = withPlacements(doc, plan.moves);
    const [host, beta, alpha] = placed.instances.map(
      (i) => i.placement!.position,
    );
    const sign = up ? -1 : 1;
    expect(beta!.x).toBe(host!.x);
    expect(alpha!.x).toBe(host!.x);
    expect((alpha!.y - beta!.y) * sign).toBe(5 * doc.presentation.grid);
    draw(placed);
    expect(plan.accepts(placed)).toBe(true);
    expect([...railSeriesColumns(placed, resolver)]).toEqual([]);

    // A short stub on a rail cannot replace a path all the way to the marker.
    placed.routes = placed.routes.filter((r) => r.netId !== "finish");
    expect(plan.accepts(placed)).toBe(false);
  },
);

it("moves an already compact column when both outer leads reach across the sheet", () => {
  const doc = fixture(false);
  doc.instances[1]!.placement = placement(400, 260);
  doc.instances[2]!.placement = placement(400, 310);
  draw(doc);
  const direct = doc.routes.find((r) => r.netId === "center")!;
  expect(direct.legs).toHaveLength(1);
  const sourceY = doc.instances.slice(1, 3).map((i) => i.placement!.position.y);
  const plans = [...railSeriesColumns(doc, resolver)];
  const translation = plans.find((p) =>
    [...p.moves.values()].every(
      (seat, i) => seat.position.x === 200 && seat.position.y === sourceY[i],
    ),
  );
  expect(translation).toBeDefined();
  const moved = withPlacements(doc, translation!.moves);
  draw(moved);
  expect(translation!.accepts(moved)).toBe(true);
  expect(moved.routes.every((r) => r.legs.length === 1)).toBe(true);
  expect([...railSeriesColumns(moved, resolver)]).toEqual([]);
});

it("leaves protected members and non-private midpoint nets alone", () => {
  const doc = fixture(false);
  doc.layoutGroups.push({
    id: "hold",
    kind: "matched-pair",
    objectIds: ["alpha", "beta"],
    locked: true,
  });
  expect([...railSeriesColumns(doc, resolver)]).toEqual([]);
  doc.layoutGroups = [];
  doc.nets
    .find((n) => n.id === "center")!
    .terminals.push({ instanceId: "host", pinName: "1" });
  expect([...railSeriesColumns(doc, resolver)]).toEqual([]);
});

it.each(["start", "center", "finish"])(
  "requires a measurable physical wire on the %s net before planning",
  (netId) => {
    const baseline = fixture(false);
    expect([...railSeriesColumns(baseline, resolver)]).toHaveLength(2);
    const dashed = structuredClone(baseline);
    dashed.routes.find((r) => r.netId === netId)!.presentation = "bulk-dashed";
    expect([...railSeriesColumns(dashed, resolver)]).toEqual([]);
    const missing = structuredClone(baseline);
    missing.routes = missing.routes.filter((r) => r.netId !== netId);
    expect([...railSeriesColumns(missing, resolver)]).toEqual([]);
  },
);

it("keeps a globally declared midpoint in place even with only two local pins", () => {
  const doc = fixture(false);
  doc.connectivityEvidence.push({
    id: "source-name",
    kind: "net-name-hint",
    netId: "center",
    sourceName: "sense",
    origin: "spice-import",
  });
  expect([...railSeriesColumns(doc, resolver)]).toHaveLength(2);
  const exposed = structuredClone(doc);
  exposed.connectivityEvidence.push({
    id: "published",
    kind: "name-claim",
    netId: "center",
    name: "sense",
    scope: "global",
    owner: { kind: "global-declaration", sourceNetId: "sense" },
  });
  expect([...railSeriesColumns(exposed, resolver)]).toEqual([]);
});
