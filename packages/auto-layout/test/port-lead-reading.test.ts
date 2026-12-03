import { createRoutePath, type RouteEndpoint } from "@icm/model";
import { builtInSymbols, InMemorySymbolResolver } from "@icm/symbols";
import { expect, it } from "vitest";
import { placement } from "../src/geometry.js";
import { portLeadReading } from "../src/port-lead-reading.js";
import { circuit } from "./document-fixture.js";

const resolver = new InMemorySymbolResolver(builtInSymbols);
const pin = (instanceId: string, pinName: string): RouteEndpoint => ({
  kind: "terminal",
  instanceId,
  pinName,
});
const junction = (junctionId: string): RouteEndpoint => ({
  kind: "junction",
  junctionId,
});
const line = (id: string, start: RouteEndpoint, end: RouteEndpoint) =>
  createRoutePath({ id, netId: "n", start, end, bends: [], modes: ["manual"] });

it("reads the entire leaf across a reversed route and stops at the tee", () => {
  const doc = circuit(
    { p: "port-filled", a: "resistor", b: "resistor" },
    { n: ["p.P", "a.1", "b.2"] },
  );
  for (const [index, i] of doc.instances.entries())
    i.placement = placement(index * 80, 0);
  doc.junctions = [
    { id: "split", netId: "n", position: { x: 20, y: 0 } },
    { id: "tee", netId: "n", position: { x: 20, y: 30 } },
  ];
  doc.routes = [
    line("lead", junction("split"), pin("p", "P")),
    line("continued", junction("tee"), junction("split")),
    line("a-leg", junction("tee"), pin("a", "1")),
    line("b-leg", junction("tee"), pin("b", "2")),
  ];
  expect(portLeadReading(doc, resolver, "n", "p")).toEqual({
    length: 50,
    bends: 1,
    facing: true,
  });
  doc.junctions[1]!.position = { x: 50, y: 0 };
  expect(portLeadReading(doc, resolver, "n", "p")).toEqual({
    length: 50,
    bends: 0,
    facing: true,
  });
});
