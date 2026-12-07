import { serializeProject } from "@icm/project-protocol";
import {
  routeEndpoints,
  transformPoint,
  type CircuitProject,
} from "@icm/model";
import { expect, it } from "vitest";
import {
  applyNativePlan,
  buildNativePlan,
  compileSnapshot,
  snapshotDocument,
} from "../src/index.js";
import { fixture, ota } from "./apply-fixture.js";
import { mixedMosProject } from "./mos-fixture.js";

function snapshotOf(project: CircuitProject) {
  return snapshotDocument(
    project,
    project.documents[0]!.id,
    Buffer.from(serializeProject(project)),
  );
}

it("stages a visible NMOS and PMOS body on its real net and a hidden PMOS body on the default rail", async () => {
  const project = await mixedMosProject();
  const snapshot = snapshotOf(project);
  const profile = compileSnapshot(snapshot);
  const hidden = profile.components.M2!.canonical;
  expect(hidden).toMatch(/^pmos_[a-f0-9]{64}$/u);
  for (const [id, family, card] of [
    ["M1", "pmos", "M1 d g vdd well"],
    ["M3", "nmos", "M3 d g 0 well"],
  ] as const) {
    expect(profile.components[id]!.pins).toEqual(["D", "G", "S", "B"]);
    expect(profile.netlist.split("\n")).toContain(
      `.layout_symbol ${id} ${family} bulk`,
    );
    const line = profile.netlist
      .split("\n")
      .find((l) => l.startsWith(id + " "))!;
    const model = line.split(" ")[5];
    expect(line).toBe(`${card} ${model}`);
    expect(profile.netlist).toContain(
      `.model ${model} ${family.toUpperCase()}`,
    );
    expect(profile.definitions[family]!.symbol.pins.at(-1)).toMatchObject({
      name: "B",
      at: snapshot.symbols[id]!.pins.find((p) => p.name === "B")!.landing,
    });
  }
  expect(profile.definitions[hidden]!.symbol.pins.map((p) => p.name)).toEqual([
    "D",
    "G",
    "S",
  ]);
  expect(profile.netlist).toContain(`.layout_symbol M2 ${hidden}\n`);
  expect(profile.netlist).toContain("M2 d g vdd vdd ");
});

it("reuses each resistor geometry by stable instance ID across input reorderings", () => {
  const { project } = fixture().snapshot;
  const doc = project.documents[0]!;
  const first = doc.instances.find((i) => i.id === "R1")!;
  expect(
    compileSnapshot(snapshotOf(project)).definitions.resistor!.symbol.id,
  ).toBe("resistor");
  for (const id of ["R2", "R3"]) {
    doc.instances.push({
      ...first,
      id,
      reference: id,
      symbolId: "variable-resistor",
    });
  }
  const snapshot = snapshotOf(project);
  const profile = compileSnapshot(snapshot);
  const ids = Object.values(profile.components)
    .filter((c) => c.instance_id.startsWith("R"))
    .map((c) => c.canonical);
  expect(ids[0]).toBe("resistor");
  expect(ids[1]).toMatch(/^resistor_[a-f0-9]{64}$/u);
  expect(ids[2]).toBe(ids[1]);
  expect(profile.definitions[ids[1]!]!.symbol.viewBox.width).toBe(
    snapshot.symbols.R2!.definition.viewBox.width,
  );
  doc.instances.reverse();
  expect(compileSnapshot(snapshotOf(project))).toMatchObject({
    definitions: profile.definitions,
    components: profile.components,
    netlist: profile.netlist,
  });
});

it("routes a resistor at its landing and checks its transformed artwork contact", () => {
  const { snapshot: original, wire } = fixture();
  const project = original.project;
  const resistor = project.componentDefinitions!.find(
    (d) => d.symbol.id === "resistor",
  )!;
  const pin = resistor.symbol.pins[0]!;
  pin.routing = { escape: "outward", preferredLanding: { ...pin.at } };
  pin.at = { ...pin.at, y: pin.at.y + 2 };
  const snapshot = snapshotOf(project);
  const contact = snapshot.symbols.R1!.pins[0]!;
  expect(contact.at).toEqual(pin.at);
  expect(contact.landing).toEqual(pin.routing.preferredLanding);
  const profile = compileSnapshot(snapshot);
  expect(profile.definitions.resistor!.symbol.pins[0]!.at).toEqual(
    contact.landing,
  );
  const component = wire.components.find((c) => c.instance_id === "R1")!;
  const plan = buildNativePlan(snapshot, profile, wire);
  const expected = plan.expectedPins.find(
    (p) =>
      p.endpoint.instanceId === "R1" && p.endpoint.pinName === contact.name,
  )!;
  expect(expected.position).toEqual(
    transformPoint(contact.at, component.position, component),
  );
  expect(expected.position).not.toEqual(
    transformPoint(contact.landing, component.position, component),
  );
  const applied = applyNativePlan({
    project,
    bytes: Buffer.from(serializeProject(project)),
    documentId: snapshot.documentId,
    plan,
    svg: false,
  });
  expect(applied.report).toMatchObject({
    electricalEquivalent: true,
    exactPinGeometry: true,
  });
  component.pins[0]!.at[0] += 1;
  expect(() => buildNativePlan(snapshot, profile, wire)).toThrow(
    "misses the native landing",
  );
});

it("verifies the formal supply glyphs at the rotated OTA port contacts", () => {
  const {
    snapshot: { project },
    wire,
  } = fixture(ota);
  const pin = project.componentDefinitions!.find((d) => d.symbol.id === "port")!
    .symbol.pins[0]!;
  pin.routing = { escape: "outward", preferredLanding: { ...pin.at } };
  pin.at.x -= 2;
  const snapshot = snapshotOf(project);
  const plan = buildNativePlan(snapshot, compileSnapshot(snapshot), wire);
  const applied = applyNativePlan({
    project,
    bytes: Buffer.from(serializeProject(project)),
    documentId: snapshot.documentId,
    plan,
    svg: false,
  });
  expect(applied.report).toMatchObject({
    complete: true,
    exactPinGeometry: true,
    visibleSupplies: { presentation: { checked: true, glyphs: 4 } },
  });
});

it("refines a ten-unit grid to place signal ports with a two-unit landing offset", () => {
  const {
    snapshot: { project },
    wire,
  } = fixture("formal-port");
  const doc = project.documents[0]!;
  expect(doc.presentation.grid).toBe(10);
  for (const instance of doc.instances)
    if (instance.symbolId === "port") instance.placement = null;
  const port = project.componentDefinitions!.find(
    (d) => d.symbol.id === "port",
  )!.symbol;
  port.pins[0]!.routing = {
    escape: "outward",
    preferredLanding: { x: 2, y: 0 },
  };
  port.viewBox.width = 26; // A 50-unit port-to-device spacing.
  // Keep the engine geometry on the source grid so only port placement needs a finer grid.
  const onGrid = (n: number) => Math.round(n / 10) * 10;
  const align = (point: [number, number]) => {
    point[0] = onGrid(point[0]);
    point[1] = onGrid(point[1]);
  };
  for (const c of wire.components) {
    c.position = { x: onGrid(c.position.x), y: onGrid(c.position.y) };
    for (const pin of c.pins) {
      align(pin.at);
      if (pin.escape) align(pin.escape);
    }
  }
  for (const item of wire.power) {
    align(item.anchor);
    align(item.origin);
    for (const segment of item.segments) segment.forEach(align);
  }
  for (const segments of Object.values(wire.routes))
    for (const segment of segments) segment.forEach(align);
  const snapshot = snapshotOf(project);
  const plan = buildNativePlan(snapshot, compileSnapshot(snapshot), wire);
  const applied = applyNativePlan({
    project,
    bytes: Buffer.from(serializeProject(project)),
    documentId: doc.id,
    plan,
    svg: false,
  });
  expect(plan.nativeGrid).toBe(2);
  expect(applied.report).toMatchObject({
    complete: true,
    exactPinGeometry: true,
    electricalEquivalent: true,
  });
});

it.each([true, false])(
  "connects distinct artwork contacts at a shared landing (with a trunk: %s)",
  (withTrunk) => {
    const {
      snapshot: { project },
      wire,
    } = fixture();
    // C1.1 and R1.2 face each other across the output net of the RC filter.
    const landing: [number, number] = [374, 64];
    for (const [id, symbolId, name, localY, offset] of [
      ["C1", "capacitor", "1", -62, withTrunk ? 0 : 2],
      ["R1", "resistor", "2", 62, -2],
    ] as const) {
      const pin = project
        .componentDefinitions!.find((d) => d.symbol.id === symbolId)!
        .symbol.pins.find((p) => p.name === name)!;
      pin.at = { x: 0, y: localY + offset };
      pin.routing = {
        escape: "outward",
        preferredLanding: { x: 0, y: localY },
      };
      const planned = wire.components
        .find((c) => c.instance_id === id)!
        .pins.find((p) => p.name === name)!;
      planned.at = landing;
      delete planned.escape;
    }
    wire.routes.out = withTrunk ? [[landing, [374, 74]]] : [];
    const snapshot = snapshotOf(project);
    const plan = buildNativePlan(snapshot, compileSnapshot(snapshot), wire);
    const applied = applyNativePlan({
      project,
      bytes: Buffer.from(serializeProject(project)),
      documentId: snapshot.documentId,
      plan,
      svg: false,
    });
    expect(applied.report).toMatchObject({
      complete: true,
      visibleSignals: { status: "valid" },
    });
    const saved = applied.project.documents[0]!;
    const junction = saved.junctions.find(
      (j) => j.position.x === landing[0] && j.position.y === landing[1],
    )!;
    for (const [instanceId, pinName] of [
      ["C1", "1"],
      ["R1", "2"],
    ]) {
      const expected = plan.expectedPins.find(
        (p) =>
          p.endpoint.instanceId === instanceId &&
          p.endpoint.pinName === pinName,
      )!;
      if (expected.position.x === landing[0]) {
        expect(expected.position).toEqual(junction.position);
        continue;
      }
      expect(saved.routes.map(routeEndpoints)).toContainEqual(
        expect.arrayContaining([
          { kind: "terminal", instanceId, pinName },
          { kind: "junction", junctionId: junction.id },
        ]),
      );
    }
  },
);
