import { expect, it } from "vitest";
import {
  createEmptyProject,
  createRoutePath,
  type Annotation,
} from "@icm/model";
import { renderDocumentSvg } from "@icm/render-svg";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { annotationFollow } from "../src/annotation-follow.js";

it.each([
  { part: "upright caption", position: { x: 23, y: 97 } },
  { part: "turned polarity sign", position: { x: 8, y: 84 } },
])("seats a voltage marker clear of ink at its $part", ({ position }) => {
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
  source.annotations.push(marker, {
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
  const seated = structuredClone(source);
  const route = wire("new");
  seated.routes = [route];
  seated.annotations[0] = {
    ...marker,
    anchor: { kind: "free", position: { x: 60, y: 100 } },
  };
  const [change] = annotationFollow(source, seated, resolver, {
    powerMarkers: [],
    edits: [{ kind: "set_route_path", route }],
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
