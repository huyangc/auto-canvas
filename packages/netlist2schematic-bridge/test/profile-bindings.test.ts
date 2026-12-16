import { expect, it } from "vitest";
import { createHierarchyInstance } from "@icm/edit-engine";
import { serializeProject } from "@icm/project-protocol";
import {
  applyNativePlan,
  buildNativePlan,
  compileSnapshot,
  snapshotDocument,
} from "../src/index.js";
import { fixture } from "./apply-fixture.js";

it("uses the captured MOS class when a transistor has no binding", () => {
  const { snapshot } = fixture("native-common-source");
  const mos = snapshot.project.documents[0]!.instances.find(
    (i) => i.id === "XM1",
  )!;
  delete mos.netlist!.binding;
  const profile = compileSnapshot(snapshot);
  expect(profile.components.M5).toMatchObject({
    instance_id: mos.id,
    canonical: "nmos",
  });
  expect(profile.netlist).toMatch(/^\.model layout_model_\w+ NMOS$/m);
  expect(mos.netlist!.binding).toBeUndefined();
});

it("uses an explicit class in preference to the captured resistor class", () => {
  const { snapshot } = fixture();
  const resistor = snapshot.project.documents[0]!.instances.find(
    (i) => i.id === "R1",
  )!;
  resistor.netlist!.binding = { kind: "primitive", deviceClass: "inductor" };
  expect(compileSnapshot(snapshot).components.L2).toMatchObject({
    instance_id: resistor.id,
    canonical: "inductor",
  });
});

it.each([true, false])(
  "refuses a child cell (explicit binding %s)",
  (explicit) => {
    const { snapshot } = fixture();
    const definition = snapshot.project.componentDefinitions!.find(
      (d) => d.symbol.id === "resistor",
    )!;
    definition.electrical!.targetPolicy = "child-cell";
    if (!explicit) {
      const resistor = snapshot.project.documents[0]!.instances.find(
        (i) => i.id === "R1",
      )!;
      delete resistor.netlist!.binding;
    }
    expect(() => compileSnapshot(snapshot)).toThrow(
      "Unsupported native instance binding: R1",
    );
  },
);

it("refuses the generated symbol of a two-pin Project Cell", () => {
  const { project } = fixture().snapshot;
  const parent = project.documents[0]!;
  const child = fixture("formal-port").snapshot.project.documents[0]!;
  project.documents.push(child);
  parent.instances.push(
    createHierarchyInstance("Xchild", child, {
      position: { x: 0, y: 0 },
      rotation: 0,
      mirror: "none",
    }),
  );
  for (const [index, pin] of child.netlist!.terminals.entries())
    parent.nets[index]!.terminals.push({
      instanceId: "Xchild",
      pinName: pin.name,
    });
  const snapshot = snapshotDocument(
    project,
    parent.id,
    Buffer.from(serializeProject(project)),
  );
  expect(snapshot.symbols.Xchild!.pins.map((p) => p.name)).toEqual([
    "vin",
    "vout",
  ]);
  expect(() => compileSnapshot(snapshot)).toThrow(
    `This sheet contains a Project Cell (Xchild). Open “${child.name}” and run Auto Layout there.`,
  );
});

it("infers the built-in op-amp with its native input and output order", () => {
  const project = fixture().snapshot.project;
  const doc = project.documents[0]!;
  doc.instances.push({ id: "X1", symbolId: "opamp-wide", placement: null });
  const pins = ["IN+", "IN-", "OUT"];
  doc.nets.forEach((net, i) =>
    net.terminals.push({ instanceId: "X1", pinName: pins[i]! }),
  );
  const snapshot = snapshotDocument(
    project,
    doc.id,
    Buffer.from(serializeProject(project)),
  );
  const profile = compileSnapshot(snapshot);
  expect(profile.netlist).toContain(
    ["E4", ...doc.nets.map((net) => profile.net_names[net.id]), "opamp"].join(
      " ",
    ),
  );
  const opamp = doc.instances.find((i) => i.id === "X1")!;
  opamp.netlist = {
    binding: { kind: "unresolved-subcircuit", name: "another_amplifier" },
    parameters: {},
  };
  expect(compileSnapshot(snapshot).components.Y4).toMatchObject({
    instance_id: "X1",
    canonical: expect.stringMatching(/^footprint_/),
  });
  delete opamp.netlist;
  snapshot.symbols.X1!.builtInSubcircuit = {
    ...snapshot.symbols.X1!.builtInSubcircuit!,
    ports: snapshot.symbols.X1!.builtInSubcircuit!.ports.slice(1),
  };
  expect(() => compileSnapshot(snapshot)).toThrow(
    "Unsupported native device class",
  );
});

it("routes variable resistor and capacitor engine pins back to native P1 and P2", () => {
  const { snapshot: original, wire, profile: reference } = fixture();
  const project = original.project;
  const doc = project.documents[0]!;
  for (const instance of doc.instances)
    if (instance.id !== "V1")
      instance.symbolId = "variable-" + instance.symbolId;
  for (const net of doc.nets)
    for (const terminal of net.terminals)
      if (terminal.instanceId !== "V1")
        terminal.pinName = "P" + terminal.pinName;
  const bytes = Buffer.from(serializeProject(project));
  const snapshot = snapshotDocument(project, doc.id, bytes);
  const profile = compileSnapshot(snapshot);
  expect(profile.netlist).toBe(reference.netlist);
  const plan = buildNativePlan(snapshot, profile, wire);
  for (const id of ["R1", "C1"]) {
    expect(
      plan.expectedPins
        .filter((p) => p.endpoint.instanceId === id)
        .map((p) => p.endpoint.pinName),
    ).toEqual(["P1", "P2"]);
  }
  const applied = applyNativePlan({
    bytes,
    project,
    plan,
    documentId: doc.id,
    svg: false,
  });
  expect(applied.report).toMatchObject({
    complete: true,
    electricalEquivalent: true,
    exactPinGeometry: true,
  });
});

it("refuses a subcircuit when its connected 1/2 terminals are absent from the P1/P2 drawing", () => {
  const { snapshot } = fixture();
  const resistor = snapshot.project.documents[0]!.instances.find(
    (i) => i.id === "R1",
  )!;
  resistor.symbolId = "variable-resistor";
  // The captured passive class the subcircuit binding must not fall back to.
  snapshot.project.componentDefinitions!.find(
    (d) => d.symbol.id === "resistor",
  )!.symbol.id = "variable-resistor";
  resistor.netlist!.binding = {
    kind: "unresolved-subcircuit",
    name: "trim_resistor",
  };
  snapshot.symbols.R1!.pins.forEach((pin, i) => {
    pin.name = ["P1", "P2"][i]!;
  });
  expect(() => compileSnapshot(snapshot)).toThrow(
    "Drawn native pins do not match the supported resistor interface",
  );
});

it.each([
  ["resistor", ["P1", "P2"]],
  ["variable-resistor", ["P1", "2"]],
] as const)("refuses unsupported drawn contacts on %s", (symbolId, names) => {
  const { snapshot } = fixture();
  const resistor = snapshot.project.documents[0]!.instances.find(
    (i) => i.id === "R1",
  )!;
  resistor.symbolId = symbolId;
  snapshot.symbols.R1!.pins.forEach((pin, i) => {
    pin.name = names[i]!;
  });
  expect(() => compileSnapshot(snapshot)).toThrow(
    "Drawn native pins do not match the supported resistor interface",
  );
});
