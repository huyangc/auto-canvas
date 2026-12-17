import { createEmptyProject, type SchematicDocument } from "@icm/model";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { expect, it } from "vitest";
import { planAutoLayout } from "../src/auto-layout.js";
import { pinPoints } from "../src/geometry.js";
import { preview } from "../src/transaction.js";
import type { AutoLayoutOptions } from "../src/types.js";
import { checkGate0Integrity, computeEnergyV2 } from "../src/v2/energy.js";
import { compileCircuitV2 } from "../src/v2/motif-compiler.js";
import { buildInitialState } from "../src/v2/placer-stages.js";
import { circuit } from "./document-fixture.js";

const resolver = createProjectSymbolResolver(
  createEmptyProject("crossing-reduction", "Crossing reduction"),
  builtInSymbols,
);
const search = { seed: 1, evaluations: 16 };

function layout(document: SchematicDocument, options: AutoLayoutOptions = {}) {
  const result = planAutoLayout(document, resolver, {
    engine: "v2",
    search,
    ...options,
  });
  expect(
    result.diagnostics.filter(
      ({ severity, code }) =>
        severity === "error" || code === "AUTO_LAYOUT_V2_FALLBACK",
    ),
  ).toEqual([]);
  const replay = preview(document, resolver, result.edits);
  if (!replay.ok) throw new Error(JSON.stringify(replay.diagnostics));
  expect(
    checkGate0Integrity(document, replay.document, resolver),
  ).toMatchObject({
    ok: true,
    reasons: [],
  });
  const x = (id: string) =>
    replay.document.instances.find((inst) => inst.id === id)!.placement!
      .position.x;
  return {
    x,
    points: pinPoints(replay.document, resolver),
    energy: computeEnergyV2(replay.document, resolver).details,
  };
}

function namedPorts(
  document: SchematicDocument,
  ports: [
    netId: string,
    direction: "input" | "output",
    id: string,
    name?: string,
  ][],
) {
  document.netlist = {
    name: "crossing_fixture",
    formalParameters: [],
    terminals: ports.map(([netId, direction, id, name = netId]) => ({
      id: `terminal-${netId}`,
      name,
      direction,
      netId,
      interfaceInstanceIds: [id],
    })),
  };
  return document;
}

function cascodes() {
  const document = circuit(
    {
      L1: "nmos",
      L2: "nmos",
      R1: "nmos",
      R2: "nmos",
      loadL: "resistor",
      loadR: "resistor",
      supply: "vdd-port",
      ground: "ground",
      bias1: "port",
      bias2: "port",
      output: "port",
      tail: "resistor",
      spare: "resistor",
    },
    {
      V_b1: ["bias1.P", "L1.G", "R1.G"],
      V_b2: ["bias2.P", "L2.G", "R2.G"],
      left: ["L1.D", "L2.S"],
      right: ["R1.D", "R2.S"],
      drainL: ["L2.D", "loadL.2"],
      drainR: ["R2.D", "loadR.2", "output.P"],
      gnd: ["ground.P", "L1.S", "R1.S", "tail.2"],
      vdd: ["supply.P", "loadL.1", "loadR.1", "spare.1"],
      branch: ["tail.1", "spare.2"],
    },
  );
  return namedPorts(document, [
    ["V_b1", "input", "bias1"],
    ["V_b2", "input", "bias2"],
    ["drainR", "output", "output"],
  ]);
}

function analogLogic() {
  const document = circuit(
    {
      drive: "port",
      clock: "port",
      output: "port",
      ground: "ground",
      power: "vdd-port",
      first: "nmos",
      steer: "nmos",
      load1: "resistor",
      load2: "resistor",
      X1: "nor-gate",
      X2: "inverter",
      X3: "inverter",
    },
    {
      vin: ["drive.P", "first.G"],
      clk: ["clock.P", "X1.B"],
      signal: ["first.D", "load1.2", "steer.G"],
      data: ["steer.D", "load2.2", "X1.A"],
      next: ["X1.Y", "X2.A"],
      last: ["X2.Y", "X3.A"],
      out: ["X3.Y", "output.P"],
      gnd: ["ground.P", "first.S", "steer.S"],
      vdd: ["power.P", "load1.1", "load2.1"],
    },
  );
  return namedPorts(document, [
    ["vin", "input", "drive"],
    ["clk", "input", "clock"],
    ["out", "output", "output"],
  ]);
}

it("seats bias ports near the interior gates of a cascode tree", () => {
  const document = cascodes();
  const { points, energy } = layout(document);
  for (const [port, gate] of [
    ["bias1", "L1"],
    ["bias2", "L2"],
  ] as const) {
    const p = points.find(({ instanceId }) => instanceId === port)!.point;
    const g = points.find(
      ({ instanceId, pinName }) => instanceId === gate && pinName === "G",
    )!.point;
    expect(Math.abs(p.x - g.x) + Math.abs(p.y - g.y)).toBeLessThanOrEqual(60);
  }
  expect(energy.signalCrossings).toBeLessThanOrEqual(2);
}, 15_000);

it("routes repeated complementary clock stubs on a transmission-gate latch", () => {
  const document = circuit(
    {
      input: "port",
      out: "port",
      P1: "pmos",
      N1: "nmos",
      P2: "pmos",
      N2: "nmos",
      hold: "inverter",
      invert: "inverter",
      clkP1: "port",
      clkP2: "port",
      clkN1: "port",
      clkN2: "port",
    },
    {
      data: ["input.P", "P1.S", "N1.S"],
      storage: ["P1.D", "N1.D", "P2.D", "N2.D", "hold.A"],
      q: ["hold.Y", "invert.A", "out.P"],
      feedback: ["invert.Y", "P2.S", "N2.S"],
      clockP1: ["P1.G", "clkP1.P"],
      clockP2: ["N2.G", "clkP2.P"],
      clockN1: ["N1.G", "clkN1.P"],
      clockN2: ["P2.G", "clkN2.P"],
    },
  );
  namedPorts(document, [
    ["data", "input", "input"],
    ["q", "output", "out"],
    ["clockP1", "input", "clkP1", "CLKP"],
    ["clockP2", "input", "clkP2", "clkp"],
    ["clockN1", "input", "clkN1", "CLKN"],
    ["clockN2", "input", "clkN2", "clkn"],
  ]);
  expect(layout(document).energy.crossings).toBeLessThanOrEqual(2);
}, 15_000);

it("keeps the clocked NOR and its single-fanout chain to the right of the analog drivers", () => {
  const document = analogLogic();
  const ir = compileCircuitV2(document, resolver, {});
  if ("error" in ir) throw new Error(ir.error.message);
  const ranks = ["steer", "X1", "X2", "X3"].map((id) =>
    ir.forwardRanks.get(id),
  );
  expect(ranks).toEqual([1, 2, 3, 4]);
  const state = buildInitialState(ir, "flow");
  const members = state.stageOrder.flatMap((i) => ir.stages[i]!.memberIds);
  const first = members.indexOf("X1");
  expect(members.slice(first, first + 3)).toEqual(["X1", "X2", "X3"]);
  const { x, energy } = layout(document);
  expect(x("steer")).toBeLessThan(x("X1"));
  expect(x("X1")).toBeLessThan(x("X2"));
  expect(x("X2")).toBeLessThan(x("X3"));
  expect(energy.crossings).toBe(0);
}, 15_000);

it("faces shared cascode gates inward across adjacent columns", () => {
  const { x, points, energy } = layout(cascodes());
  for (const [a, b] of [
    ["L1", "R1"],
    ["L2", "R2"],
  ] as const) {
    const [left, right] = x(a) < x(b) ? [a, b] : [b, a];
    const gateX = (id: string) =>
      points.find(
        ({ instanceId, pinName }) => instanceId === id && pinName === "G",
      )!.point.x;
    expect(gateX(left)).toBeGreaterThan(x(left));
    expect(gateX(right)).toBeLessThan(x(right));
  }
  expect(energy.crossings).toBeLessThanOrEqual(1);
}, 15_000);

it("returns byte-identical plans for a fixed seed and evaluation budget", () => {
  const document = analogLogic();
  const plan = () =>
    JSON.stringify(
      planAutoLayout(document, resolver, { engine: "v2", search }),
    );
  expect(plan()).toBe(plan());
}, 20_000);
