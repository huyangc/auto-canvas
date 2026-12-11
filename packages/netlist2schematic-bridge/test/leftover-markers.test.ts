import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { executeTransaction } from "@icm/edit-engine";
import { resolveEndpointPoint, resolveRouteGeometry } from "@icm/derived";
import {
  createRoutePath,
  routeEndpoints,
  type CircuitProject,
  type Point,
  type RouteEndpoint,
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
  type NativePlan,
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

function rcSource(routed: boolean, at?: { x: number; y: number }) {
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
  const tip = at ?? (routed ? { x: other.x + 30, y: other.y + 30 } : p);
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
  return { project, wire, marker, home, netId: net.id };
}

function rc(routed: boolean) {
  const { project, wire, ...refs } = rcSource(routed);
  return { options: input(project, wire), ...refs };
}

function publish(options: ReturnType<typeof input>) {
  const applied = applyNativePlan(options);
  const browser = browserResult({
    ...options,
    validation: applied.report,
    expected: applied.project,
  });
  expect(browser.resultKind).toBe("complete");
  expect(browser.validation.nativeAudit.unsafeProblems).toEqual([]);
  return applied;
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

function junction(
  plan: NativePlan,
  netId: string,
  junctionId: string,
  position: Point,
): RouteEndpoint {
  plan.edits.push({ kind: "add_junction", junctionId, netId, position });
  return { kind: "junction", junctionId };
}

function wireWall(
  { options, home }: Pick<ReturnType<typeof rc>, "options" | "home">,
  left: number,
  top: number,
  right: number,
  bottom: number,
) {
  const p = options.plan.expectedPins.find(
    (p) =>
      p.endpoint.instanceId === home.instanceId &&
      p.endpoint.pinName === home.pinName,
  )!.position;
  const netId = Object.keys(options.plan.powerGeometry)[0]!;
  const corners = [
    [left, top],
    [right, top],
    [right, bottom],
    [left, bottom],
  ] as const;
  const endpoints = corners.map(([dx, dy], i) =>
    junction(options.plan, netId, "wall-" + i, { x: p.x + dx, y: p.y + dy }),
  );
  for (const [i, start] of endpoints.entries())
    options.plan.edits.push({
      kind: "set_route_path",
      route: createRoutePath({
        id: "wall-wire-" + i,
        netId,
        start,
        end: endpoints[(i + 1) % endpoints.length]!,
        bends: [],
        modes: ["manual"],
      }),
    });
  return p;
}

it("refuses the named marker when foreign wires enclose its pin", () => {
  const fixture = rc(true);
  const { options, marker } = fixture;
  wireWall(fixture, -4, -4, 4, 4);
  expect(() => applyNativePlan(options)).toThrow(
    expect.objectContaining({
      cause: expect.objectContaining({
        code: "NATIVE_MARKER_UNSEATED",
        marker: marker.instanceId,
      }),
    }),
  );
});

it("publishes a 12-unit ground lead in a gap between coarse seats", () => {
  const fixture = rc(false);
  const { options, marker, home } = fixture;
  // At 8 units the ground hits the capacitor. At 16 it hits the lower wire.
  const pin = wireWall(fixture, -56, -12, 10, 36);
  const applied = applyNativePlan(options);
  const browser = browserResult({
    ...options,
    validation: applied.report,
    expected: applied.project,
  });
  expect(browser.resultKind).toBe("complete");
  const doc = applied.project.documents[0]!;
  expect(doc.presentation.grid).toBe(2);
  const lead = doc.routes.find((route) =>
    routeEndpoints(route).some(
      (e) => e.kind === "terminal" && e.instanceId === marker.instanceId,
    ),
  )!;
  expect(routeEndpoints(lead)).toEqual([home, marker]);
  expect(
    resolveEndpointPoint(
      doc,
      createProjectSymbolResolver(applied.project, builtInSymbols),
      marker,
    ),
  ).toEqual({ x: pin.x, y: pin.y + 12 });
});

it("keeps the ground upright when a rotated coarse seat and an upright fine seat both fit", () => {
  const fixture = rc(false);
  // Widen the enclosure so a sideways ground also fits on the coarse grid.
  const pin = wireWall(fixture, -56, -12, 42, 36);
  const { project } = publish(fixture.options);
  const doc = project.documents[0]!;
  const ground = doc.instances.find((i) => i.id === fixture.marker.instanceId)!;
  expect(ground.placement?.rotation).toBe(0);
  const resolver = createProjectSymbolResolver(project, builtInSymbols);
  expect(resolveEndpointPoint(doc, resolver, fixture.marker)).toEqual({
    x: pin.x,
    y: pin.y + 12,
  });
});

it("retries a blocked ground after another authored ground vacates its seat", () => {
  const { project, wire, home, marker, netId } = rcSource(false);
  const doc = project.documents[0]!;
  const blocker = terminal("z-copy", "0");
  const secondHome = terminal("R1", "2");
  const resolver = createProjectSymbolResolver(project, builtInSymbols);
  const pin = resolveEndpointPoint(doc, resolver, secondHome)!;
  doc.instances.push({
    id: blocker.instanceId,
    symbolId: "ground",
    placement: { position: { x: 330, y: 90 }, rotation: 0, mirror: "none" },
  });
  doc.nets
    .find((n) => n.id === netId)!
    .terminals.push({
      instanceId: blocker.instanceId,
      pinName: blocker.pinName,
    });
  doc.routes.push(
    createRoutePath({
      id: "original-blocker",
      netId,
      start: secondHome,
      end: blocker,
      bends: [{ x: pin.x, y: 80 }],
      modes: ["manual", "manual"],
    }),
  );

  const options = input(project, wire);
  wireWall({ options, home }, -56, -12, 10, 36);
  expect(options.plan.leftoverMarkers?.map((item) => item.marker)).toEqual([
    marker,
    blocker,
  ]);
  const { report } = publish(options);
  expect(
    report.nativeMarkerSeats.actions.map((a) => [a.instanceId, a.home]),
  ).toEqual([
    [blocker.instanceId, secondHome],
    [marker.instanceId, home],
  ]);
});

it("publishes the shortest two-bend lead around the end of a foreign wire", () => {
  const fixture = rc(false);
  const { options, marker, home } = fixture;
  const pin = wireWall(fixture, -56, -12, 28, 42);
  const netId = Object.keys(options.plan.powerGeometry)[0]!;
  const left = junction(options.plan, netId, "shelf-left", {
    x: pin.x - 4,
    y: pin.y + 10,
  });
  const right = junction(options.plan, netId, "shelf-right", {
    x: pin.x + 6,
    y: pin.y + 10,
  });
  options.plan.edits.push({
    kind: "set_route_path",
    route: createRoutePath({
      id: "shelf",
      netId,
      start: left,
      end: right,
      bends: [],
      modes: ["manual"],
    }),
  });

  const { project } = publish(options);
  const doc = project.documents[0]!;
  const lead = doc.routes.find((r) =>
    routeEndpoints(r).some(
      (p) => p.kind === "terminal" && p.instanceId === marker.instanceId,
    ),
  )!;
  expect(routeEndpoints(lead)).toEqual([home, marker]);
  const resolver = createProjectSymbolResolver(project, builtInSymbols);
  expect(resolveRouteGeometry(doc, resolver, lead)?.centerline).toEqual([
    pin,
    { x: pin.x, y: pin.y + 2 },
    { x: pin.x + 14, y: pin.y + 2 },
    { x: pin.x + 14, y: pin.y + 4 },
  ]);
});

it("keeps a locked marker that already lands on a pin of its net", () => {
  // Where the layout puts C1.1 when the ground is free to move.
  const free = rc(false);
  const seated = applyNativePlan(free.options).project;
  const resolver = createProjectSymbolResolver(seated, builtInSymbols);
  const planned = resolveEndpointPoint(
    seated.documents[0]!,
    resolver,
    free.home,
  )!;
  const { project, wire, marker } = rcSource(false, planned);
  // The planned pin can sit on the layout's finer grid.
  project.documents[0]!.presentation.grid =
    seated.documents[0]!.presentation.grid;
  const options = input(project, wire);
  options.plan.edits.push({
    kind: "set_layout_group",
    group: {
      id: "locked-marker",
      kind: "custom",
      objectIds: [marker.instanceId],
      locked: true,
    },
  });
  const applied = publish(options);
  expect(
    applied.report.nativeMarkerSeats.actions.some(
      (a) => a.instanceId === marker.instanceId,
    ),
  ).toBe(false);
});

it("seats two leftover grounds that touch only each other", () => {
  const { project, wire, marker } = rcSource(false, { x: 600, y: 400 });
  const doc = project.documents[0]!;
  const first = doc.instances.find((i) => i.id === marker.instanceId)!;
  // A second ground, upside down, whose pin meets the first one's pin.
  doc.instances.push({
    id: "copy-2",
    symbolId: "ground",
    placement: {
      position: { x: 600, y: 390 },
      rotation: 180,
      mirror: "none",
    },
  });
  doc.nets
    .find((n) => n.terminals.some((t) => t.instanceId === first.id))!
    .terminals.push({ instanceId: "copy-2", pinName: "0" });
  const applied = publish(input(project, wire));
  const seated = applied.report.nativeMarkerSeats.actions.map(
    (a) => a.instanceId,
  );
  expect(seated).toEqual(expect.arrayContaining([marker.instanceId, "copy-2"]));
});

it("refuses a locked marker that must move without searching seats", () => {
  const fixture = rc(false);
  const { options, marker } = fixture;
  wireWall(fixture, -56, -12, 10, 36);
  options.plan.edits.push({
    kind: "set_layout_group",
    group: {
      id: "locked-marker",
      kind: "custom",
      objectIds: [marker.instanceId],
      locked: true,
    },
  });
  expect(() => applyNativePlan(options)).toThrow(
    expect.objectContaining({
      cause: expect.objectContaining({
        code: "NATIVE_MARKER_UNSEATED",
        marker: marker.instanceId,
        message: expect.stringMatching(
          /locked by layout intent locked-marker/u,
        ),
      }),
    }),
  );
});

it("replays a footprint repair and a leftover seat when normalization splits the original lead", () => {
  const { options, marker } = rc(false);
  const { plan } = options;
  const ground = plan.powerMarkers![0]!;
  const end = terminal(ground.instanceId, ground.pinName);
  const cap = terminal("C1", "2");
  const lead = plan.edits.find(
    (e) =>
      e.kind === "set_route_path" &&
      routeEndpoints(e.route).some(
        (p) => p.kind === "terminal" && p.instanceId === ground.instanceId,
      ),
  );
  if (lead?.kind !== "set_route_path")
    throw new Error("Missing capacitor ground lead");
  const bend = { x: 252, y: 64 };
  lead.route = createRoutePath({
    id: lead.route.id,
    netId: ground.netId,
    start: cap,
    end,
    bends: [bend],
    modes: ["manual", "manual"],
  });
  plan.edits.push({
    kind: "move_instance",
    instanceId: ground.instanceId,
    position: { x: 252, y: 118 },
  });
  // The two routes overlap from C1.2 to the bend. Commit creates a branch
  // junction there. A foreign wire clips the bottom of the ground footprint.
  const tip = junction(plan, ground.netId, "tip", { x: 232, y: 64 });
  const foreign = Object.keys(plan.signalGeometry)[0]!;
  const left = junction(plan, foreign, "left", { x: 230, y: 128 });
  const right = junction(plan, foreign, "right", { x: 274, y: 128 });
  plan.edits.push(
    {
      kind: "set_route_path",
      route: createRoutePath({
        id: "overlap",
        netId: ground.netId,
        start: cap,
        end: tip,
        bends: [],
        modes: ["manual"],
      }),
    },
    {
      kind: "set_route_path",
      route: createRoutePath({
        id: "obstacle",
        netId: foreign,
        start: left,
        end: right,
        bends: [],
        modes: ["manual"],
      }),
    },
  );

  const applied = applyNativePlan(options);
  expect(
    applied.report.nativeMarkerSeats.actions.map((a) => [
      a.instanceId,
      a.reason,
    ]),
  ).toEqual([
    [ground.instanceId, "native-marker-footprint"],
    [marker.instanceId, "authored-marker"],
  ]);
  const browser = browserResult({
    ...options,
    validation: applied.report,
    expected: applied.project,
  });
  expect(browser.resultKind).toBe("complete");
  expect(browser.validation.nativeAudit.unsafeProblems).toEqual([]);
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
