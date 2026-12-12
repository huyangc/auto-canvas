import { expect, it } from "vitest";
import {
  createEmptyProject,
  createRoutePath,
  type Annotation,
} from "@icm/model";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { annotationFollow } from "../src/annotation-follow.js";
import { stableId } from "../src/python-json.js";

it("replaces the generated supply label beside the accepted quarter-leg seat", () => {
  const project = createEmptyProject("project", "Supply label");
  const source = project.documents[0]!;
  const resolver = createProjectSymbolResolver(project, builtInSymbols);
  const pin = { instanceId: "supply", pinName: "P" };
  const marker = { ...pin, netId: "rail", style: "positive-cap" } as const;
  source.instances.push({
    id: pin.instanceId,
    symbolId: "vdd-port",
    placement: { position: { x: 0, y: 0 }, rotation: 0, mirror: "none" },
  });
  source.nets.push({ id: "rail", terminals: [pin] });
  const oldPosition = { x: 160, y: 20 };
  source.junctions.push({ id: "old", netId: "rail", position: oldPosition });
  const label: Annotation = {
    id: "authored",
    kind: "power-label",
    netId: "rail",
    anchor: {
      kind: "object",
      objectId: "old",
      localOffset: { x: 0, y: 0 },
      fallbackPosition: oldPosition,
    },
    content: { runs: [{ kind: "text", value: "VDD" }] },
    alignment: "start",
    rotation: 0,
    locked: false,
  };
  source.annotations.push(label);
  const seated = structuredClone(source);
  const capId = stableId("label", [pin.instanceId, "net-label"]);
  const capOffset = { x: 14, y: -4 };
  seated.annotations = [
    { ...label, anchor: { kind: "free", position: oldPosition } },
    {
      ...label,
      id: capId,
      kind: "net-label",
      anchor: {
        kind: "object",
        objectId: pin.instanceId,
        localOffset: capOffset,
        fallbackPosition: capOffset,
      },
    },
  ];
  seated.nets.push({ id: "crossing", terminals: [] });
  seated.junctions = [
    { id: "end", netId: "rail", position: oldPosition },
    { id: "top", netId: "crossing", position: { x: 85, y: -80 } },
    { id: "bottom", netId: "crossing", position: { x: 85, y: 80 } },
  ];
  // The vertical wire blocks the midpoint at every offset. The first
  // quarter of the rail is within 40 units of the generated cap label.
  seated.routes = [
    createRoutePath({
      id: "rail-route",
      netId: "rail",
      start: { kind: "terminal", ...pin },
      end: { kind: "junction", junctionId: "end" },
      bends: [],
      modes: ["manual"],
    }),
    createRoutePath({
      id: "crossing-route",
      netId: "crossing",
      start: { kind: "junction", junctionId: "top" },
      end: { kind: "junction", junctionId: "bottom" },
      bends: [],
      modes: ["manual"],
    }),
  ];
  const [change] = annotationFollow(source, seated, resolver, {
    powerMarkers: [marker],
    edits: seated.routes.map((route) => ({ kind: "set_route_path", route })),
  });
  expect(change?.edits).toMatchObject([
    {
      kind: "upsert_schematic_annotation",
      annotation: { id: label.id, anchor: { kind: "route", t: 0.25 } },
    },
    { kind: "remove_schematic_annotation", annotationId: capId },
  ]);
});
