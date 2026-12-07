import { expect, it } from "vitest";
import { resolveDocumentLogicalNets } from "@icm/derived";
import { createRoutePath, type SchematicDocument } from "@icm/model";
import { parseProject, serializeProject } from "@icm/project-protocol";
import {
  applyNativePlan,
  buildNativePlan,
  compileSnapshot,
  snapshotDocument,
} from "../src/index.js";
import { fixture } from "./apply-fixture.js";

function commonSource() {
  const { wire, read } = fixture("native-common-source");
  const project = parseProject(read("project.icproj.json"));
  const doc = project.documents[0]!;
  function plan() {
    const bytes = Buffer.from(serializeProject(project));
    const snapshot = snapshotDocument(project, doc.id, bytes);
    return {
      bytes,
      project,
      documentId: doc.id,
      svg: false,
      plan: buildNativePlan(snapshot, compileSnapshot(snapshot), wire),
    };
  }
  return { doc, plan };
}

function addLabel(
  doc: SchematicDocument,
  objectId: string,
  netId: string,
  name: string,
  scope: "local" | "global",
) {
  const id = "authored-" + objectId;
  doc.annotations.push({
    id,
    kind: "net-label",
    netId,
    binding: { kind: "net-name", netId },
    anchor: {
      kind: "object",
      objectId,
      localOffset: { x: 0, y: 0 },
      fallbackPosition: { x: 0, y: 0 },
    },
    alignment: "start",
    rotation: 0,
    locked: false,
  });
  doc.connectivityEvidence.push({
    id: "claim-" + id,
    kind: "name-claim",
    owner: { kind: "net-label", annotationId: id },
    name,
    scope,
    netId,
  });
}

it.each([false, true])(
  "exports scattered VDD markers on the formal supply Pin's Logical Net (authored local label %s)",
  (localLabel) => {
    const { doc, plan } = commonSource();
    const rail = doc.nets.find((n) =>
      n.terminals.some((t) => t.instanceId === "VDD" && t.pinName === "+"),
    )!;
    doc.instances.push({
      id: "Z-port",
      symbolId: "vdd-port",
      placement: { position: { x: 400, y: 100 }, rotation: 0, mirror: "none" },
    });
    rail.terminals.push({ instanceId: "Z-port", pinName: "P" });
    doc.netlist!.terminals.push({
      id: "formal-vdd",
      name: "VDD",
      direction: "inout",
      netId: rail.id,
      interfaceInstanceIds: ["Z-port"],
    });
    doc.junctions.push({
      id: "rail-junction",
      netId: rail.id,
      position: { x: 400, y: 200 },
    });
    for (const t of rail.terminals)
      doc.routes.push(
        createRoutePath({
          id: "lead-" + t.instanceId,
          netId: rail.id,
          start: { kind: "terminal", ...t },
          end: { kind: "junction", junctionId: "rail-junction" },
          bends: [],
          modes: ["auto"],
        }),
      );
    if (localLabel) addLabel(doc, "VDD", rail.id, "VDD", "local");
    const result = applyNativePlan(plan());
    expect(result.report.electricalEquivalent).toBe(true);
    const saved = parseProject(result.serialized).documents[0]!;
    const rails = resolveDocumentLogicalNets(saved).groups.filter(
      (g) => g.name === "VDD",
    );
    expect(rails).toHaveLength(1);
    expect(rails[0]).toMatchObject({
      scope: "global",
      formalTerminalIds: ["formal-vdd"],
    });
    expect(rails[0]!.baseNetIds.length).toBeGreaterThan(1);
    if (localLabel) {
      const claim = saved.connectivityEvidence.find(
        (e) => e.id === "claim-authored-VDD",
      );
      expect(claim).toMatchObject({
        scope: "local",
        owner: { kind: "net-label", annotationId: "authored-VDD" },
      });
      expect(rails[0]!.baseNetIds).toContain(claim?.netId);
      expect(
        saved.annotations.find((a) => a.id === "authored-VDD")?.anchor,
      ).toMatchObject({ kind: "object", objectId: "VDD" });
    }
    const markers = saved.instances.filter((i) => i.symbolId === "vdd-port");
    expect(markers.length).toBeGreaterThan(1);
    for (const marker of markers)
      expect(rails[0]!.baseNetIds).toContain(
        saved.nets.find((n) =>
          n.terminals.some((t) => t.instanceId === marker.id),
        )?.id,
      );
  },
);

it.each(["marker", "declaration", "label"] as const)(
  "names a separately placed ground marker with a %s claim",
  (owner) => {
    const { doc, plan } = commonSource();
    doc.instances.push({
      id: "Z-ground",
      symbolId: "ground",
      placement: {
        position: { x: 2000, y: 2000 },
        rotation: 0,
        mirror: "none",
      },
    });
    doc.nets.push({
      id: "standalone-ground",
      terminals: [{ instanceId: "Z-ground", pinName: "0" }],
    });
    const netId = "standalone-ground";
    doc.connectivityEvidence.push({
      id: "source-ground",
      kind: "spice-source",
      sourceNetId: netId,
      netId,
    });
    if (owner === "label") addLabel(doc, "Z-ground", netId, "0", "global");
    else
      doc.connectivityEvidence.push({
        id: "ground-name",
        kind: "name-claim",
        owner:
          owner === "marker"
            ? { kind: "power-marker", objectId: "Z-ground" }
            : { kind: "global-declaration", sourceNetId: netId },
        name: "0",
        scope: "global",
        powerDomain: "ground",
        netId,
      });
    const result = applyNativePlan(plan());
    const saved = parseProject(result.serialized).documents[0]!;
    expect(result.report.electricalEquivalent).toBe(true);
    const labels = saved.annotations.filter((a) => a.netId === netId);
    if (owner === "marker") {
      expect(labels).toEqual([]);
      expect(saved.connectivityEvidence).toContainEqual(
        doc.connectivityEvidence.at(-1),
      );
    } else {
      expect(labels).toHaveLength(1);
      if (owner === "label") expect(labels[0]!.id).toBe("authored-Z-ground");
      expect(labels[0]?.anchor).toMatchObject({
        kind: "object",
        objectId: "Z-ground",
      });
      expect(saved.connectivityEvidence).toContainEqual(
        expect.objectContaining({
          netId,
          name: "0",
          scope: "global",
          owner: { kind: "net-label", annotationId: labels[0]!.id },
        }),
      );
    }
  },
);

function separateBody(doc: SchematicDocument, bound: boolean) {
  const ground = doc.nets.find((n) => n.id === doc.mosBulkDefaults!.nmosNetId)!;
  ground.terminals = ground.terminals.filter(
    (t) => !(t.instanceId === "XM1" && t.pinName === "B"),
  );
  const netId = "separate-body";
  doc.nets.push({
    id: netId,
    terminals: [{ instanceId: "XM1", pinName: "B" }],
  });
  doc.mosBulkDefaults!.nmosNetId = netId;
  if (bound)
    doc.instances.find((i) => i.id === "XM1")!.mosBulkBinding = {
      netId,
      origin: "cell-default",
    };
  return netId;
}

it("verifies a separate ground conductor with only a bound hidden body", () => {
  const { doc, plan } = commonSource();
  const netId = separateBody(doc, true);
  doc.connectivityEvidence.push(
    { id: "source-body", kind: "spice-source", sourceNetId: netId, netId },
    {
      id: "ground-body",
      kind: "name-claim",
      owner: { kind: "global-declaration", sourceNetId: netId },
      name: "0",
      scope: "global",
      powerDomain: "ground",
      netId,
    },
  );
  const result = applyNativePlan(plan());
  expect(result.report.electricalEquivalent).toBe(true);
  expect(result.report.visibleSupplies.nets).toContainEqual({
    netId,
    name: "0",
    connected: true,
    physicalComponents: 0,
    namingOwners: 0,
  });
  const saved = parseProject(result.serialized).documents[0]!;
  expect(saved.annotations.filter((a) => a.netId === netId)).toEqual([]);
  expect(
    saved.instances.find((i) => i.id === "XM1")?.mosBulkBinding?.netId,
  ).toBe(netId);
});

it.each([true, false])(
  "requires a binding on a split piece with only a hidden MOS body (bound %s)",
  (bound) => {
    const { doc, plan } = commonSource();
    const original = doc.nets.find((n) =>
      n.terminals.some((t) => t.instanceId === "XM1" && t.pinName === "G"),
    )!;
    const netId = separateBody(doc, bound);
    for (const [id, owner] of [
      [netId, "XM1"],
      [original.id, "VIN"],
    ] as const) {
      const annotationId = "name-" + id;
      doc.annotations.push({
        id: annotationId,
        kind: "net-label",
        netId: id,
        binding: { kind: "net-name", netId: id },
        anchor: {
          kind: "object",
          objectId: owner,
          localOffset: { x: 0, y: 0 },
          fallbackPosition: { x: 0, y: 0 },
        },
        visible: id !== netId,
        alignment: "start",
        rotation: 0,
        locked: false,
      });
      doc.connectivityEvidence.push({
        id: "claim-" + id,
        kind: "name-claim",
        owner: { kind: "net-label", annotationId },
        name: "in",
        scope: "local",
        netId: id,
      });
    }
    if (!bound) {
      expect(plan).toThrow(
        "No visible device contact for split net label: " + netId,
      );
      return;
    }
    const result = applyNativePlan(plan());
    const saved = parseProject(result.serialized).documents[0]!;
    expect(result.report.electricalEquivalent).toBe(true);
    expect(saved.instances.find((i) => i.id === "XM1")?.mosBulkBinding).toEqual(
      { netId, origin: "cell-default" },
    );
    expect(
      saved.annotations.filter((a) => a.netId === netId).map((a) => a.id),
    ).toEqual(["name-" + netId]);
  },
);
