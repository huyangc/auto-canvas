import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import {
  executeTransaction,
  MAX_SCHEMATIC_EDITS_PER_TRANSACTION,
} from "@icm/edit-engine";
import {
  createLabelClearanceContext,
  resolveEndpointConnection,
  resolveEndpointPoint,
  resolveDraftingTextInkBounds,
  resolveRouteGeometry,
  resolveVisualAnchor,
  nearestRouteSegment,
  visibleInstanceBounds,
} from "@icm/derived";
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
  return { ...applied, browser };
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

it("seats a ground from the middle of a wire beside a device on that conductor", () => {
  const { project, wire, marker, home, netId } = rcSource(false, {
    x: 290,
    y: 130,
  });
  const doc = project.documents[0]!;
  // R1.2 at (260, 100) is closer, but only C1.1 owns the tapped wire.
  doc.junctions.push({ id: "wire-end", netId, position: { x: 350, y: 130 } });
  doc.routes.push(
    createRoutePath({
      id: "tapped-wire",
      netId,
      start: home,
      end: { kind: "junction", junctionId: "wire-end" },
      bends: [{ x: 80, y: 130 }],
      modes: ["manual", "manual"],
    }),
  );
  const applied = publish(input(project, wire));
  expect(applied.report.nativeMarkerSeats.actions).toContainEqual(
    expect.objectContaining({ instanceId: marker.instanceId, home }),
  );
});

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

it.each([false, true])(
  "refuses the named marker when foreign wires enclose its pin (with blocking ink=%s)",
  (blockedByInk) => {
    const { project, wire, marker, home } = rcSource(true);
    if (blockedByInk) addAttachmentNote(project, { x: 332, y: 68 });
    const options = input(project, wire);
    wireWall({ options, home }, -4, -4, 4, 4);
    expect(() => applyNativePlan(options)).toThrow(
      expect.objectContaining({
        cause: expect.objectContaining({
          code: "NATIVE_MARKER_UNSEATED",
          marker: marker.instanceId,
        }),
      }),
    );
  },
);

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

it.each([true, false])(
  "uses the visible tip when a capacitor pin has a separate routing landing (touching=%s)",
  (touching) => {
    // The fixture rotates C1's north pin to the right. Its shortened artwork
    // ends at x=330, and the route still starts on the original x=332 landing.
    const { project, wire, marker, home } = rcSource(false, {
      x: touching ? 330 : 332,
      y: 64,
    });
    project.documents[0]!.presentation.grid = 2;
    const symbol = project.componentDefinitions!.find(
      (d) => d.symbol.id === "capacitor",
    )!.symbol;
    const pin = symbol.pins.find((p) => p.name === home.pinName)!;
    pin.routing = { escape: "outward", preferredLanding: { ...pin.at } };
    pin.at.y = -18;
    const stem = symbol.primitives.find(
      (p) => p.kind === "line" && p.to.y === -20,
    );
    if (stem?.kind !== "line") throw new Error("Missing capacitor lead");
    stem.to.y = -18;
    const options = input(project, wire);
    options.plan.edits.push({
      kind: "set_layout_group",
      group: {
        id: "locked-copy",
        kind: "custom",
        objectIds: [marker.instanceId],
        locked: true,
      },
    });
    if (touching) {
      const applied = publish(options);
      const doc = applied.project.documents[0]!;
      const resolver = createProjectSymbolResolver(
        applied.project,
        builtInSymbols,
      );
      const device = resolveEndpointConnection(doc, resolver, home)!;
      const ground = resolveEndpointConnection(doc, resolver, marker)!;
      expect(device.contactPoint).toEqual(ground.contactPoint);
      expect(device.gridLanding).not.toEqual(ground.gridLanding);
    } else {
      expect(() => applyNativePlan(options)).toThrow(
        expect.objectContaining({
          cause: expect.objectContaining({
            code: "NATIVE_MARKER_UNSEATED",
            marker: marker.instanceId,
          }),
        }),
      );
    }
  },
);

it("reseats a ground whose tip touches C1 while its bars lie over C1's body", () => {
  const { project, wire, marker } = rcSource(false, { x: 332, y: 64 });
  const doc = project.documents[0]!;
  doc.presentation.grid = 2;
  doc.instances.find((i) => i.id === marker.instanceId)!.placement = {
    position: { x: 322, y: 64 },
    rotation: 90,
    mirror: "none",
  };
  const applied = publish(input(project, wire));
  expect(applied.report.nativeMarkerSeats.actions).toContainEqual(
    expect.objectContaining({ instanceId: marker.instanceId }),
  );
});

it("reseats a ground when a foreign wire crosses its bars below a confirmed contact", () => {
  const { project, wire, marker } = rcSource(false, { x: 332, y: 64 });
  project.documents[0]!.presentation.grid = 2;
  const options = input(project, wire);
  const netId = Object.keys(options.plan.powerGeometry)[0]!;
  const start = junction(options.plan, netId, "wire-left", { x: 322, y: 80 });
  const end = junction(options.plan, netId, "wire-right", { x: 342, y: 80 });
  options.plan.edits.push({
    kind: "set_route_path",
    route: createRoutePath({
      id: "crossing-wire",
      netId,
      start,
      end,
      bends: [],
      modes: ["manual"],
    }),
  });
  const applied = publish(options);
  expect(applied.report.nativeMarkerSeats.actions).toContainEqual(
    expect.objectContaining({ instanceId: marker.instanceId }),
  );
});

it("moves a ground touching a device pin when its body would cover a label", () => {
  const { project, wire, marker } = rcSource(false, { x: 332, y: 64 });
  const doc = project.documents[0]!;
  doc.presentation.grid = 2;
  const label = doc.annotations.find((a) => a.id === "instance-label-R1")!;
  label.anchor = { kind: "free", position: { x: 332, y: 84 } };
  label.locked = true;
  const applied = publish(input(project, wire));
  expect(applied.report.nativeMarkerSeats.actions).toContainEqual(
    expect.objectContaining({ instanceId: marker.instanceId }),
  );
  const after = applied.project.documents[0]!;
  const resolver = createProjectSymbolResolver(applied.project, builtInSymbols);
  const bounds = visibleInstanceBounds(after, resolver).find(
    (b) => b.id === marker.instanceId,
  )!.bounds;
  expect(
    createLabelClearanceContext(after, resolver).overlapsAt(
      bounds,
      marker.instanceId,
    ),
  ).toEqual([]);
});

it("routes a marker lead clear of visible label ink between the marker and its pin", () => {
  const { project, wire, marker } = rcSource(false);
  const label = project.documents[0]!.annotations.find(
    (a) => a.id === "instance-label-R1",
  )!;
  label.anchor = { kind: "free", position: { x: 326, y: 79 } };
  label.locked = true;
  const applied = publish(input(project, wire));
  const doc = applied.project.documents[0]!;
  const resolver = createProjectSymbolResolver(applied.project, builtInSymbols);
  const route = doc.routes.find((r) =>
    routeEndpoints(r).some(
      (e) => e.kind === "terminal" && e.instanceId === marker.instanceId,
    ),
  )!;
  const labels = createLabelClearanceContext(doc, resolver);
  const segments = resolveRouteGeometry(doc, resolver, route)!.segments;
  expect(segments.length).toBeGreaterThan(0);
  for (const { from, to } of segments) {
    const bounds = {
      x: Math.min(from.x, to.x),
      y: Math.min(from.y, to.y),
      width: Math.abs(to.x - from.x),
      height: Math.abs(to.y - from.y),
    };
    expect(labels.overlapsAt(bounds, marker.instanceId)).not.toContain(
      label.id,
    );
  }
});

function addAttachmentNote(project: CircuitProject, position: Point) {
  const noteId = "attachment-note";
  project.documents[0]!.drafting = {
    objects: [
      {
        id: noteId,
        kind: "text",
        anchor: { kind: "free", position },
        alignment: "middle",
        rotation: 0,
        locked: false,
        zIndex: 0,
        content: { runs: [{ kind: "text", value: "X" }] },
      },
    ],
  };
  return noteId;
}

it("publishes a copied ground when a movable note covers its attachment point", () => {
  const { project, wire, home, marker } = rcSource(false);
  const noteId = addAttachmentNote(project, { x: 332, y: 68 });
  const applied = publish(input(project, wire));
  const doc = applied.project.documents[0]!;
  const lead = doc.routes.find((route) =>
    routeEndpoints(route).some(
      (e) => e.kind === "terminal" && e.instanceId === marker.instanceId,
    ),
  )!;
  expect(routeEndpoints(lead)).toEqual([home, marker]);
  const resolver = createProjectSymbolResolver(applied.project, builtInSymbols);
  const labels = createLabelClearanceContext(doc, resolver);
  const noteBounds = labels.labelBounds(noteId);
  if (!noteBounds) throw new Error("The published drawing is missing the note");
  const conflicts = labels.conflictsAt(noteBounds, noteId);
  expect(conflicts).not.toContain(marker.instanceId);
  expect(conflicts).not.toContain(lead.id);
  expect(applied.report.drawingWarnings ?? []).not.toContainEqual(
    expect.objectContaining({ objectId: noteId }),
  );
});

it("keeps the copied ground clear of the authored note position when another seat fits", () => {
  const { project, wire, marker } = rcSource(false);
  const usual = publish(input(project, wire)).project.documents[0]!;
  // The usual ground sits on this note, but a lead to the side fits.
  const noteId = addAttachmentNote(project, { x: 332, y: 90 });
  const resolver = createProjectSymbolResolver(project, builtInSymbols);
  const originalBounds = createLabelClearanceContext(
    project.documents[0]!,
    resolver,
  ).labelBounds(noteId)!;
  expect(
    createLabelClearanceContext(usual, resolver).conflictsAt(
      originalBounds,
      noteId,
    ),
  ).toContain(marker.instanceId);
  const applied = publish(input(project, wire));
  const labels = createLabelClearanceContext(
    applied.project.documents[0]!,
    resolver,
  );
  expect(labels.conflictsAt(originalBounds, noteId)).not.toContain(
    marker.instanceId,
  );
});

it.each([false, true])(
  "keeps a locked stroke in place and warns once per object crossing the new lead (touching note=%s)",
  (touchingNote) => {
    const { project, wire } = rcSource(false);
    const position = { x: 332, y: 68 };
    const ids = ["locked-circle"];
    project.documents[0]!.drafting = { objects: [] };
    if (touchingNote) ids.push(addAttachmentNote(project, position));
    project.documents[0]!.drafting!.objects.push({
      id: "locked-circle",
      kind: "circle",
      anchor: { kind: "free", position },
      center: position,
      radius: 1,
      lineStyle: "solid",
      locked: true,
      zIndex: 0,
    });
    const applied = publish(input(project, wire));
    expect(applied.project.documents[0]!.drafting).toEqual(
      project.documents[0]!.drafting,
    );
    expect(
      applied.report.drawingWarnings?.map((w) => w.objectId).sort(),
    ).toEqual(ids.sort());
    for (const id of ids)
      expect(
        applied.browser.result.diagnostics.filter(
          (d) => d.severity === "warning" && d.message.includes(id),
        ),
      ).toHaveLength(1);
  },
);

it.each([false, true])(
  "publishes with one warning when a fixed free label covers the only marker seat (direct contact=%s)",
  (direct) => {
    const { project, wire, marker } = rcSource(
      false,
      direct ? { x: 332, y: 64 } : undefined,
    );
    const doc = project.documents[0]!;
    doc.presentation.grid = 2;
    const label = doc.annotations.find((a) => a.id === "instance-label-R1")!;
    label.anchor = { kind: "free", position: { x: 328, y: direct ? 84 : 68 } };
    label.locked = true;
    const options = input(project, wire);
    if (direct)
      options.plan.edits.push({
        kind: "set_layout_group",
        group: {
          id: "locked-copy",
          kind: "custom",
          objectIds: [marker.instanceId],
          locked: true,
        },
      });
    const applied = publish(options);
    const saved = applied.project.documents[0]!;
    expect(saved.annotations.find((a) => a.id === label.id)).toMatchObject({
      anchor: label.anchor,
      locked: true,
    });
    expect(applied.report.drawingWarnings?.map((w) => w.objectId)).toEqual([
      label.id,
    ]);
    const action = applied.report.nativeMarkerSeats.actions.find(
      (a) => a.instanceId === marker.instanceId,
    );
    if (direct) {
      expect(action).toBeUndefined();
      expect(
        saved.instances.find((i) => i.id === marker.instanceId)?.placement,
      ).toEqual(
        doc.instances.find((i) => i.id === marker.instanceId)?.placement,
      );
    } else {
      expect(action).toBeDefined();
    }
  },
);

it("warns for a note on the middle piece of a marker lead split at two junctions", () => {
  const { project, wire, netId } = rcSource(false);
  const doc = project.documents[0]!;
  const label = doc.annotations.find((a) => a.id === "instance-label-R1")!;
  label.anchor = { kind: "free", position: { x: 328, y: 68 } };
  label.locked = true;
  const noteId = addAttachmentNote(project, { x: 332, y: 73 });
  const note = doc.drafting!.objects[0]!;
  note.locked = true;
  note.styleOverride = { sizeScale: 0.35 };
  const options = input(project, wire);
  const start = junction(options.plan, netId, "upper-tap", { x: 332, y: 66 });
  const end = junction(options.plan, netId, "lower-tap", { x: 332, y: 78 });

  const applied = publish(options);
  const saved = applied.project.documents[0]!;
  const savedNote = saved.drafting?.objects.find((o) => o.id === noteId);
  if (savedNote?.kind !== "text") throw new Error("Missing published note");
  const resolver = createProjectSymbolResolver(applied.project, builtInSymbols);
  const clearance = createLabelClearanceContext(saved, resolver);
  const bounds = resolveDraftingTextInkBounds(
    saved,
    resolver,
    savedNote,
    clearance.routing,
  );
  const hits = clearance.wireInkAt(bounds);
  expect(
    saved.routes.filter((r) => hits.includes(r.id)).map(routeEndpoints),
  ).toEqual([[start, end]]);
  expect(applied.report.drawingWarnings?.map((w) => w.objectId).sort()).toEqual(
    [noteId, label.id].sort(),
  );
});

it("reports the exhausted atomic edit budget before trying a marker placement", () => {
  const { options, marker } = rc(false);
  while (options.plan.edits.length < MAX_SCHEMATIC_EDITS_PER_TRANSACTION)
    options.plan.edits.push({ kind: "set_document_grid", grid: 2 });
  expect(() => applyNativePlan(options)).toThrow(
    `NATIVE_TRANSACTION_REJECTED: Seating marker ${marker.instanceId} requires two edits. The atomic edit budget has 0 available.`,
  );
});

it("seats two leftover grounds that touch only each other", () => {
  const { project, wire, marker } = rcSource(false, { x: 600, y: 400 });
  const doc = project.documents[0]!;
  doc.presentation.grid = 1;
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
  expect(applied.report.nativeMarkerSeats.attempts).toBeLessThan(128);
}, 30_000);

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
  const vdd = after.annotations.filter(
    (a) =>
      a.netId === "net-power-vdd7" &&
      (a.kind === "net-label" || a.kind === "power-label") &&
      a.visible !== false,
  );
  expect(vdd.map((a) => a.id)).toEqual(["label-VDD7"]);
  const repeated = publish(input(applied.project, wire)).project.documents.find(
    (d) => d.id === before.id,
  )!;
  expect(
    repeated.annotations
      .filter((a) => a.netId === "net-power-vdd7" && a.visible !== false)
      .map((a) => a.id),
  ).toEqual(["label-VDD7"]);
  const vddPoint = resolveVisualAnchor(after, resolver, vdd[0]!.anchor);
  const supply = resolveEndpointPoint(after, resolver, terminal("R3", "1"))!;
  expect(vddPoint.resolved).toBe(true);
  expect(
    Math.hypot(vddPoint.position.x - supply.x, vddPoint.position.y - supply.y),
  ).toBeLessThan(80);
  const arrow = after.annotations.find((a) => a.id === "current-4")!;
  expect(arrow.markerKind).toBe("current");
  expect(arrow.anchor.kind).toBe("route");
  if (arrow.anchor.kind !== "route")
    throw new Error("Missing current arrow route");
  const { routeId } = arrow.anchor;
  const currentRoute = after.routes.find((r) => r.id === routeId)!;
  const drain = after.nets.find((n) =>
    n.terminals.some((p) => p.instanceId === "M2" && p.pinName === "D"),
  )!;
  expect(currentRoute.netId).toBe(drain.id);
  expect(resolveVisualAnchor(after, resolver, arrow.anchor).resolved).toBe(
    true,
  );
  const note = (id: string) =>
    resolveVisualAnchor(
      after,
      resolver,
      after.drafting!.objects.find((o) => o.id === id)!.anchor,
    ).position;
  const gate = after.nets.find((n) =>
    n.terminals.some((p) => p.instanceId === "M2" && p.pinName === "G"),
  )!;
  const plus = note("note-5");
  const distances = after.routes
    .filter((r) => r.netId === gate.id)
    .flatMap((r) => {
      const geometry = resolveRouteGeometry(after, resolver, r);
      const hit = geometry && nearestRouteSegment(geometry, plus);
      return hit
        ? [Math.hypot(hit.point.x - plus.x, hit.point.y - plus.y)]
        : [];
    });
  expect(Math.min(...distances)).toBeLessThan(52);
  const m2 = after.instances.find((i) => i.id === "M2")!.placement!.position;
  for (const id of ["note-6", "note-7"]) {
    const p = note(id);
    expect(Math.hypot(p.x - m2.x, p.y - m2.y)).toBeLessThan(100);
  }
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
