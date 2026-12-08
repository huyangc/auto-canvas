import { createEmptyProject, type SchematicDocument } from "@icm/model";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { expect, it } from "vitest";
import { planAutoLayout } from "../src/auto-layout.js";
import { pinPoints } from "../src/geometry.js";
import { preview } from "../src/transaction.js";
import type { AutoLayoutOptions, Placement } from "../src/types.js";
import { checkGate0Integrity, computeEnergyV2 } from "../src/v2/energy.js";
import { emitAndPolishLayoutV2 } from "../src/v2/label-and-emit.js";
import { compileCircuitV2 } from "../src/v2/motif-compiler.js";
import { routeLayoutV2 } from "../src/v2/pathfinder-router.js";
import { selectPlacementFinalistsV2 } from "../src/v2/placer-pin-alignment.js";
import { scorePlacementProxyV2 } from "../src/v2/placer-scoring.js";
import { refineRoutedLayoutV2 } from "../src/v2/post-route-refine.js";
import type { CompiledCircuitIR } from "../src/v2/types.js";
import { circuit } from "./document-fixture.js";

const resolver = createProjectSymbolResolver(
  createEmptyProject("corners-and-calibration", "Corners and calibration"),
  builtInSymbols,
);
const options = { engine: "v2", search: { seed: 1, evaluations: 16 } } as const;

function at(
  x: number,
  y: number,
  rotation: Placement["rotation"] = 0,
): Placement {
  return { position: { x, y }, rotation, mirror: "none" };
}

function compile(document: SchematicDocument, options: AutoLayoutOptions = {}) {
  const ir = compileCircuitV2(document, resolver, options);
  if ("error" in ir) throw new Error(ir.error.message);
  return ir;
}

function seed(ir: CompiledCircuitIR, placements: Map<string, Placement>) {
  return {
    tag: "fixture",
    placements,
    addedMarkers: [],
    reservedLabelBoxes: [],
    proxyEnergy: scorePlacementProxyV2(ir, placements),
  };
}

function clockBooster() {
  const document = circuit(
    {
      M1: "nmos",
      M2: "pmos",
      M3: "nmos",
      M4: "pmos",
      C1: "capacitor",
      bias: "port",
      input: "port",
      signal: "port",
      supply: "vdd-port",
      localSupply: "vdd-port",
      ground: "ground",
      output: "port",
    },
    {
      drive: ["input.P", "M1.G", "M2.G"],
      clock: ["M1.D", "M2.D", "C1.1"],
      vdd: ["supply.P", "localSupply.P", "M2.S", "M3.G"],
      gnd: ["ground.0", "M1.S"],
      boost: ["M3.D", "M4.S", "C1.2"],
      sourceSignal: ["signal.P", "M3.S"],
      pumped: ["M4.D", "output.P"],
      gateBias: ["bias.P", "M4.G"],
    },
  );
  document.netlist = {
    name: "clock_booster",
    formalParameters: [],
    terminals: (
      [
        ["input", "drive", "input", "CLK"],
        ["signal", "sourceSignal", "input", "Vin"],
        ["bias", "gateBias", "input", "Vbias"],
        ["output", "pumped", "output", "Vout"],
      ] as const
    ).map(([id, netId, direction, name]) => ({
      id: `terminal-${id}`,
      name,
      netId,
      direction,
      interfaceInstanceIds: [id],
    })),
  };
  document.presentation.grid = 5;
  return document;
}

it("allows lateral clock switches and charges supply taps only below overlapping device ink", () => {
  const document = clockBooster();
  const ir = compile(document);
  for (const id of ["M3", "M4"]) {
    expect(ir.passSwitches.ids.has(id), id).toBe(true);
    expect(
      ir.instances.get(id)?.poses.some(({ rotation }) => rotation === 90),
    ).toBe(true);
  }
  const positions = {
    M1: at(0, 110),
    M2: at(0, 0),
    M3: at(200, 110, 90),
    M4: at(400, 110, 90),
    C1: at(400, 225),
    bias: at(400, 300),
    input: at(-100, 55),
    signal: at(120, 110),
    supply: at(0, -65),
    localSupply: at(200, 45),
    ground: at(0, 175),
    output: at(515, 110),
  };
  for (const inst of document.instances)
    inst.placement = positions[inst.id as keyof typeof positions];

  const energy = () => computeEnergyV2(document, resolver).details;
  expect(energy()).toMatchObject({
    transistorOrientationViolations: 0,
    buriedSupplyMarkers: 0,
  });
  document.instances.find(({ id }) => id === "localSupply")!.placement = at(
    0,
    65,
  );
  expect(energy().buriedSupplyMarkers).toBe(1);
});

it("aligns complementary inverter drain pins when the column is clear", () => {
  const document = clockBooster();
  const ir = compile(document);
  const placements = new Map([
    ["M1", at(60, 110)],
    ["M2", at(0, 0)],
  ]);
  const [aligned] = selectPlacementFinalistsV2(ir, [seed(ir, placements)], 1);
  const pinX = (id: string, pin: string) => {
    const at = aligned!.placements.get(id)!;
    const pose = ir.instances
      .get(id)!
      .poses.find(
        ({ rotation, mirror }) =>
          rotation === at.rotation && mirror === at.mirror,
      )!;
    return at.position.x + pose.pinOffsets.get(pin)!.contact.x;
  };
  expect(pinX("M1", "D")).toBe(pinX("M2", "D"));
  expect(pinX("M1", "S")).toBe(pinX("M2", "S"));

  const result = planAutoLayout(document, resolver, options);
  expect(
    result.diagnostics.filter(({ severity }) => severity === "error"),
  ).toEqual([]);
  const replay = preview(document, resolver, result.edits);
  if (!replay.ok) throw new Error(JSON.stringify(replay.diagnostics));
  const pins = pinPoints(replay.document, resolver);
  const drainX = (id: string) =>
    pins.find(
      ({ instanceId, pinName }) => instanceId === id && pinName === "D",
    )!.point.x;
  expect(drainX("M1")).toBe(drainX("M2"));
}, 20_000);

it("straightens Z-jogs between stages while passing Gate 0", () => {
  const document = circuit(
    { first: "inverter", middle: "inverter", last: "inverter" },
    { a: ["first.Y", "middle.A"], b: ["middle.Y", "last.A"] },
  );
  document.presentation.grid = 5;
  const placements = new Map([
    ["first", at(0, 0)],
    ["middle", at(120, 20)],
    ["last", at(240, 0)],
  ]);
  const ir = compile(document);
  const start = seed(ir, placements);
  const routed = routeLayoutV2(ir, start, resolver, options);
  const outcome = emitAndPolishLayoutV2(ir, routed, resolver, options);
  if (!outcome?.gate0.ok) throw new Error(JSON.stringify(outcome?.gate0));
  const energy = computeEnergyV2(outcome.finalDocument, resolver);
  expect(energy.details).toMatchObject({ visibleCorners: 4, crossings: 0 });

  const refined = refineRoutedLayoutV2(
    ir,
    { routed, outcome, energy },
    resolver,
    options,
  );
  expect(refined.routed.candidate.placements.get("middle")?.position).toEqual({
    x: 120,
    y: 0,
  });
  expect(refined.energy.details.visibleCorners).toBe(0);
  expect(
    checkGate0Integrity(document, refined.outcome.finalDocument, resolver).ok,
  ).toBe(true);
});

it("produces byte-identical layouts with a fixed seed and evaluation count", () => {
  const document = clockBooster();
  const plan = () => planAutoLayout(document, resolver, options);
  const first = plan();
  expect(
    first.diagnostics.filter(({ severity }) => severity === "error"),
  ).toEqual([]);
  expect(first.edits.length).toBeGreaterThan(0);
  expect(first.diagnostics).not.toContainEqual(
    expect.objectContaining({ code: "AUTO_LAYOUT_V2_FALLBACK" }),
  );
  expect(JSON.stringify(plan())).toBe(JSON.stringify(first));
}, 30_000);
