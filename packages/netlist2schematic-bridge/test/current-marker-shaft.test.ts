import { expect, it } from "vitest";
import {
  createEmptyProject,
  createRoutePath,
  type Annotation,
} from "@icm/model";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { annotationFollow } from "../src/annotation-follow.js";

it.each([
  {
    path: "straight shaft",
    endPoint: { x: 100, y: 0 },
    bends: [],
    expectedT: 0.98,
  },
  {
    path: "bend at the original station",
    endPoint: { x: 100, y: 70 },
    bends: [{ x: 100, y: 0 }],
    expectedT: 0.5,
  },
  {
    // Every head on the first leg also covers the parallel return at y=2.
    path: "return leg within the arrowhead width along the entire shaft",
    endPoint: { x: 0, y: 2 },
    bends: [
      { x: 100, y: 0 },
      { x: 100, y: 2 },
    ],
    expectedT: 0.98,
  },
])(
  "keeps the current arrow on its conductor at t=$expectedT for a $path",
  ({ endPoint, bends, expectedT }) => {
    const project = createEmptyProject("project", "Current arrow at a bend");
    const source = project.documents[0]!;
    const resolver = createProjectSymbolResolver(project, builtInSymbols);
    const start = { kind: "junction", junctionId: "start" } as const;
    const end = { kind: "junction", junctionId: "end" } as const;
    source.nets.push({ id: "signal", terminals: [] });
    source.junctions.push(
      { id: start.junctionId, netId: "signal", position: { x: 0, y: 0 } },
      { id: end.junctionId, netId: "signal", position: { x: 100, y: 0 } },
    );
    const wire = { netId: "signal", start, end };
    const old = createRoutePath({
      ...wire,
      id: "old",
      bends: [],
      modes: ["manual"],
    });
    source.routes.push(old);
    const marker = {
      id: "current",
      kind: "route-marker",
      markerKind: "current",
      content: { runs: [{ kind: "text", value: "I" }] },
      anchor: {
        kind: "route",
        routeId: old.id,
        legId: old.legs[0]!.id,
        t: 0.98,
        normalOffset: -32,
        direction: "forward",
        orientation: "follow",
        fallbackPosition: { x: 98, y: -32 },
      },
      alignment: "middle",
      rotation: 0,
      locked: false,
    } satisfies Annotation;
    source.annotations.push(marker);

    const seated = structuredClone(source);
    seated.junctions[1]!.position = endPoint;
    const replacement = createRoutePath({
      ...wire,
      id: "new",
      bends,
      modes: Array.from({ length: bends.length + 1 }, () => "manual"),
    });
    seated.routes = [replacement];
    seated.annotations = [
      {
        ...marker,
        anchor: { kind: "free", position: marker.anchor.fallbackPosition },
      },
    ];
    const [change] = annotationFollow(source, seated, resolver, {
      powerMarkers: [],
      edits: [{ kind: "set_route_path", route: replacement }],
    });
    expect(change?.warning).toBeUndefined();
    expect(change?.edits).toMatchObject([
      {
        kind: "upsert_schematic_annotation",
        annotation: {
          id: marker.id,
          anchor: {
            kind: "route",
            routeId: replacement.id,
            legId: replacement.legs[0]!.id,
            t: expectedT,
          },
        },
      },
    ]);
  },
);
