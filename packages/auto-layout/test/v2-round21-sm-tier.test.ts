import { executeTransaction } from "@icm/edit-engine";
import { createEmptyProject, type Instance } from "@icm/model";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { describe, expect, it } from "vitest";
import { checkGate0Integrity, computeEnergyV2 } from "../src/v2/energy.js";
import { compileCircuitV2 } from "../src/v2/motif-compiler.js";
import { generatePlacementCandidatesV2 } from "../src/v2/parametric-placer.js";
import { routeLayoutV2 } from "../src/v2/pathfinder-router.js";
import { planAutoLayoutV2 } from "../src/v2/plan-v2.js";
import { polishColumnOrderV2 } from "../src/v2/placer-local-polish.js";
import { measurePlacementProxyV2 } from "../src/v2/placer-scoring.js";
import {
  enumerateSmallExactCandidatesV2,
  placementSignatureV2,
} from "../src/v2/placer-small-exact.js";
import {
  buildInitialState,
  type TopologyState,
} from "../src/v2/placer-stages.js";
import { alignSymmetryPairsForPlacementV2 } from "../src/v2/symmetry-chirality.js";
import type { PlacementCandidateV2, StageNodeV2 } from "../src/v2/types.js";
import { circuit } from "./document-fixture.js";

const resolver = createProjectSymbolResolver(
  createEmptyProject("small-layout", "Small layout"),
  builtInSymbols,
);
const quick = { search: { seed: 1, evaluations: 0 } };

function compile(document: ReturnType<typeof circuit>) {
  const ir = compileCircuitV2(document, resolver, quick);
  if ("error" in ir) throw new Error(ir.error.message);
  return ir;
}

describe("v2 small and medium placements", () => {
  it("routes series PMOS and parallel NMOS with no crossings", () => {
    const document = circuit(
      {
        p1: "pmos",
        p2: "pmos",
        n1: "nmos",
        n2: "nmos",
        inputA: "port",
        inputB: "port",
        output: "port",
        power: "vdd-port",
        return: "ground",
      },
      {
        supply: ["power.P", "p1.S"],
        ground: ["return.0", "n1.S", "n2.S"],
        series: ["p1.D", "p2.S"],
        a: ["inputA.P", "p1.G", "n1.G"],
        b: ["inputB.P", "p2.G", "n2.G"],
        out: ["output.P", "p2.D", "n1.D", "n2.D"],
      },
    );
    document.netlist = {
      name: "complementary-gate",
      formalParameters: [],
      terminals: ["a", "b", "out"].map((id) => ({
        id: `terminal-${id}`,
        name: id,
        direction: id === "out" ? "output" : "input",
        netId: id,
        interfaceInstanceIds: [
          { a: "inputA", b: "inputB", out: "output" }[id]!,
        ],
      })),
    };
    // Model a cell with an authored interface and explicit supply rails.
    const seats = new Map<string, Instance["placement"]>([
      ["inputA", { position: { x: -60, y: 90 }, rotation: 0, mirror: "none" }],
      [
        "inputB",
        { position: { x: 300, y: 140 }, rotation: 0, mirror: "horizontal" },
      ],
      [
        "output",
        { position: { x: 150, y: 300 }, rotation: 270, mirror: "none" },
      ],
    ]);
    for (const instance of document.instances) {
      const seat = seats.get(instance.id);
      if (seat) instance.placement = seat;
    }
    const result = planAutoLayoutV2(document, resolver, {
      fixedInstanceIds: new Set(seats.keys()),
    });
    expect(result.diagnostics).toEqual([]);
    const transaction = executeTransaction(
      document,
      {
        transactionId: "layout",
        documentId: document.id,
        expectedRevision: document.revision,
        actor: { kind: "agent", id: "layout-test" },
        edits: result.edits,
      },
      { symbolResolver: resolver },
    );
    expect(transaction.applied).toBe(true);
    expect(
      checkGate0Integrity(document, transaction.document, resolver),
    ).toMatchObject({
      ok: true,
      reasons: [],
    });
    expect(
      computeEnergyV2(transaction.document, resolver).details.crossings,
    ).toBe(0);
  }, 15_000);

  it("visits both stage orders and every four-column permutation within budget", () => {
    const ir = compile(
      circuit(
        {
          a: "resistor",
          b: "resistor",
          c: "resistor",
          d: "resistor",
          e: "resistor",
        },
        {
          first: ["a.2", "b.1"],
          second: ["b.2", "c.1"],
          third: ["c.2", "d.1"],
          fourth: ["d.2", "e.1"],
        },
      ),
    );
    ir.stages = [
      singleColumnStage(["a", "b", "c", "d"]),
      { ...singleColumnStage(["e"]), id: "next" },
    ];
    const state = buildInitialState(ir, "flow");
    const visited = new Set<string>();
    const realize = (next: TopologyState): PlacementCandidateV2 => {
      visited.add(JSON.stringify([next.stageOrder, next.colOrders]));
      const ids = next.stageOrder.flatMap((i) =>
        next.colOrders[i]!.flatMap((j) => ir.stages[i]!.columns[j]!.members),
      );
      return {
        placements: new Map(
          ids.map((id, i) => [
            id,
            { position: { x: 100 * i, y: 0 }, rotation: 0, mirror: "none" },
          ]),
        ),
        proxyEnergy: 0,
        addedMarkers: [],
        reservedLabelBoxes: [],
        tag: "row",
      };
    };
    const exact = enumerateSmallExactCandidatesV2(ir, state, realize);
    expect(visited.size).toBe(48);
    expect(new Set(exact.map(placementSignatureV2)).size).toBe(4);
    visited.clear();
    expect(
      enumerateSmallExactCandidatesV2(ir, state, realize, {
        ...quick.search,
        signal: AbortSignal.abort(),
      }),
    ).toEqual([]);
    expect(
      enumerateSmallExactCandidatesV2(ir, state, realize, {
        ...quick.search,
        deadline: Date.now(),
      }),
    ).toEqual([]);
    expect(visited.size).toBe(0);
  });

  it("keeps both children next to their paired steering tail", () => {
    const ir = compile(
      circuit(
        {
          l1: "nmos",
          l2: "nmos",
          r1: "nmos",
          r2: "nmos",
          clockL: "nmos",
          clockR: "nmos",
          tail: "nmos",
          groundMarker: "ground",
        },
        {
          leftTail: ["clockL.D", "l1.S", "l2.S"],
          rightTail: ["clockR.D", "r1.S", "r2.S"],
          common: ["tail.D", "clockL.S", "clockR.S"],
          ground: ["groundMarker.0", "tail.S"],
          inA: ["l1.G", "r2.G"],
          inB: ["l2.G", "r1.G"],
          outA: ["l1.D", "r1.D"],
          outB: ["l2.D", "r2.D"],
          clockInL: ["clockL.G"],
          clockInR: ["clockR.G"],
          bias: ["tail.G"],
        },
      ),
    );
    const stage = ir.stages.find(({ memberIds }) => memberIds.includes("l1"));
    expect(stage?.symmetry?.tailSubpairs).toHaveLength(1);
    const { halfSideByDevice } = alignSymmetryPairsForPlacementV2(
      [
        ["clockL", "clockR"],
        ["l1", "l2"],
        ["r1", "r2"],
      ],
      ir.cleaned.instances,
      resolver,
      ir.logicalRoles,
      ir.effectiveRails,
    );
    for (const [tail, ...branch] of [
      ["clockL", "l1", "l2"],
      ["clockR", "r1", "r2"],
    ]) {
      const side = halfSideByDevice.get(tail!);
      expect(side).toBeDefined();
      expect(branch.map((id) => halfSideByDevice.get(id))).toEqual([
        side,
        side,
      ]);
    }
    for (const { placements } of generatePlacementCandidatesV2(ir, quick)) {
      const x = (id: string) => placements.get(id)!.position.x;
      const axis = (x("clockL") + x("clockR")) / 2;
      const left = Math.sign(x("clockL") - axis);
      expect(left).not.toBe(0);
      for (const id of ["l1", "l2"]) expect(Math.sign(x(id) - axis)).toBe(left);
      for (const id of ["r1", "r2"])
        expect(Math.sign(x(id) - axis)).toBe(-left);
      const branch = (ids: string[]) => ids.map(x).sort((a, b) => a - b);
      const [l, r] = [
        branch(["l1", "l2", "clockL"]),
        branch(["r1", "r2", "clockR"]),
      ];
      expect(l.at(-1)! < r[0]! || r.at(-1)! < l[0]!).toBe(true);
    }
  });

  it("re-inserts a column to remove a crossing in the pin-span estimate", () => {
    const devices = ["a", "b", "c", "d", "e"];
    const anchors = devices.flatMap((id) => [`${id}-top`, `${id}-bottom`]);
    const ir = compile(
      circuit(
        {
          ...Object.fromEntries(devices.map((id) => [id, "resistor"])),
          ...Object.fromEntries(anchors.map((id) => [id, "port"])),
        },
        Object.fromEntries(
          devices.flatMap((id) => [
            [`${id}-in`, [`${id}-top.P`, `${id}.1`]],
            [`${id}-out`, [`${id}.2`, `${id}-bottom.P`]],
          ]),
        ),
      ),
    );
    ir.stages = [singleColumnStage(devices)];
    const state = buildInitialState(ir, "flow");
    state.colOrders[0] = [0, 1, 2, 3, 4];
    const anchorPositions = [
      [200, -280],
      [80, 160],
      [0, -280],
      [280, 160],
      [360, -340],
      [280, 220],
      [120, -220],
      [80, 220],
      [320, -220],
      [360, 160],
    ] as const;
    const measure = (placements: PlacementCandidateV2["placements"]) =>
      measurePlacementProxyV2(ir, placements);
    const realize = (next: TopologyState): PlacementCandidateV2 => {
      const placements: PlacementCandidateV2["placements"] = new Map();
      for (const [slot, column] of next.colOrders[0]!.entries()) {
        placements.set(devices[column]!, {
          position: { x: 100 * slot, y: 0 },
          rotation: 0,
          mirror: "none",
        });
      }
      for (const [index, id] of anchors.entries()) {
        const [x, y] = anchorPositions[index]!;
        placements.set(id, {
          position: { x, y },
          rotation: y < 0 ? 270 : 90,
          mirror: "none",
        });
      }
      return {
        placements,
        proxyEnergy: measure(placements).score,
        tag: "row",
        addedMarkers: [],
        reservedLabelBoxes: [],
      };
    };
    const candidate = realize(state);
    const polished = polishColumnOrderV2(ir, { state, candidate }, realize);
    expect(measure(candidate.placements).sigCross).toBeGreaterThan(0);
    expect(polished.state.colOrders[0]).toEqual([0, 3, 1, 2, 4]);
    expect(polished.candidate.proxyEnergy).toBeLessThan(candidate.proxyEnergy);
    expect(measure(polished.candidate.placements).sigCross).toBe(0);
    expect(
      routeLayoutV2(ir, candidate, resolver, quick).crossings,
    ).toBeGreaterThan(0);
    const routed = routeLayoutV2(ir, polished.candidate, resolver, quick);
    expect(routed.crossings).toBe(0);
    expect(routed.unroutedNets).toEqual([]);
  });

  it("retains a two-band finalist for a six-column stage", () => {
    const devices = ["a", "b", "c", "d", "e", "f"];
    const ir = compile(
      circuit(
        Object.fromEntries(devices.map((id) => [id, "resistor"])),
        Object.fromEntries(
          devices
            .slice(1)
            .map((id, index) => [
              `link-${index}`,
              [`${devices[index]}.2`, `${id}.1`],
            ]),
        ),
      ),
    );
    ir.stages = [singleColumnStage(devices)];
    const candidates = generatePlacementCandidatesV2(ir, {
      search: { seed: 1, evaluations: 24 },
    });
    expect(candidates.length).toBeGreaterThanOrEqual(6);
    expect(new Set(candidates.map(placementSignatureV2)).size).toBe(
      candidates.length,
    );
    const folded = candidates.find(({ tag }) => tag === "b2");
    expect(folded).toBeDefined();
    const positions = devices.map((id) => folded!.placements.get(id)!.position);
    expect(new Set(positions.map(({ y }) => y)).size).toBeGreaterThan(1);
    expect(new Set(positions.map(({ x }) => x)).size).toBeLessThan(
      devices.length,
    );
  });
});

function singleColumnStage(devices: string[]): StageNodeV2 {
  return {
    id: "row",
    role: "passive",
    rank: 0,
    columns: devices.map((id) => ({ id, members: [id], role: "other" })),
    memberIds: devices,
  };
}
