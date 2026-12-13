import { expect, it } from "vitest";
import { boxesIntersect, followNetLabels } from "@icm/auto-layout";
import { createLabelClearanceContext } from "@icm/derived";
import { executeTransaction, type SchematicEdit } from "@icm/edit-engine";
import {
  createEmptyProject,
  createRoutePath,
  type Annotation,
  type SchematicDocument,
} from "@icm/model";
import { renderDocumentSvg } from "@icm/render-svg";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { followDrawing } from "../src/drawing-follow.js";
import { buildNativePlan, compileSnapshot } from "../src/index.js";
import { fixture } from "./apply-fixture.js";

function addLabeledWire(
  source: SchematicDocument,
  name: string,
  y: number,
  labelX: number,
  newY: number,
) {
  const netId = name.toLowerCase();
  const pins = ["left", "right"].map((side) => ({
    instanceId: `${netId}-${side}`,
    pinName: "1",
  }));
  source.nets.push({ id: netId, terminals: pins });
  const edits: SchematicEdit[] = [];
  for (const [i, pin] of pins.entries()) {
    const x = 100 + i * 200;
    source.instances.push({
      id: pin.instanceId,
      symbolId: "resistor",
      placement: { position: { x, y }, rotation: 0, mirror: "none" },
    });
    edits.push({
      kind: "move_instance",
      instanceId: pin.instanceId,
      position: { x, y: newY },
    });
  }
  const route = createRoutePath({
    id: "wire-" + netId,
    netId,
    start: { kind: "terminal", ...pins[0]! },
    end: { kind: "terminal", ...pins[1]! },
    bends: [],
    modes: ["manual"],
  });
  source.routes.push(route);
  edits.push({ kind: "set_route_path", route });
  const label: Annotation = {
    id: "free-" + netId,
    kind: "net-label",
    netId,
    binding: { kind: "net-name", netId },
    anchor: { kind: "free", position: { x: labelX, y: y - 28 } },
    rotation: 0,
    locked: false,
    alignment: "start",
  };
  source.annotations.push(label);
  source.connectivityEvidence.push({
    id: netId + "-name",
    kind: "name-claim",
    name,
    netId,
    scope: "local",
    owner: { kind: "net-label", annotationId: label.id },
  });
  return { edits, route, label };
}

function movedResistors(markerStation: number, withDependentLabels = false) {
  const project = createEmptyProject("project", "Label beside voltage marker");
  const source = project.documents[0]!;
  source.presentation.grid = 10;
  const resolver = createProjectSymbolResolver(project, builtInSymbols);
  const { edits, route, label } = addLabeledWire(source, "OUT", 100, 180, 300);
  if (withDependentLabels) {
    // SIG moves into REF's old row. OUT is proposed on the voltage sign.
    edits.push(...addLabeledWire(source, "REF", 500, 103, 700).edits);
    edits.push(...addLabeledWire(source, "SIG", 900, 180, 500).edits);
  }
  const marker: Annotation = {
    id: "meter",
    kind: "route-marker",
    markerKind: "voltage",
    content: { runs: [{ kind: "text", value: "V" }] },
    anchor: {
      kind: "route",
      routeId: route.id,
      legId: route.legs[0]!.id,
      t: markerStation,
      direction: "forward",
      normalOffset: 60,
      orientation: "follow",
      fallbackPosition: { x: 100 + markerStation * 200, y: 140 },
    },
    rotation: 0,
    locked: false,
    alignment: "start",
  };
  source.annotations.push(marker);
  const { snapshot, wire } = fixture();
  const plan = {
    ...buildNativePlan(snapshot, compileSnapshot(snapshot), wire),
    edits,
  };
  const replay = (extra: SchematicEdit[], replaySource = source) => {
    const trial = executeTransaction(
      replaySource,
      {
        transactionId: "trial",
        actor: { kind: "agent", id: "test" },
        expectedRevision: source.revision,
        documentId: source.id,
        edits: [...edits, ...extra],
      },
      { symbolResolver: resolver },
    );
    if (!trial.ok) throw Error(JSON.stringify(trial.diagnostics));
    return trial.document;
  };
  return {
    source,
    edits,
    resolver,
    label,
    marker,
    replay,
    follow: (verify = replay) =>
      followDrawing(source, replay([]), resolver, plan, 0, verify),
  };
}

it("retains a free Net label whose proposed seat overlaps a voltage marker's polarity sign", () => {
  const { source, edits, resolver, label, marker, replay, follow } =
    movedResistors(0.1);
  const proposedEdits = followNetLabels(
    source,
    resolver,
    { edits, groups: [], diagnostics: [] },
    {},
  ).edits.slice(edits.length);
  expect(proposedEdits).toHaveLength(1);
  const proposed = replay(proposedEdits);
  const seat = proposed.annotations.find((a) => a.id === label.id)!;
  const measured = createLabelClearanceContext(proposed, resolver).measure(
    seat,
  ).inkBounds;
  expect(
    renderDocumentSvg(proposed, resolver, { objectIds: new Set([marker.id]) }),
  ).toContain('data-role="polarity-positive" x="108" y="276"');
  // The centre of the positive sign lies inside the proposed OUT label.
  expect(measured.x).toBeLessThan(108);
  expect(measured.x + measured.width).toBeGreaterThan(108);
  expect(measured.y).toBeLessThan(270);
  expect(measured.y + measured.height).toBeGreaterThan(270);
  const result = follow();
  expect(
    result.document.annotations.find((a) => a.id === label.id)?.anchor,
  ).toEqual(label.anchor);
  expect(result.warnings).toContainEqual({
    objectId: label.id,
    message: expect.stringContaining("overlaps"),
  });

  const clear = movedResistors(0.75).follow();
  expect(clear.warnings).toEqual([]);
  expect(
    clear.document.annotations.find((a) => a.id === label.id)?.anchor,
  ).toEqual(seat.anchor);
});

function followVacatedSeat(lockFirstOnReplay: boolean) {
  const { source, resolver, replay, follow } = movedResistors(0.1, true);
  const verificationSource = structuredClone(source);
  if (lockFirstOnReplay)
    verificationSource.annotations.find((a) => a.id === "free-ref")!.locked =
      true;
  const labelBatches: string[][] = [];
  const result = follow((edits) => {
    const labels = edits.flatMap((e) =>
      e.kind === "upsert_schematic_annotation" &&
      e.annotation.kind === "net-label"
        ? [e.annotation.id]
        : [],
    );
    if (labels.length) labelBatches.push(labels);
    return replay(edits, verificationSource);
  });
  return { source, resolver, result, labelBatches };
}

it("moves two free labels in one verified batch when the second uses the first label's vacated seat", () => {
  const { source, resolver, result, labelBatches } = followVacatedSeat(false);
  const labels = result.document.annotations.filter(
    (a) => a.kind === "net-label",
  );
  expect(labels.map((a) => a.anchor)).toEqual([
    source.annotations.find((a) => a.id === "free-out")!.anchor,
    expect.objectContaining({ kind: "route", routeId: "wire-ref" }),
    expect.objectContaining({ kind: "route", routeId: "wire-sig" }),
  ]);
  const before = createLabelClearanceContext(source, resolver);
  const after = createLabelClearanceContext(result.document, resolver);
  const oldRef = source.annotations.find((a) => a.id === "free-ref")!;
  const [, newRef, newSig] = labels.map((a) => after.measure(a).inkBounds);
  expect(boxesIntersect(before.measure(oldRef).inkBounds, newSig!)).toBe(true);
  expect(boxesIntersect(newRef!, newSig!)).toBe(false);
  expect(result.warnings).toEqual([
    { objectId: "free-out", message: expect.stringContaining("overlaps") },
  ]);
  expect(labelBatches).toEqual([["free-ref", "free-sig"]]);
});

it("keeps the dependent label clear when verification rejects the move that would vacate its seat", () => {
  const { source, result, labelBatches } = followVacatedSeat(true);
  for (const original of source.annotations.filter(
    (a) => a.id === "free-ref" || a.id === "free-sig",
  ))
    expect(
      result.document.annotations.find((a) => a.id === original.id)?.anchor,
    ).toEqual(original.anchor);
  expect(labelBatches[0]).toEqual(["free-ref", "free-sig"]);
  expect(result.warnings).toEqual(
    expect.arrayContaining([
      {
        objectId: "free-ref",
        message: expect.stringContaining("failed verification"),
      },
      { objectId: "free-sig", message: expect.stringContaining("overlaps") },
    ]),
  );
});
