import { placement } from "../src/geometry.js";
import { routingEnergyV2 } from "../src/v2/energy.js";
import { createEmptyProject } from "@icm/model";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { expect, it } from "vitest";
import { classifyNets, computeEnergyV2 } from "../src/index.js";
import { localSymmetryAxesV2 } from "../src/v2/energy-symmetry.js";
import { circuit } from "./document-fixture.js";

const resolver = createProjectSymbolResolver(
  createEmptyProject("pairs", "Pairs"),
  builtInSymbols,
);

function sharedLoad(
  midpoints: number[],
  branchesAtTop: boolean,
  pitches?: number[],
  stage: "proposal" | "drawing" = "drawing",
) {
  // All left drains are on one signal net, all right drains on the other.
  // A single pair on one side can be aligned with at most one nearer pair.
  const pairs = midpoints.map((_, i) => [`left-${i}`, `right-${i}`] as const);
  const devices: Record<string, string> = {};
  const centres = new Map<string, { x: number; y: number }>();
  const channels = new Map<string, string[]>();
  for (const [i, pair] of pairs.entries()) {
    const top = i < pairs.length - 1 === branchesAtTop;
    for (const [side, id] of pair.entries()) {
      devices[id] = top ? "pmos" : "nmos";
      centres.set(id, {
        x: midpoints[i]! + (side ? 1 : -1) * (pitches?.[i] ?? 70),
        y: top ? -100 : 100,
      });
      channels.set(id, top ? ["S", "D"] : ["D", "S"]);
    }
  }
  const doc = circuit(devices, {
    left: pairs.map(([id]) => id + ".D"),
    right: pairs.map(([, id]) => id + ".D"),
  });
  const roles = classifyNets(doc, resolver);
  function axes(order: typeof pairs) {
    return localSymmetryAxesV2(
      order,
      centres,
      channels,
      roles,
      roles.rails,
      [],
      stage,
    ).axes;
  }
  return [axes(pairs), axes([...pairs].reverse()).reverse()];
}

it("retains a guide for an unfinished branch when two axes are equally near", () => {
  for (const top of [true, false]) {
    expect(sharedLoad([50, 70, 60], top, undefined, "proposal")).toEqual([
      [55, 70, 55],
      [50, 65, 65],
    ]);
  }
});

it("does not change an established guide as the finger spacing changes", () => {
  for (const pitch of [60, 90, 130]) {
    expect(sharedLoad([80, 80, 60], true, [pitch, 60, 60], "proposal")).toEqual(
      [
        [70, 80, 70],
        [80, 70, 70],
      ],
    );
  }
});

it("keeps equally near pairs on their own axes at a shared load", () => {
  for (const side of [false, true]) {
    for (const positions of [
      [50, 70, 60],
      [110, 110, 80],
    ]) {
      expect(sharedLoad(positions, side)).toEqual([positions, positions]);
    }
  }
});
it("does not give a disputed load to a more distant pair", () => {
  const positions = [50, 70, 90, 60];
  expect(sharedLoad(positions, true)).toEqual([positions, positions]);
});
it("still aligns an unambiguous nearer pair on either side of the junction", () => {
  for (const side of [false, true]) {
    const expected = [55, 90, 55];
    expect(sharedLoad([50, 90, 60], side)).toEqual([expected, expected]);
  }
});

it("uses the facing columns when two competing branches have the same centre", () => {
  for (const top of [true, false]) {
    const expected = [80, 70, 70];
    expect(sharedLoad([80, 80, 60], top, [130, 60, 60])).toEqual([
      expected,
      expected,
    ]);
  }
});

function latch(
  extra: string,
  matching: boolean,
  level = 20,
  score: typeof routingEnergyV2 = computeEnergyV2,
) {
  const doc = circuit(
    {
      pin: "port",
      driver: "nmos",
      load: "pmos",
      opposite: "pmos",
      [extra]: "pmos",
      vdd: "vdd-port",
      gnd: "ground",
    },
    {
      input: ["pin.P", "driver.G"],
      shared: ["driver.D", "opposite.G", "load.D", extra + ".D"],
      back: ["opposite.D", "load.G", extra + ".G"],
      supply: ["vdd.P", "load.S", "opposite.S", extra + ".S"],
      zero: ["gnd.P", "driver.S"],
    },
  );
  const positions: Record<string, [number, number, boolean?]> = {
    pin: [-120, 180],
    driver: [270, 180],
    load: [0, level, !matching],
    opposite: [160, 20, true],
    [extra]: [-80, 20, true],
    vdd: [40, -40],
    gnd: [270, 240],
  };
  for (const device of doc.instances) {
    const [x, y, flip] = positions[device.id]!;
    device.placement = {
      position: { x, y },
      rotation: 0,
      mirror: flip ? "horizontal" : "none",
    };
  }
  return score(doc, resolver);
}
it("checks all parallel fingers for a reflected leg of a cross-coupled pair", () => {
  const first = latch("first", true),
    last = latch("second", true);
  expect(first.details).toMatchObject({
    forwardFlowInversions: 0,
    forwardFlowOpportunities: 0,
  });
  expect(first).toEqual(last);
});
it("keeps the flow check when no finger reflects the opposite side", () => {
  const first = latch("first", false),
    last = latch("second", false);
  expect(first.details).toMatchObject({
    forwardFlowInversions: 1,
    forwardFlowOpportunities: 1,
  });
  expect(first).toEqual(last);
});

it("keeps the flow check when the opposite-facing finger is on a different row", () => {
  const early = latch("first", true, 120),
    late = latch("second", true, 120);
  expect(early.details).toMatchObject({
    forwardFlowInversions: 1,
    forwardFlowOpportunities: 1,
  });
  expect(early).toEqual(late);
});

it("keeps the same electrical guide while rerouting a parallel bank", () => {
  // Choose the representative whose mate faces it but is in another row.
  // Only the finished drawing can require a physical row match.
  for (const y of [20, 120]) {
    const measured = latch("second", true, y, routingEnergyV2);
    expect(measured.details).toMatchObject({
      forwardFlowInversions: 0,
      forwardFlowOpportunities: 0,
    });
  }
  expect(latch("second", true, 120).details.forwardFlowInversions).toBe(1);
});

it("keeps an entire differential stage with a multi-finger mirror out of the inter-stage flow count", () => {
  const d = circuit(
    {
      high: "vdd-port",
      low: "ground",
      left: "nmos",
      right: "nmos",
      ref: "pmos",
      load: "pmos",
      extra: "pmos",
      a: "port",
      b: "port",
      tail: "current-source",
    },
    {
      supply: ["high.P", "ref.S", "load.S", "extra.S"],
      gate: ["left.D", "ref.D", "ref.G", "load.G", "extra.G"],
      output: ["right.D", "load.D", "extra.D"],
      common: ["left.S", "right.S", "tail.1"],
      ground: ["low.0", "tail.2"],
      inA: ["left.G", "a.P"],
      inB: ["right.G", "b.P"],
    },
  );
  for (const x of [0, 460]) {
    const points: Record<string, [number, number]> = {
      high: [150, 10],
      low: [180, 500],
      left: [260, 220],
      right: [400, 220],
      ref: [200, 90],
      load: [100, 90],
      a: [10, 220],
      b: [520, 220],
      tail: [340, 360],
      extra: [x, 90],
    };
    for (const item of d.instances)
      item.placement = placement(...points[item.id]!);
    for (const score of [routingEnergyV2, computeEnergyV2]) {
      expect(score(d, resolver).details).toMatchObject({
        forwardFlowInversions: 0,
        forwardFlowOpportunities: 0,
      });
    }
  }
});
