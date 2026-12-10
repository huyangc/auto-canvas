import { createEmptyProject } from "@icm/model";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { expect, it } from "vitest";
import type { AutoLayoutOptions, Placement } from "../src/types.js";
import {
  checkGate0Integrity,
  compareEnergyV2,
  computeEnergyV2,
} from "../src/v2/energy.js";
import { emitAndPolishLayoutV2 } from "../src/v2/label-and-emit.js";
import { compileCircuitV2 } from "../src/v2/motif-compiler.js";
import { routeLayoutV2 } from "../src/v2/pathfinder-router.js";
import { selectPlacementFinalistsV2 } from "../src/v2/placer-pin-alignment.js";
import { poseOf, scorePlacementProxyV2 } from "../src/v2/placer-scoring.js";
import { refineRoutedLayoutV2 } from "../src/v2/post-route-refine.js";
import type {
  CompiledCircuitIR,
  PlacementCandidateV2,
} from "../src/v2/types.js";
import { circuit } from "./document-fixture.js";

const resolver = createProjectSymbolResolver(
  createEmptyProject("pin-compaction", "Pin compaction"),
  builtInSymbols,
);

function at(
  x: number,
  y: number,
  mirror: Placement["mirror"] = "none",
): Placement {
  return { position: { x, y }, rotation: 0, mirror };
}

function fixture(
  document: ReturnType<typeof circuit>,
  seats: Record<string, Placement>,
  fixedIds: string[],
) {
  document.presentation.grid = 5;
  for (const instance of document.instances)
    instance.placement = seats[instance.id]!;
  const options = {
    fixedInstanceIds: new Set(fixedIds),
    search: { seed: 23, evaluations: 6 },
  } satisfies AutoLayoutOptions;
  const ir = compileCircuitV2(document, resolver, options);
  if ("error" in ir) throw new Error(ir.error.message);
  const candidate: PlacementCandidateV2 = {
    tag: "fixture",
    placements: new Map(Object.entries(seats)),
    addedMarkers: [],
    reservedLabelBoxes: [],
    proxyEnergy: 0,
  };
  return { document, ir, candidate, options };
}

function stackFixture(fixedIds = ["driver"]) {
  const result = fixture(
    circuit(
      { driver: "inverter", upper: "nmos", lower: "nmos", marker: "ground" },
      {
        signal: ["driver.Y", "upper.G"],
        stack: ["upper.S", "lower.D"],
        gnd: ["marker.0", "lower.S"],
      },
    ),
    {
      driver: at(0, 0),
      upper: at(240, 15),
      lower: at(240, 115),
      marker: at(250, 175),
    },
    fixedIds,
  );
  const { ir, candidate } = result;
  const rail = ir.nets.get("gnd")!;
  candidate.localRailClusters = new Map([
    [
      rail.netId,
      [
        [
          rail.terminals.find(({ instanceId }) => instanceId === "marker")!,
          rail.terminals.find(({ instanceId }) => instanceId === "lower")!,
        ],
      ],
    ],
  ]);
  expect(ir.columnAlignmentStacks.map(({ net }) => net)).toContain("stack");
  return result;
}

function polish(ir: CompiledCircuitIR, candidate: PlacementCandidateV2) {
  candidate.proxyEnergy = scorePlacementProxyV2(
    ir,
    candidate.placements,
    candidate.localRailClusters,
  );
  return selectPlacementFinalistsV2(ir, [candidate], 1)[0]!;
}

function pinY(
  ir: CompiledCircuitIR,
  candidate: PlacementCandidateV2,
  id: string,
  name: string,
) {
  const at = candidate.placements.get(id)!;
  return (
    at.position.y +
    poseOf(ir.instances.get(id)!, at)!.pinOffsets.get(name)!.contact.y
  );
}

it("aligns a rigid stack and carries its local ground marker", () => {
  const { ir, candidate } = stackFixture();
  const aligned = polish(ir, candidate);

  expect(pinY(ir, aligned, "upper", "G")).toBe(
    pinY(ir, aligned, "driver", "Y"),
  );
  for (const [id, y] of [
    ["upper", 0],
    ["lower", 100],
    ["marker", 160],
  ] as const)
    expect(aligned.placements.get(id)?.position.y).toBe(y);
  const upper = aligned.placements.get("upper")!.position;
  const lower = aligned.placements.get("lower")!.position;
  const marker = aligned.placements.get("marker")!.position;
  expect(lower.x).toBe(upper.x);
  expect(marker.x - lower.x).toBe(10);
  expect(aligned.proxyEnergy).toBeLessThan(candidate.proxyEnergy);
});

it("moves both sides of a recognized differential pair by the same dy", () => {
  const { ir, candidate } = fixture(
    circuit(
      {
        driver: "inverter",
        rightDriver: "inverter",
        left: "nmos",
        right: "nmos",
        tail: "nmos",
        gnd: "ground",
      },
      {
        inputA: ["driver.Y", "left.G"],
        inputB: ["rightDriver.Y", "right.G"],
        outputA: ["left.D"],
        outputB: ["right.D"],
        bias: ["tail.G"],
        source: ["left.S", "right.S", "tail.D"],
        gnd: ["gnd.0", "tail.S"],
      },
    ),
    {
      driver: at(0, 0),
      rightDriver: at(680, 0, "horizontal"),
      left: at(240, 15),
      right: at(440, 15, "horizontal"),
      tail: at(330, 130),
      gnd: at(340, 190),
    },
    ["driver", "rightDriver", "tail", "gnd"],
  );
  expect(
    ir.stages.flatMap(({ symmetry }) => symmetry?.pairs ?? []),
  ).toContainEqual(["left", "right"]);

  const aligned = polish(ir, candidate);
  expect(pinY(ir, aligned, "left", "G")).toBe(pinY(ir, aligned, "driver", "Y"));
  expect(aligned.placements.get("left")).toEqual(at(240, 0));
  expect(aligned.placements.get("right")).toEqual(at(440, 0, "horizontal"));
  expect(aligned.proxyEnergy).toBeLessThan(candidate.proxyEnergy);
});

it("keeps a whole unit seated when a member is fixed or belongs to an aligned row", () => {
  const fixed = stackFixture(["driver", "marker"]);
  expect(polish(fixed.ir, fixed.candidate).placements).toEqual(
    fixed.candidate.placements,
  );

  const row = stackFixture();
  row.candidate.alignedStageRowIds = new Set(["lower"]);
  expect(polish(row.ir, row.candidate).placements).toEqual(
    row.candidate.placements,
  );
});

it("takes a bounded horizontal step into whitespace between connected columns", () => {
  const { ir, candidate } = fixture(
    circuit(
      { driver: "inverter", receiver: "inverter" },
      { signal: ["driver.Y", "receiver.A"] },
    ),
    { driver: at(0, 0), receiver: at(240, 0) },
    ["driver"],
  );
  const compact = polish(ir, candidate);
  expect(compact.placements.get("driver")).toEqual(at(0, 0));
  expect(compact.placements.get("receiver")).toEqual(at(210, 0));
  expect(compact.proxyEnergy).toBeLessThan(candidate.proxyEnergy);
});

it("eliminates a Z-jog by rerouting the translated stack and is byte-identical on replay", () => {
  const { document, ir, candidate, options } = stackFixture();
  const routed = routeLayoutV2(ir, candidate, resolver, options);
  const outcome = emitAndPolishLayoutV2(ir, routed, resolver, options);
  if (!outcome?.gate0.ok) throw new Error(JSON.stringify(outcome?.gate0));
  const energy = computeEnergyV2(outcome.finalDocument, resolver);
  expect(energy.details.visibleCorners).toBe(2);

  const initial = { routed, outcome, energy };
  const refine = () => refineRoutedLayoutV2(ir, initial, resolver, options);
  const refined = refine();
  expect(refined.energy.details.visibleCorners).toBe(0);
  expect(compareEnergyV2(refined.energy, energy)).toBe(-1);
  expect(
    checkGate0Integrity(document, refined.outcome.finalDocument, resolver).ok,
  ).toBe(true);
  expect(refined.routed.candidate.placements.get("driver")).toEqual(at(0, 0));
  expect(refined.routed.candidate.placements.get("upper")).toEqual(at(240, 0));
  expect(refined.routed.candidate.placements.get("lower")).toEqual(
    at(240, 100),
  );
  expect(refined.routed.candidate.placements.get("marker")).toEqual(
    at(250, 160),
  );
  const repeated = refine();
  expect(JSON.stringify(repeated.outcome.result.edits)).toBe(
    JSON.stringify(refined.outcome.result.edits),
  );
  expect(JSON.stringify(repeated.outcome.finalDocument)).toBe(
    JSON.stringify(refined.outcome.finalDocument),
  );
  for (const search of [
    { ...options.search, deadline: Date.now() },
    { ...options.search, signal: AbortSignal.abort() },
    { ...options.search, evaluations: 0 },
  ]) {
    expect(
      refineRoutedLayoutV2(ir, initial, resolver, { ...options, search }),
    ).toBe(initial);
  }
});
