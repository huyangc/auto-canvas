import { expect, it } from "vitest";
import { followNetLabels } from "@icm/auto-layout";
import { createLabelClearanceContext } from "@icm/derived";
import { executeTransaction, type SchematicEdit } from "@icm/edit-engine";
import {
  createEmptyProject,
  createRoutePath,
  type Annotation,
} from "@icm/model";
import { renderDocumentSvg } from "@icm/render-svg";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { followDrawing } from "../src/drawing-follow.js";
import { buildNativePlan, compileSnapshot } from "../src/index.js";
import { fixture } from "./apply-fixture.js";

function movedResistors(markerStation: number) {
  const project = createEmptyProject("project", "Label beside voltage marker");
  const source = project.documents[0]!;
  source.presentation.grid = 10;
  const resolver = createProjectSymbolResolver(project, builtInSymbols);
  const pins = ["left", "right"].map((instanceId) => ({
    instanceId,
    pinName: "1",
  }));
  source.nets.push({ id: "out", terminals: pins });
  for (const [i, pin] of pins.entries())
    source.instances.push({
      id: pin.instanceId,
      symbolId: "resistor",
      placement: {
        position: { x: 100 + i * 200, y: 100 },
        rotation: 0,
        mirror: "none",
      },
    });
  const route = createRoutePath({
    id: "wire",
    netId: "out",
    start: { kind: "terminal", ...pins[0]! },
    end: { kind: "terminal", ...pins[1]! },
    bends: [],
    modes: ["manual"],
  });
  source.routes.push(route);
  const label: Annotation = {
    id: "free-name",
    kind: "net-label",
    netId: "out",
    binding: { kind: "net-name", netId: "out" },
    anchor: { kind: "free", position: { x: 180, y: 72 } },
    rotation: 0,
    locked: false,
    alignment: "start",
  };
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
  source.annotations.push(marker, label);
  source.connectivityEvidence.push({
    id: "out-name",
    kind: "name-claim",
    name: "OUT",
    netId: "out",
    scope: "local",
    owner: { kind: "net-label", annotationId: label.id },
  });
  const { snapshot, wire } = fixture();
  const edits: SchematicEdit[] = source.instances.map((i) => ({
    kind: "move_instance",
    instanceId: i.id,
    position: { ...i.placement!.position, y: 300 },
  }));
  edits.push({ kind: "set_route_path", route });
  const plan = {
    ...buildNativePlan(snapshot, compileSnapshot(snapshot), wire),
    edits,
  };
  const replay = (extra: SchematicEdit[]) => {
    const trial = executeTransaction(
      source,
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
    follow: () => followDrawing(source, replay([]), resolver, plan, 0, replay),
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
