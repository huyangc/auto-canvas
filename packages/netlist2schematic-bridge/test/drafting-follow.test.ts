import { expect, it } from "vitest";
import { draftingGroups, enclosingBox } from "@icm/auto-layout";
import {
  nearestRouteSegment,
  resolveDocumentRoutingGeometry,
  resolveDraftingObjectGeometry,
} from "@icm/derived";
import {
  createRoutePath,
  routeEndpoints,
  type CircuitProject,
  type DraftingObject,
  type Point,
} from "@icm/model";
import { parseProject, serializeProject } from "@icm/project-protocol";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import {
  applyNativePlan,
  browserResult,
  buildNativePlan,
  compileSnapshot,
  snapshotDocument,
  type WirePlan,
} from "../src/index.js";
import { fixture } from "./apply-fixture.js";

function publish(project: CircuitProject, wire: WirePlan) {
  const bytes = Buffer.from(serializeProject(project));
  const documentId = project.topDocumentId;
  const snapshot = snapshotDocument(project, documentId, bytes);
  const plan = buildNativePlan(snapshot, compileSnapshot(snapshot), wire);
  const options = { bytes, project, documentId, plan, svg: false };
  const result = applyNativePlan(options);
  const browser = browserResult({
    ...options,
    expected: result.project,
    validation: result.report,
  });
  expect(browser.resultKind).toBe("complete");
  return {
    saved: result.project.documents[0]!,
    diagnostics: browser.result.diagnostics,
  };
}

function note(id: string, position: Point): DraftingObject {
  return {
    id,
    kind: "text",
    anchor: { kind: "free", position },
    alignment: "middle",
    rotation: 0,
    locked: false,
    zIndex: 0,
    content: { runs: [{ kind: "text", value: "gain" }] },
  };
}

it("carries separate device and wire notes to their owners in the saved browser drawing", () => {
  const { wire, read } = fixture();
  const project = parseProject(read("project.icproj.json"));
  const source = project.documents[0]!;
  const net = source.nets.find((n) =>
    n.terminals.some((t) => t.instanceId === "C1" && t.pinName === "1"),
  )!;
  source.routes.push(
    createRoutePath({
      id: "source-output",
      netId: net.id,
      start: { kind: "terminal", instanceId: "C1", pinName: "1" },
      end: { kind: "terminal", instanceId: "R1", pinName: "2" },
      bends: [
        { x: 80, y: 130 },
        { x: 260, y: 130 },
      ],
      modes: ["manual", "manual", "manual"],
    }),
  );
  source.drafting = {
    objects: [
      note("device-note", { x: 284, y: 74 }),
      note("wire-note", { x: 170, y: 119 }),
    ],
  };
  const resolver = createProjectSymbolResolver(project, builtInSymbols);
  expect(draftingGroups(source, resolver).map((g) => g.owner?.kind)).toEqual([
    "instance",
    "route",
  ]);
  const { saved, diagnostics } = publish(project, wire);
  const [device, wireNote] = source.drafting.objects.map((o) => {
    const object = saved.drafting!.objects.find((n) => n.id === o.id)!;
    const geometry = resolveDraftingObjectGeometry(saved, resolver, object);
    if (geometry.kind !== "text") throw new Error("Missing note ink");
    expect(object.anchor).not.toEqual(o.anchor);
    return geometry.position;
  });
  const owner = saved.instances.find((i) => i.id === "R1")!.placement!.position;
  expect(Math.hypot(device!.x - owner.x, device!.y - owner.y)).toBeLessThan(56);
  const routes = resolveDocumentRoutingGeometry(saved, resolver).routes;
  expect(
    Math.min(
      ...[...routes.values()]
        .filter((r) => r.netId === net.id)
        .map((r) => nearestRouteSegment(r, wireNote!)!.distanceSquared),
    ),
  ).toBeLessThan(32 ** 2);
  expect(diagnostics).toEqual([]);
});

it("moves a separately named one-terminal ground with its nearby device without wiring it", () => {
  const { wire, read } = fixture("native-common-source");
  const project = parseProject(read("project.icproj.json"));
  const source = project.documents[0]!;
  const owner = source.instances.find((i) => i.id === "VDD")!;
  const origin = owner.placement!.position;
  const position = { x: origin.x - 30, y: origin.y };
  source.instances.push({
    id: "loose-ground",
    symbolId: "ground",
    placement: { position, rotation: 0, mirror: "none" },
  });
  const netId = "standalone-ground";
  source.nets.push({
    id: netId,
    terminals: [{ instanceId: "loose-ground", pinName: "0" }],
  });
  source.connectivityEvidence.push({
    id: "source-ground",
    kind: "spice-source",
    sourceNetId: netId,
    netId,
  });
  source.connectivityEvidence.push({
    id: "loose-ground-name",
    kind: "name-claim",
    owner: { kind: "power-marker", objectId: "loose-ground" },
    name: "0",
    scope: "global",
    powerDomain: "ground",
    netId,
  });
  const { saved } = publish(project, wire);
  const relocated = saved.instances.find((i) => i.id === "loose-ground")!
    .placement!.position;
  const device = saved.instances.find((i) => i.id === owner.id)!.placement!
    .position;
  expect(relocated).not.toEqual(position);
  expect(
    Math.hypot(relocated.x - device.x, relocated.y - device.y),
  ).toBeLessThan(56);
  expect(saved.nets.find((n) => n.id === netId)?.terminals).toEqual([
    { instanceId: "loose-ground", pinName: "0" },
  ]);
  expect(
    saved.routes.some((r) =>
      routeEndpoints(r).some(
        (e) => e.kind === "terminal" && e.instanceId === "loose-ground",
      ),
    ),
  ).toBe(false);
});

it("publishes remote unowned ink at its frame displacement and preserves a locked note with a located warning", () => {
  const { wire, read } = fixture();
  const project = parseProject(read("project.icproj.json"));
  const source = project.documents[0]!;
  const unowned = note("remote-note", { x: 2000, y: 2000 });
  const locked = { ...note("locked-note", { x: -500, y: -500 }), locked: true };
  source.drafting = { objects: [unowned, locked] };
  const { saved, diagnostics } = publish(project, wire);
  const find = (id: string) =>
    saved.drafting!.objects.find((o) => o.id === id)!;
  expect(find(locked.id)).toEqual(locked);
  const moved = find(unowned.id);
  if (moved.anchor.kind !== "free") throw new Error("Expected a free note");
  const resolver = createProjectSymbolResolver(project, builtInSymbols);
  const original = new Set(source.instances.map((i) => i.id));
  const before = enclosingBox(source, resolver);
  const after = enclosingBox(
    { ...saved, instances: saved.instances.filter((i) => original.has(i.id)) },
    resolver,
  );
  expect(moved.anchor.position).toEqual({
    x:
      2000 +
      Math.round(after.x + after.width / 2 - before.x - before.width / 2),
    y:
      2000 +
      Math.round(after.y + after.height / 2 - before.y - before.height / 2),
  });
  for (const id of [locked.id, unowned.id])
    expect(diagnostics).toContainEqual(
      expect.objectContaining({
        severity: "warning",
        message: expect.stringContaining(id),
      }),
    );
});
