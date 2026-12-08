import { createEmptyProject } from "@icm/model";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { describe, expect, it } from "vitest";
import { computeEnergyV2, compareEnergyV2 } from "../src/v2/energy.js";
import { emitAndPolishLayoutV2 } from "../src/v2/label-and-emit.js";
import { compileCircuitV2 } from "../src/v2/motif-compiler.js";
import { generatePlacementCandidatesV2 } from "../src/v2/parametric-placer.js";
import { poseOf, scorePlacementProxyV2 } from "../src/v2/placer-scoring.js";
import { buildColumnBox, buildInitialState } from "../src/v2/placer-stages.js";
import { refineRoutedLayoutV2 } from "../src/v2/post-route-refine.js";
import {
  buildObstacleModel,
  countRoutingMetrics,
} from "../src/v2/router-grid.js";
import type {
  PlacementCandidateV2,
  RoutedNetResultV2,
} from "../src/v2/types.js";
import { circuit } from "./document-fixture.js";

const resolver = createProjectSymbolResolver(
  createEmptyProject("column-topology", "Column topology"),
  builtInSymbols,
);
const quick = { search: { seed: 1, evaluations: 0 } };

function compile(
  symbols: Record<string, string>,
  nets: Record<string, string[]>,
) {
  const ir = compileCircuitV2(circuit(symbols, nets), resolver, quick);
  if ("error" in ir) throw new Error(ir.error.message);
  return ir;
}

function place(ir: ReturnType<typeof compile>) {
  const [candidate] = generatePlacementCandidatesV2(ir, quick);
  if (!candidate) throw new Error("Expected a placement candidate");
  return (id: string) => {
    const placement = candidate.placements.get(id);
    if (!placement) throw new Error(`Missing placement for ${id}`);
    return placement.position;
  };
}

describe("v2 column topology", () => {
  it("places a PMOS input pair above both NMOS mirror loads", () => {
    const ir = compile(
      {
        inputLeft: "pmos",
        inputRight: "pmos",
        tail: "pmos",
        mirrorReference: "nmos",
        mirrorOutput: "nmos",
        secondStage: "pmos",
        sink: "current-source",
        supply: "vdd-port",
        ground: "ground",
        output: "port",
      },
      {
        supply: ["supply.P", "tail.S", "secondStage.S"],
        ground: ["ground.0", "mirrorReference.S", "mirrorOutput.S", "sink.-"],
        tail: ["tail.D", "inputLeft.S", "inputRight.S"],
        bias: ["tail.G"],
        leftInput: ["inputLeft.G"],
        rightInput: ["inputRight.G"],
        reference: [
          "inputLeft.D",
          "mirrorReference.D",
          "mirrorReference.G",
          "mirrorOutput.G",
        ],
        firstOutput: ["inputRight.D", "mirrorOutput.D", "secondStage.G"],
        output: ["secondStage.D", "sink.+", "output.P"],
      },
    );
    const at = place(ir);
    expect(at("inputLeft").y).toBeLessThan(at("mirrorReference").y);
    expect(at("inputRight").y).toBeLessThan(at("mirrorOutput").y);

    const stage = ir.stages.find(({ memberIds }) =>
      memberIds.includes("inputLeft"),
    )!;
    const colIdx = stage.columns.findIndex(({ members }) =>
      members.includes("inputLeft"),
    );
    const column = stage.columns[colIdx]!;
    expect(column.members).toContain("mirrorReference");
    const reversedRanks = {
      ...ir,
      potentialRanks: new Map(ir.potentialRanks).set("ground", -1),
    };
    const state = buildInitialState(reversedRanks, "compact");
    const box = buildColumnBox(
      reversedRanks,
      state,
      column,
      colIdx,
      new Map(),
      true,
    );
    expect(box.ids.indexOf("inputLeft")).toBeLessThan(
      box.ids.indexOf("mirrorReference"),
    );
  });

  it("places the two branches of a folded cascode in separate columns", () => {
    const ir = compile(
      {
        input: "nmos",
        cascode: "pmos",
        feed: "current-source",
        sink: "current-source",
        supply: "vdd-port",
        ground: "ground",
      },
      {
        supply: ["supply.P", "feed.+"],
        ground: ["ground.0", "input.S", "sink.-"],
        fold: ["feed.-", "input.D", "cascode.S"],
        output: ["cascode.D", "sink.+"],
        input: ["input.G"],
        bias: ["cascode.G"],
      },
    );
    const at = place(ir);
    expect(at("input").x).not.toBe(at("cascode").x);
  });

  it("binds a rail current sink to a follower even when a divider taps the node", () => {
    const ir = compile(
      {
        follower: "nmos",
        sink: "current-source",
        tap: "resistor",
        lower: "resistor",
        next: "nmos",
        supply: "vdd-port",
        ground: "ground",
        tapPort: "port",
      },
      {
        supply: ["supply.P", "follower.D", "next.D"],
        ground: ["ground.0", "sink.-", "lower.2", "next.S"],
        input: ["follower.G"],
        follow: ["follower.S", "sink.+", "tap.1", "tapPort.P"],
        divided: ["tap.2", "lower.1", "next.G"],
      },
    );
    const stage = ir.stages.find(({ memberIds }) =>
      memberIds.includes("follower"),
    );
    expect(
      stage?.columns.find(({ members }) => members.includes("follower"))
        ?.members,
    ).toContain("sink");
    const [candidate] = generatePlacementCandidatesV2(ir, quick);
    const pin = (id: string, name: string) => {
      const at = candidate!.placements.get(id)!;
      const { contact } = poseOf(ir.instances.get(id)!, at)!.pinOffsets.get(
        name,
      )!;
      return { x: at.position.x + contact.x, y: at.position.y + contact.y };
    };
    // The MOS artwork's origin is offset from its conducting spine.
    expect(pin("sink", "+").x).toBe(pin("follower", "S").x);
    expect(pin("sink", "+").y).toBeGreaterThan(pin("follower", "S").y);
  });

  it("places the varactor diodes outside a cross-coupled LC core", () => {
    const ir = compile(
      {
        left: "nmos",
        right: "nmos",
        coilLeft: "inductor",
        coilRight: "inductor",
        varactorLeft: "diode",
        varactorRight: "diode",
        tank: "capacitor",
        tail: "current-source",
        supply: "vdd-port",
        ground: "ground",
        tuning: "port",
      },
      {
        supply: ["supply.P", "coilLeft.1", "coilRight.1"],
        ground: ["ground.0", "tail.-"],
        tail: ["left.S", "right.S", "tail.+"],
        tuning: ["tuning.P", "varactorLeft.A", "varactorRight.A"],
        tankLeft: [
          "left.D",
          "right.G",
          "coilLeft.2",
          "varactorLeft.K",
          "tank.1",
        ],
        tankRight: [
          "right.D",
          "left.G",
          "coilRight.2",
          "varactorRight.K",
          "tank.2",
        ],
      },
    );
    const at = place(ir);
    const axis = (at("left").x + at("right").x) / 2;
    for (const [core, diode] of [
      ["left", "varactorLeft"],
      ["right", "varactorRight"],
    ] as const) {
      expect(Math.abs(at(core).x - axis)).toBeLessThan(
        Math.abs(at(diode).x - axis),
      );
      expect(Math.sign(at(core).x - axis)).toBe(Math.sign(at(diode).x - axis));
    }
  });
});

it("flips a crossed perimeter port when rerouting improves the valid layout", () => {
  const doc = circuit(
    { host: "resistor", upper: "resistor", lower: "resistor", port: "port" },
    {
      signal: ["port.P", "host.1"],
      vertical: ["upper.2", "lower.1"],
    },
  );
  doc.netlist = {
    name: "perimeter_port",
    formalParameters: [],
    terminals: [
      {
        id: "terminal",
        name: "signal",
        direction: "passive",
        netId: "signal",
        interfaceInstanceIds: ["port"],
      },
    ],
  };
  const placements: PlacementCandidateV2["placements"] = new Map();
  const coordinates = {
    host: { x: 100, y: 220 },
    upper: { x: 240, y: 60 },
    lower: { x: 240, y: 300 },
    port: { x: 400, y: 150 },
  };
  for (const inst of doc.instances) {
    inst.placement = {
      position: coordinates[inst.id as keyof typeof coordinates],
      rotation: inst.id === "port" ? 180 : 0,
      mirror: "none",
    };
    placements.set(inst.id, inst.placement);
  }
  const options = {
    fixedInstanceIds: new Set(["host", "upper", "lower"]),
    search: { seed: 1, evaluations: 1 },
  };
  const ir = compileCircuitV2(doc, resolver, options);
  if ("error" in ir) throw new Error(ir.error.message);
  const candidate: PlacementCandidateV2 = {
    placements,
    proxyEnergy: scorePlacementProxyV2(ir, placements),
    reservedLabelBoxes: [],
    addedMarkers: [],
    tag: "crossed port",
  };
  const route = (
    netId: string,
    points: [number, number][],
  ): RoutedNetResultV2 => ({
    netId,
    polylines: [points.map(([x, y]) => ({ x, y }))],
    junctions: [],
    octilinear: [],
  });
  const routes = [
    route("signal", [
      [400, 150],
      [100, 150],
      [100, 200],
    ]),
    route("vertical", [
      [240, 80],
      [240, 280],
    ]),
  ];
  const obstacles = buildObstacleModel(ir, candidate, resolver);
  const routed = {
    candidate,
    routes,
    ...countRoutingMetrics(routes, ir, obstacles),
    unroutedNets: [],
    routedEnergy: 0,
  };
  const outcome = emitAndPolishLayoutV2(ir, routed, resolver, options);
  expect(outcome?.gate0.ok).toBe(true);
  if (!outcome) throw new Error("Expected the crossed layout to emit");
  const energy = computeEnergyV2(outcome.finalDocument, resolver);
  expect(energy.details.crossings).toBe(1);
  const initial = { routed, outcome, energy };
  const best = refineRoutedLayoutV2(ir, initial, resolver, options);
  expect(best.outcome.gate0.ok).toBe(true);
  expect(best.energy.details.crossings).toBe(0);
  expect(compareEnergyV2(best.energy, energy)).toBeLessThan(0);
  expect(best.routed.candidate.placements.get("port")!.position.x).toBeLessThan(
    coordinates.host.x,
  );
  expect(
    refineRoutedLayoutV2(ir, initial, resolver, {
      ...options,
      search: { ...options.search, deadline: Date.now() },
    }),
  ).toBe(initial);
});
