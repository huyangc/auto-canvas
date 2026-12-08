import { expect, it } from "vitest";
import { resolveDocumentLogicalNets } from "@icm/derived";
import { createRoutePath, type SchematicDocument } from "@icm/model";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { verifyVisibleSupplies } from "../src/visible-supplies.js";
import { parseProject, serializeProject } from "@icm/project-protocol";
import {
  applyNativePlan,
  buildNativePlan,
  compileSnapshot,
  parseWirePlan,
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
  return { project, doc, plan, read };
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
  return doc.annotations.at(-1)!;
}

function scatteredVdd(localLabel: boolean) {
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
  const input = plan();
  const result = applyNativePlan(input);
  expect(result.report.electricalEquivalent).toBe(true);
  return { doc, input, saved: parseProject(result.serialized).documents[0]! };
}

it.each([false, true])(
  "exports scattered VDD markers on the formal supply Pin's Logical Net (authored local label %s)",
  (localLabel) => {
    const { saved } = scatteredVdd(localLabel);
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

it.each([
  // A local VDD claim makes the plan redraw the plain Pin as a VDD marker,
  // which carries the supply's global identity.
  ["vdd-port", "global", true],
  // Without a power domain the plain Pin stays a protected formal Pin.
  ["port", "local", false],
] as const)(
  "scopes a plain formal VDD Pin by its planned symbol (%s)",
  (symbolId, scope, claim) => {
    const { doc, project, read } = commonSource();
    const rail = doc.nets.find((n) =>
      n.terminals.some((t) => t.instanceId === "VDD" && t.pinName === "+"),
    )!;
    doc.instances.push({
      id: "Z-port",
      symbolId: "port",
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
    if (claim)
      doc.connectivityEvidence.push({
        id: "local-z",
        kind: "name-claim",
        netId: rail.id,
        scope: "local",
        name: "VDD",
        powerDomain: "vdd",
        owner: { kind: "power-marker", objectId: "Z-port" },
      });
    const bytes = Buffer.from(serializeProject(project));
    const snapshot = snapshotDocument(project, doc.id, bytes);
    // Engine wire plan generated for this source.
    const wire = parseWirePlan(read("plain-vdd-pin-wire-plan.json"));
    const result = applyNativePlan({
      bytes,
      project,
      documentId: doc.id,
      svg: false,
      plan: buildNativePlan(snapshot, compileSnapshot(snapshot), wire),
    });
    expect(result.report.electricalEquivalent).toBe(true);
    const saved = parseProject(result.serialized).documents[0]!;
    expect(saved.instances.find((i) => i.id === "Z-port")?.symbolId).toBe(
      symbolId,
    );
    const rails = resolveDocumentLogicalNets(saved).groups.filter(
      (g) => g.name === "VDD",
    );
    expect(rails).toHaveLength(1);
    expect(rails[0]).toMatchObject({
      scope,
      formalTerminalIds: ["formal-vdd"],
    });
    expect(rails[0]!.baseNetIds.length).toBeGreaterThan(1);
  },
);

it("does not count a hidden label as the visible owner of a split VDD conductor", () => {
  const { doc, input, saved } = scatteredVdd(true);
  const label = saved.annotations.find((a) => a.id === "authored-VDD")!;
  const netId = saved.connectivityEvidence.find(
    (e) => e.id === "claim-authored-VDD",
  )!.netId;
  // Leave the authored label as the only naming owner of its conductor.
  for (const e of saved.connectivityEvidence)
    if (
      e.kind === "name-claim" &&
      e.netId === netId &&
      e.owner.kind === "power-marker"
    )
      e.owner = { kind: "power-marker", objectId: "missing" };
  const verify = () =>
    verifyVisibleSupplies(
      saved,
      createProjectSymbolResolver(input.project, builtInSymbols),
      input.plan,
      doc,
      input.project,
    );
  expect(verify).not.toThrow();
  label.visible = false;
  expect(verify).toThrow("NATIVE_SUPPLY_CONNECTION_OPEN");
});

it("reuses a relocated local VDD marker on a formal rail that is already split", () => {
  const { read } = fixture("native-common-source");
  const project = parseProject(read("project.icproj.json"));
  const doc = project.documents[0]!;
  const rail = doc.nets.find((n) =>
    n.terminals.some((t) => t.instanceId === "VDD" && t.pinName === "+"),
  )!;
  const second: typeof rail = {
    id: "net-rail-2",
    terminals: rail.terminals.filter((t) => t.instanceId !== "VDD"),
  };
  rail.terminals = rail.terminals.filter((t) => t.instanceId === "VDD");
  doc.nets.push(second);
  for (const [id, net, x] of [
    ["Z1", rail, 100],
    ["Z2", second, 400],
  ] as const) {
    doc.instances.push({
      id,
      symbolId: "vdd-port",
      placement: { position: { x, y: 100 }, rotation: 0, mirror: "none" },
    });
    net.terminals.push({ instanceId: id, pinName: "P" });
    doc.connectivityEvidence.push({
      id: "claim-" + id,
      kind: "name-claim",
      netId: net.id,
      scope: "local",
      name: "VDD",
      powerDomain: "vdd",
      owner: { kind: "power-marker", objectId: id },
    });
  }
  doc.netlist!.terminals.push({
    id: "formal-vdd",
    name: "VDD",
    direction: "inout",
    netId: rail.id,
    interfaceInstanceIds: ["Z1"],
  });
  const bytes = Buffer.from(serializeProject(project));
  const snapshot = snapshotDocument(project, doc.id, bytes);
  // Engine wire plan generated for this split source.
  const wire = parseWirePlan(read("split-rail-wire-plan.json"));
  const result = applyNativePlan({
    bytes,
    project,
    documentId: doc.id,
    svg: false,
    plan: buildNativePlan(snapshot, compileSnapshot(snapshot), wire),
  });
  expect(result.report.electricalEquivalent).toBe(true);
  const saved = parseProject(result.serialized).documents[0]!;
  expect(
    resolveDocumentLogicalNets(saved).byBaseNetId.get(second.id),
  ).toMatchObject({
    name: "VDD",
    baseNetIds: [rail.id, second.id],
    formalTerminalIds: ["formal-vdd"],
  });
  // Z2's local claim still names its conductor: no extra device-pin label.
  expect(
    saved.annotations
      .filter((a) => a.kind === "net-label" && a.netId === second.id)
      .map((a) => a.anchor.kind === "object" && a.anchor.objectId),
  ).toEqual(["Z2"]);
});

it("counts an authored local marker on the conductor of a formal global VDD", () => {
  const { doc, plan, project } = commonSource();
  const net = doc.nets.find((n) =>
    n.terminals.some((t) => t.instanceId === "VDD" && t.pinName === "+"),
  )!;
  const marker = {
    id: "authored-supply",
    symbolId: "vdd-port",
    placement: { position: { x: 400, y: 100 }, rotation: 0, mirror: "none" },
  } as const;
  doc.instances.push(marker);
  net.terminals.push({ instanceId: marker.id, pinName: "P" });
  const label = addLabel(doc, "VDD", net.id, "VDD", "local");
  label.kind = "power-label";
  const formalClaim = doc.connectivityEvidence.at(-1)!;
  if (formalClaim.kind !== "name-claim")
    throw new Error("Missing formal claim");
  formalClaim.owner = { kind: "power-marker", objectId: label.id };
  formalClaim.powerDomain = "vdd";
  label.binding = { kind: "cell-terminal-name", terminalId: "formal-vdd" };
  doc.netlist!.terminals.push({
    id: "formal-vdd",
    name: "VDD",
    direction: "inout",
    netId: net.id,
    interfaceInstanceIds: [],
    interfaceAnnotationId: label.id,
  });
  doc.connectivityEvidence.push({
    id: "local-marker",
    kind: "name-claim",
    netId: net.id,
    scope: "local",
    name: "VDD",
    powerDomain: "vdd",
    owner: { kind: "power-marker", objectId: marker.id },
  });
  const input = plan();
  const result = applyNativePlan(input);
  expect(result.report.electricalEquivalent).toBe(true);
  const saved = parseProject(result.serialized).documents[0]!;
  const claim = saved.connectivityEvidence.find((e) => e.id === "local-marker");
  if (claim?.kind !== "name-claim")
    throw new Error("Missing authored marker claim");
  expect(claim.scope).toBe("local");
  expect(
    resolveDocumentLogicalNets(saved).byBaseNetId.get(claim.netId),
  ).toMatchObject({
    name: "VDD",
    scope: "global",
    formalTerminalIds: ["formal-vdd"],
  });
  claim.name = "VDDA";
  expect(() =>
    verifyVisibleSupplies(
      saved,
      createProjectSymbolResolver(project, builtInSymbols),
      input.plan,
      doc,
      project,
    ),
  ).toThrow("NATIVE_SUPPLY_IDENTITY_CHANGED");
});

it.each([
  "marker",
  "declaration",
  "label",
  "free label",
  "local free label",
] as const)(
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
    const free = owner === "free label" || owner === "local free label";
    if (owner === "label" || free) {
      const label = addLabel(
        doc,
        "Z-ground",
        netId,
        "0",
        owner === "local free label" ? "local" : "global",
      );
      if (free) label.anchor = { kind: "free", position: { x: 2000, y: 2000 } };
      // Matching global evidence joins the local label's Base Net to the
      // global ground group.
      if (owner === "local free label")
        doc.connectivityEvidence.push({
          id: "ground-declaration",
          kind: "name-claim",
          owner: { kind: "global-declaration", sourceNetId: netId },
          name: "0",
          scope: "global",
          powerDomain: "ground",
          netId,
        });
    } else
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
      if (owner !== "declaration")
        expect(labels[0]!.id).toBe("authored-Z-ground");
      expect(labels[0]?.anchor).toMatchObject(
        free
          ? { kind: "free", position: { x: 2000, y: 2000 } }
          : { kind: "object", objectId: "Z-ground" },
      );
      expect(saved.connectivityEvidence).toContainEqual(
        expect.objectContaining({
          netId,
          name: "0",
          scope: owner === "local free label" ? "local" : "global",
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

it("preserves a label on a bound substrate with no drawable endpoint and checks it when routed", () => {
  const { project, doc, plan } = commonSource();
  const resistor = doc.instances.find((i) => i.id === "RD")!;
  (project.externalSubcircuitDefinitions ??= []).push({
    id: "sub-rppd",
    name: "rppd",
    interfaceStatus: "declared",
    terminals: ["1", "2", "bn"].map((name) => ({
      id: "rppd-" + name,
      name,
      direction: "passive" as const,
    })),
    formalParameters: [],
  });
  resistor.netlist = {
    binding: { kind: "external-subcircuit", definitionId: "sub-rppd" },
    parameters: {},
  };
  delete resistor.importProvenance;
  const netId = "resistor-substrate";
  doc.nets.push({
    id: netId,
    terminals: [{ instanceId: resistor.id, pinName: "B" }],
  });
  const label = addLabel(doc, resistor.id, netId, "0", "global");
  label.visible = false;
  const input = plan();
  const result = applyNativePlan(input);
  expect(result.report.electricalEquivalent).toBe(true);
  const saved = parseProject(result.serialized).documents[0]!;
  expect(saved.annotations.find((a) => a.id === label.id)).toMatchObject({
    netId,
    binding: label.binding,
    visible: false,
    anchor: { kind: "object", objectId: resistor.id },
  });
  expect(saved.connectivityEvidence).toContainEqual(
    doc.connectivityEvidence.at(-1),
  );
  expect(result.report.visibleSupplies.nets).toContainEqual({
    netId,
    name: "0",
    namingOwners: 0,
    physicalComponents: 0,
    connected: true,
  });
  // A submitted route on this piece cannot use its undrawable property pin
  // as a geometric label binding.
  const start = {
    kind: "terminal",
    instanceId: resistor.id,
    pinName: "B",
  } as const;
  const other = { ...resistor, id: "RD2" };
  saved.instances.push(other);
  saved.nets
    .find((n) => n.id === netId)!
    .terminals.push({ instanceId: other.id, pinName: "B" });
  saved.routes.push(
    createRoutePath({
      id: "substrate-lead",
      netId,
      start,
      end: { ...start, instanceId: other.id },
      bends: [],
      modes: ["manual"],
    }),
  );
  expect(() =>
    verifyVisibleSupplies(
      saved,
      createProjectSymbolResolver(project, builtInSymbols),
      input.plan,
      doc,
      project,
    ),
  ).toThrow("NATIVE_SUPPLY_LABEL_UNBOUND");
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
