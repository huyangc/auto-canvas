import { executeTransaction } from "@icm/edit-engine";
import { createEmptyProject } from "@icm/model";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { describe, expect, it } from "vitest";
import { compileCircuitV2 } from "../src/v2/motif-compiler.js";
import { generatePlacementCandidatesV2 } from "../src/v2/parametric-placer.js";
import { buildInitialState } from "../src/v2/placer-stages.js";
import { planAutoLayoutV2 } from "../src/v2/plan-v2.js";
import type { Placement } from "../src/types.js";
import { polishPlacementV2 } from "../src/v2/placer-local-polish.js";
import { poseOf, scorePlacementProxyV2 } from "../src/v2/placer-scoring.js";
import type { CompiledCircuitIR } from "../src/v2/types.js";
import { circuit } from "./document-fixture.js";

const resolver = createProjectSymbolResolver(
  createEmptyProject("dc-placement", "DC placement"),
  builtInSymbols,
);
const quick = { search: { seed: 1, evaluations: 0 } };

function compile(
  symbols: Record<string, string>,
  nets: Record<string, string[]>,
) {
  const ir = compileCircuitV2(circuit(symbols, nets), resolver, {});
  if ("error" in ir) throw new Error(ir.error.message);
  return ir;
}

function stageOf(ir: CompiledCircuitIR, id: string) {
  const stage = ir.stages.find(({ memberIds }) => memberIds.includes(id));
  if (!stage) throw new Error(`Missing stage for ${id}`);
  return stage;
}

function columnOf(ir: CompiledCircuitIR, id: string) {
  const column = stageOf(ir, id).columns.find(({ members }) =>
    members.includes(id),
  );
  if (!column) throw new Error(`Missing column for ${id}`);
  return column;
}

describe("DC branch placement", () => {
  it("keeps a four-high differential cascode in two upright columns", () => {
    const left = ["inputLeft", "cascodeLeft", "upperLeft", "loadLeft"];
    const right = ["inputRight", "cascodeRight", "upperRight", "loadRight"];
    const symbols = {
      ...Object.fromEntries([...left, ...right].map((id) => [id, "nmos"])),
      tail: "current-source",
      supply: "vdd-port",
      ground: "ground",
    };
    const nets = {
      ...Object.fromEntries(
        [1, 2, 3].flatMap((level) => [
          [`leftTap${level}`, [`${left[level - 1]}.D`, `${left[level]}.S`]],
          [`rightTap${level}`, [`${right[level - 1]}.D`, `${right[level]}.S`]],
          [`bias${level}`, [`${left[level]}.G`, `${right[level]}.G`]],
        ]),
      ),
      inputLeft: ["inputLeft.G"],
      inputRight: ["inputRight.G"],
      tail: ["inputLeft.S", "inputRight.S", "tail.+"],
      vdd: ["loadLeft.D", "loadRight.D", "supply.P"],
      gnd: ["tail.-", "ground.0"],
    };
    const ir = compile(symbols, nets);
    for (const leg of [left, right]) {
      expect(columnOf(ir, leg[0]!).members.toSorted()).toEqual(leg.toSorted());
      for (const id of leg) {
        const device = ir.instances.get(id)!;
        expect(device.poses).toHaveLength(2);
        for (const pose of device.poses) {
          expect(pose.pinOffsets.get("D")?.outward).toEqual({ x: 0, y: -1 });
          expect(pose.pinOffsets.get("S")?.outward).toEqual({ x: 0, y: 1 });
        }
      }
    }
  });

  it("keeps the equalization channel lateral across two conducting branches", () => {
    const ir = compile(
      {
        left: "nmos",
        right: "nmos",
        equalizer: "nmos",
        ground: "ground",
        leftLoad: "resistor",
        rightLoad: "resistor",
        supply: "vdd-port",
      },
      {
        leftBranch: ["left.D", "equalizer.D", "leftLoad.2"],
        rightBranch: ["right.D", "equalizer.S", "rightLoad.2"],
        vdd: ["supply.P", "leftLoad.1", "rightLoad.1"],
        gnd: ["left.S", "right.S", "ground.0"],
        inputLeft: ["left.G"],
        inputRight: ["right.G"],
        enable: ["equalizer.G"],
      },
    );
    expect(ir.instances.get("equalizer")!.poses).toHaveLength(8);
    expect(columnOf(ir, "equalizer").members).toEqual(["equalizer"]);
  });

  it("aligns crossed LC loads and per-leg current sources around a parallel axis bridge", () => {
    const ir = compile(
      {
        left: "nmos",
        right: "nmos",
        loadA: "inductor",
        loadB: "inductor",
        sourceB: "current-source",
        sourceA: "current-source",
        bridgeR: "resistor",
        bridgeC: "capacitor",
        supply: "vdd-port",
        ground: "ground",
      },
      {
        vdd: ["supply.P", "loadA.1", "loadB.1"],
        gnd: ["ground.0", "sourceA.-", "sourceB.-"],
        drainLeft: ["left.D", "right.G", "loadB.2"],
        drainRight: ["right.D", "left.G", "loadA.2"],
        sourceLeft: ["left.S", "sourceB.+", "bridgeR.1", "bridgeC.2"],
        sourceRight: ["right.S", "sourceA.+", "bridgeR.2", "bridgeC.1"],
      },
    );
    expect(columnOf(ir, "left").members).toEqual(
      expect.arrayContaining(["loadB", "sourceB"]),
    );
    expect(columnOf(ir, "right").members).toEqual(
      expect.arrayContaining(["loadA", "sourceA"]),
    );
    expect(columnOf(ir, "bridgeR").members).toEqual(["bridgeC", "bridgeR"]);
    const [candidate] = generatePlacementCandidatesV2(ir, quick);
    const r = candidate!.placements.get("bridgeR")!;
    const c = candidate!.placements.get("bridgeC")!;
    expect(r.position.x).toBe(c.position.x);
    expect(r.position.y).not.toBe(c.position.y);
    for (const [id, at, a, b] of [
      ["bridgeR", r, "1", "2"],
      ["bridgeC", c, "2", "1"],
    ] as const) {
      const pins = poseOf(ir.instances.get(id)!, at)!.pinOffsets;
      expect(pins.get(a)!.contact.y).toBe(pins.get(b)!.contact.y);
      const rPins = poseOf(ir.instances.get("bridgeR")!, r)!.pinOffsets;
      expect(Math.sign(pins.get(a)!.contact.x - pins.get(b)!.contact.x)).toBe(
        Math.sign(rPins.get("1")!.contact.x - rPins.get("2")!.contact.x),
      );
    }
  });

  it.each([
    { rail: "ground", railPin: "-" },
    { rail: "ground", railPin: "+" },
    { rail: "supply", railPin: "+" },
    { rail: "supply", railPin: "-" },
  ])(
    "seats a shared $rail current source with its $railPin pin facing the rail",
    ({ rail, railPin }) => {
      const ground = rail === "ground";
      const signalPin = railPin === "+" ? "-" : "+";
      const ir = compile(
        {
          first: ground ? "nmos" : "pmos",
          second: ground ? "nmos" : "pmos",
          bias: "current-source",
          reference: ground ? "ground" : "vdd-port",
        },
        {
          common: [`first.S`, `second.S`, `bias.${signalPin}`],
          reference: [`reference.${ground ? "0" : "P"}`, `bias.${railPin}`],
          drain: ["first.D", "second.D"],
          gate: ["first.G", "second.G"],
        },
      );
      expect(stageOf(ir, "bias")).toBe(stageOf(ir, "first"));
      expect(columnOf(ir, "bias").members).toEqual(["bias"]);
      const [candidate] = generatePlacementCandidatesV2(ir, quick);
      const pinY = (id: string, name: string) => {
        const at = candidate!.placements.get(id)!;
        return (
          at.position.y +
          poseOf(ir.instances.get(id)!, at)!.pinOffsets.get(name)!.contact.y
        );
      };
      expect(
        (pinY("bias", railPin) - pinY("bias", signalPin)) * (ground ? 1 : -1),
      ).toBeGreaterThan(0);
      for (const id of ["first", "second"]) {
        const delta = pinY("bias", signalPin) - pinY(id, "S");
        expect(delta * (ground ? 1 : -1)).toBeGreaterThanOrEqual(ir.grid);
      }
    },
  );

  it("binds a rail source to a two-pin switch even when the node has a passive tap", () => {
    const ir = compile(
      {
        switch: "ideal-switch",
        bias: "current-source",
        tap: "capacitor",
        ground: "ground",
      },
      {
        return: ["bias.-", "ground.0", "tap.2"],
        branch: ["bias.+", "switch.2", "tap.1"],
        input: ["switch.1"],
      },
    );
    expect(columnOf(ir, "bias").members).toContain("switch");
    const [candidate] = generatePlacementCandidatesV2(ir, quick);
    expect(candidate!.placements.get("bias")!.position.y).toBeGreaterThan(
      candidate!.placements.get("switch")!.position.y,
    );
  });
});

describe("placement search", () => {
  it("stacks a parallel feedback resistor and capacitor at one X", () => {
    const ir = compile(
      {
        driver: "opamp",
        follower: "voltage-amplifier",
        feedbackR: "resistor",
        feedbackC: "capacitor",
        drive: "port",
        sink: "port",
      },
      {
        input: ["drive.P", "driver.IN+"],
        output: ["follower.OUT", "sink.P", "feedbackR.1", "feedbackC.2"],
        forward: ["driver.OUT", "follower.IN"],
        feedback: ["driver.IN-", "feedbackR.2", "feedbackC.1"],
      },
    );
    expect(ir.feedbackModules.map(({ memberIds }) => memberIds)).toContainEqual(
      ["feedbackC", "feedbackR"],
    );
    const candidates = generatePlacementCandidatesV2(ir, quick);
    expect(candidates.length).toBeGreaterThan(0);
    for (const { placements } of candidates) {
      const r = placements.get("feedbackR")!.position;
      const c = placements.get("feedbackC")!.position;
      expect(Math.abs(r.x - c.x)).toBeLessThanOrEqual(ir.grid);
      expect(Math.abs(r.y - c.y)).toBeGreaterThanOrEqual(4 * ir.grid);
    }
  });

  it("checks the two-stage swap without stochastic search", () => {
    const document = circuit(
      {
        driver: "opamp",
        active: "nmos",
        supply: "vdd-port",
        sense: "resistor",
        ground: "ground",
        out: "port",
      },
      {
        input: ["driver.IN+"],
        drive: ["driver.OUT", "active.G"],
        feedback: ["active.S", "driver.IN-", "sense.1", "out.P"],
        vdd: ["active.D", "supply.P"],
        gnd: ["sense.2", "ground.0"],
      },
    );
    document.netlist = {
      name: "feedback-cell",
      formalParameters: [],
      terminals: [
        {
          id: "terminal-output",
          name: "output",
          direction: "output",
          netId: "feedback",
          interfaceInstanceIds: ["out"],
        },
      ],
    };
    const ir = compileCircuitV2(document, resolver, quick);
    if ("error" in ir) throw new Error(ir.error.message);
    expect(ir.stages).toHaveLength(2);
    const firstStage = buildInitialState(ir, "flow").stageOrder[0]!;
    expect(ir.stages[firstStage]!.memberIds).toContain("active");
    const [candidate] = generatePlacementCandidatesV2(ir, quick);
    expect(ir.instances.get("driver")!.rightFacing).toBe(true);
    expect(candidate!.placements.get("driver")!.position.x).toBeLessThan(
      candidate!.placements.get("active")!.position.x,
    );
    const plan = planAutoLayoutV2(ir.source, resolver, quick);
    const result = executeTransaction(
      ir.source,
      {
        transactionId: "stage-swap",
        documentId: ir.source.id,
        expectedRevision: ir.source.revision,
        actor: { kind: "agent", id: "layout-test" },
        edits: plan.edits,
      },
      { symbolResolver: resolver },
    );
    expect(result.ok && result.applied).toBe(true);
    const x = (id: string) =>
      result.document.instances.find((device) => device.id === id)!.placement!
        .position.x;
    expect(x("driver")).toBeLessThan(x("active"));
  });
});

it("flips a driven gate in a cascode without moving its aligned channel pin", () => {
  const ir = compile(
    {
      lower: "nmos",
      upper: "nmos",
      lowInput: "port",
      highInput: "port",
      ground: "ground",
    },
    {
      inLower: ["lower.G", "lowInput.P"],
      inUpper: ["upper.G", "highInput.P"],
      stageTap: ["lower.D", "upper.S"],
      return: ["lower.S", "ground.0"],
      drain: ["upper.D"],
    },
  );
  expect(columnOf(ir, "lower")).toBe(columnOf(ir, "upper"));
  const placements = new Map<string, Placement>();
  for (const [id, port, y, gateDirection, stackPin] of [
    ["lower", "lowInput", 120, -1, "D"],
    ["upper", "highInput", 0, 1, "S"],
  ] as const) {
    const transistor = ir.instances.get(id)!;
    const pose = transistor.poses.find(
      (p) => p.pinOffsets.get("G")?.outward.x === gateDirection,
    )!;
    const x = 200 - pose.pinOffsets.get(stackPin)!.contact.x;
    placements.set(id, {
      position: { x, y },
      rotation: pose.rotation,
      mirror: pose.mirror,
    });
    const portPose = ir.instances.get(port)!.poses[0]!;
    const portPin = portPose.pinOffsets.get("P")!;
    placements.set(port, {
      position: {
        x: 30 - portPin.contact.x,
        y: y + pose.pinOffsets.get("G")!.contact.y - portPin.contact.y,
      },
      rotation: portPose.rotation,
      mirror: portPose.mirror,
    });
  }
  const candidate = {
    placements,
    reservedLabelBoxes: [],
    addedMarkers: [],
    tag: "cascode",
    proxyEnergy: scorePlacementProxyV2(ir, placements),
  };
  const polished = polishPlacementV2(ir, candidate);
  const at = polished.placements.get("upper")!;
  const pinOffsets = poseOf(ir.instances.get("upper")!, at)!.pinOffsets;
  expect(pinOffsets.get("G")!.outward.x).toBe(-1);
  expect(at.position.x + pinOffsets.get("S")!.contact.x).toBe(200);
  expect(polished.proxyEnergy).toBeLessThan(candidate.proxyEnergy);
});
