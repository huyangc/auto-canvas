import { expect, it } from "vitest";
import {
  createEmptyProject,
  createRoutePath,
  type Annotation,
} from "@icm/model";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { annotationFollow } from "../src/annotation-follow.js";
import { formalLabelEdits } from "../src/formal-labels.js";
import { stableId } from "../src/python-json.js";

function supplyRail() {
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
  const follow = () =>
    annotationFollow(source, seated, resolver, {
      powerMarkers: [marker],
      edits: seated.routes.map((route) => ({ kind: "set_route_path", route })),
    });
  return { source, seated, label, pin, capId, follow, resolver };
}

it("rechecks legacy formal seats against a restored native supply connection", () => {
  const { source, seated, resolver } = supplyRail();
  const instanceId = "r1";
  seated.instances.push({
    id: instanceId,
    symbolId: "resistor",
    reference: "R1",
    placement: { position: { x: 48, y: 96 }, rotation: 0, mirror: "none" },
  });
  seated.annotations = [
    {
      id: "ref",
      kind: "instance-label",
      binding: { kind: "instance-reference", instanceId },
      anchor: {
        kind: "object",
        objectId: instanceId,
        localOffset: { x: 42, y: 0 },
        fallbackPosition: { x: 90, y: 96 },
      },
      content: { runs: [{ kind: "text", value: "R1" }] },
      alignment: "start",
      rotation: 0,
      locked: false,
    },
  ];
  const seat = { instanceId, x: 48, y: 24, anchor: "middle" as const };
  // Older plans contain no powerPresentation. The preferred seat overlaps
  // the restored horizontal lead at y=20, but is clear without that lead.
  const plan = { edits: [], formalLabels: [seat] };
  const free = structuredClone(seated);
  free.routes = free.routes.filter((r) => r.id !== "rail-route");
  expect(
    formalLabelEdits(source, free, resolver, plan)[0]?.edits[0],
  ).toMatchObject({
    annotation: { id: "ref", anchor: { fallbackPosition: { x: 48, y: 24 } } },
  });
  const applied = formalLabelEdits(source, seated, resolver, plan);
  expect(applied[0]?.edits[0]).toMatchObject({ annotation: { id: "ref" } });
  expect(applied[0]?.edits[0]).not.toMatchObject({
    annotation: { anchor: { fallbackPosition: { x: 48, y: 24 } } },
  });
});

it("replaces the generated supply label beside the accepted quarter-leg seat", () => {
  const { label, capId, follow } = supplyRail();
  const [change] = follow();
  expect(change?.edits).toMatchObject([
    {
      kind: "upsert_schematic_annotation",
      annotation: { id: label.id, anchor: { kind: "route", t: 0.25 } },
    },
    { kind: "remove_schematic_annotation", annotationId: capId },
  ]);
});

it("keeps a current caption in the space vacated by a replaced cap label", () => {
  const { source, seated, pin, capId, follow } = supplyRail();
  const oldRoute = createRoutePath({
    id: "old-rail",
    netId: "rail",
    start: { kind: "terminal", ...pin },
    end: { kind: "junction", junctionId: "old" },
    bends: [],
    modes: ["manual"],
  });
  source.routes.push(oldRoute);
  const captionPosition = { x: 20, y: -4 };
  const marker: Annotation = {
    id: "authored-current",
    kind: "route-marker",
    markerKind: "current",
    netId: "rail",
    content: { runs: [{ kind: "text", value: "I" }] },
    anchor: {
      kind: "route",
      routeId: oldRoute.id,
      legId: oldRoute.legs[0]!.id,
      t: 0.125,
      direction: "forward",
      normalOffset: -24,
      orientation: "follow",
      fallbackPosition: captionPosition,
    },
    alignment: "middle",
    rotation: 0,
    locked: false,
  };
  source.annotations.push(marker);
  seated.annotations.push({
    ...marker,
    anchor: { kind: "free", position: captionPosition },
  });
  const [labelChange, markerChange] = follow();
  expect(labelChange?.edits).toContainEqual({
    kind: "remove_schematic_annotation",
    annotationId: capId,
  });
  expect(markerChange?.edits).toMatchObject([
    {
      kind: "upsert_schematic_annotation",
      annotation: {
        id: marker.id,
        anchor: { kind: "route", t: 0.125, normalOffset: -24 },
      },
    },
  ]);
});
