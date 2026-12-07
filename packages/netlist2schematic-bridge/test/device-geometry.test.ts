import { resolveEndpointConnection } from "@icm/derived";
import {
  builtInSymbols,
  createProjectSymbolResolver,
  withProjectComponentDefinitions,
} from "@icm/symbols";
import { parseProject, serializeProject } from "@icm/project-protocol";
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
  type WirePlan,
} from "../src/index.js";
import { importSpiceSources } from "../../spice/src/importer.js";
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

it.each([0, 10])(
  "attaches the fractional OTA supply port at preferred landing x=%i",
  (x) => {
    const {
      snapshot: { project },
      wire,
      profile,
    } = fixture(ota);
    const doc = project.documents[0]!;
    const port = project.componentDefinitions!.find(
      (d) => d.symbol.id === "port",
    )!.symbol;
    const id = profile.markers[0]!.instance_id;
    port.variants.push({
      id: "fractional",
      hiddenPinNames: [],
      auxiliaryPins: [
        {
          name: "P",
          at: { x: -1.5, y: 0 },
          direction: "east",
          routing: { escape: "outward", preferredLanding: { x, y: 0 } },
        },
      ],
    });
    if (x === 10) {
      doc.presentation.grid = 20;
      for (const instance of doc.instances) instance.placement = null;
      // Keep the OTA's captured D/G/S tips fixed. A two-unit shift in the
      // symbol origin puts these pins on the fine electrical lattice on grid 20.
      for (const def of project.componentDefinitions!)
        if (["nmos", "pmos"].includes(def.symbol.id))
          for (const pin of def.symbol.pins) pin.at.x -= 2;
      for (const component of wire.components)
        component.position = transformPoint(
          { x: 2, y: 0 },
          component.position,
          component,
        );
    }
    doc.instances.find((i) => i.id === id)!.symbolVariantId = "fractional";
    const snapshot = snapshotOf(project);
    const plan = buildNativePlan(snapshot, compileSnapshot(snapshot), wire);
    expect(snapshot.symbols[id]!.pins[0]!.landing.x).toBe(x === 10 ? 20 : 0);
    expect(plan.nativeGrid).toBe(2);
    const applied = applyNativePlan({
      project,
      bytes: Buffer.from(serializeProject(project)),
      documentId: doc.id,
      plan,
      svg: false,
    });
    expect(applied.report).toMatchObject({
      complete: true,
      exactPinGeometry: true,
      visibleSupplies: { presentation: { checked: true, glyphs: 4 } },
    });
    const saved = applied.project.documents[0]!;
    const endpoint = {
      kind: "terminal",
      instanceId: id,
      pinName: "P",
    } as const;
    const connection = resolveEndpointConnection(
      saved,
      createProjectSymbolResolver(applied.project, builtInSymbols),
      endpoint,
    )!;
    expect(connection.contactPoint).not.toEqual(connection.gridLanding);
    expect(plan.expectedPins).toContainEqual({
      endpoint,
      position: connection.contactPoint,
    });
    const glyph = plan.powerPresentation.glyphs.find(
      (g) => g.owner.kind === "terminal" && g.owner.instanceId === id,
    )!;
    for (const { objectId } of glyph.strokes) {
      expect(
        saved.drafting!.objects.find((o) => o.id === objectId)!.anchor,
      ).toMatchObject({
        objectId: id,
        fallbackPosition: connection.gridLanding,
      });
    }
  },
);

it.each([-10, -8])(
  "reuses the selected ground contact in the RC filter with local landing y=%i",
  (y) => {
    const {
      snapshot: { project: source },
      wire,
    } = fixture();
    const doc = source.documents[0]!;
    const id = "existing-ground";
    doc.instances.push({
      id,
      symbolId: "ground",
      symbolVariantId: "shifted",
      placement: null,
    });
    const project = withProjectComponentDefinitions(source);
    const ground = project.componentDefinitions!.find(
      (d) => d.symbol.id === "ground",
    )!.symbol;
    ground.variants.push({
      id: "shifted",
      hiddenPinNames: [],
      auxiliaryPins: [
        {
          name: "0",
          at: { x: 0, y: -8 },
          direction: "north",
          routing: { escape: "outward", preferredLanding: { x: 0, y } },
        },
      ],
    });
    const netId = doc.connectivityEvidence.find(
      (e) => e.kind === "name-claim" && e.powerDomain === "ground",
    )!.netId;
    doc.nets
      .find((n) => n.id === netId)!
      .terminals.push({ instanceId: id, pinName: "0" });
    doc.connectivityEvidence.push({
      id: "ground-claim",
      kind: "name-claim",
      name: "0",
      netId,
      scope: "global",
      powerDomain: "ground",
      owner: { kind: "power-marker", objectId: id },
    });
    const snapshot = snapshotOf(project);
    const plan = buildNativePlan(snapshot, compileSnapshot(snapshot), wire);
    const applied = applyNativePlan({
      project,
      bytes: Buffer.from(serializeProject(project)),
      documentId: doc.id,
      plan,
      svg: false,
    });
    expect(applied.report).toMatchObject({
      complete: true,
      exactPinGeometry: true,
      electricalEquivalent: true,
    });
    const anchor = wire.power.find((p) => p.symbol === "ground")!.anchor;
    expect(plan.expectedPins).toContainEqual({
      endpoint: { kind: "terminal", instanceId: id, pinName: "0" },
      position: { x: anchor[0], y: anchor[1] - y - 8 },
    });
  },
);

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

it.each([
  { signalPort: "", finalGrid: 20 },
  { signalPort: " node", finalGrid: 4 },
])(
  "places the formal supply on grid $finalGrid required by the other edits",
  async ({ signalPort, finalGrid }) => {
    const path = "supply.sp";
    const bytes = Buffer.from(
      `.subckt load VSS${signalPort}\nR1 node VSS 1k\n.ends load\n.end\n`,
    );
    const imported = await importSpiceSources([{ path, bytes }], path);
    const project = parseProject(serializeProject(imported.project!));
    const doc = project.documents.find((d) =>
      d.instances.some((i) => i.id === "R1"),
    )!;
    doc.presentation.grid = 20;
    const port = project.componentDefinitions!.find(
      (d) => d.symbol.id === "port",
    )!.symbol;
    const pin = port.pins[0]!;
    pin.at = { x: 0, y: 0 };
    pin.routing = { escape: "outward", preferredLanding: { x: 10, y: 0 } };
    const source = Buffer.from(serializeProject(project));
    const snapshot = snapshotDocument(project, doc.id, source);
    const profile = compileSnapshot(snapshot);
    const marker = profile.markers[0]!;
    const supply = profile.net_names[marker.net_id]!;
    const position = { x: 100, y: 100 };
    const pins = snapshot.symbols.R1!.pins.map((p) => {
      const net = doc.nets.find((n) =>
        n.terminals.some((t) => t.instanceId === "R1" && t.pinName === p.name),
      )!;
      return {
        name: p.name,
        net: profile.net_names[net.id]!,
        direction: p.direction,
        at: [position.x + p.landing.x, position.y + p.landing.y] as [
          number,
          number,
        ],
      };
    });
    const supplyPin = pins.find((p) => p.net === supply)!;
    const anchor: [number, number] = [100, 160];
    const wire: WirePlan = {
      protocolVersion: 1,
      validation: { valid: true },
      metrics: {},
      negativeSymbol: null,
      selected_candidate: null,
      routing_stage: "complete",
      candidate_pipeline: null,
      components: [
        {
          engine_id: "R1",
          instance_id: "R1",
          position,
          rotation: 0,
          mirror: "none",
          pins,
        },
      ],
      routes: Object.fromEntries(
        pins.filter((p) => p !== supplyPin).map((p) => [p.net, []]),
      ),
      power: [
        {
          component_id: "R1",
          pin: supplyPin.name,
          net: supply,
          symbol: "ground",
          anchor,
          origin: [100, 180],
          segments: [[supplyPin.at, anchor]],
        },
      ],
    };
    const plan = buildNativePlan(snapshot, profile, wire);
    const applied = applyNativePlan({
      project,
      bytes: source,
      documentId: doc.id,
      plan,
      svg: false,
    });
    expect(applied.report).toMatchObject({
      complete: true,
      visibleSupplies: { presentation: { checked: true, glyphs: 1 } },
    });
    const saved = applied.project.documents.find((d) => d.id === doc.id)!;
    expect(saved.presentation.grid).toBe(finalGrid);
    expect(
      resolveEndpointConnection(
        saved,
        createProjectSymbolResolver(applied.project, builtInSymbols),
        {
          kind: "terminal",
          instanceId: marker.instance_id,
          pinName: marker.pin,
        },
      )?.gridLanding,
    ).toEqual({ x: 100, y: 160 });
  },
);
