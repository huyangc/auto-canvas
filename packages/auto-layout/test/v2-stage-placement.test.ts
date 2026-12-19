import * as search from "../src/v2/topology-search.js";
import * as routing from "../src/v2/topology-routes.js";
import * as projections from "../src/v2/intent-tracks.js";
import * as supplies from "../src/v2/intent-supply.js";
import * as costs from "../src/v2/topology-cost.js";
import { carry, reflect, offset } from "../src/v2/topology-moves.js";
import { finishIntentV2, prepareIntentV2 } from "../src/v2/topology.js";
import { emitAndPolishLayoutV2 } from "../src/v2/label-and-emit.js";
import { functionalRelations } from "../src/v2/functional-relations.js";
import { keepLocalStubs } from "../src/v2/intent-stubs.js";
import { supplyPlacements } from "../src/v2/intent-supply.js";
import { measure } from "../src/v2/topology-cost.js";
import {
  checkGate0Integrity,
  computeEnergyV2,
  planAutoLayout,
} from "../src/index.js";
import { replayEdits } from "../src/transaction.js";
import { createEmptyProject } from "@icm/model";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { expect, it, vi } from "vitest";
import { placement } from "../src/geometry.js";
import { compileCircuitV2 } from "../src/v2/motif-compiler.js";
import { routeLayoutV2 } from "../src/v2/pathfinder-router.js";
import { connect, graphParts, guideGraph } from "../src/v2/topology-graph.js";
import { initialTracks, trackPlacements } from "../src/v2/intent-tracks.js";
import type { PlacementCandidateV2 } from "../src/v2/types.js";
import { circuit } from "./document-fixture.js";

const resolver = createProjectSymbolResolver(
  createEmptyProject("stages", "Stages"),
  builtInSymbols,
);
const options = { search: { seed: 1, evaluations: 8 } };

function stage(
  doc: ReturnType<typeof circuit>,
  centres: Record<string, [number, number]>,
) {
  const ir = compileCircuitV2(doc, resolver, options);
  if ("error" in ir) throw Error(ir.error.message);
  const seed: PlacementCandidateV2 = {
    placements: new Map(
      Object.entries(centres).map(([id, point]) => [id, placement(...point)]),
    ),
    addedMarkers: [],
    reservedLabelBoxes: [],
    proxyEnergy: 0,
    tag: "start",
  };
  const graph = (start = seed) => {
    const guide = routeLayoutV2(ir, start, resolver, options);
    expect(guide.unroutedNets).toEqual([]);
    const drawing = guideGraph(ir, guide);
    if (!drawing) throw Error("Expected a connected guide");
    return drawing;
  };
  return { ir, seed, graph };
}

function tap(y: number) {
  return stage(
    circuit(
      { source: "buffer", receiver: "buffer", leg: "resistor" },
      {
        drive: ["source.Y", "receiver.A", "leg.1"],
        input: ["source.A"],
        output: ["receiver.Y"],
        sense: ["leg.2"],
      },
    ),
    { source: [80, y], receiver: [360, y], leg: [220, y] },
  );
}

it("offers a short outward tap on a direct drive before routing and preserves it under translation", () => {
  const { ir, seed, graph } = tap(100);
  const before = structuredClone(seed);
  const tracks = initialTracks(ir, [seed], options);
  expect(tracks.length).toBeGreaterThan(0);
  for (const y of [100, 180]) {
    const guide = graph(tap(y).seed);
    const proposals = () => [
      ...trackPlacements(
        ir,
        guide,
        { tracks, target: "contacts" },
        () => false,
      ),
    ];
    const moves = proposals();
    expect(moves).toContainEqual([{ id: "leg", at: placement(220, y + 30) }]);
    expect(proposals()).toEqual(moves);
    expect([
      ...trackPlacements(ir, guide, { tracks, target: "contacts" }, () => true),
    ]).toEqual([]);
    expect(guide.parts.get("leg")?.at).toEqual(placement(220, y));
  }
  expect(seed).toEqual(before);
});

it("shifts the full stack when a common gate needs a perpendicular escape", () => {
  const { ir, seed, graph } = stage(
    circuit(
      {
        source: "buffer",
        upper: "pmos",
        lower: "nmos",
        leg: "resistor",
        supply: "vdd-port",
        ground: "ground",
      },
      {
        signal: ["source.Y", "upper.G", "lower.G", "leg.1"],
        input: ["source.A"],
        out: ["upper.D", "lower.D"],
        top: ["supply.P", "upper.S"],
        bottom: ["ground.0", "lower.S", "leg.2"],
      },
    ),
    {
      source: [80, 180],
      upper: [360, 100],
      lower: [360, 260],
      leg: [350, 420],
      supply: [370, 10],
      ground: [370, 350],
    },
  );
  const tracks = initialTracks(ir, [seed], options);
  expect(tracks.every((t) => t.netId === "signal" || t.netId === "out")).toBe(
    true,
  );
  const moves = [
    ...trackPlacements(
      ir,
      graph(),
      { tracks, target: "contacts" },
      () => false,
    ),
  ];
  const shifts = moves
    .map(
      (m) =>
        new Map(
          m.flatMap((p) =>
            "id" in p ? [[p.id, p.at.position.x] as const] : [],
          ),
        ),
    )
    .filter((m) => m.has("upper") || m.has("lower"));
  expect(shifts.some((m) => m.get("upper") === 380)).toBe(true);
  for (const m of shifts)
    if ((m.get("upper") ?? 360) !== 360 || (m.get("lower") ?? 360) !== 360)
      expect(m.get("upper")).toBe(m.get("lower"));
});

it("does not connect two physical trees through the same signal name", () => {
  const d = circuit(
    { left: "buffer", right: "buffer", extra: "buffer" },
    { local: ["left.Y", "right.A"], remote: ["extra.A"] },
  );
  for (const netId of ["local", "remote"]) {
    const id = "label-" + netId;
    d.annotations.push({
      id,
      kind: "net-label",
      netId,
      binding: { kind: "net-name", netId },
      anchor: { kind: "free", position: { x: 100, y: 50 } },
      alignment: "middle",
      rotation: 0,
      locked: false,
    });
    d.connectivityEvidence.push({
      id: "claim-" + netId,
      kind: "name-claim",
      netId,
      name: "bias",
      owner: { kind: "net-label", annotationId: id },
      scope: "local",
    });
  }
  const { ir, seed } = stage(d, {
    left: [80, 100],
    right: [300, 150],
    extra: [520, 250],
  });
  const local = ir.nets.get("local");
  expect(local).toBeDefined();
  expect(ir.nets.get("remote")?.logicalNetId).toBe(local?.logicalNetId);
  const tracks = initialTracks(ir, [seed], options);
  expect(tracks.length).toBeGreaterThan(0);
  for (const t of tracks) expect(t.netId).toBe("local");
});

it("skips fixed, interrupted and limited starts", () => {
  const { ir, seed } = tap(100);
  expect(initialTracks(ir, [], options)).toEqual([]);
  expect(
    initialTracks(ir, [seed], {
      ...options,
      fixedInstanceIds: new Set(["leg"]),
    }),
  ).toEqual([]);
  for (const search of [
    { evaluations: 1 },
    { evaluations: 8, deadline: Infinity },
    { evaluations: 8, signal: AbortSignal.abort() },
  ])
    expect(
      initialTracks(ir, [seed], { search: { seed: 1, ...search } }),
    ).toEqual([]);
});

it("keeps a load above the drain and seats its feedback capacitor on the output trunk", () => {
  const doc = circuit(
    {
      ground: "ground",
      supply: "vdd-port",
      input: "port",
      output: "port",
      stage: "nmos",
      load: "resistor",
      bridge: "capacitor",
    },
    {
      GND: ["ground.0", "stage.S"],
      VDD: ["supply.P", "load.1"],
      IN: ["input.P", "stage.G", "bridge.1"],
      OUT: ["output.P", "stage.D", "load.2", "bridge.2"],
    },
  );
  doc.netlist = {
    name: "stages",
    formalParameters: [],
    terminals: [
      {
        id: "port-input",
        name: "input",
        netId: "IN",
        interfaceInstanceIds: ["input"],
        direction: "input",
      },
      {
        id: "port-output",
        name: "output",
        netId: "OUT",
        interfaceInstanceIds: ["output"],
        direction: "output",
      },
    ],
  };
  const plan = planAutoLayout(doc, resolver, {
    engine: "v2",
    search: { seed: 1, evaluations: 2 },
  });
  expect(
    plan.diagnostics.filter(
      (d) => d.severity === "error" || d.code === "AUTO_LAYOUT_V2_FALLBACK",
    ),
  ).toEqual([]);
  const replay = replayEdits(doc, resolver, plan.edits);
  if (!replay.ok) throw Error("Expected a replayable layout");
  const after = replay.document;
  expect(checkGate0Integrity(doc, after, resolver).reasons).toEqual([]);
  const { details } = computeEnergyV2(after, resolver);
  expect(details.crossings).toBe(0);
  expect(details.visibleCorners).toBeLessThanOrEqual(1);
  expect(details.displacedBridges).toBe(0);
  expect(details.wireLength).toBeLessThan(240);
  const byId = new Map(
    after.instances.map((p) => [p.id, p.placement!.position]),
  );
  expect(byId.get("load")!.y).toBeLessThan(byId.get("bridge")!.y);
  expect(byId.get("bridge")!.y).toBeLessThan(byId.get("stage")!.y);
});

it("can seat the driver and receiver on a common routed level without changing the net", () => {
  const { ir, seed, graph } = tap(100);
  const tracks = initialTracks(ir, [seed], options);
  const guide = graph();
  const branch = [
    ...trackPlacements(ir, guide, { tracks, target: "junctions" }, () => false),
  ];
  const contact = guide.parts.get("leg")!.pins.get("1")!;
  expect(
    branch.some(
      (move) =>
        move.length === 2 &&
        move.every(
          (c) => "id" in c && c.at.position.y === contact.y && c.id !== "leg",
        ),
    ),
  ).toBe(true);
  expect([
    ...trackPlacements(
      ir,
      guide,
      { tracks: [], target: "junctions" },
      () => false,
    ),
  ]).toEqual([]);
});

it("offers local supply seats above the source and below the return", () => {
  const { ir, graph } = stage(
    circuit(
      {
        driver: "buffer",
        p: "pmos",
        n: "nmos",
        positive: "vdd-port",
        negative: "ground",
      },
      {
        forward: ["driver.Y", "p.G", "n.G"],
        input: ["driver.A"],
        output: ["p.D", "n.D"],
        high: ["positive.P", "p.S"],
        low: ["negative.0", "n.S"],
      },
    ),
    {
      driver: [60, 180],
      p: [270, 100],
      n: [270, 260],
      positive: [100, 20],
      negative: [100, 340],
    },
  );
  const g = graph(),
    before = structuredClone([...g.parts.values()].map((p) => p.at)),
    state = measure(ir, g);
  const plans = [...supplyPlacements(ir, state, () => false)];
  const seats = (id: string) =>
    plans.flatMap((move) =>
      move.flatMap((c) => ("id" in c && c.id === id ? [c.at.position] : [])),
    );
  const top = g.parts.get("p")!.pins.get("S")!;
  const bottom = g.parts.get("n")!.pins.get("S")!;
  expect(seats("positive").some((p) => p.x === top.x && p.y < top.y)).toBe(
    true,
  );
  expect(
    seats("negative").some((p) => p.x === bottom.x && p.y > bottom.y),
  ).toBe(true);
  expect(seats("driver")).toEqual([]);
  expect([...supplyPlacements(ir, state, () => true)]).toEqual([]);
  expect([...g.parts.values()].map((p) => p.at)).toEqual(before);
});

it("does not move a load or a driver as a power feed on a plain signal", () => {
  const { ir, graph } = tap(100);
  expect([...supplyPlacements(ir, measure(ir, graph()), () => false)]).toEqual(
    [],
  );
});

it("retains the direct track when a perpendicular pin is listed first on the same level", () => {
  const { ir, seed, graph } = stage(
    circuit(
      { leg: "resistor", source: "buffer", receiver: "buffer" },
      {
        drive: ["leg.1", "source.Y", "receiver.A"],
        input: ["source.A"],
        output: ["receiver.Y"],
        sense: ["leg.2"],
      },
    ),
    { source: [80, 100], receiver: [360, 100], leg: [220, 120] },
  );
  const tracks = initialTracks(ir, [seed], options);
  const plans = [
    ...trackPlacements(
      ir,
      graph(),
      { tracks, target: "contacts" },
      () => false,
    ),
  ];
  expect(plans).toContainEqual([{ id: "leg", at: placement(220, 130) }]);
});

it("never offers a ground symbol the other local tree's load", () => {
  const d = circuit(
    { a: "resistor", b: "resistor", g: "ground", h: "ground" },
    { GND: ["g.0", "a.2", "h.0", "b.2"], left: ["a.1"], right: ["b.1"] },
  );
  d.connectivityEvidence.push(
    { id: "src", kind: "spice-source", netId: "GND", sourceNetId: "GND" },
    {
      id: "claim",
      kind: "name-claim",
      netId: "GND",
      name: "GND",
      scope: "global",
      powerDomain: "ground",
      owner: { kind: "global-declaration", sourceNetId: "GND" },
    },
  );
  const { ir, seed, graph } = stage(d, {
    a: [100, 60],
    b: [290, 60],
    g: [40, 150],
    h: [350, 150],
  });
  const pins = ir.nets.get("GND")!.terminals;
  const groups = [
    ["a", "g"],
    ["b", "h"],
  ].map((ids) => pins.filter((p) => ids.includes(p.instanceId)));
  const localRailClusters = new Map([["GND", groups]]);
  const guide = graph({ ...seed, localRailClusters });
  const plans = [...supplyPlacements(ir, measure(ir, guide), () => false)];
  for (const [id, x, other] of [
    ["g", 100, 290],
    ["h", 290, 100],
  ] as const) {
    const cols = plans.flatMap((m) =>
      m.flatMap((c) => ("id" in c && c.id === id ? [c.at.position.x] : [])),
    );
    expect(cols).toContain(x);
    expect(cols).not.toContain(other);
  }
});

it.each(["resistor", "pmos"] as const)(
  "keeps paired %s loads on one row while an unrelated load sharing the supply can move separately",
  (kind) => {
    const passive = kind === "resistor";
    const { ir, graph } = stage(
      circuit(
        {
          high: "vdd-port",
          a: kind,
          b: kind,
          single: "resistor",
          input1: "port",
          input2: "port",
          x: "nmos",
          y: "nmos",
          gnd: "ground",
          output: "port",
          probe: "port",
          tail: "current-source",
        },
        {
          supply: [
            "high.P",
            ...(passive ? ["a.1", "b.1"] : ["a.S", "b.S"]),
            "single.1",
          ],
          inA: ["input1.P", "x.G"],
          inB: ["input2.P", "y.G"],
          left: [
            passive ? "a.2" : "a.D",
            "x.D",
            ...(!passive ? ["a.G", "b.G"] : []),
          ],
          right: ["y.D", passive ? "b.2" : "b.D", "output.P"],
          test: ["single.2", "probe.P"],
          common: ["x.S", "y.S", "tail.1"],
          zero: ["gnd.0", "tail.2"],
        },
      ),
      {
        high: [210, 20],
        a: [140, 120],
        b: [280, 120],
        single: [420, 120],
        input1: [20, 260],
        input2: [380, 260],
        x: [130, 260],
        y: [270, 260],
        gnd: [210, 500],
        output: [370, 180],
        probe: [460, 180],
        tail: [210, 380],
      },
    );
    const pairs = ir.stages.flatMap((s) => s.symmetry?.pairs ?? []);
    expect(pairs.some((p) => p.includes("a") && p.includes("b"))).toBe(true);
    const g = graph();
    const proposals = [...supplyPlacements(ir, measure(ir, g), () => false)];
    const rows = proposals.map(
      (move) =>
        new Map(
          move.flatMap((c) =>
            "id" in c ? [[c.id, c.at.position.y] as const] : [],
          ),
        ),
    );
    expect(rows.some((r) => r.size === 1 && r.has("single"))).toBe(true);
    expect(rows.some((r) => r.has("a") && r.has("b") && !r.has("single"))).toBe(
      true,
    );
    for (const row of rows)
      expect(row.get("a") ?? 120).toEqual(row.get("b") ?? 120);
  },
);

it.each(["ground", "vdd"] as const)(
  "keeps the two-grid %s lead on its own host when a supply or a signal moves",
  (powerDomain) => {
    const low = powerDomain === "ground";
    const symbol = low ? "ground" : "vdd-port";
    const name = low ? "0" : "P";
    const end = low ? "2" : "1";
    const input = low ? "1" : "2";
    const label = low ? "GND" : "VDD";
    const d = circuit(
      { a: "resistor", b: "resistor", g: symbol, h: symbol, amp: "buffer" },
      {
        power: [`g.${name}`, `a.${end}`, `h.${name}`, `b.${end}`],
        signal: [`a.${input}`, `b.${input}`, "amp.Y"],
        input: ["amp.A"],
      },
    );
    d.connectivityEvidence.push(
      {
        id: "source",
        kind: "spice-source",
        netId: "power",
        sourceNetId: "power",
      },
      {
        id: "label",
        kind: "name-claim",
        netId: "power",
        name: label,
        scope: "global",
        powerDomain,
        owner: { kind: "global-declaration", sourceNetId: "power" },
      },
    );
    const sign = low ? 1 : -1;
    // VDD and ground use different contact offsets.
    const markerY = low ? 200 : 90;
    const { ir, seed, graph } = stage(d, {
      a: [170, 150],
      b: [310, 150],
      amp: [60, 150 - sign * 70],
      g: [170, markerY],
      h: [310, markerY],
    });
    const pins = ir.nets.get("power")!.terminals;
    const groups = [
      ["a", "g"],
      ["b", "h"],
    ].map((ids) => pins.filter((t) => ids.includes(t.instanceId)));
    const guide = graph({
      ...seed,
      localRailClusters: new Map([["power", groups]]),
    });
    const contact = (id: string, pin: string) =>
      guide.parts.get(id)!.pins.get(pin)!;
    expect((contact("g", name).y - contact("a", end).y) * sign).toBe(
      2 * ir.grid,
    );
    const check = keepLocalStubs(ir, guide);
    const moved = (hostY: number, y: number, markerX = 170) =>
      graph({
        ...seed,
        placements: new Map(seed.placements)
          .set("a", placement(170, hostY))
          .set("g", placement(markerX, y)),
        localRailClusters: new Map([["power", groups]]),
      });
    const closer = moved(150, markerY - sign * ir.grid);
    const longer = moved(150, markerY + sign * ir.grid);
    expect(check?.(guide)).toBe(true);
    expect(check?.(moved(160, markerY + 10))).toBe(true);
    expect(check?.(closer)).toBe(false);
    expect(check?.(longer)).toBe(false);
    expect(keepLocalStubs(ir, longer)?.(guide)).toBe(true);
    // Straightening a bent feed must not pay for its last turn by
    // compressing the marker against the host.
    const bent = moved(150, markerY, 170 + 2 * ir.grid);
    const straighten = keepLocalStubs(ir, bent);
    expect(straighten?.(guide)).toBe(true);
    expect(straighten?.(closer)).toBe(false);
    expect(check?.(bent)).toBe(false);
    const tracks = initialTracks(ir, [seed], options);
    const testMoves = [
      [...supplyPlacements(ir, measure(ir, guide), () => false)],
      [
        ...trackPlacements(
          ir,
          guide,
          { tracks, target: "contacts" },
          () => false,
        ),
      ],
    ];
    for (const moves of testMoves) {
      expect(moves.some((m) => m.some((c) => "id" in c && c.id === "a"))).toBe(
        true,
      );
      for (const move of moves) {
        const displacement = (id: string) => {
          const old = guide.parts.get(id)!.at.position;
          for (const c of move)
            if ("id" in c && c.id === id)
              return [c.at.position.x - old.x, c.at.position.y - old.y];
          return [0, 0];
        };
        expect(displacement("a")).toEqual(displacement("g"));
        expect(displacement("b")).toEqual(displacement("h"));
      }
    }
  },
);

it("tries a bent supply on a load bank even without a signal track", () => {
  const { ir, seed } = stage(
    circuit(
      { a: "resistor", b: "resistor", v: "vdd-port", g: "ground" },
      { top: ["a.1", "b.1", "v.P"], bottom: ["a.2", "b.2", "g.0"] },
    ),
    { a: [190, 170], b: [310, 210], v: [90, 40], g: [390, 330] },
  );
  const stop = () => false;
  const guide = routeLayoutV2(ir, seed, resolver, options);
  const emit = (layout: typeof guide) =>
    emitAndPolishLayoutV2(ir, layout, resolver, options);
  const emitted = emit(guide);
  if (!emitted?.gate0.ok) throw new Error("Expected connected loads");
  const original = { final: emitted.finalDocument, result: emitted.result };
  const before = computeEnergyV2(original.final, resolver).details;
  expect(before.visibleCorners).toBeGreaterThan(0);
  const tracks = initialTracks(ir, [seed], options);
  expect(tracks).toEqual([]);
  const prepared = prepareIntentV2(
    ir,
    guide,
    resolver,
    options,
    stop,
    [],
    tracks,
  );
  const spy = vi.spyOn(search, "initialLayouts");
  try {
    const best = finishIntentV2(
      ir,
      guide,
      prepared,
      original,
      resolver,
      options,
      emit,
      (o) => ({ final: o.finalDocument, result: o.result }),
      stop,
    );
    const phases = spy.mock.calls.flatMap((call) => {
      const q = call[6];
      return q &&
        typeof q !== "string" &&
        (q.goal === "supplies" || q.goal === "tracks")
        ? [q.goal]
        : [];
    });
    expect(phases).toEqual(["supplies"]);
    expect(checkGate0Integrity(ir.source, best.final, resolver).ok).toBe(true);
    expect(
      computeEnergyV2(best.final, resolver).details.visibleCorners,
    ).toBeLessThanOrEqual(before.visibleCorners);
  } finally {
    spy.mockRestore();
  }
});

it.each(["tracks", "supplies"] as const)(
  "checks the 12-anchor limit after reflecting and carrying %s",
  (goal) => {
    const names = Array.from({ length: 13 }, (_, i) => "leg" + i);
    const symbols: Record<string, string> = {
      power: "vdd-port",
      ground: "ground",
    };
    const centres: Record<string, [number, number]> = {
      power: [150, 20],
      ground: [300, 1170],
    };
    const nets: Record<string, string[]> = {
      top: ["power.P", "leg0.1"],
      bottom: ["leg12.2", "ground.0"],
    };
    for (const [i, id] of names.entries()) {
      symbols[id] = "resistor";
      centres[id] = [150, 100 + i * 80];
      if (i > 0) nets["level" + i] = ["leg" + (i - 1) + ".2", id + ".1"];
    }
    const { ir, seed, graph } = stage(circuit(symbols, nets), centres);
    const g = graph(),
      stop = () => false;
    const related = functionalRelations(ir, g, resolver, stop, "intent");
    if (!related) throw new Error("Missing relations");
    const group = names
      .slice(0, 12)
      .map((id) => offset(g, id, { x: 10, y: 0 }));
    const sym = {
      ...costs.symmetry(ir, resolver),
      mates: new Map([
        ["leg0", "leg12"],
        ["leg12", "leg0"],
      ]),
    };
    expect(carry(g, group)).toHaveLength(13);
    expect(reflect(g, group, sym)).toHaveLength(13);
    const mirrors = vi.spyOn(costs, "symmetry").mockReturnValue(sym);
    const proposal = function* () {
      yield group;
    };
    const tracks = vi
      .spyOn(projections, "trackPlacements")
      .mockImplementation(proposal);
    const feeds = vi
      .spyOn(supplies, "supplyPlacements")
      .mockImplementation(proposal);
    const attempts = vi.spyOn(routing, "movedParts").mockReturnValue(undefined);
    try {
      const objective =
        goal === "supplies"
          ? { goal, related }
          : {
              goal,
              related,
              start: {
                target: "contacts" as const,
                tracks: initialTracks(ir, [seed], options),
              },
            };
      search
        .initialLayouts(ir, g, seed, resolver, stop, undefined, objective)
        .next();
      expect(attempts.mock.calls.map((call) => call[2])).toEqual([group]);
    } finally {
      mirrors.mockRestore();
      tracks.mockRestore();
      feeds.mockRestore();
      attempts.mockRestore();
    }
  },
);

it("can move either parallel load when they share a track level", () => {
  for (const sense of [
    ["a.1", "b.1"],
    ["b.1", "a.1"],
  ]) {
    const { ir, seed, graph } = stage(
      circuit(
        { a: "resistor", b: "resistor", g: "ground" },
        { sense, return: ["a.2", "b.2", "g.0"] },
      ),
      { a: [100, 150], b: [270, 150], g: [170, 290] },
    );
    const tracks = initialTracks(ir, [seed], options);
    const moves = [
      ...trackPlacements(
        ir,
        graph(),
        { tracks, target: "contacts" },
        () => false,
      ),
    ];
    for (const [id, x] of [
      ["a", 100],
      ["b", 270],
    ] as const) {
      expect(moves).toContainEqual([{ id, at: placement(x, 160) }]);
    }
  }
});

it.each([
  ["contacts", 1200],
  ["approaches", 2000],
] as const)("bounds %s ranking on several large fanouts", (target, limit) => {
  const devices: Record<string, string> = {},
    centres: Record<string, [number, number]> = {},
    nets: Record<string, string[]> = {};
  // Inspect track projections before carrying any routed taps or straight leads.
  for (let i = 0; i < 6; i++) {
    const pins: string[] = [];
    nets["group" + i] = pins;
    for (let j = 0; j < 14; j++) {
      const id = "load" + i + "_" + j;
      devices[id] = j % 2 ? "buffer" : "resistor";
      centres[id] = [100 + j * 90, 200 + i * 360 + j * 10];
      pins.push(id + (j % 2 ? ".A" : ".1"));
    }
  }
  const { ir, seed } = stage(circuit(devices, nets), centres);
  const parts = graphParts(ir, seed.placements);
  const g = parts && connect(ir, parts, []);
  if (!g) throw new Error("Missing fanout contacts");
  const tracks = initialTracks(ir, [seed], options);
  const plans = [...trackPlacements(ir, g, { tracks, target }, () => false)];
  expect(plans.length).toBeGreaterThan(0);
  expect(plans.length).toBeLessThanOrEqual(limit);
  // Multiple levels produce identical moves. With no attached leads,
  // each slot can hold a different displacement in this large bank.
  const unique = new Set(
    plans.map((m) =>
      JSON.stringify(
        m
          .map((c) =>
            "id" in c ? [c.id, c.at.position.x, c.at.position.y] : null,
          )
          .sort(),
      ),
    ),
  );
  expect(unique.size).toBe(limit);
});

it.each(["ground", "vdd"] as const)(
  "keeps the local %s drops separate when two base nets resolve to one rail",
  (powerDomain) => {
    const low = powerDomain === "ground";
    const marker = low ? "ground" : "vdd-port";
    const d = circuit(
      {
        a: "resistor",
        b: "resistor",
        g: marker,
        h: marker,
        opposite: low ? "vdd-port" : "ground",
      },
      {
        left: low ? ["a.2", "g.0"] : ["a.1", "g.P"],
        right: low ? ["b.2", "h.0"] : ["b.1", "h.P"],
        shared: low
          ? ["a.1", "b.1", "opposite.P"]
          : ["a.2", "b.2", "opposite.0"],
      },
    );
    const y = low ? 200 : 90;
    const centres: Record<string, [number, number]> = {
      a: [170, 150],
      b: [310, 150],
      g: [170, y],
      h: [310, y],
      opposite: [240, low ? 30 : 270],
    };
    // Identical symbols alone do not establish a common logical rail.
    const independent = stage(d, centres);
    expect(keepLocalStubs(independent.ir, independent.graph())).toBeUndefined();
    for (const netId of ["left", "right"]) {
      d.connectivityEvidence.push(
        {
          id: "source-" + netId,
          kind: "spice-source",
          netId,
          sourceNetId: netId,
        },
        {
          id: "label-" + netId,
          kind: "name-claim",
          netId,
          name: low ? "GND" : "VDD",
          scope: "global",
          powerDomain,
          owner: { kind: "global-declaration", sourceNetId: netId },
        },
      );
    }
    const { ir, graph, seed } = stage(d, centres);
    const left = ir.nets.get("left"),
      right = ir.nets.get("right");
    expect(left?.policy).toBe("rail-trunk");
    expect(right?.policy).toBe("rail-trunk");
    expect(left?.logicalNetId).toBe(right?.logicalNetId);
    const guide = graph();
    const keep = keepLocalStubs(ir, guide);
    const closer = graph({
      ...seed,
      placements: new Map(seed.placements).set(
        "g",
        placement(170, y + (low ? -1 : 1) * ir.grid),
      ),
    });
    expect(keep?.(closer)).toBe(false);
    const shifted = graph({
      ...seed,
      placements: new Map(seed.placements)
        .set("a", placement(180, 150))
        .set("g", placement(180, y)),
    });
    expect(keep?.(shifted)).toBe(true);
    const tied = projections.alignedBranches(ir, guide);
    for (const axis of [tied.x, tied.y]) {
      expect(axis.get("a")).toEqual(new Set(["a", "g"]));
      expect(axis.get("b")).toEqual(new Set(["b", "h"]));
    }
  },
);
