import { expect, it } from "vitest";
import { executeTransaction } from "@icm/edit-engine";
import { markerSeats } from "../src/marker-seats.js";
import { restoreSeatedSplitLabels } from "../src/split-label.js";
import { resolveDocumentLogicalNets } from "@icm/derived";
import { createRoutePath, type SchematicDocument } from "@icm/model";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { browserResult } from "../src/web-result.js";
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
  function plan(wirePlan = wire) {
    const bytes = Buffer.from(serializeProject(project));
    const snapshot = snapshotDocument(project, doc.id, bytes);
    return {
      bytes,
      project,
      documentId: doc.id,
      svg: false,
      plan: buildNativePlan(snapshot, compileSnapshot(snapshot), wirePlan),
    };
  }
  return { project, doc, plan, read, wire };
}

function addLabel(
  doc: SchematicDocument,
  objectId: string,
  netId: string,
  name: string,
  scope: "local" | "global",
  id = "authored-" + objectId,
) {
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

function powerLabelOwner(
  doc: SchematicDocument,
  label: SchematicDocument["annotations"][number],
  domain: "ground" | "vdd",
) {
  const claim = doc.connectivityEvidence.find(
    (e) => e.id === "claim-" + label.id,
  );
  if (claim?.kind !== "name-claim")
    throw new Error("Missing authored label claim");
  label.kind = "power-label";
  claim.owner = { kind: "power-marker", objectId: label.id };
  claim.powerDomain = domain;
}

function vddRail(doc: SchematicDocument) {
  return doc.nets.find((n) =>
    n.terminals.some((t) => t.instanceId === "VDD" && t.pinName === "+"),
  )!;
}

function addFormalVdd(
  doc: SchematicDocument,
  rail: SchematicDocument["nets"][number],
  symbolId: string,
) {
  doc.instances.push({
    id: "Z-port",
    symbolId,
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
}

function routeRail(
  doc: SchematicDocument,
  rail: SchematicDocument["nets"][number],
  junctionId = "rail-junction",
) {
  doc.junctions.push({
    id: junctionId,
    netId: rail.id,
    position: { x: 400, y: 200 },
  });
  for (const t of rail.terminals)
    doc.routes.push(
      createRoutePath({
        id: "lead-" + t.instanceId,
        netId: rail.id,
        start: { kind: "terminal", ...t },
        end: { kind: "junction", junctionId },
        bends: [],
        modes: ["auto"],
      }),
    );
}

it.each(["bound", "hidden", "locked"] as const)(
  "keeps one usable caption per power owner with a %s terminal label",
  (mode) => {
    const { doc, plan, wire } = commonSource();
    const rail = vddRail(doc);
    addFormalVdd(doc, rail, "vdd-port");
    routeRail(doc, rail);
    const component = wire.components[0]!;
    component.label = { ...component.position, anchor: "start" };
    doc.annotations.push({
      id: "caption",
      kind: "instance-label",
      binding: { kind: "cell-terminal-name", terminalId: "formal-vdd" },
      anchor: {
        kind: "object",
        objectId: "Z-port",
        localOffset: { x: -16, y: 0 },
        fallbackPosition: { x: 384, y: 100 },
      },
      alignment: "middle",
      rotation: 0,
      locked: mode === "locked",
      visible: mode !== "hidden",
      formatOverride: {
        runs: [{ kind: "text", value: "VDD" }],
      },
    });
    const input = plan();
    const generated = input.plan.edits.filter(
      (e) =>
        e.kind === "upsert_schematic_annotation" &&
        e.annotation.anchor.kind === "object" &&
        e.annotation.anchor.objectId === "Z-port" &&
        e.annotation.binding?.kind === "net-name",
    );
    expect(generated).toHaveLength(mode === "bound" ? 0 : 1);
    if (mode === "bound") {
      const saved = applyNativePlan(input);
      expect(saved.report.electricalEquivalent).toBe(true);
      const labels = saved.project.documents[0]!.annotations.filter(
        (a) => a.anchor.kind === "object" && a.anchor.objectId === "Z-port",
      );
      expect(labels).toMatchObject([
        { id: "caption", binding: { kind: "cell-terminal-name" } },
      ]);
    }
  },
);

function scatteredVdd(localLabel: boolean) {
  const { doc, plan } = commonSource();
  const rail = vddRail(doc);
  addFormalVdd(doc, rail, "vdd-port");
  routeRail(doc, rail);
  if (localLabel) addLabel(doc, "VDD", rail.id, "VDD", "local");
  const input = plan();
  const result = applyNativePlan(input);
  expect(result.report.electricalEquivalent).toBe(true);
  return { doc, input, saved: parseProject(result.serialized).documents[0]! };
}

it("keeps the editor's primary VDD fragment when the codec reorders terminals", () => {
  const { doc, input } = scatteredVdd(true);
  const rail = vddRail(doc);
  // Put the voltage source before the resistor. Saving the same project
  // restores the resistor first, so a file-only replay binds a different ID.
  rail.terminals.unshift(
    rail.terminals.splice(
      rail.terminals.findIndex((t) => t.instanceId === "VDD"),
      1,
    )[0]!,
  );
  const original = structuredClone(doc);
  const replay = (native: ReturnType<typeof applyNativePlan>) =>
    browserResult({
      ...input,
      expected: native.project,
      validation: native.report,
    });
  expect(() => replay(applyNativePlan(input))).toThrow(
    "WEB_ATOMIC_DRAWING_MISMATCH",
  );
  const native = applyNativePlan({ ...input, webTerminalOrder: doc });
  expect(replay(native)).toMatchObject({
    resultKind: "complete",
    validation: {
      electricalEquivalent: true,
      geometryValid: true,
      atomicTransaction: true,
    },
  });
  expect(doc).toEqual(original);
  const label = native.project.documents[0]!.annotations.find(
    (a) => a.id === "authored-VDD",
  )!;
  label.rotation = 90;
  expect(() => replay(native)).toThrow("WEB_ATOMIC_DRAWING_MISMATCH");
});

it.each([
  "revision",
  "other document",
  "duplicate net",
  "missing pin",
  "duplicate pin",
  "foreign pin",
])("rejects a stale web terminal order (%s)", (change) => {
  const { doc, plan } = commonSource();
  const input = plan();
  const order = structuredClone(doc);
  const rail = vddRail(order);
  const other = order.nets.find((n) => n !== rail && n.terminals.length)!;
  switch (change) {
    case "revision":
      order.revision++;
      break;
    case "other document":
      order.id += "-other";
      break;
    case "duplicate net":
      other.id = rail.id;
      break;
    case "missing pin":
      rail.terminals.pop();
      break;
    case "duplicate pin":
      rail.terminals[0] = rail.terminals[1]!;
      break;
    case "foreign pin":
      rail.terminals[0] = other.terminals[0]!;
      break;
  }
  expect(() => applyNativePlan({ ...input, webTerminalOrder: order })).toThrow(
    "STALE_INPUT",
  );
});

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
  ["redrawn", "vdd-port", "global"],
  ["protected", "port", "local"],
  ["standalone", "port", "local"],
] as const)(
  "scopes the %s formal VDD Pin from its saved symbol",
  (mode, symbolId, scope) => {
    const { project, doc, read } = commonSource();
    const rail = vddRail(doc);
    if (mode === "standalone") {
      const formalNet = { id: "standalone-vdd", terminals: [] };
      doc.nets.push(formalNet);
      addFormalVdd(doc, formalNet, "port");
      doc.instances.push({
        id: "Z-marker",
        symbolId: "vdd-port",
        placement: {
          position: { x: 100, y: 100 },
          rotation: 0,
          mirror: "none",
        },
      });
      rail.terminals.push({ instanceId: "Z-marker", pinName: "P" });
    } else addFormalVdd(doc, rail, "port");
    routeRail(doc, rail);
    if (mode !== "protected")
      doc.connectivityEvidence.push({
        id: "local-vdd",
        kind: "name-claim",
        netId: rail.id,
        scope: "local",
        name: "VDD",
        powerDomain: "vdd",
        owner: {
          kind: "power-marker",
          objectId: mode === "standalone" ? "Z-marker" : "Z-port",
        },
      });
    const bytes = Buffer.from(serializeProject(project));
    const snapshot = snapshotDocument(project, doc.id, bytes);
    const wire = parseWirePlan(read(mode + "-vdd-wire-plan.json"));
    const plan = buildNativePlan(snapshot, compileSnapshot(snapshot), wire);
    expect(plan.powerGeometry[rail.id]?.scope).toBe(scope);
    const result = applyNativePlan({
      bytes,
      project,
      documentId: doc.id,
      svg: false,
      plan,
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

it.each(["net-label", "power-label"] as const)(
  "counts a visible %s as the sole owner of a split VDD conductor",
  (kind) => {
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
    if (kind === "power-label") powerLabelOwner(saved, label, "vdd");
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
  },
);

function addRailMarker(
  doc: SchematicDocument,
  rail: SchematicDocument["nets"][number],
  id: string,
  symbolId: string,
  x: number,
) {
  doc.instances.push({
    id,
    symbolId,
    placement: { position: { x, y: 100 }, rotation: 0, mirror: "none" },
  });
  rail.terminals.push({
    instanceId: id,
    pinName: symbolId === "ground" ? "0" : "P",
  });
}

function claimMarker(
  doc: SchematicDocument,
  netId: string,
  id: string,
  scope: "local" | "global" = "local",
) {
  doc.connectivityEvidence.push({
    id: "claim-" + id,
    kind: "name-claim",
    netId,
    scope,
    name: "VDD",
    powerDomain: "vdd",
    owner: { kind: "power-marker", objectId: id },
  });
}

function splitFormalRail(symbolId: string) {
  const { doc, plan, read } = commonSource();
  const rail = vddRail(doc);
  const second: typeof rail = {
    id: "net-rail-2",
    terminals: rail.terminals.filter((t) => t.instanceId !== "VDD"),
  };
  rail.terminals = rail.terminals.filter((t) => t.instanceId === "VDD");
  doc.nets.push(second);
  addRailMarker(doc, rail, "Z1", symbolId, 100);
  addRailMarker(doc, second, "Z2", "vdd-port", 400);
  doc.netlist!.terminals.push({
    id: "formal-vdd",
    name: "VDD",
    direction: "inout",
    netId: rail.id,
    interfaceInstanceIds: ["Z1"],
  });
  const wire = parseWirePlan(read("split-rail-wire-plan.json"));
  return { doc, rail, second, plan: () => plan(wire) };
}

it.each([
  // The marker's own claim names its conductor, as on b37e9e71.
  ["instance", "local", ["Z2"]],
  // A Power Label with the generated claim's scope is reused.
  ["power label", "global", ["Z2"]],
  // A local Power Label cannot carry the formal supply's global scope: the
  // split label still writes the global claim, as on b37e9e71.
  ["power label", "local", ["Z2", "RD"]],
] as const)(
  "names the relocated VDD marker's conductor by its %s (%s) on a split formal rail",
  (owner, scope, anchors) => {
    const { doc, rail, second, plan } = splitFormalRail("vdd-port");
    claimMarker(doc, rail.id, "Z1");
    if (owner === "power label")
      powerLabelOwner(doc, addLabel(doc, "Z2", second.id, "VDD", scope), "vdd");
    else claimMarker(doc, second.id, "Z2");
    const result = applyNativePlan(plan());
    expect(result.report.electricalEquivalent).toBe(true);
    const saved = parseProject(result.serialized).documents[0]!;
    expect(
      resolveDocumentLogicalNets(saved).byBaseNetId.get(second.id),
    ).toMatchObject({
      name: "VDD",
      baseNetIds: [rail.id, second.id],
      formalTerminalIds: ["formal-vdd"],
      ...(owner === "power label" && { scope: "global" }),
    });
    expect(
      saved.annotations
        .filter((a) => a.netId === second.id)
        .map((a) => a.anchor.kind === "object" && a.anchor.objectId),
    ).toEqual(anchors);
  },
);

function expectAuthoredClaimScopes(
  original: SchematicDocument,
  saved: SchematicDocument,
) {
  for (const claim of original.connectivityEvidence)
    if (claim.kind === "name-claim")
      expect(
        saved.connectivityEvidence.find((e) => e.id === claim.id),
      ).toMatchObject({
        scope: claim.scope,
      });
}

// The relocated marker keeps its own display label even when an authored
// label already names its conductor: binding has no distance limit, so the
// authored text may be drawn far from the marker.
it("keeps the relocated VDD marker's label next to a global Power Label", () => {
  const { doc, rail, second, plan } = splitFormalRail("vdd-port");
  claimMarker(doc, rail.id, "Z1");
  const label = addLabel(doc, "RD", second.id, "VDD", "global");
  powerLabelOwner(doc, label, "vdd");

  const result = applyNativePlan(plan());
  expect(result.report.electricalEquivalent).toBe(true);
  const saved = parseProject(result.serialized).documents[0]!;
  expect(
    resolveDocumentLogicalNets(saved).byBaseNetId.get(second.id),
  ).toMatchObject({
    name: "VDD",
    scope: "global",
    baseNetIds: [rail.id, second.id],
  });
  expectAuthoredClaimScopes(doc, saved);
  expect(
    saved.annotations
      .filter((a) => a.netId === second.id)
      .map((a) =>
        a.id === label.id
          ? "authored"
          : a.anchor.kind === "object" && a.anchor.objectId,
      ),
  ).toEqual(["authored", "Z2"]);
});

it("reuses the local Power Label on the third VDD piece after naming the second globally", () => {
  const { doc, rail, second, plan } = splitFormalRail("vdd-port");
  const third = { id: "net-rail-3", terminals: [] };
  doc.nets.push(third);
  addRailMarker(doc, third, "Z3", "vdd-port", 700);
  // The first piece already shows the formal Pin's name.
  addLabel(doc, "Z1", rail.id, "VDD", "local");
  powerLabelOwner(doc, addLabel(doc, "Z2", second.id, "VDD", "local"), "vdd");
  powerLabelOwner(doc, addLabel(doc, "Z3", third.id, "VDD", "local"), "vdd");

  const result = applyNativePlan(plan());
  expect(result.report.electricalEquivalent).toBe(true);
  const saved = parseProject(result.serialized).documents[0]!;
  expect(
    resolveDocumentLogicalNets(saved).byBaseNetId.get(third.id),
  ).toMatchObject({
    name: "VDD",
    scope: "global",
    baseNetIds: [rail.id, second.id, third.id],
  });
  expectAuthoredClaimScopes(doc, saved);
  expect(
    saved.annotations.filter(
      (a) => a.kind === "net-label" && a.id.startsWith("n2s-"),
    ),
  ).toMatchObject([
    { netId: second.id, anchor: { kind: "object", objectId: "RD" } },
  ]);
});

it.each(["object", "free"] as const)(
  "reuses the global Power Label on Z2 only while its %s anchor places it near the conductor",
  (kind) => {
    const { doc, rail, second, plan } = splitFormalRail("vdd-port");
    claimMarker(doc, rail.id, "Z1");
    const label = addLabel(doc, "Z2", second.id, "VDD", "global");
    powerLabelOwner(doc, label, "vdd");
    function savedDrawing() {
      const result = applyNativePlan(plan());
      expect(result.report.electricalEquivalent).toBe(true);
      return parseProject(result.serialized).documents[0]!;
    }
    const splitLabels = (saved: SchematicDocument) =>
      saved.annotations.filter(
        (a) => a.netId === second.id && a.id.startsWith("n2s-split-label-"),
      );

    if (kind === "free") {
      const marker = savedDrawing().instances.find((i) => i.id === "Z2")!;
      label.anchor = { kind, position: marker.placement!.position };
    }
    expect(splitLabels(savedDrawing())).toEqual([]);
    const far = { x: 2000, y: 2000 };
    if (label.anchor.kind === "object") label.anchor.localOffset = far;
    else label.anchor = { kind: "free", position: far };
    const saved = savedDrawing();
    expect(splitLabels(saved)).toMatchObject([
      { anchor: { kind: "object", objectId: "RD" } },
    ]);
    expect(
      saved.annotations.find((a) => a.id === label.id)?.anchor,
    ).toMatchObject(
      kind === "object"
        ? { kind, objectId: "Z2", localOffset: far }
        : { kind, position: far },
    );
    expectAuthoredClaimScopes(doc, saved);
  },
);

it("adds a split label on the third VDD piece when its local Power Label is far away", () => {
  const { doc, rail, second, plan } = splitFormalRail("vdd-port");
  const third = { id: "net-rail-3", terminals: [] };
  doc.nets.push(third);
  addRailMarker(doc, third, "Z3", "vdd-port", 700);
  addLabel(doc, "Z1", rail.id, "VDD", "local");
  powerLabelOwner(doc, addLabel(doc, "Z2", second.id, "VDD", "local"), "vdd");
  const label = addLabel(doc, "Z3", third.id, "VDD", "local");
  powerLabelOwner(doc, label, "vdd");
  if (label.anchor.kind !== "object") throw new Error("Expected marker anchor");
  label.anchor.localOffset = { x: 2000, y: 2000 };

  const result = applyNativePlan(plan());
  expect(result.report.electricalEquivalent).toBe(true);
  const saved = parseProject(result.serialized).documents[0]!;
  expectAuthoredClaimScopes(doc, saved);
  expect(
    saved.annotations.filter((a) => a.id.startsWith("n2s-split-label-")),
  ).toMatchObject([
    { netId: second.id, anchor: { kind: "object", objectId: "RD" } },
    { netId: third.id, anchor: { kind: "object", objectId: "Z3" } },
  ]);
});

function twoStubRail() {
  const { doc, plan } = commonSource();
  const rail = vddRail(doc);
  const separate = { id: "net-rail-2", terminals: [] };
  doc.nets.push(separate);
  addRailMarker(doc, rail, "Z1", "vdd-port", 100);
  addRailMarker(doc, rail, "Z2", "vdd-port", 400);
  addRailMarker(doc, separate, "Z3", "vdd-port", 700);
  routeRail(doc, rail);
  return { doc, plan, rail, separate };
}

it("labels the other saved VDD stub when both Power Labels bind to the same stub", () => {
  const { doc, plan, rail, separate } = twoStubRail();
  claimMarker(doc, separate.id, "Z3");
  powerLabelOwner(doc, addLabel(doc, "Z2", rail.id, "VDD", "local"), "vdd");
  addLabel(doc, "VDD", rail.id, "VDD", "local").kind = "power-label";

  const result = applyNativePlan(plan());
  expect(result.report.electricalEquivalent).toBe(true);
  const saved = parseProject(result.serialized).documents[0]!;
  const namedStub = vddRail(saved);
  const hostStub = saved.nets.find((n) =>
    n.terminals.some((t) => t.instanceId === "RD" && t.pinName === "1"),
  )!;
  expect(hostStub.id).not.toBe(namedStub.id);
  expect(
    saved.annotations
      .filter((a) => a.kind === "power-label")
      .map((a) => a.netId),
  ).toEqual([namedStub.id, namedStub.id]);
  expect(
    saved.annotations.filter((a) => a.id.startsWith("n2s-split-label-")),
  ).toMatchObject([
    { netId: hostStub.id, anchor: { kind: "object", objectId: "RD" } },
  ]);
});

it("keeps the resistor stub in global VDD when its Power Label is local", () => {
  const { doc, plan, rail, separate } = twoStubRail();
  powerLabelOwner(doc, addLabel(doc, "Z1", rail.id, "VDD", "local"), "vdd");
  addLabel(doc, "VDD", rail.id, "VDD", "global");
  claimMarker(doc, separate.id, "Z3", "global");
  const result = applyNativePlan(plan());
  expect(result.report.electricalEquivalent).toBe(true);
  const saved = parseProject(result.serialized).documents[0]!;
  const resistorStub = saved.nets.find((n) =>
    n.terminals.some((t) => t.instanceId === "RD" && t.pinName === "1"),
  )!;
  const sourceStub = vddRail(saved);
  expect(resistorStub.id).not.toBe(sourceStub.id);
  expect(
    resolveDocumentLogicalNets(saved).byBaseNetId.get(resistorStub.id),
  ).toMatchObject({
    name: "VDD",
    scope: "global",
    baseNetIds: expect.arrayContaining([sourceStub.id, separate.id]),
  });
  expect(saved.connectivityEvidence).toContainEqual(
    expect.objectContaining({
      id: "claim-authored-Z1",
      netId: resistorStub.id,
      scope: "local",
    }),
  );
  expect(
    saved.annotations.filter((a) => a.id.startsWith("n2s-split-label-")),
  ).toMatchObject([{ netId: resistorStub.id }]);
});

it.each(["net-label", "power-marker"] as const)(
  "retires a generated junction label and its %s claim when redrawing formal VDD",
  (owner) => {
    const { doc, plan, read } = commonSource();
    const rail = vddRail(doc);
    addFormalVdd(doc, rail, "port");
    claimMarker(doc, rail.id, "Z-port");
    const junctionId = "n2s-junction-old";
    routeRail(doc, rail, junctionId);
    const label = addLabel(
      doc,
      junctionId,
      rail.id,
      "VDD",
      "local",
      "n2s-label-old",
    );
    const claim = doc.connectivityEvidence.at(-1)!;
    if (owner === "power-marker" && claim.kind === "name-claim")
      claim.owner = { kind: "power-marker", objectId: label.id };

    const result = applyNativePlan(
      plan(parseWirePlan(read("redrawn-vdd-wire-plan.json"))),
    );
    expect(result.report.electricalEquivalent).toBe(true);
    const saved = parseProject(result.serialized).documents[0]!;
    expect(saved.annotations.some((a) => a.id === label.id)).toBe(false);
    expect(saved.connectivityEvidence.some((e) => e.id === claim.id)).toBe(
      false,
    );
    expect(
      resolveDocumentLogicalNets(saved).byBaseNetId.get(vddRail(saved).id),
    ).toMatchObject({
      name: "VDD",
      scope: "global",
      formalTerminalIds: ["formal-vdd"],
    });
  },
);

it.each([true, false])(
  "saves global VDD across two reused markers after redrawing the formal Pin (existing Pin claim %s)",
  (hasClaim) => {
    const { doc, rail, second, plan } = splitFormalRail("port");
    if (hasClaim) claimMarker(doc, rail.id, "Z1");
    claimMarker(doc, second.id, "Z2");
    const input = plan();
    const result = applyNativePlan(input);
    expect(result.report.electricalEquivalent).toBe(true);
    const saved = parseProject(result.serialized).documents[0]!;
    expect(saved.instances.find((i) => i.id === "Z1")?.symbolId).toBe(
      "vdd-port",
    );
    expect(
      resolveDocumentLogicalNets(saved).groups.filter((g) => g.name === "VDD"),
    ).toMatchObject([
      {
        scope: "global",
        baseNetIds: [rail.id, second.id],
        formalTerminalIds: ["formal-vdd"],
      },
    ]);
    expect(input.plan.powerGeometry[rail.id]?.scope).toBe("global");
    expect(input.plan.powerGeometry[second.id]?.scope).toBe("global");
    expect(saved.connectivityEvidence).toContainEqual(
      expect.objectContaining({
        ...(hasClaim && { id: "claim-Z1" }),
        name: "VDD",
        scope: "global",
        netId: rail.id,
        owner: { kind: "power-marker", objectId: "Z1" },
      }),
    );
  },
);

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
  powerLabelOwner(doc, label, "vdd");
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
  "power label",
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
    if (owner === "label" || owner === "power label" || free) {
      const label = addLabel(
        doc,
        "Z-ground",
        netId,
        "0",
        owner === "local free label" ? "local" : "global",
      );
      if (owner === "power label") powerLabelOwner(doc, label, "ground");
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
          owner:
            owner === "power label"
              ? { kind: "power-marker", objectId: labels[0]!.id }
              : { kind: "net-label", annotationId: labels[0]!.id },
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

function groundStubSource(labelY: number, markerY = 142) {
  const { doc, wire, plan } = commonSource();
  doc.presentation.grid = 2;
  const ground = doc.nets.find((n) => n.id === doc.mosBulkDefaults!.nmosNetId)!;
  const pin = { instanceId: "VDD", pinName: "-" };
  ground.terminals = ground.terminals.filter(
    (t) => t.instanceId !== pin.instanceId,
  );
  const net = { id: "separate-ground", terminals: [pin] };
  doc.nets.push(net);
  doc.instances.push({
    id: "seat-ground",
    symbolId: "ground",
    placement: {
      position: { x: 188, y: markerY },
      rotation: 0,
      mirror: "none",
    },
  });
  net.terminals.push({ instanceId: "seat-ground", pinName: "0" });
  const label = addLabel(doc, "seat-ground", net.id, "0", "global");
  label.anchor = { kind: "free", position: { x: 188, y: labelY } };
  powerLabelOwner(doc, label, "ground");
  const device = wire.components.find((c) => c.instance_id === pin.instanceId)!;
  device.pins.find((p) => p.name === pin.pinName)!.net = "vss";
  // The output wire crosses y=152. At y=142 the ground footprint just
  // reaches it, so seating retracts the stub by two units.
  const stub = wire.power.find(
    (p) => p.component_id === device.engine_id && p.pin === pin.pinName,
  )!;
  stub.net = "vss";
  stub.origin = [188, markerY];
  stub.anchor = [188, markerY - 10];
  stub.segments = [[[188, 84], stub.anchor]];
  return { doc, wire, plan: () => plan(wire), label, net, ground, device };
}

function splitGroundStub(labelY: number, markerY = 142) {
  const { doc, plan, label } = groundStubSource(labelY, markerY);
  return { doc, input: plan(), label };
}

it("seats native split ground at the contact of a rotated supply cap", () => {
  const { wire, plan } = groundStubSource(220, 140);
  const item = wire.power.find((tap) => tap.net === "vss");
  if (!item) throw new Error("Missing split conductor");
  const expected = plan().plan.edits;
  // The Python common bottom rail exports its downward cap 20 units below
  // the verified contact. Ground's library pin has a different offset.
  item.origin = [item.anchor[0], item.anchor[1] + 20];
  const input = plan();
  expect(input.plan.edits).toEqual(expected);
  expect(applyNativePlan(input).report.electricalEquivalent).toBe(true);
});

it.each([
  { labelY: 222, markerY: 142, moves: 1, restores: true },
  { labelY: 220, markerY: 142, moves: 1, restores: false },
  { labelY: 220, markerY: 140, moves: 0, restores: false },
])(
  "rechecks a split ground label at y=$labelY after $moves marker moves from y=$markerY",
  ({ labelY, markerY, moves, restores }) => {
    const { doc, input } = splitGroundStub(labelY, markerY);
    const { plan, project } = input;
    const resolver = createProjectSymbolResolver(project, builtInSymbols);
    const definitions = project.externalSubcircuitDefinitions;
    const planned = executeTransaction(
      doc,
      {
        transactionId: plan.transactionId,
        documentId: doc.id,
        expectedRevision: doc.revision,
        actor: { kind: "agent", id: "netlist2schematic-adapter" },
        edits: plan.edits,
      },
      { symbolResolver: resolver, externalSubcircuitDefinitions: definitions },
    );
    if (!planned.ok) throw new Error(planned.error.message);
    const verify = (drawing: SchematicDocument) =>
      verifyVisibleSupplies(drawing, resolver, plan, doc, project);
    expect(() => verify(planned.document)).not.toThrow();
    expect(plan.labelReuses).toHaveLength(1);
    const [annotation, claim] = plan.labelReuses![0]!.edits;
    expect(planned.document.annotations).not.toContainEqual(
      annotation.annotation,
    );
    const seating = markerSeats(planned.document, plan, resolver, definitions);
    expect(seating.actions).toHaveLength(moves);
    const restored = restoreSeatedSplitLabels(
      doc,
      seating,
      plan,
      resolver,
      definitions,
    );
    if (restores) {
      expect(() => verify(seating.document)).toThrow(
        "NATIVE_SUPPLY_CONNECTION_OPEN",
      );
      expect(restored.restoredSplitLabels).toEqual([annotation.annotation.id]);
      expect(restored.document.annotations).toContainEqual(
        annotation.annotation,
      );
      expect(restored.document.connectivityEvidence).toContainEqual(
        claim.evidence,
      );
    } else {
      expect(restored.restoredSplitLabels).toEqual([]);
      expect(restored.document).toBe(seating.document);
    }
    expect(() => verify(restored.document)).not.toThrow();
  },
);

it("completes a split ground drawing when seating moves its stub beyond the authored label", () => {
  // The lower end of the conductor moves from y=132 to 130. The top of
  // the free label's ink is at y=211.12, across the 80-unit reuse limit.
  const { input, label, doc } = splitGroundStub(222);
  const result = applyNativePlan(input);
  const [fallback] = input.plan.labelReuses![0]!.edits;
  expect(result.report).toMatchObject({
    complete: true,
    electricalEquivalent: true,
    roundtripVerified: true,
    nativeMarkerSeats: {
      actions: [
        {
          instanceId: "seat-ground",
          previous: { x: 188, y: 142 },
          position: { x: 188, y: 140 },
        },
      ],
      restoredSplitLabels: [fallback.annotation.id],
    },
  });
  const saved = parseProject(result.serialized).documents[0]!;
  expect(saved.annotations).toContainEqual(fallback.annotation);
  expect(saved.annotations).toContainEqual(label);
  expect(saved.connectivityEvidence).toContainEqual(
    doc.connectivityEvidence.find((e) => e.id === "claim-" + label.id),
  );
  const browser = browserResult({
    ...input,
    expected: result.project,
    validation: result.report,
  });
  expect(browser.resultKind).toBe("complete");
  expect(browser.result.edits).toContainEqual(fallback);
});

function partitionedGroundStub(labelY: number) {
  const { doc, wire, plan, label, net, ground, device } =
    groundStubSource(labelY);

  // The original rail goes through a junction. Redrawing it leaves CL on
  // the original Base Net and seats the marker on VDD's separate stub.
  const sibling = { instanceId: "CL", pinName: "2" };
  ground.terminals = ground.terminals.filter(
    (t) => t.instanceId !== sibling.instanceId,
  );
  net.terminals.unshift(sibling);
  addRailMarker(doc, net, "other-ground", "ground", 94);
  routeRail(doc, net);
  addLabel(doc, "other-ground", net.id, "0", "global");
  // Anchor the authored power label to the stationary device, so its claim
  // follows the new fragment while the moving marker retracts the stub.
  label.anchor = {
    kind: "object",
    objectId: device.instance_id,
    localOffset: { x: 0, y: labelY - device.position.y },
    fallbackPosition: { x: device.position.x, y: labelY },
  };
  const capacitor = wire.components.find(
    (c) => c.instance_id === sibling.instanceId,
  )!;
  capacitor.pins.find((p) => p.name === sibling.pinName)!.net = "vss";
  wire.power.find(
    (p) => p.component_id === capacitor.engine_id && p.pin === sibling.pinName,
  )!.net = "vss";
  // Select VDD's pin as the split-label host.
  wire.components = [device, ...wire.components.filter((c) => c !== device)];
  return { doc, plan, label, net, sibling };
}

it.each([220, 222])(
  "rechecks the label on a partitioned ground rail at y=%i",
  (labelY) => {
    const { plan, label, net, sibling } = partitionedGroundStub(labelY);
    const input = plan();
    expect(input.plan.labelReuses).toHaveLength(1);
    const reuse = input.plan.labelReuses![0]!;
    expect(reuse.endpoint).toEqual({
      kind: "terminal",
      instanceId: "VDD",
      pinName: "-",
    });
    const result = applyNativePlan(input);
    const saved = parseProject(result.serialized).documents[0]!;
    const hostNetId = saved.nets.find((n) =>
      n.terminals.some((t) => t.instanceId === "VDD" && t.pinName === "-"),
    )!.id;
    expect(hostNetId).not.toBe(net.id);
    expect(saved.nets.find((n) => n.id === net.id)?.terminals).toContainEqual(
      sibling,
    );
    expect(
      saved.connectivityEvidence.find((e) => e.id === "claim-" + label.id)
        ?.netId,
    ).toBe(hostNetId);
    const [fallback, claim] = reuse.edits;
    const restored = labelY === 222;
    expect(result.report.nativeMarkerSeats.actions).toHaveLength(1);
    expect(result.report.nativeMarkerSeats.restoredSplitLabels).toEqual(
      restored ? [fallback.annotation.id] : undefined,
    );
    if (restored) {
      expect(saved.annotations).toContainEqual({
        ...fallback.annotation,
        netId: hostNetId,
        binding: { kind: "net-name", netId: hostNetId },
      });
      expect(saved.connectivityEvidence).toContainEqual({
        ...claim.evidence,
        netId: hostNetId,
      });
    }
    const browser = browserResult({
      ...input,
      expected: result.project,
      validation: result.report,
    });
    expect(browser.resultKind).toBe("complete");
    if (restored) {
      expect(browser.result.edits.slice(-2)).toEqual(reuse.edits);
      expect(fallback.annotation.netId).toBe(net.id);
      expect(claim.evidence.netId).toBe(net.id);
    }
  },
);

it.each([
  { path: "ordinary", labelY: 300 },
  { path: "restored", labelY: 0 },
])(
  "keeps the $path ground label on VDD's negative pin in native and atomic apply",
  ({ path, labelY }) => {
    const { doc, plan, label, net } = partitionedGroundStub(labelY);
    const positive = vddRail(doc);
    for (const evidence of doc.connectivityEvidence)
      if (evidence.netId === positive.id) evidence.netId = "a-positive";
    positive.id = "a-positive";

    // The marker moves up two units. At y=0 its label moves out of range
    // of the stationary pin. At y=300 the planner adds the split label immediately.
    label.anchor = {
      kind: "object",
      objectId: "seat-ground",
      localOffset: { x: 0, y: labelY - 142 },
      fallbackPosition: { x: 188, y: labelY },
    };
    const input = plan();
    const native = applyNativePlan(input);
    const assertHost = (drawing: SchematicDocument) => {
      const host = drawing.nets.find((n) =>
        n.terminals.some((t) => t.instanceId === "VDD" && t.pinName === "-"),
      )!;
      expect(host.id).not.toBe(net.id);
      expect(positive.id.localeCompare(host.id, "en")).toBeLessThan(0);
      const annotation = drawing.annotations.find((a) =>
        a.id.startsWith("n2s-split-label-"),
      )!;
      expect(annotation).toMatchObject({
        anchor: { kind: "object", objectId: "VDD" },
        netId: host.id,
        binding: { kind: "net-name", netId: host.id },
      });
      expect(drawing.connectivityEvidence).toContainEqual(
        expect.objectContaining({
          kind: "name-claim",
          name: "0",
          owner: { kind: "net-label", annotationId: annotation.id },
          netId: host.id,
        }),
      );
      return annotation.id;
    };
    expect(native.report.complete).toBe(true);
    const id = assertHost(parseProject(native.serialized).documents[0]!);
    if (path === "restored")
      expect(native.report.nativeMarkerSeats.restoredSplitLabels).toEqual([id]);
    else
      expect(input.plan.edits).toContainEqual(
        expect.objectContaining({
          kind: "upsert_schematic_annotation",
          annotation: expect.objectContaining({ id, netId: net.id }),
        }),
      );
    const browser = browserResult({
      ...input,
      expected: native.project,
      validation: native.report,
    });
    expect(browser.resultKind).toBe("complete");
    const replay = executeTransaction(
      doc,
      {
        transactionId: input.plan.transactionId,
        documentId: doc.id,
        expectedRevision: doc.revision,
        actor: { kind: "agent", id: "netlist2schematic-web" },
        edits: browser.result.edits,
      },
      {
        symbolResolver: createProjectSymbolResolver(
          input.project,
          builtInSymbols,
        ),
        externalSubcircuitDefinitions:
          input.project.externalSubcircuitDefinitions,
      },
    );
    if (!replay.ok) throw new Error(replay.error.message);
    expect(assertHost(replay.document)).toBe(id);
  },
);
