import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { executeTransaction } from "@icm/edit-engine";
import { resolveEndpointPoint, resolveRouteGeometry } from "@icm/derived";
import {
  createRoutePath,
  routeEndpoints,
  type CircuitProject,
} from "@icm/model";
import { parseProject, serializeProject } from "@icm/project-protocol";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import {
  applyNativePlan,
  browserResult,
  buildNativePlan,
  compileSnapshot,
  parseWirePlan,
  snapshotDocument,
  type WirePlan,
} from "../src/index.js";
import { conductorGraph, drawnSegments } from "../src/visible-routing.js";
import { key } from "../src/native-geometry.js";
import { fixture } from "./apply-fixture.js";

const terminal = (instanceId: string, pinName: string) => ({
  kind: "terminal" as const,
  instanceId,
  pinName,
});

function input(project: CircuitProject, wire: WirePlan) {
  const bytes = Buffer.from(serializeProject(project));
  const documentId = project.topDocumentId;
  const snapshot = snapshotDocument(project, documentId, bytes);
  const plan = buildNativePlan(snapshot, compileSnapshot(snapshot), wire);
  return { project, bytes, documentId, plan, svg: false };
}

function rc(routed: boolean) {
  const { snapshot, wire } = fixture();
  const project = snapshot.project,
    doc = project.documents[0]!;
  const home = terminal("C1", "1"),
    marker = terminal("copy", "0");
  const resolver = createProjectSymbolResolver(project, builtInSymbols);
  const p = resolveEndpointPoint(doc, resolver, home)!;
  const net = doc.nets.find((n) =>
    n.terminals.some(
      (t) => t.instanceId === home.instanceId && t.pinName === home.pinName,
    ),
  )!;
  net.terminals.push({
    instanceId: marker.instanceId,
    pinName: marker.pinName,
  });
  // The routed copy is closer to the other member of the same base net.
  // Only C1.1 is on its authored conductor.
  const other = resolveEndpointPoint(doc, resolver, terminal("R1", "2"))!;
  const tip = routed ? { x: other.x + 30, y: other.y + 30 } : p;
  doc.instances.push({
    id: marker.instanceId,
    symbolId: "ground",
    placement: {
      position: { x: tip.x, y: tip.y + 10 },
      rotation: 0,
      mirror: "none",
    },
  });
  if (routed)
    doc.routes.push(
      createRoutePath({
        id: "authored-ground-wire",
        netId: net.id,
        start: home,
        end: marker,
        bends: [{ x: tip.x, y: p.y }],
        modes: ["manual", "manual"],
      }),
    );
  return { options: input(project, wire), marker, home, netId: net.id };
}

it.each([true, false])(
  "publishes a copied ground beside the source pin (routed=%s)",
  (routed) => {
    const { options, marker, home, netId } = rc(routed);
    const applied = applyNativePlan(options);
    const browser = browserResult({
      ...options,
      validation: applied.report,
      expected: applied.project,
    });
    expect(browser.resultKind).toBe("complete");
    const doc = applied.project.documents[0]!;
    const route = doc.routes.find((r) =>
      routeEndpoints(r).some(
        (e) => e.kind === "terminal" && e.instanceId === marker.instanceId,
      ),
    )!;
    expect(route.netId).toBe(netId);
    expect(routeEndpoints(route)).toEqual([home, marker]);
    const resolver = createProjectSymbolResolver(
      applied.project,
      builtInSymbols,
    );
    const length = resolveRouteGeometry(doc, resolver, route)!.segments.reduce(
      (sum, s) => sum + Math.hypot(s.from.x - s.to.x, s.from.y - s.to.y),
      0,
    );
    expect(length).toBeGreaterThan(0);
    expect(length).toBeLessThanOrEqual(48);
    expect(applied.report.nativeMarkerSeats.actions).toContainEqual(
      expect.objectContaining({ instanceId: marker.instanceId, home }),
    );
  },
);

it("refuses the named marker when foreign wires enclose its pin", () => {
  const { options, home, marker } = rc(true);
  const p = options.plan.expectedPins.find(
    (p) =>
      p.endpoint.instanceId === home.instanceId &&
      p.endpoint.pinName === home.pinName,
  )!.position;
  const netId = Object.keys(options.plan.powerGeometry)[0]!;
  const corners = [
    [-4, -4],
    [4, -4],
    [4, 4],
    [-4, 4],
  ] as const;
  for (const [i, [dx, dy]] of corners.entries())
    options.plan.edits.push({
      kind: "add_junction",
      netId,
      junctionId: "wall-" + i,
      position: { x: p.x + dx, y: p.y + dy },
    });
  for (let i = 0; i < 4; i++)
    options.plan.edits.push({
      kind: "set_route_path",
      route: createRoutePath({
        id: "wall-wire-" + i,
        netId,
        start: { kind: "junction", junctionId: "wall-" + i },
        end: { kind: "junction", junctionId: "wall-" + ((i + 1) % 4) },
        bends: [],
        modes: ["manual"],
      }),
    });
  expect(() => applyNativePlan(options)).toThrow(
    expect.objectContaining({
      cause: expect.objectContaining({
        code: "NATIVE_MARKER_UNSEATED",
        marker: marker.instanceId,
      }),
    }),
  );
});

it("publishes the Common-Source Amplifier with exactly its four wired grounds", () => {
  const project = parseProject(
    readFileSync(
      new URL(
        "./fixtures/native-common-source/authored-grounds.icproj.json",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  const wire = parseWirePlan(
    readFileSync(
      new URL(
        "./fixtures/native-common-source/authored-grounds-wire-plan.json",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  const options = input(project, wire);
  const applied = applyNativePlan(options);
  const result = browserResult({
    ...options,
    validation: applied.report,
    expected: applied.project,
  });
  expect(result.resultKind).toBe("complete");
  expect(result.result.diagnostics).toEqual([]);
  expect(result.validation.electricalEquivalent).toBe(true);
  const before = project.documents[0]!;
  const resolver = createProjectSymbolResolver(project, builtInSymbols);
  const committed = executeTransaction(
    before,
    {
      transactionId: "editor",
      expectedRevision: before.revision,
      documentId: before.id,
      actor: { kind: "agent", id: "test" },
      edits: result.result.edits,
    },
    {
      symbolResolver: resolver,
      externalSubcircuitDefinitions: project.externalSubcircuitDefinitions,
    },
  );
  if (!committed.ok) throw new Error(committed.error.message);
  const after = committed.document;
  const homes = new Map([
    ["GND5", terminal("M2", "D")],
    ["GND5-copy-2", terminal("M2", "S")],
    ["GND5-copy-2-copy-3", terminal("C1", "2")],
    ["GND5-copy-2-copy-3-copy-4", terminal("V6", "-")],
  ]);

  const groundIds = (doc: typeof before) =>
    doc.instances
      .filter((i) => i.symbolId === "ground")
      .map((i) => i.id)
      .sort();
  const grounds = groundIds(before);
  expect(grounds).toHaveLength(4);
  expect(groundIds(after)).toEqual(grounds);
  for (const id of grounds) {
    const original = before.nets.find((n) =>
      n.terminals.some((t) => t.instanceId === id),
    )!;
    expect(after.nets.find((n) => n.id === original.id)?.terminals).toEqual(
      expect.arrayContaining(original.terminals),
    );
    const pin = resolveEndpointPoint(after, resolver, homes.get(id)!)!;
    const marker = resolveEndpointPoint(after, resolver, terminal(id, "0"))!;
    const graph = conductorGraph(
      drawnSegments(after, resolver, original.id, "Unresolved ground route"),
      [pin, marker],
    );
    expect(graph.components.get(key(pin))).toBe(
      graph.components.get(key(marker)),
    );
    expect(Math.hypot(pin.x - marker.x, pin.y - marker.y)).toBeLessThanOrEqual(
      64,
    );
  }
  expect(
    applied.report.nativeMarkerSeats.actions.filter(
      (a) => a.reason === "authored-marker",
    ),
  ).toHaveLength(3);
});
