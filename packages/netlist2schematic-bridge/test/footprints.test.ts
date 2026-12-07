import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Instance } from "@icm/model";
import { parseProject, serializeProject } from "@icm/project-protocol";
import { expect, it } from "vitest";
import {
  compileSnapshot,
  snapshotDocument,
  stageEngine,
} from "../src/index.js";
import { importSpiceSources } from "../../spice/src/importer.js";
import { fixture } from "./apply-fixture.js";

type Binding = NonNullable<Instance["netlist"]>["binding"];
function snapshotWith(symbolId: string, binding?: Binding) {
  const project = fixture().snapshot.project;
  const doc = project.documents[0]!;
  doc.instances.push({
    id: "X1",
    reference: "X1",
    symbolId,
    placement: null,
    ...(binding && { netlist: { binding, parameters: {} } }),
  });
  return snapshotDocument(
    project,
    doc.id,
    Buffer.from(serializeProject(project)),
  );
}

it.each([
  ["ideal-switch", "switch", ["1", "2"]],
  ["externally-controlled-switch", "switch", ["P", "N", "CTRL"]],
  ["chopper", "switch", ["INP", "INN", "OUTP", "OUTN"]],
  ["vccs", "vccs", ["+", "-"]],
  ["tcoil", "inductor", ["1", "2", "3"]],
  ["xfmr", "inductor", ["P-", "P+", "S-", "S+"]],
  ["inverter", undefined, ["A", "Y"]],
] as const)(
  "stages the visible %s terminals in drawing order",
  (id, kind, names) => {
    const snapshot = snapshotWith(
      id,
      kind && { kind: "primitive", deviceClass: kind },
    );
    const doc = snapshot.project.documents[0]!;
    names.forEach((pinName, i) =>
      doc.nets[i % doc.nets.length]!.terminals.push({
        instanceId: "X1",
        pinName,
      }),
    );
    const profile = compileSnapshot(snapshot);
    const component = profile.components.Y4!;
    expect(Object.values(component.native_pin_names!)).toEqual(names);
    expect(profile.definitions[component.canonical]!.symbol.viewBox).toEqual(
      snapshot.symbols.X1!.definition.viewBox,
    );
    expect(profile.netlist.split("\n")).toContain(
      [
        "Y4",
        component.canonical,
        ...component.pins.flatMap((pin, i) => [
          pin,
          profile.net_names[doc.nets[i % doc.nets.length]!.id],
        ]),
      ].join(" "),
    );
  },
);

it.each([
  ["vin", "vin 0", true],
  ["vdd", "0 vdd", true],
  ["vin", "out 0", false],
] as const)(
  "checks the hostless Cell Pin %s for VCCS control nodes %s",
  async (formal, controls, mustRefuse) => {
    const path = "load.sp";
    const deck = `.subckt gain ${formal} out\nG1 out 0 ${controls} 2m\nR1 out 0 1k\n.ends gain\n.end\n`;
    const imported = await importSpiceSources(
      [{ path, bytes: new TextEncoder().encode(deck) }],
      path,
    );
    expect(imported.successful).toBe(true);
    const project = parseProject(serializeProject(imported.project!));
    const doc = project.documents.find((d) => d.id === project.topDocumentId)!;
    for (const instance of doc.instances) instance.placement = null;
    const port = doc.netlist!.terminals.find((t) => t.name === formal)!;
    const [instanceId] = port.interfaceInstanceIds;
    expect(doc.nets.find((n) => n.id === port.netId)?.terminals).toEqual([
      { instanceId, pinName: "P" },
    ]);
    const snapshot = snapshotDocument(
      project,
      doc.id,
      Buffer.from(serializeProject(project)),
    );
    if (mustRefuse)
      expect(() => compileSnapshot(snapshot)).toThrow(
        `No staged device contact for connected Cell Pin ${instanceId} on net ${port.netId}`,
      );
    else
      expect(compileSnapshot(snapshot).ports).toContainEqual(
        expect.objectContaining({
          instance_id: instanceId,
          net_id: port.netId,
        }),
      );
  },
);

it.each([
  { explicit: false, sharedControl: false },
  { explicit: false, sharedControl: true },
  { explicit: true, sharedControl: false },
  { explicit: true, sharedControl: true },
])(
  "checks the hidden op-amp supply (explicit $explicit, VCCS control $sharedControl)",
  async ({ explicit, sharedControl }) => {
    const path = "opamp.sp";
    const deck = [
      ".subckt gain VDD vin out",
      "R1 vin out 1k",
      "R2 out 0 2k",
      ...(sharedControl ? ["G1 out 0 VDD 0 2m"] : []),
      ".ends gain",
      ".end",
    ].join("\n");
    const imported = await importSpiceSources(
      [{ path, bytes: Buffer.from(deck) }],
      path,
    );
    expect(imported.successful).toBe(true);
    const project = parseProject(serializeProject(imported.project!));
    const doc = project.documents.find((d) => d.id === project.topDocumentId)!;
    const port = doc.netlist!.terminals.find((t) => t.name === "VDD")!;
    doc.instances.push({
      id: "X1",
      reference: "X1",
      symbolId: "opamp",
      placement: null,
    });
    for (const [index, pinName] of ["IN+", "IN-", "OUT"].entries()) {
      const net = doc.nets.filter((n) => n.id !== port.netId)[index]!;
      net.terminals.push({ instanceId: "X1", pinName });
    }
    const ground = doc.nets.find((net) =>
      net.terminals.some((t) => t.instanceId === "R2" && t.pinName === "2"),
    )!;
    if (explicit) {
      doc.nets
        .find((n) => n.id === port.netId)!
        .terminals.push({ instanceId: "X1", pinName: "VDD" });
      ground.terminals.push({ instanceId: "X1", pinName: "VSS" });
    }
    const snapshot = snapshotDocument(
      project,
      doc.id,
      Buffer.from(serializeProject(project)),
    );
    if (sharedControl)
      expect(() => compileSnapshot(snapshot)).toThrow(
        `No staged device contact for connected Cell Pin ${port.interfaceInstanceIds[0]} on net ${port.netId}`,
      );
    else
      expect(
        Object.values(compileSnapshot(snapshot).components),
      ).toContainEqual(
        expect.objectContaining({
          canonical: "opamp",
          hidden_supply_nets: {
            VDD: explicit ? port.netId : null,
            VSS: explicit ? ground.id : null,
          },
        }),
      );
  },
);

it("refuses an unplaced Cell Pin used only as the named switch phase", async () => {
  const path = "phase.sp";
  const deck = ".subckt filter S1 out\nR1 out 0 1k\n.ends filter\n.end\n";
  const imported = await importSpiceSources(
    [{ path, bytes: Buffer.from(deck) }],
    path,
  );
  expect(imported.successful).toBe(true);
  const project = imported.project!;
  const doc = project.documents.find((d) => d.id === project.topDocumentId)!;
  const port = doc.netlist!.terminals.find((p) => p.name === "S1")!;
  const instanceId = port.interfaceInstanceIds[0]!;
  doc.instances.find((i) => i.id === instanceId)!.placement = null;
  doc.instances.push({
    id: "switch",
    symbolId: "ideal-switch",
    reference: "S1",
    netlist: {
      binding: { kind: "primitive", deviceClass: "switch" },
      parameters: {},
    },
    placement: null,
  });
  for (const net of doc.nets) {
    const terminal = net.terminals.find((t) => t.instanceId === "R1");
    if (terminal)
      net.terminals.push({ instanceId: "switch", pinName: terminal.pinName });
  }
  const snapshot = snapshotDocument(
    project,
    doc.id,
    Buffer.from(serializeProject(project)),
  );
  expect(() => compileSnapshot(snapshot)).toThrow(
    `No staged device contact for connected Cell Pin ${instanceId} on net ${port.netId}`,
  );
});

it("refuses when the selected Document has no netlist Cell to analyze", () => {
  const { snapshot } = fixture();
  delete snapshot.project.documents[0]!.netlist;
  expect(() => compileSnapshot(snapshot)).toThrow(
    `Cannot analyze device nets for Document ${snapshot.documentId}`,
  );
});

it("refuses a standalone power marker on a VCCS control net without a device contact", async () => {
  const path = "gain.sp";
  const deck =
    ".subckt gain out\nG1 out 0 vdd 0 2m\nR1 out 0 1k\n.ends gain\n.end\n";
  const imported = await importSpiceSources(
    [{ path, bytes: Buffer.from(deck) }],
    path,
  );
  expect(imported.successful).toBe(true);
  const project = parseProject(serializeProject(imported.project!));
  const doc = project.documents.find((d) => d.id === project.topDocumentId)!;
  const control = doc.instances.find((i) => i.id === "G1")!.netlist!.control;
  expect.assert(control?.kind === "voltage");
  const net = doc.nets.find((n) => n.id === control.positiveNetId)!;
  expect(net.terminals).toEqual([]);
  doc.instances.push({ id: "supply", symbolId: "vdd-port", placement: null });
  net.terminals.push({ instanceId: "supply", pinName: "P" });
  const snapshot = snapshotDocument(
    project,
    doc.id,
    Buffer.from(serializeProject(project)),
  );
  expect(() => compileSnapshot(snapshot)).toThrow(
    `No staged device contact for connected power marker supply on net ${net.id}`,
  );
});

it("refuses a formal net connecting two Cell Pins without a device contact", () => {
  const project = fixture("formal-port").snapshot.project;
  const doc = project.documents[0]!;
  const port = doc.netlist!.terminals.find((t) => t.name === "vin")!;
  const instanceId = port.interfaceInstanceIds[0]!;
  doc.instances.push({ id: "second-port", symbolId: "port", placement: null });
  doc.netlist!.terminals.push({
    ...port,
    id: "second-terminal",
    name: "vin2",
    interfaceInstanceIds: ["second-port"],
  });
  doc.nets.find((n) => n.id === port.netId)!.terminals = [
    { instanceId, pinName: "P" },
    { instanceId: "second-port", pinName: "P" },
  ];
  const snapshot = snapshotDocument(
    project,
    doc.id,
    Buffer.from(serializeProject(project)),
  );
  expect(() => compileSnapshot(snapshot)).toThrow(
    `No staged device contact for connected Cell Pin ${instanceId} on net ${port.netId}`,
  );
});

it.each([
  { kind: "unresolved-subcircuit", name: "filter" },
  { kind: "external-subcircuit", definitionId: "external-filter" },
  { kind: "subcircuit", childDocumentId: "filter-cell" },
] as const)("stages an explicit $kind binding from its artwork", (binding) => {
  const snapshot = snapshotWith("buffer");
  const instance = snapshot.project.documents[0]!.instances.find(
    (i) => i.id === "X1",
  )!;
  instance.netlist = { binding, parameters: { gain: "4" } };
  expect(compileSnapshot(snapshot).components.Y4).toMatchObject({
    instance_id: "X1",
    native_pin_names: { P1: "A", P2: "Y" },
  });
});

it("keeps the hidden connected supply refusal and stages the visible footprint pin at its landing", () => {
  const snapshot = snapshotWith("inverter");
  const net = snapshot.project.documents[0]!.nets[0]!;
  net.terminals.push({ instanceId: "X1", pinName: "VDD" });
  expect(() => compileSnapshot(snapshot)).toThrow(
    "Unsupported native instance binding: X1",
  );
  net.terminals.pop();
  snapshot.symbols.X1!.pins[0]!.at.x += 1;
  const profile = compileSnapshot(snapshot);
  expect(
    profile.definitions[profile.components.Y4!.canonical]!.symbol.pins[0]!.at,
  ).toEqual(snapshot.symbols.X1!.pins[0]!.landing);
});

it("stages mixed switch symbols and distinct geometry of the same symbol", () => {
  const binding = { kind: "primitive", deviceClass: "switch" } as const;
  const project = snapshotWith("closed-switch", binding).project;
  const doc = project.documents[0]!;
  for (const [id, symbolId] of [
    ["X2", "ideal-switch"],
    ["X3", "ideal-switch"],
    ["X4", "ideal-switch"],
  ] as const)
    doc.instances.push({
      id,
      reference: id,
      symbolId,
      placement: null,
      netlist: { binding, parameters: {} },
    });
  const snapshot = snapshotDocument(
    project,
    doc.id,
    Buffer.from(serializeProject(project)),
  );
  const pin = snapshot.symbols.X3!.pins[0]!;
  pin.at = { x: -30, y: 0 };
  pin.landing = { ...pin.at };
  const profile = compileSnapshot(snapshot);
  const keys = ["Y4", "Y5", "Y6", "Y7"].map(
    (id) => profile.components[id]!.canonical,
  );
  expect(new Set(keys).size).toBe(3);
  expect(keys[1]).toBe(keys[3]);
  const folder = mkdtempSync(join(tmpdir(), "footprints-"));
  try {
    const stage = join(folder, "engine");
    stageEngine(
      join(import.meta.dirname, "../../../engines/netlist2schematic"),
      stage,
      profile,
    );
    const geometry = JSON.parse(
      readFileSync(join(stage, "symbol-geometry.json"), "utf8"),
    );
    const shape = geometry.symbols[keys[2]!];
    expect(shape.id).toBe(keys[2]);
    expect(
      shape.orientations.map((pose: { rotation: number }) => pose.rotation),
    ).toEqual([0, 90, 180, 270]);
    expect(shape.orientations[1].pins[0]).toEqual({
      name: "P1",
      at: { x: 0, y: -30 },
      direction: "north",
    });
    expect(shape.orientations[1].viewBoxAABB.width).toBe(shape.viewBox.height);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

it.each(["vccs", "current-source"] as const)(
  "stages round and diamond %s instances with their own artwork",
  (symbolId) => {
    const project = snapshotWith(symbolId, {
      kind: "primitive",
      deviceClass: symbolId,
    }).project;
    const doc = project.documents[0]!;
    const round = doc.instances.find((i) => i.id === "X1")!;
    doc.instances.push({
      ...round,
      id: "X2",
      reference: "X2",
      symbolVariantId: "diamond",
    });
    const snapshot = snapshotDocument(
      project,
      doc.id,
      Buffer.from(serializeProject(project)),
    );
    const profile = compileSnapshot(snapshot);
    const [first, second] = ["X1", "X2"].map(
      (id) =>
        Object.values(profile.components).find((c) => c.instance_id === id)!
          .canonical,
    );
    expect(first).not.toBe(second);
    if (symbolId === "current-source") expect(first).toBe(symbolId);
    const folder = mkdtempSync(join(tmpdir(), "source-artwork-"));
    try {
      const stage = join(folder, "engine");
      stageEngine(
        join(import.meta.dirname, "../../../engines/netlist2schematic"),
        stage,
        profile,
      );
      const primitives = (id: string) =>
        JSON.parse(
          readFileSync(
            join(
              stage,
              "analog-canvas-main/packages/components/definitions",
              id + ".json",
            ),
            "utf8",
          ),
        ).symbol.primitives;
      const base = snapshot.symbols.X1!.definition.primitives;
      const variant = snapshot.symbols.X2!.variant!;
      expect(primitives(first!)).toEqual(base);
      expect(primitives(second!)).toEqual([
        ...base.filter(
          (p) => !variant.hiddenPrimitiveParts!.includes(p.part ?? ""),
        ),
        ...variant.additionalPrimitives!,
      ]);
      expect(primitives(second!)).toContainEqual(
        expect.objectContaining({ kind: "polygon", fill: "none" }),
      );
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  },
);
