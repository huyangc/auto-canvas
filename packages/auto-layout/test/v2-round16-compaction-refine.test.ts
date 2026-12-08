import { createEmptyProject } from "@icm/model";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { describe, expect, it } from "vitest";
import type { AutoLayoutOptions, Placement } from "../src/types.js";
import { compareEnergyV2, computeEnergyV2 } from "../src/v2/energy.js";
import { emitAndPolishLayoutV2 } from "../src/v2/label-and-emit.js";
import { compileCircuitV2 } from "../src/v2/motif-compiler.js";
import { generatePlacementCandidatesV2 } from "../src/v2/parametric-placer.js";
import { routeLayoutV2 } from "../src/v2/pathfinder-router.js";
import { polishPlacementV2 } from "../src/v2/placer-local-polish.js";
import {
  measurePlacementProxyV2,
  scorePlacementProxyV2,
} from "../src/v2/placer-scoring.js";
import { refineRoutedLayoutV2 } from "../src/v2/post-route-refine.js";
import {
  addNetToCongestion,
  type CongestionMap,
} from "../src/v2/router-grid.js";
import { polishSettledRoutesV2 } from "../src/v2/router-local-polish.js";
import type {
  CompiledCircuitIR,
  PlacementCandidateV2,
} from "../src/v2/types.js";
import { circuit } from "./document-fixture.js";

const resolver = createProjectSymbolResolver(
  createEmptyProject("layout-tests", "Layout tests"),
  builtInSymbols,
);

function compile(
  document: ReturnType<typeof circuit>,
  options: AutoLayoutOptions = {},
) {
  const ir = compileCircuitV2(document, resolver, options);
  if ("error" in ir) throw new Error(ir.error.message);
  return ir;
}

function evaluate(
  ir: CompiledCircuitIR,
  candidate: PlacementCandidateV2,
  options: AutoLayoutOptions = {},
) {
  const routed = routeLayoutV2(ir, candidate, resolver, options);
  const outcome = emitAndPolishLayoutV2(ir, routed, resolver, options);
  if (!outcome) throw new Error("Layout preview rejected");
  return {
    routed,
    outcome,
    energy: computeEnergyV2(outcome.finalDocument, resolver),
  };
}

function resistorLayout(
  positions: Record<string, [number, number]>,
  nets: Record<string, string[]>,
  fixedIds: string[],
) {
  const document = circuit(
    Object.fromEntries(Object.keys(positions).map((id) => [id, "resistor"])),
    nets,
  );
  const placements = new Map<string, Placement>();
  for (const instance of document.instances) {
    const [x, y] = positions[instance.id]!;
    const placement = {
      position: { x, y },
      rotation: 90,
      mirror: "none",
    } as const;
    placements.set(instance.id, placement);
    instance.placement = placement;
    for (const pinName of ["1", "2"]) {
      if (
        !Object.values(nets).some((pins) =>
          pins.includes(`${instance.id}.${pinName}`),
        )
      ) {
        document.noConnects.push({
          id: `open-${instance.id}-${pinName}`,
          endpoint: { kind: "terminal", instanceId: instance.id, pinName },
        });
      }
    }
  }
  const options = { fixedInstanceIds: new Set(fixedIds) };
  const ir = compile(document, options);
  const candidate = {
    placements,
    proxyEnergy: scorePlacementProxyV2(ir, placements),
    reservedLabelBoxes: [],
    addedMarkers: [],
    tag: "seed",
  };
  return { ir, candidate, options };
}

describe("2D placement and routed refinement", () => {
  it("retains a tighter realization with shorter exact wiring and a sound transaction", () => {
    const ir = compile(
      circuit(
        {
          supply: "vdd-port",
          ground: "ground",
          upper: "resistor",
          drop: "resistor",
          lower: "resistor",
          active: "nmos",
          sense: "npn",
        },
        {
          vdd: ["supply.P", "upper.1", "sense.C"],
          tap: ["upper.2", "drop.1", "active.G"],
          drain: ["drop.2", "active.D", "sense.B"],
          drainReturn: ["active.S", "lower.1"],
          gnd: ["ground.0", "lower.2", "sense.E"],
        },
      ),
    );
    const candidates = generatePlacementCandidatesV2(ir, {});
    const bestValidLength = (finalists: PlacementCandidateV2[]) => {
      const accepted = finalists
        .map((candidate) => evaluate(ir, candidate))
        .filter(({ outcome }) => outcome.gate0.ok);
      expect(accepted.length).toBeGreaterThan(0);
      return Math.min(
        ...accepted.map(({ energy }) => energy.details.wireLength),
      );
    };
    expect(
      bestValidLength(
        candidates.filter(({ compactSpacing }) => compactSpacing),
      ),
    ).toBeLessThan(
      bestValidLength(candidates.filter(({ requiredSeed }) => requiredSeed)),
    );
  });

  it("pulls a free device onto the exact pin row only when placement score improves", () => {
    const { ir, candidate } = resistorLayout(
      { free: [160, 80], peer: [480, 200] },
      { link: ["free.1", "peer.2"] },
      ["peer"],
    );
    const polished = polishPlacementV2(ir, candidate);
    expect(polished.placements.get("free")?.position.y).toBe(200);
    expect(polished.placements.get("peer")).toEqual(
      candidate.placements.get("peer"),
    );
    expect(polished.proxyEnergy).toBeLessThan(candidate.proxyEnergy);
  });

  it("explores both seeded basins and retains distinct, better-scoring finalists", () => {
    const ir = compile(
      circuit(
        {
          first: "resistor",
          second: "resistor",
          third: "capacitor",
          fourth: "capacitor",
          fifth: "inductor",
        },
        {
          a: ["first.1", "third.1"],
          b: ["first.2", "second.1", "fourth.1"],
          c: ["second.2", "third.2", "fifth.1"],
          d: ["fourth.2", "fifth.2"],
        },
      ),
    );
    const progress: number[] = [];
    const options = {
      search: {
        seed: 3,
        evaluations: 12,
        onProgress: ({ evaluations }: { evaluations: number }) =>
          progress.push(evaluations),
      },
    };
    const candidates = generatePlacementCandidatesV2(ir, options);
    const quick = generatePlacementCandidatesV2(ir, {
      search: { seed: 3, evaluations: 0 },
    });
    const signature = ({ placements }: PlacementCandidateV2) =>
      JSON.stringify([...placements].sort());
    expect(candidates).toHaveLength(options.search.evaluations);
    expect(new Set(candidates.map(signature)).size).toBe(candidates.length);
    expect(progress.length).toBeGreaterThan(12);
    expect(progress).toEqual([...progress].sort((a, b) => a - b));
    expect(candidates).toEqual(
      generatePlacementCandidatesV2(ir, {
        search: { seed: 3, evaluations: 12 },
      }),
    );
    const visual = (candidate: PlacementCandidateV2) => {
      const { sigCross, bendEst } = measurePlacementProxyV2(
        ir,
        candidate.placements,
      );
      return sigCross * 4 + bendEst;
    };
    expect(Math.min(...candidates.map(visual))).toBeLessThanOrEqual(
      Math.min(...quick.map(visual)),
    );
    expect(candidates[0]!.proxyEnergy).toBeLessThan(quick[0]!.proxyEnergy);
    expect(
      generatePlacementCandidatesV2(ir, { search: { seed: 3, evaluations: 2 } })
        .length,
    ).toBeLessThanOrEqual(2);
  });

  it("strictly improves a crossing while preserving Gate 0 and all fixed devices", () => {
    const { ir, candidate, options } = resistorLayout(
      {
        movable: [240, 80],
        far: [560, 240],
        near: [80, 240],
        upper: [560, 80],
      },
      { rising: ["near.1", "upper.2"], falling: ["movable.1", "far.2"] },
      ["far", "near", "upper"],
    );
    const routed = routeLayoutV2(ir, candidate, resolver, options);
    const rising = routed.routes.find(({ netId }) => netId === "rising")!;
    rising.polylines = [
      [
        { x: 540, y: 80 },
        { x: 520, y: 80 },
        { x: 520, y: 160 },
        { x: 100, y: 160 },
        { x: 100, y: 240 },
      ],
    ];
    const outcome = emitAndPolishLayoutV2(ir, routed, resolver, options)!;
    const initial = {
      routed,
      outcome,
      energy: computeEnergyV2(outcome.finalDocument, resolver),
    };
    expect(initial.outcome.gate0.ok).toBe(true);
    expect(initial.energy.details.crossings).toBeGreaterThan(0);
    const refined = refineRoutedLayoutV2(ir, initial, resolver, options);
    expect(refined.outcome.gate0.ok).toBe(true);
    expect(compareEnergyV2(refined.energy, initial.energy)).toBeLessThan(0);
    expect(refined.energy.details.crossings).toBeLessThan(
      initial.energy.details.crossings,
    );
    for (const id of options.fixedInstanceIds) {
      expect(
        refined.outcome.finalDocument.instances.find((inst) => inst.id === id)
          ?.placement,
      ).toEqual(candidate.placements.get(id));
    }
    expect(refineRoutedLayoutV2(ir, initial, resolver, options)).toEqual(
      refined,
    );
    expect(
      refineRoutedLayoutV2(ir, initial, resolver, {
        ...options,
        search: { seed: 3, evaluations: 12, deadline: Date.now() },
      }),
    ).toBe(initial);
  });
});

describe("settled-route polish", () => {
  it("revisits ten non-rail nets after an improving pass and stops after an unproductive pass", () => {
    const xs = [0, 10, 20, 30, 40];
    const ys = Array.from({ length: 48 }, (_, i) => i * 10);
    const graph = {
      xs,
      ys,
      xIdx: new Map(xs.map((x, i) => [x, i])),
      yIdx: new Map(ys.map((y, i) => [y, i])),
    };
    const congestion: CongestionMap = {
      edges: [],
      history: new Float64Array(),
      horizPass: new Map(),
      vertPass: new Map(),
      nodeTouch: new Map(),
      footprints: new Map(),
      localRailBases: new Map(),
      railNets: new Set(["rail"]),
      railCrossingCost: 96,
      crossHistory: new Map(),
    };
    const dogleg = (y: number, rise: number) => [
      [
        { x: 0, y },
        { x: 10, y },
        { x: 10, y: y + rise },
        { x: 30, y: y + rise },
        { x: 30, y },
        { x: 40, y },
      ],
    ];
    const rows = new Map(
      Array.from({ length: 12 }, (_, i) => [
        i === 11 ? "rail" : `signal-${i}`,
        i * 40,
      ]),
    );
    const routes = new Map([...rows].map(([id, y]) => [id, dogleg(y, 20)]));
    for (const [id, paths] of routes)
      addNetToCongestion(id, paths, graph, congestion);
    const failed: string[] = [];
    expect(
      polishSettledRoutesV2(
        routes,
        graph,
        congestion,
        10,
        () => [],
        (id) => {
          failed.push(id);
          return { failed: true, polylines: [] };
        },
      ),
    ).toBe(false);
    expect(failed).toHaveLength(10);
    expect(failed).not.toContain("rail");

    const attempts = new Map<string, number>();
    expect(
      polishSettledRoutesV2(
        routes,
        graph,
        congestion,
        10,
        () => [],
        (id) => {
          const attempt = (attempts.get(id) ?? 0) + 1;
          attempts.set(id, attempt);
          const y = rows.get(id)!;
          return {
            failed: false,
            polylines:
              attempt === 1
                ? dogleg(y, 10)
                : [
                    [
                      { x: 0, y },
                      { x: 40, y },
                    ],
                  ],
          };
        },
      ),
    ).toBe(true);
    expect([...attempts.values()]).toEqual(Array(10).fill(2));
    expect(routes.get("rail")).toEqual(dogleg(rows.get("rail")!, 20));
    for (const id of attempts.keys())
      expect(routes.get(id)?.[0]).toHaveLength(2);
  });
});
