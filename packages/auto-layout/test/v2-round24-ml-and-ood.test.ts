import { executeTransaction } from "@icm/edit-engine";
import {
  createEmptyProject,
  type Point,
  type SchematicDocument,
} from "@icm/model";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { describe, expect, it } from "vitest";
import { planAutoLayout } from "../src/index.js";
import type { AutoLayoutOptions, Placement } from "../src/types.js";
import {
  checkGate0Integrity,
  compareEnergyV2,
  computeEnergyV2,
} from "../src/v2/energy.js";
import { emitAndPolishLayoutV2 } from "../src/v2/label-and-emit.js";
import { compileCircuitV2 } from "../src/v2/motif-compiler.js";
import { routeLayoutV2 } from "../src/v2/pathfinder-router.js";
import { buildInitialState, getPose } from "../src/v2/placer-stages.js";
import { refineRoutedLayoutV2 } from "../src/v2/post-route-refine.js";
import {
  buildObstacleModel,
  countRoutingMetrics,
} from "../src/v2/router-grid.js";
import type {
  CompiledCircuitIR,
  PlacementCandidateV2,
  RoutedLayoutV2,
} from "../src/v2/types.js";
import { circuit } from "./document-fixture.js";

const resolver = createProjectSymbolResolver(
  createEmptyProject("corridors", "Corridors"),
  builtInSymbols,
);
const quick = { search: { seed: 27, evaluations: 0 } };

function compile(
  document: SchematicDocument,
  options: AutoLayoutOptions = quick,
) {
  const ir = compileCircuitV2(document, resolver, options);
  if ("error" in ir) throw new Error(ir.error.message);
  return ir;
}

function evaluate(
  ir: CompiledCircuitIR,
  routed: RoutedLayoutV2,
  options: AutoLayoutOptions = quick,
) {
  const outcome = emitAndPolishLayoutV2(ir, routed, resolver, options);
  expect(outcome?.gate0).toMatchObject({ ok: true, reasons: [] });
  if (!outcome?.gate0.ok) throw new Error("Expected a Gate 0 valid layout");
  return {
    routed,
    outcome,
    energy: computeEnergyV2(outcome.finalDocument, resolver),
  };
}

function seat(
  x: number,
  y: number,
  rotation: Placement["rotation"] = 0,
): Placement {
  return { position: { x, y }, rotation, mirror: "none" };
}

function applySeats(
  doc: SchematicDocument,
  placements: Map<string, Placement>,
) {
  for (const instance of doc.instances)
    instance.placement = placements.get(instance.id)!;
  return doc;
}

function draft(placements: Map<string, Placement>): PlacementCandidateV2 {
  return {
    placements,
    addedMarkers: [],
    reservedLabelBoxes: [],
    proxyEnergy: 0,
    tag: "authored-seats",
  };
}

function declare(
  doc: SchematicDocument,
  directions: Record<string, "input" | "output">,
) {
  doc.netlist = {
    name: "topology",
    formalParameters: [],
    terminals: Object.entries(directions).map(([netId, direction]) => ({
      id: `terminal-${netId}`,
      netId,
      direction,
      name: netId,
      interfaceInstanceIds: doc.nets
        .find((net) => net.id === netId)!
        .terminals.filter(
          ({ instanceId }) =>
            doc.instances.find(({ id }) => id === instanceId)?.symbolId ===
            "port",
        )
        .map(({ instanceId }) => instanceId),
    })),
  };
  return doc;
}

function layout(doc: SchematicDocument) {
  const plan = planAutoLayout(doc, resolver, { ...quick, engine: "v2" });
  expect(
    plan.diagnostics.filter(
      ({ code, severity }) =>
        severity === "error" || code === "AUTO_LAYOUT_V2_FALLBACK",
    ),
  ).toEqual([]);
  const transaction = executeTransaction(
    doc,
    {
      transactionId: "layout-test",
      documentId: doc.id,
      expectedRevision: doc.revision,
      actor: { kind: "agent", id: "test" },
      edits: plan.edits,
    },
    { symbolResolver: resolver },
  );
  expect(transaction.ok && transaction.applied).toBe(true);
  const document = transaction.document;
  expect(checkGate0Integrity(doc, document, resolver)).toMatchObject({
    ok: true,
    reasons: [],
  });
  return { plan, document, energy: computeEnergyV2(document, resolver) };
}

describe("v2 feedback poses and closed bridges", () => {
  it.each([
    { pin: "IN-", grounded: "IN+", mirror: "none", passive: true },
    { pin: "IN+", grounded: "IN-", mirror: "vertical", passive: false },
  ])(
    "puts $pin above $grounded with the $mirror pose",
    ({ pin, grounded, mirror, passive }) => {
      const doc = circuit(
        {
          amp: "opamp",
          gnd: "ground",
          ...(passive ? { returnPath: "resistor" } : {}),
        },
        {
          feedback: [`amp.${pin}`, passive ? "returnPath.2" : "amp.OUT"],
          reference: [`amp.${grounded}`, "gnd.0"],
          ...(passive ? { output: ["amp.OUT", "returnPath.1"] } : {}),
        },
      );
      const ir = compile(doc);
      const selected = getPose(ir, buildInitialState(ir, "flow"), "amp");
      expect(selected).toMatchObject({ mirror, rotation: 0 });
      expect(selected.pinOffsets.get(pin)!.contact.y).toBeLessThan(
        selected.pinOffsets.get(grounded)!.contact.y,
      );
      const result = layout(doc);
      expect(result.energy.details.crossings).toBe(0);
      expect(
        result.document.instances.find(({ id }) => id === "amp"),
      ).toMatchObject({
        symbolId: "opamp",
        placement: { mirror, rotation: 0 },
      });
      expect(layout(doc)).toEqual(result);
    },
  );

  it.each(["diode", "resistor"])(
    "places the %s bridge as two aligned arms",
    (device) => {
      const diode = device === "diode";
      const [a, b, c, d] = diode ? ["A", "K", "K", "A"] : ["1", "2", "1", "2"];
      const doc = declare(
        circuit(
          {
            ul: device,
            ur: device,
            ll: device,
            lr: device,
            portDriveA: "port",
            portDriveB: "port",
            portLoadA: "port",
            portLoadB: "port",
          },
          {
            driveA: [`ul.${a}`, `ll.${c}`, "portDriveA.P"],
            driveB: [`ur.${a}`, `lr.${c}`, "portDriveB.P"],
            loadA: [`ul.${b}`, `ur.${b}`, "portLoadA.P"],
            loadB: [`ll.${d}`, `lr.${d}`, "portLoadB.P"],
          },
        ),
        { driveA: "input", driveB: "input", loadA: "output", loadB: "output" },
      );
      const ir = compile(doc);
      expect(
        ir.closedBridges?.map(({ stage }) =>
          stage.columns.map(({ members }) => members),
        ),
      ).toEqual([
        [
          ["ul", "ll"],
          ["ur", "lr"],
        ],
      ]);
      const result = layout(doc);
      const placed = (id: string) =>
        result.document.instances.find((inst) => inst.id === id)!.placement!
          .position;
      expect(placed("ul").x).toBe(placed("ll").x);
      expect(placed("ur").x).toBe(placed("lr").x);
      expect(placed("ul").y).toBe(placed("ur").y);
      expect(placed("ll").y).toBe(placed("lr").y);
      expect(placed("ul").x).toBeLessThan(placed("ur").x);
      expect(placed("ul").y).toBeLessThan(placed("ll").y);
      expect(placed("ll").y - placed("ul").y).toBeLessThanOrEqual(10 * ir.grid);
      expect(result.energy.details.crossings).toBeLessThanOrEqual(1);
      expect(layout(doc)).toEqual(result);
    },
  );
});

it("relocates one misplaced passive across two crossed signal stages", () => {
  const placements = new Map([
    ["stray", seat(270, 330)],
    ["peer", seat(180, 30)],
    ["tail", seat(310, 30)],
    ["left1", seat(100, 120, 90)],
    ["right1", seat(500, 120, 90)],
    ["left2", seat(100, 210, 90)],
    ["right2", seat(500, 210, 90)],
  ]);
  const doc = applySeats(
    circuit(
      Object.fromEntries([...placements.keys()].map((id) => [id, "resistor"])),
      {
        branch: ["peer.2", "stray.1"],
        upper: ["left1.1", "right1.2"],
        lower: ["left2.1", "right2.2"],
        interstage: ["peer.1", "tail.1"],
      },
    ),
    placements,
  );
  const options = {
    search: { ...quick.search, evaluations: 6 },
    fixedInstanceIds: new Set(
      [...placements.keys()].filter((id) => id !== "stray"),
    ),
  };
  const ir = compile(doc, options);
  const candidate = draft(placements);
  const wire = (netId: string, path: [number, number][]) => ({
    netId,
    polylines: [path.map(([x, y]): Point => ({ x, y }))],
    junctions: [],
    octilinear: [],
  });
  const routes = [
    wire("branch", [
      [180, 50],
      [180, 80],
      [270, 80],
      [270, 310],
    ]),
    wire("upper", [
      [120, 120],
      [480, 120],
    ]),
    wire("lower", [
      [120, 210],
      [480, 210],
    ]),
    wire("interstage", [
      [180, 10],
      [180, -10],
      [310, -10],
      [310, 10],
    ]),
  ];
  const initial = evaluate(
    ir,
    {
      candidate,
      routes,
      unroutedNets: [],
      routedEnergy: 0,
      ...countRoutingMetrics(
        routes,
        ir,
        buildObstacleModel(ir, candidate, resolver),
      ),
    },
    options,
  );
  expect(initial.energy.details.crossings).toBe(2);
  const refine = () => refineRoutedLayoutV2(ir, initial, resolver, options);
  const result = refine();
  expect(result.energy.details.crossings).toBe(0);
  expect(compareEnergyV2(result.energy, initial.energy)).toBeLessThan(0);
  const moved = result.routed.candidate.placements;
  expect(moved.get("stray")!.position.x).toBeLessThan(270);
  for (const id of options.fixedInstanceIds)
    expect(moved.get(id)).toEqual(placements.get(id));
  expect(refine()).toEqual(result);
  const aborted = {
    ...options,
    search: { ...options.search, signal: AbortSignal.abort() },
  };
  const expired = { ...options, search: { ...options.search, deadline: 0 } };
  expect(refineRoutedLayoutV2(ir, initial, resolver, aborted)).toBe(initial);
  expect(refineRoutedLayoutV2(ir, initial, resolver, expired)).toBe(initial);
});

function signalBus(placements: Map<string, Placement>, columns: number[]) {
  const nets: Record<string, string[]> = {};
  for (const [i, x] of columns.entries()) {
    const top = `busTop${i}`;
    const bottom = `busBottom${i}`;
    placements.set(top, seat(x, 20));
    placements.set(bottom, seat(x, 430));
    nets[`bus${i}`] = [`${top}.2`, `${bottom}.1`];
  }
  return nets;
}

function crossesInteriorBus(
  routed: RoutedLayoutV2,
  netId: string,
  xs: number[],
) {
  const route = routed.routes.find((route) => route.netId === netId)!;
  return route.polylines.some((path) =>
    path.slice(1).some((end, i) => {
      const start = path[i]!;
      return (
        start.y === end.y &&
        start.y > 40 &&
        start.y < 410 &&
        xs.some(
          (x) => x > Math.min(start.x, end.x) && x < Math.max(start.x, end.x),
        )
      );
    }),
  );
}

it("guides a multi-stage parallel RC feedback return past a signal bus", () => {
  const placements = new Map([
    ["first", seat(80, 230)],
    ["middle", seat(190, 310)],
    ["last", seat(650, 310)],
    ["res", seat(460, 200, 90)],
    ["cap", seat(460, 130, 90)],
  ]);
  const columns = [260, 350];
  const bus = signalBus(placements, columns);
  const doc = applySeats(
    circuit(
      {
        ...Object.fromEntries(
          [...placements.keys()].map((id) => [id, "resistor"]),
        ),
        first: "opamp",
        middle: "voltage-amplifier",
        last: "voltage-amplifier",
        cap: "capacitor",
      },
      {
        ...bus,
        drive: ["first.OUT", "middle.IN"],
        interstage: ["middle.OUT", "last.IN"],
        feedback: ["res.2", "cap.2", "first.IN-"],
        lastOutput: ["res.1", "cap.1", "last.OUT"],
      },
    ),
    placements,
  );
  const ir = compile(doc);
  expect(
    ir.feedbackModules.some(
      ({ memberIds }) => memberIds.includes("res") && memberIds.includes("cap"),
    ),
  ).toBe(true);
  const candidate = draft(placements);
  const unguided = routeLayoutV2(
    { ...ir, feedbackModules: [], feedbackDevices: new Set() },
    candidate,
    resolver,
    quick,
  );
  const routed = routeLayoutV2(ir, candidate, resolver, quick);
  expect(crossesInteriorBus(unguided, "feedback", columns)).toBe(true);
  expect(crossesInteriorBus(routed, "feedback", columns)).toBe(false);
  expect(routed.crossings).toBeLessThan(unguided.crossings);
  evaluate(ir, routed);
  expect(routeLayoutV2(ir, candidate, resolver, quick)).toEqual(routed);
});

it("uses an outer track for a global gate bias running through congested columns", () => {
  const placements = new Map([
    ["m1", seat(170, 220)],
    ["m2", seat(500, 220)],
    ["m3", seat(640, 230)],
  ]);
  const columns = [260, 350];
  const bus = signalBus(placements, columns);
  const doc = applySeats(
    circuit(
      {
        ...Object.fromEntries(
          [...placements.keys()].map((id) => [id, "resistor"]),
        ),
        m1: "nmos",
        m2: "nmos",
        m3: "nmos",
      },
      { ...bus, bias: ["m1.G", "m2.G", "m3.G"] },
    ),
    placements,
  );
  const ir = compile(doc);
  const candidate = draft(placements);
  const nets = new Map(ir.nets);
  nets.set("bias", { ...nets.get("bias")!, role: "input" });
  const unguided = routeLayoutV2({ ...ir, nets }, candidate, resolver, quick);
  const routed = routeLayoutV2(ir, candidate, resolver, quick);
  expect(crossesInteriorBus(unguided, "bias", columns)).toBe(true);
  expect(crossesInteriorBus(routed, "bias", columns)).toBe(false);
  expect(routed.crossings).toBeLessThan(unguided.crossings);
  evaluate(ir, routed);
  expect(routeLayoutV2(ir, candidate, resolver, quick)).toEqual(routed);
});
