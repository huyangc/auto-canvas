import { createEmptyProject } from "@icm/model";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { expect, it } from "vitest";
import { circuit } from "./document-fixture.js";
import { compileCircuitV2 } from "../src/v2/motif-compiler.js";
import { connect, makePart } from "../src/v2/topology-graph.js";
import { measure } from "../src/v2/topology-cost.js";
import { movedParts, routes } from "../src/v2/topology-routes.js";

function twoTaps() {
  const resolver = createProjectSymbolResolver(
    createEmptyProject("two-taps", "Two taps"),
    builtInSymbols,
  );
  const d = circuit(
    {
      left: "resistor",
      right: "resistor",
      top: "resistor",
      bottom: "resistor",
    },
    { bus: ["left.1", "right.1", "top.1", "bottom.1"] },
  );
  const ir = compileCircuitV2(d, resolver, { engine: "v2" });
  if ("error" in ir) throw new Error(ir.error.message);
  const point = (x: number, y: number) => ({ x, y });
  const part = (
    id: string,
    x: number,
    y: number,
    rotation: 0 | 90 | 180,
    mirror: "none" | "horizontal" = "none",
  ) => {
    const instance = ir.instances.get(id);
    const item =
      instance &&
      makePart(instance, { position: point(x, y), rotation, mirror });
    if (!item) throw new Error("Missing pose");
    return [id, item] as const;
  };
  const parts = new Map([
    part("left", -20, -40, 90),
    part("right", 180, 50, 90, "horizontal"),
    part("top", 40, -100, 180),
    part("bottom", 120, 100, 0),
  ]);
  const a = point(40, 0),
    b = point(120, 0);
  const tree = {
    netId: "bus",
    octilinear: [],
    junctions: [a, b],
    polylines: [
      [point(0, -40), point(20, -40), point(20, 0), a],
      [a, b],
      [b, point(140, 0), point(140, 50), point(160, 50)],
      [point(40, -80), a],
      [point(120, 80), point(80, 80), point(80, 30), point(120, 30), b],
    ],
  };
  const graph = connect(ir, parts, [tree]);
  if (!graph) throw new Error("Missing graph");
  return { ir, state: measure(ir, graph), point };
}
it("keeps the other approach to a tap when the shared branches fit but the last leg fails", () => {
  const { ir, state, point } = twoTaps();
  const before = structuredClone(state.graph.leads.map((l) => l.line));
  const change = movedParts(
    ir,
    state,
    [
      {
        id: "bottom",
        at: { position: point(190, 250), rotation: 0, mirror: "none" },
      },
    ],
    true,
  );
  if (!change) throw new Error("Missing move");
  const choices = [...routes(ir, state, change, () => false, "explore", true)];
  // Approaching the new tap horizontally would run over the right
  // resistor. The vertical approach still fits the same turn budget.
  const branch = [point(190, 230), point(140, 230), point(140, 50)];
  expect(choices).not.toHaveLength(0);
  expect(choices[0]?.trees[0]?.polylines).toContainEqual(branch);
  expect(state.graph.leads.map((l) => l.line)).toEqual(before);
});
it("checks occupied and vacated boxes together before updating either member of a joint move", () => {
  const { ir, state } = twoTaps();
  const l = state.graph.parts.get("left")!.at,
    r = state.graph.parts.get("right")!.at;
  const toRight = { id: "left", at: r };
  expect(movedParts(ir, state, [toRight], true)).toBeUndefined();
  const change = movedParts(ir, state, [toRight, { id: "right", at: l }], true);
  expect(change?.parts.get("left")?.at).toEqual(r);
  expect(change?.parts.get("right")?.at).toEqual(l);
  expect(state.graph.parts.get("left")?.at).toEqual(l);
  expect(state.graph.parts.get("right")?.at).toEqual(r);
});
