import { expect, it } from "vitest";
import {
  createEmptyDocument,
  type RouteEndpoint,
  type RouteBranch,
} from "@icm/model";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { markerSeats } from "../src/marker-seats.js";
import { fixture } from "./apply-fixture.js";

function scene(y: number) {
  const doc = createEmptyDocument("doc", "doc");
  doc.presentation.grid = 2;
  doc.instances = [
    {
      id: "host",
      symbolId: "resistor",
      placement: { position: { x: 0, y: -20 }, rotation: 0, mirror: "none" },
    },
    {
      id: "cap",
      symbolId: "ground",
      placement: { position: { x: 0, y: 40 }, rotation: 0, mirror: "none" },
    },
  ];
  doc.nets = [
    {
      id: "rail",
      terminals: [
        { instanceId: "host", pinName: "2" },
        { instanceId: "cap", pinName: "0" },
      ],
    },
    { id: "signal", terminals: [] },
  ];
  doc.junctions = [
    { id: "a", position: { x: -100, y }, netId: "signal" },
    { id: "b", position: { x: 100, y }, netId: "signal" },
  ];
  const route = (
    id: string,
    netId: string,
    start: RouteEndpoint,
    end: RouteEndpoint,
  ): RouteBranch => ({
    id,
    netId,
    start,
    legs: [
      {
        id: id + "-leg",
        mode: "manual",
        to: { kind: "endpoint", endpoint: end },
      },
    ],
  });
  const host = { kind: "terminal", instanceId: "host", pinName: "2" } as const;
  doc.routes = [
    route("lead", "rail", host, {
      kind: "terminal",
      instanceId: "cap",
      pinName: "0",
    }),
    route(
      "cross",
      "signal",
      { kind: "junction", junctionId: "a" },
      { kind: "junction", junctionId: "b" },
    ),
  ];
  const resolver = createProjectSymbolResolver(
    fixture().snapshot.project,
    builtInSymbols,
  );
  const original = structuredClone(doc);
  const result = markerSeats(
    doc,
    {
      transactionId: "plan",
      powerMarkers: [
        { instanceId: "cap", pinName: "0", netId: "rail", style: "ground" },
      ],
      pinEscapes: [{ endpoint: host, position: { x: 0, y: 12 } }],
    },
    resolver,
    [],
  );
  expect(doc).toEqual(original);
  return { doc, result };
}
it("repairs a two-unit footprint conflict while preserving the electrical device and foreign wire", () => {
  const { doc, result } = scene(50);
  expect(result.audit.unsafeProblems).toEqual([]);
  expect(result.actions[0]?.position).toEqual({ x: 0, y: 38 });
  expect(result.transactions[0]?.transactionId).toBe("plan-marker-0");
  expect(result.document.instances[0]).toEqual(doc.instances[0]);
  expect(result.document.routes[1]).toEqual(doc.routes[1]);
});
it("rolls back unsuccessful seats and retains the audit error", () => {
  const { doc, result } = scene(40);
  expect(result.document).toBe(doc);
  expect(result.actions).toHaveLength(0);
  expect(result.audit.unsafeProblems).toHaveLength(1);
  expect(result.attempts).toBeGreaterThan(0);
  expect(result.attempts).toBeLessThanOrEqual(64);
});
it("leaves an audit-clean drawing in place", () => {
  const { doc, result } = scene(60);
  expect(result.document).toBe(doc);
  expect(result.attempts).toBe(0);
});
