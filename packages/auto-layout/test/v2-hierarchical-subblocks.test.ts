import { createEmptyProject } from "@icm/model";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { describe, expect, it, vi } from "vitest";
import {
  buildHierarchicalBlocksPromptV2,
  checkGate0Integrity,
  compareEnergyV2,
  extractStage1NetlistV2,
  parseAndValidateHierarchicalBlocksBlueprintV2,
  planAutoLayoutV2,
  planAutoLayoutV2WithLlm,
  realizeHierarchicalBlocksCandidateV2,
  type AutoLayoutV2LlmStyleV2,
  type HierarchicalBlocksBlueprintV2,
  type Stage1BlueprintGeneratorV2,
} from "../src/index.js";
import { replayEdits } from "../src/transaction.js";
import { emitAndPolishLayoutV2 } from "../src/v2/label-and-emit.js";
import { captureMarkerAnchorsV2 } from "../src/v2/marker-anchors.js";
import { compileCircuitV2 } from "../src/v2/motif-compiler.js";
import { routeLayoutV2 } from "../src/v2/pathfinder-router.js";
import { poseOf, rectAt, rectsOverlap } from "../src/v2/placer-scoring.js";
import { loadDifferentialPairFixture } from "./corpus-fixture.js";
import { circuit } from "./document-fixture.js";

const resolver = createProjectSymbolResolver(
  createEmptyProject("subblocks", "Sub-block layout"),
  builtInSymbols,
);
const quick = { search: { seed: 1, evaluations: 0 } };
const style = "hierarchical-blocks";
const stages = (...members: string[]) => [{ kind: "column" as const, members }];
const symmetric = {
  kind: "symmetric",
  leftColumns: [["left"]],
  rightColumns: [["right"]],
  axis: ["tail"],
  pairs: [["left", "right"]],
} satisfies HierarchicalBlocksBlueprintV2["blocks"][number]["stages"][number];
const valid = {
  blocks: [
    {
      id: "input",
      role: "input",
      gridCol: 0,
      gridRow: 0,
      stages: [symmetric],
    },
    { id: "gain", gridCol: 1, gridRow: 0, stages: stages("gain") },
    { id: "bias", gridCol: 0, gridRow: 1, stages: stages("bias") },
    {
      id: "load",
      gridCol: 1,
      gridRow: 1,
      stages: stages("load"),
      preferredAxis: { load: "vertical" },
    },
  ] as const,
  rationale: "Keep the bias below the input stage.",
} satisfies HierarchicalBlocksBlueprintV2;
const expected = ["left", "right", "tail", "gain", "bias", "load"];
const [input, gain, bias, load] = valid.blocks;

describe("hierarchical block schema", () => {
  it("parses a 2×2 floorplan from an object, JSON and fenced JSON", () => {
    const json = JSON.stringify(valid);
    for (const value of [valid, json, `\`\`\`json\n${json}\n\`\`\``]) {
      expect(
        parseAndValidateHierarchicalBlocksBlueprintV2(value, expected),
      ).toEqual(valid);
    }
  });

  it.each([
    ["fewer than two blocks", { blocks: [input] }, /at least two blocks/],
    [
      "empty ID",
      { blocks: [input, { ...gain, id: " " }, bias, load] },
      /unique block ID/,
    ],
    [
      "duplicate ID",
      { blocks: [input, { ...gain, id: input.id }, bias, load] },
      /unique block ID/,
    ],
    [
      "duplicate cell",
      { blocks: [input, { ...gain, gridCol: 0 }, bias, load] },
      /Duplicate block grid cell/,
    ],
    [
      "negative column",
      { blocks: [input, { ...gain, gridCol: -1 }, bias, load] },
      /integer grid coordinates/,
    ],
    [
      "fractional row",
      { blocks: [input, { ...gain, gridRow: 0.5 }, bias, load] },
      /integer grid coordinates/,
    ],
    [
      "string coordinate",
      { blocks: [input, { ...gain, gridCol: "1" }, bias, load] },
      /integer grid coordinates/,
    ],
    [
      "nonfinite coordinate",
      { blocks: [input, { ...gain, gridCol: Infinity }, bias, load] },
      /integer grid coordinates/,
    ],
    [
      "unknown role",
      { blocks: [input, { ...gain, role: "rail" }, bias, load] },
      /Invalid role/,
    ],
    [
      "missing device",
      { blocks: [input, gain, bias] },
      /Missing devices: load/,
    ],
    [
      "duplicate device",
      {
        blocks: [
          input,
          gain,
          bias,
          { ...load, stages: stages("load", "left") },
        ],
      },
      /duplicate device left/,
    ],
    [
      "unknown device",
      {
        blocks: [
          input,
          gain,
          bias,
          { ...load, stages: stages("load", "extra") },
        ],
      },
      /Unexpected or duplicate device extra/,
    ],
    [
      "empty stages",
      { blocks: [input, gain, bias, { ...load, stages: [] }] },
      /at least one stage/,
    ],
    [
      "invalid axis value",
      {
        blocks: [
          input,
          gain,
          bias,
          { ...load, preferredAxis: { load: "diagonal" } },
        ],
      },
      /Invalid preferredAxis/,
    ],
    [
      "axis in another block",
      {
        blocks: [
          input,
          gain,
          bias,
          { ...load, preferredAxis: { bias: "vertical" } },
        ],
      },
      /Invalid preferredAxis/,
    ],
    [
      "axis in a symmetric stage",
      {
        blocks: [
          { ...input, preferredAxis: { left: "vertical" } },
          gain,
          bias,
          load,
        ],
      },
      /Invalid preferredAxis/,
    ],
    ...(["leftColumns", "rightColumns"] as const).map(
      (side) =>
        [
          `unpaired ${side}`,
          {
            blocks: [
              {
                ...input,
                stages: [
                  {
                    ...symmetric,
                    [side]: [...symmetric[side], ["bias"]],
                  },
                ],
              },
              gain,
              load,
            ],
          },
          /must be paired/,
        ] as const,
    ),
  ] as const)("rejects %s", (_, value, error) => {
    expect(() =>
      parseAndValidateHierarchicalBlocksBlueprintV2(value, expected),
    ).toThrow(error);
  });
});

function inverterFloorplan() {
  const indices = [0, 1, 2, 3];
  const document = circuit(
    {
      ...Object.fromEntries(
        indices.flatMap((i) => [
          [`p${i}`, "pmos"],
          [`n${i}`, "nmos"],
        ]),
      ),
      input: "port",
      output: "port",
      supply: "vdd-port",
      ground: "ground",
      bridge: "capacitor",
      shunt: "capacitor",
    },
    {
      in: ["input.P", "p0.G", "n0.G"],
      link0: ["p0.D", "n0.D", "p1.G", "n1.G", "bridge.1"],
      link1: ["p1.D", "n1.D", "p2.G", "n2.G", "shunt.1"],
      link2: ["p2.D", "n2.D", "p3.G", "n3.G", "bridge.2"],
      out: ["p3.D", "n3.D", "output.P"],
      vdd: ["supply.P", ...indices.map((i) => `p${i}.S`)],
      gnd: ["ground.0", "shunt.2", ...indices.map((i) => `n${i}.S`)],
    },
  );
  document.netlist = {
    name: "four_inverters",
    formalParameters: [],
    terminals: [
      {
        id: "vin",
        name: "VIN",
        direction: "input",
        netId: "in",
        interfaceInstanceIds: ["input"],
      },
      {
        id: "vout",
        name: "VOUT",
        direction: "output",
        netId: "out",
        interfaceInstanceIds: ["output"],
      },
    ],
  };
  const blueprint: HierarchicalBlocksBlueprintV2 = {
    blocks: indices.map((i) => ({
      id: `inverter-${i}`,
      gridCol: i % 2,
      gridRow: Math.floor(i / 2),
      stages: stages(`p${i}`, `n${i}`),
    })),
  };
  return { blueprint, document };
}

it("packs four inverter blocks, seats detached devices and routes through Gate 0", () => {
  const { document, blueprint } = inverterFloorplan();
  const ir = compileCircuitV2(document, resolver, quick);
  if ("error" in ir) throw new Error(ir.error.message);
  const netlist = extractStage1NetlistV2(ir);
  expect(netlist.devices.map(({ id }) => id).sort()).toEqual(
    ["p0", "p1", "p2", "p3", "n0", "n1", "n2", "n3"].sort(),
  );
  const prompt = buildHierarchicalBlocksPromptV2(netlist);
  expect(prompt.system).toContain('"kind":"symmetric"');
  expect(prompt.system).toContain("2 to 6");
  expect(JSON.parse(prompt.user)).toEqual(netlist);

  const {
    circuit: compiled,
    tight,
    polished,
  } = realizeHierarchicalBlocksCandidateV2(ir, blueprint, []);
  for (const candidate of [tight, polished]) {
    const rects = new Map(
      [...candidate.placements].map(([id, at]) => [
        id,
        rectAt(poseOf(ir.instances.get(id)!, at)!.hitBounds, at.position),
      ]),
    );
    expect(rects.size).toBe(document.instances.length);
    const bounds = blueprint.blocks.map((_, i) => {
      const boxes = [rects.get(`p${i}`)!, rects.get(`n${i}`)!];
      expect(candidate.bandByInstance?.get(`p${i}`)).toBe(i);
      return {
        l: Math.min(...boxes.map(({ x }) => x)),
        r: Math.max(...boxes.map(({ x, width }) => x + width)),
        t: Math.min(...boxes.map(({ y }) => y)),
        b: Math.max(...boxes.map(({ y, height }) => y + height)),
      };
    });
    const [tl, tr, bl, br] = bounds;
    expect(Math.max(tl!.r, bl!.r)).toBeLessThan(Math.min(tr!.l, br!.l));
    expect(Math.max(tl!.b, tr!.b)).toBeLessThan(Math.min(bl!.t, br!.t));
    for (const [id, box] of rects)
      expect(
        [...rects].filter(
          ([peer, other]) => peer !== id && rectsOverlap(box, other),
        ),
      ).toEqual([]);
    expect(rects.get("input")!.x).toBeLessThan(Math.min(tl!.l, bl!.l));
    expect(rects.get("output")!.x).toBeGreaterThan(Math.max(tr!.r, br!.r));
    expect(rects.get("supply")!.y).toBeLessThan(Math.min(tl!.t, tr!.t));
    expect(rects.get("ground")!.y).toBeGreaterThan(Math.max(bl!.b, br!.b));

    const routed = routeLayoutV2(compiled, candidate, resolver, quick);
    const emitted = emitAndPolishLayoutV2(
      compiled,
      routed,
      resolver,
      quick,
      captureMarkerAnchorsV2(document, resolver),
    );
    expect(emitted?.gate0).toMatchObject({ ok: true, reasons: [] });
  }
});

function resistorCycle(count: number) {
  const ids = Array.from({ length: count }, (_, i) => `r${i}`);
  return circuit(
    Object.fromEntries(ids.map((id) => [id, "resistor"])),
    Object.fromEntries(
      ids.map((id, i) => [
        `link-${i}`,
        [`${id}.2`, `${ids[(i + 1) % count]}.1`],
      ]),
    ),
  );
}

it.each([
  [19, { enableHierarchicalBlocks: true }, ["hierarchical", "flat"]],
  [20, { enableHierarchicalBlocks: true }, ["hierarchical", "flat", style]],
  [
    8,
    { enableHierarchicalBlocks: true, minHierarchicalBlockDevices: 8 },
    ["hierarchical", "flat", style],
  ],
  [8, { styles: [style] }, [style]],
  [20, {}, ["hierarchical", "flat"]],
  [20, { enableHierarchicalBlocks: false }, ["hierarchical", "flat"]],
] as const)(
  "requests exactly the configured styles for %i core devices",
  async (count, overrides, requested) => {
    const document = resistorCycle(count);
    const started: AutoLayoutV2LlmStyleV2[] = [];
    let release!: () => void;
    const allStarted = new Promise<void>((resolve) => {
      release = resolve;
    });
    const result = await planAutoLayoutV2WithLlm<AutoLayoutV2LlmStyleV2>(
      document,
      resolver,
      {
        ...quick,
        llmBlueprint: {
          ...overrides,
          requestTimeoutMs: 250,
          async generator({ style }: { style: AutoLayoutV2LlmStyleV2 }) {
            started.push(style);
            if (started.length === requested.length) release();
            await allStarted;
            throw new Error("provider error");
          },
        },
      },
    );
    expect(started).toEqual(requested);
    expect(result.blueprintSelection?.winner).toBe("deterministic");
    expect(
      result.diagnostics
        .filter(({ code }) => code === "AUTO_LAYOUT_LLM_BLUEPRINT_SKIPPED")
        .map(({ message }) => message),
    ).toEqual(requested.map((style) => `${style}: provider error`));
  },
);

it("competes in the shared energy selector with a Gate-0-passing 2D placement", async () => {
  const document = resistorCycle(32);
  const blueprint: HierarchicalBlocksBlueprintV2 = {
    blocks: Array.from({ length: 4 }, (_, i) => ({
      id: `loop-section-${i}`,
      gridCol: i % 2,
      gridRow: Math.floor(i / 2),
      stages: Array.from({ length: 8 }, (_, j) => ({
        kind: "column",
        members: [`r${i * 8 + j}`],
      })),
    })),
  };
  const result = await planAutoLayoutV2WithLlm(document, resolver, {
    ...quick,
    llmBlueprint: { styles: [style], generator: async () => blueprint },
  });
  expect(
    result.blueprintSelection,
    JSON.stringify(result.diagnostics),
  ).toMatchObject({
    winner: style,
    candidate: "direct",
  });
  const { selectedEnergy, baselineEnergy } = result.blueprintSelection!;
  expect(compareEnergyV2(selectedEnergy!, baselineEnergy!)).toBe(-1);
  const replay = replayEdits(document, resolver, result.edits);
  expect(replay.ok).toBe(true);
  expect(checkGate0Integrity(document, replay.document, resolver).ok).toBe(
    true,
  );
});

it.each([
  ["invalid blueprint", async () => ({ blocks: [] }), /at least two blocks/],
  [
    "provider error",
    async () => {
      throw new Error("provider error");
    },
    /provider error/,
  ],
] as const)(
  "keeps the deterministic baseline on %s",
  async (
    _,
    generator: Stage1BlueprintGeneratorV2<AutoLayoutV2LlmStyleV2>,
    message,
  ) => {
    const { document } = inverterFloorplan();
    const baseline = planAutoLayoutV2(document, resolver, quick);
    const result = await planAutoLayoutV2WithLlm<AutoLayoutV2LlmStyleV2>(
      document,
      resolver,
      {
        ...quick,
        llmBlueprint: { styles: [style], generator },
      },
    );
    expect(result.blueprintSelection?.winner).toBe("deterministic");
    expect(result.edits).toEqual(baseline.edits);
    expect(result.diagnostics.at(-1)).toMatchObject({
      code: "AUTO_LAYOUT_LLM_BLUEPRINT_SKIPPED",
      message: expect.stringMatching(message),
    });
  },
);

it.each([
  ["request timeout", "Blueprint request timed out"],
  ["search deadline", "Search deadline expired"],
  ["search cancellation", "Search cancelled"],
] as const)(
  "stops a stalled block generator on %s",
  async (source, message) => {
    vi.useFakeTimers();
    try {
      const document = resistorCycle(8);
      const baseline = planAutoLayoutV2(document, resolver, quick);
      const abort = new AbortController();
      const signals: AbortSignal[] = [];
      const pending = planAutoLayoutV2WithLlm(document, resolver, {
        search: {
          ...quick.search,
          signal: abort.signal,
          ...(source === "search deadline" && { deadline: Date.now() + 100 }),
        },
        llmBlueprint: {
          styles: [style],
          requestTimeoutMs: source === "request timeout" ? 100 : 500,
          generator({ signal }) {
            signals.push(signal);
            return new Promise(() => {});
          },
        },
      });
      await vi.advanceTimersByTimeAsync(0);
      if (source === "search cancellation") abort.abort();
      else await vi.advanceTimersByTimeAsync(100);
      const result = await pending;
      expect(signals.map(({ aborted }) => aborted)).toEqual([true]);
      expect(result.edits).toEqual(baseline.edits);
      expect(result.blueprintSelection?.winner).toBe("deterministic");
      expect(result.diagnostics.at(-1)).toMatchObject({
        code: "AUTO_LAYOUT_LLM_BLUEPRINT_SKIPPED",
        message: `${style}: ${message}`,
      });
    } finally {
      vi.useRealTimers();
    }
  },
);

it("routes the corpus OTA with symmetric blocks and preserves a fixed load", () => {
  const { document, resolver } = loadDifferentialPairFixture();
  const options = { ...quick, fixedInstanceIds: new Set(["M1"]) };
  const ir = compileCircuitV2(document, resolver, options);
  if ("error" in ir) throw new Error(ir.error.message);
  const blueprint: HierarchicalBlocksBlueprintV2 = {
    blocks: [
      {
        id: "mirror",
        gridCol: 0,
        gridRow: 0,
        stages: [
          {
            kind: "symmetric",
            leftColumns: [["M1"]],
            rightColumns: [["M2"]],
            axis: [],
            pairs: [["M1", "M2"]],
          },
        ],
      },
      {
        id: "input",
        gridCol: 0,
        gridRow: 1,
        stages: [
          {
            kind: "symmetric",
            leftColumns: [["M3"]],
            rightColumns: [["M4"]],
            axis: ["M5"],
            pairs: [["M3", "M4"]],
          },
        ],
      },
    ],
  };
  const {
    circuit: compiled,
    tight,
    polished,
  } = realizeHierarchicalBlocksCandidateV2(ir, blueprint, []);
  const fixed = document.instances.find(({ id }) => id === "M1")!.placement;
  expect(tight.placements.get("M1")).toEqual(fixed);
  expect(polished.placements.get("M1")).toEqual(fixed);
  for (const [left, right] of [
    ["M1", "M2"],
    ["M3", "M4"],
  ] as const) {
    expect(tight.placements.get(left)!.position.y).toBe(
      tight.placements.get(right)!.position.y,
    );
    expect(tight.placements.get(left)!.position.x).toBeLessThan(
      tight.placements.get(right)!.position.x,
    );
  }
  const routed = routeLayoutV2(compiled, tight, resolver, options);
  const emitted = emitAndPolishLayoutV2(
    compiled,
    routed,
    resolver,
    options,
    captureMarkerAnchorsV2(document, resolver),
  );
  expect(emitted?.gate0).toMatchObject({ ok: true, reasons: [] });
  expect(
    emitted?.finalDocument.instances.find(({ id }) => id === "M1")?.placement,
  ).toEqual(fixed);
});
