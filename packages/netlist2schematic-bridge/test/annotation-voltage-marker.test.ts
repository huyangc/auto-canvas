import { expect, it } from "vitest";
import { boxesIntersect, draftingBounds } from "@icm/auto-layout";
import {
  createLabelClearanceContext,
  resolveDocumentStyleProfile,
} from "@icm/derived";
import {
  createEmptyProject,
  createRoutePath,
  type Annotation,
  type DraftingObject,
} from "@icm/model";
import { renderDocumentSvg } from "@icm/render-svg";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { annotationFollow } from "../src/annotation-follow.js";
import { draftingFollow } from "../src/drafting-follow.js";

function markerFixture() {
  const project = createEmptyProject("project", "Voltage marker");
  const source = project.documents[0]!;
  source.presentation.grid = 1;
  const resolver = createProjectSymbolResolver(project, builtInSymbols);
  source.nets.push({ id: "signal", terminals: [] });
  source.junctions.push(
    { id: "top", netId: "signal", position: { x: 0, y: 0 } },
    { id: "bottom", netId: "signal", position: { x: 0, y: 200 } },
  );
  const wire = (id: string) =>
    createRoutePath({
      id,
      netId: "signal",
      start: { kind: "junction", junctionId: "top" },
      end: { kind: "junction", junctionId: "bottom" },
      bends: [],
      modes: ["manual"],
    });
  const old = wire("old");
  source.routes.push(old);
  const marker: Annotation = {
    id: "voltage",
    kind: "route-marker",
    markerKind: "voltage",
    content: { runs: [{ kind: "text", value: "Vdrop" }] },
    anchor: {
      kind: "route",
      routeId: old.id,
      legId: old.legs[0]!.id,
      t: 0.5,
      normalOffset: -60,
      direction: "forward",
      orientation: "follow",
      fallbackPosition: { x: 60, y: 100 },
    },
    alignment: "start",
    rotation: 90,
    locked: false,
  };
  source.annotations.push(marker);
  const replacement = wire("new");
  function replaceWire() {
    const seated = structuredClone(source);
    seated.routes = seated.routes.map((route) =>
      route.id === old.id ? replacement : route,
    );
    seated.annotations = seated.annotations.map((a) =>
      a.anchor.kind === "route"
        ? {
            ...a,
            anchor: { kind: "free", position: a.anchor.fallbackPosition },
          }
        : a,
    );
    return seated;
  }
  return { source, marker, resolver, replacement, replaceWire };
}

it.each([
  { part: "upright caption", position: { x: 23, y: 97 } },
  { part: "turned polarity sign", position: { x: 8, y: 84 } },
])("seats a voltage marker clear of ink at its $part", ({ position }) => {
  const { source, marker, resolver, replacement, replaceWire } =
    markerFixture();
  source.annotations.push({
    id: "fixed",
    kind: "power-label",
    netId: "signal",
    content: { runs: [{ kind: "text", value: "X" }] },
    anchor: { kind: "free", position },
    alignment: "middle",
    sizeScale: 0.4,
    rotation: 0,
    locked: false,
  });
  const paint = { objectIds: new Set([marker.id]) };
  const originalSvg = renderDocumentSvg(source, resolver, paint);
  expect(originalSvg).toContain('<text x="0" y="100" text-anchor="start"');
  expect(originalSvg).toContain('data-role="polarity-positive" x="8" y="92"');
  const seated = replaceWire();
  const [change] = annotationFollow(source, seated, resolver, {
    powerMarkers: [],
    edits: [{ kind: "set_route_path", route: replacement }],
  });
  expect(change?.edits).toMatchObject([
    {
      kind: "upsert_schematic_annotation",
      annotation: { id: marker.id, anchor: { kind: "route", t: 0.25 } },
    },
  ]);
  const edit = change?.edits[0];
  if (edit?.kind !== "upsert_schematic_annotation")
    throw Error("missing marker");
  seated.annotations[0] = edit.annotation;
  const savedSvg = renderDocumentSvg(seated, resolver, paint);
  expect(savedSvg).toContain('<text x="0" y="50" text-anchor="start"');
  expect(savedSvg).toContain('data-role="polarity-positive" x="8" y="42"');
});

it.each(["caption", "positive sign"])(
  "moves the voltage marker when only a junction dot touches its %s",
  (part) => {
    const { source, marker, resolver, replacement, replaceWire } =
      markerFixture();
    const caption = createLabelClearanceContext(source, resolver).measure({
      ...marker,
      rotation: 0,
      anchor: { kind: "free", position: { x: 0, y: 100 } },
    }).inkBounds;
    // The positive sign on the vertical wire occupies x = 1..15, y = 78..95.5.
    const x =
      part === "caption" ? Math.ceil(caption.x + caption.width) + 1 : 16;
    const y = part === "caption" ? 98 : 80;
    source.nets.push({ id: "branch", terminals: [] });
    source.junctions.push({ id: "tee", netId: "branch", position: { x, y } });
    for (const [end, dx, dy] of [
      ["up", 0, -5],
      ["down", 0, 5],
      ["right", 5, 0],
    ] as const) {
      source.junctions.push({
        id: end,
        netId: "branch",
        position: { x: x + dx, y: y + dy },
      });
      source.routes.push(
        createRoutePath({
          id: end + "-wire",
          netId: "branch",
          start: { kind: "junction", junctionId: "tee" },
          end: { kind: "junction", junctionId: end },
          bends: [],
          modes: ["manual"],
        }),
      );
    }
    const [change] = annotationFollow(source, replaceWire(), resolver, {
      powerMarkers: [],
      edits: [{ kind: "set_route_path", route: replacement }],
    });
    expect(change?.edits).toMatchObject([
      {
        kind: "upsert_schematic_annotation",
        annotation: { id: marker.id, anchor: { kind: "route", t: 0.25 } },
      },
    ]);
  },
);

it.each(["voltage", "current"] as const)(
  "keeps the rendered %s caption at the conductor point when the wire disappears",
  (markerKind) => {
    const { source, marker, resolver, replaceWire } = markerFixture();
    if (marker.anchor.kind !== "route") throw Error("missing source wire");
    marker.markerKind = markerKind;
    if (markerKind === "current") marker.anchor.orientation = "horizontal";
    const paint = { objectIds: new Set([marker.id]) };
    const sourceSvg = renderDocumentSvg(source, resolver, paint);
    expect(sourceSvg).toContain('<text x="0" y="100" text-anchor=');
    const seated = replaceWire();
    seated.routes = [];
    const [change] = annotationFollow(source, seated, resolver, {
      powerMarkers: [],
      edits: [],
    });
    expect(change?.warning).toBeDefined();
    const edit = change?.edits[0];
    if (edit?.kind !== "upsert_schematic_annotation")
      throw Error("missing fallback");
    expect(edit.annotation.anchor).toEqual({
      kind: "free",
      position: { x: 0, y: 100 },
    });
    seated.annotations = [edit.annotation];
    expect(renderDocumentSvg(seated, resolver, paint)).toContain(
      '<text x="0" y="100" text-anchor=',
    );
  },
);

it.each([
  { part: "caption", position: { x: 23, y: 97 } },
  { part: "polarity sign", position: { x: 8, y: 84 } },
])(
  "keeps drafting text clear of the voltage marker’s rendered $part",
  ({ part, position }) => {
    const { source, marker, resolver } = markerFixture();
    const note: DraftingObject = {
      id: "note",
      kind: "text",
      anchor: { kind: "free", position },
      content: { runs: [{ kind: "text", value: "x" }] },
      alignment: "middle",
      locked: false,
      rotation: 0,
      zIndex: 0,
    };
    source.drafting = { objects: [note] };
    // The vertical conductor turns the positive sign to (8, 92); its
    // caption stays upright, with its baseline at (0, 100).
    const obstacle =
      part === "polarity sign"
        ? { x: 1, y: 78, width: 14, height: 17.5 }
        : createLabelClearanceContext(source, resolver).measure({
            ...marker,
            rotation: 0,
            anchor: { kind: "free", position: { x: 0, y: 100 } },
          }).inkBounds;
    const overlap = (document: typeof source) =>
      draftingBounds(document, resolver).some(({ bounds }) =>
        boxesIntersect(bounds, obstacle),
      );
    expect(overlap(source)).toBe(true);
    const seated = structuredClone(source);
    const [change] = draftingFollow(source, seated, resolver);
    expect(change?.warning).toBeUndefined();
    const edit = change?.edits[0];
    if (edit?.kind !== "upsert_drafting_object")
      throw Error("expected a moved note");
    seated.drafting = { objects: [edit.object] };
    expect(overlap(seated)).toBe(false);
  },
);

it.each([0.5, 0.55])(
  "separates rotated current arrowheads when the second marker starts at t=%s",
  (t) => {
    const { source, marker, resolver, replacement, replaceWire } =
      markerFixture();
    if (marker.anchor.kind !== "route") throw Error("missing source wire");
    marker.markerKind = "current";
    source.annotations.push({
      ...marker,
      id: "second-arrow",
      anchor: {
        ...marker.anchor,
        normalOffset: 60,
        t,
        fallbackPosition: { x: -60, y: t * 200 },
      },
    });
    const seated = replaceWire();
    const changes = annotationFollow(source, seated, resolver, {
      powerMarkers: [],
      edits: [{ kind: "set_route_path", route: replacement }],
    });
    const { arrowHeadLength } = resolveDocumentStyleProfile(
      seated.presentation,
    ).annotations;
    const centers = changes.map((change) => {
      expect(change.warning).toBeUndefined();
      const edit = change.edits[0];
      if (
        edit?.kind !== "upsert_schematic_annotation" ||
        edit.annotation.anchor.kind !== "route"
      )
        throw Error("missing attached current marker");
      expect(edit.annotation.anchor.routeId).toBe(replacement.id);
      const center = edit.annotation.anchor.t * 200;
      const svg = renderDocumentSvg(
        { ...seated, annotations: [edit.annotation] },
        resolver,
        { objectIds: new Set([edit.annotation.id]) },
      );
      expect(svg).toContain(
        `transform="rotate(90 0 ${center})"><polygon data-role="current-arrow-head" points="${arrowHeadLength / 2},${center} `,
      );
      return center;
    });
    expect(centers).toHaveLength(2);
    // The captions sit on opposite sides. Each turned head occupies its full
    // length along the vertical wire.
    expect(centers[0]).toBe(100);
    expect(Math.max(...centers) - Math.min(...centers)).toBeGreaterThanOrEqual(
      arrowHeadLength,
    );
  },
);
