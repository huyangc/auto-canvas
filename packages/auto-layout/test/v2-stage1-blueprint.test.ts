import { createEmptyProject } from "@icm/model";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { describe, expect, it, vi } from "vitest";
import {
  applyStage1BlueprintV2,
  buildDirectBlueprintStateV2,
  buildStage1BlueprintPromptV2,
  checkGate0Integrity,
  compareEnergyV2,
  computeEnergyV2,
  extractStage1NetlistV2,
  parseAndValidateStage1BlueprintV2,
  planAutoLayoutV2,
  planAutoLayoutV2WithLlm,
  type Stage1BlueprintV2,
} from "../src/index.js";
import { replayEdits } from "../src/transaction.js";
import { compileCircuitV2 } from "../src/v2/motif-compiler.js";
import { realizeCoordinatesV2 } from "../src/v2/parametric-placer.js";
import { loadDifferentialPairFixture } from "./corpus-fixture.js";
import { circuit } from "./document-fixture.js";

const resolver = createProjectSymbolResolver(
  createEmptyProject("blueprint", "Blueprint layout"),
  builtInSymbols,
);
const quick = { search: { seed: 1, evaluations: 0 } };
const symmetric = {
  kind: "symmetric",
  leftColumns: [["left"]],
  rightColumns: [["right"]],
  axis: ["tail"],
  pairs: [["left", "right"]],
} satisfies Stage1BlueprintV2["stages"][number];
const blueprint = {
  stages: [symmetric, { kind: "column", members: ["load"] }],
  bandCount: 2,
  bandSplitIndex: 1,
  preferredAxis: { load: "vertical" },
  rationale: "Keep the common tail centered.",
} satisfies Stage1BlueprintV2;
const expected = ["left", "right", "tail", "load"];

describe("Stage-1 blueprint validation", () => {
  it("accepts objects, JSON strings, and fenced JSON", () => {
    const json = JSON.stringify(blueprint);
    for (const input of [blueprint, json, `\n\`\`\`json\n${json}\n\`\`\`\n`]) {
      expect(parseAndValidateStage1BlueprintV2(input, expected)).toEqual(
        blueprint,
      );
    }
  });

  it.each([
    ["malformed JSON", "{"],
    ["missing device", { stages: [symmetric] }],
    [
      "unknown device",
      { stages: [symmetric, { kind: "column", members: ["extra"] }] },
    ],
    [
      "repeated device",
      { stages: [symmetric, { kind: "column", members: ["tail", "load"] }] },
    ],
    [
      "axis member on one side",
      {
        ...blueprint,
        stages: [{ ...symmetric, axis: ["tail", "left"] }, blueprint.stages[1]],
      },
    ],
    [
      "pair sides reversed",
      {
        ...blueprint,
        stages: [
          { ...symmetric, pairs: [["right", "left"]] },
          blueprint.stages[1],
        ],
      },
    ],
    [
      "pair with axis member",
      {
        ...blueprint,
        stages: [
          { ...symmetric, pairs: [["left", "tail"]] },
          blueprint.stages[1],
        ],
      },
    ],
    [
      "a column paired with two different columns",
      {
        stages: [
          {
            kind: "symmetric",
            leftColumns: [["left", "tail"]],
            rightColumns: [["right"], ["load"]],
            axis: [],
            pairs: [
              ["left", "right"],
              ["tail", "load"],
            ],
          },
        ],
      },
    ],
    [
      "repeated pair",
      {
        ...blueprint,
        stages: [
          { ...symmetric, pairs: [...symmetric.pairs, ...symmetric.pairs] },
          blueprint.stages[1],
        ],
      },
    ],
    [
      "empty side column",
      {
        ...blueprint,
        stages: [
          { ...symmetric, leftColumns: [[], ["left"]] },
          blueprint.stages[1],
        ],
      },
    ],
    [
      "empty stage",
      {
        ...blueprint,
        stages: [...blueprint.stages, { kind: "column", members: [] }],
      },
    ],
    ["split at end", { ...blueprint, bandSplitIndex: 2 }],
    ["split in one band", { ...blueprint, bandCount: 1 }],
    ["fractional split", { ...blueprint, bandSplitIndex: 0.5 }],
    ["bad axis hint", { ...blueprint, preferredAxis: { load: "diagonal" } }],
    [
      "unknown axis hint target",
      { ...blueprint, preferredAxis: { extra: "vertical" } },
    ],
  ])("rejects %s", (_, input) => {
    expect(() => parseAndValidateStage1BlueprintV2(input, expected)).toThrow();
  });
});

function cycleFixture() {
  const ids = Array.from({ length: 8 }, (_, i) => `r${i}`);
  const document = circuit(
    Object.fromEntries(ids.map((id) => [id, "resistor"])),
    Object.fromEntries(
      ids.map((id, i) => [
        `link-${i}`,
        [`${id}.2`, `${ids[(i + 1) % ids.length]}.1`],
      ]),
    ),
  );
  return { ids, document };
}

it("extracts core pin connectivity and distinct prompts without layout geometry", () => {
  const fixture = loadDifferentialPairFixture();
  const ir = compileCircuitV2(fixture.document, fixture.resolver, quick);
  if ("error" in ir) throw new Error(ir.error.message);
  const netlist = extractStage1NetlistV2(ir, "Five-transistor OTA");
  expect(netlist.title).toBe("Five-transistor OTA");
  expect(netlist.devices.map(({ id }) => id).sort()).toEqual([
    "M1",
    "M2",
    "M3",
    "M4",
    "M5",
  ]);
  const input = netlist.devices.find(({ id }) => id === "M3");
  expect(input).toMatchObject({
    kind: "mos",
    polarity: "n",
    canRotate2Pin: false,
    pins: expect.arrayContaining([
      { name: "G", net: "net-contact-p1", role: "input" },
    ]),
  });
  const hierarchical = buildStage1BlueprintPromptV2(netlist, "hierarchical");
  const flat = buildStage1BlueprintPromptV2(netlist, "flat");
  expect(hierarchical.system).toContain('"kind":"symmetric"');
  expect(flat.system).not.toContain('"kind":"symmetric"');
  expect(JSON.parse(hierarchical.user)).toEqual(netlist);
  expect(flat.user).toBe(hierarchical.user);
});

it("replaces the stage topology and realizes the requested split and two-pin orientation", () => {
  const { document, ids } = cycleFixture();
  const ir = compileCircuitV2(document, resolver, quick);
  if ("error" in ir) throw new Error(ir.error.message);
  expect(
    extractStage1NetlistV2(ir).devices.every(
      ({ canRotate2Pin }) => canRotate2Pin,
    ),
  ).toBe(true);
  const input = parseAndValidateStage1BlueprintV2(
    {
      stages: [
        {
          kind: "symmetric",
          leftColumns: [[ids[0], ids[1]]],
          rightColumns: [[ids[2], ids[3]]],
          pairs: [
            [ids[0], ids[2]],
            [ids[1], ids[3]],
          ],
          axis: [ids[4]],
        },
        { kind: "column", members: [ids[5]] },
        { kind: "column", members: ids.slice(6) },
      ],
      bandCount: 2,
      bandSplitIndex: 1,
      preferredAxis: { [ids[5]!]: "vertical" },
    },
    ids,
  );
  const transformed = applyStage1BlueprintV2(ir, input);
  expect(ir.stages).toHaveLength(1);
  expect(transformed.instances).toBe(ir.instances);
  expect(transformed.nets).toBe(ir.nets);
  expect(transformed.stages.map(({ memberIds }) => memberIds)).toEqual([
    [ids[0], ids[1], ids[4], ids[2], ids[3]],
    [ids[5]],
    ids.slice(6),
  ]);
  expect(transformed.stages[0]?.symmetry).toMatchObject({
    pairs: [
      [ids[0], ids[2]],
      [ids[1], ids[3]],
    ],
    axis: [ids[4]],
  });
  const state = buildDirectBlueprintStateV2(transformed, input);
  expect(state.stageOrder).toEqual([0, 1, 2]);
  expect(state.colOrders).toEqual([[0, 1, 2], [0], [0]]);
  const placement = realizeCoordinatesV2(transformed, state, [], [], true);
  expect(placement.placements.size).toBe(8);
  expect(placement.bandByInstance?.get(ids[4]!)).toBe(0);
  expect(placement.bandByInstance?.get(ids[5]!)).toBe(1);
  const pinPose = ir.instances.get(ids[5]!)?.poses[
    state.poseIndex.get(ids[5]!)!
  ];
  expect(pinPose?.pinOffsets.get("1")?.contact.x).toBe(
    pinPose?.pinOffsets.get("2")?.contact.x,
  );
  expect(pinPose?.pinOffsets.get("1")?.contact.y).not.toBe(
    pinPose?.pinOffsets.get("2")?.contact.y,
  );
  expect(buildDirectBlueprintStateV2(transformed, input, 1)).toMatchObject({
    bandCount: 1,
  });
});

it("keeps the baseline result with no generator, below the threshold, and with all instances fixed", async () => {
  const { document } = cycleFixture();
  const generator = vi.fn(async () => blueprint);
  for (const options of [
    quick,
    { ...quick, llmBlueprint: { generator, minCoreDevices: 9 } },
  ]) {
    expect(await planAutoLayoutV2WithLlm(document, resolver, options)).toEqual(
      planAutoLayoutV2(document, resolver, quick),
    );
  }
  const locked = {
    ...document,
    instances: document.instances.map((instance, i) => ({
      ...instance,
      placement: {
        position: { x: 100 * i, y: 0 },
        rotation: 0 as const,
        mirror: "none" as const,
      },
    })),
  };
  const fixed = {
    ...quick,
    fixedInstanceIds: new Set(locked.instances.map(({ id }) => id)),
  };
  expect(
    await planAutoLayoutV2WithLlm(locked, resolver, {
      ...fixed,
      llmBlueprint: { generator, minCoreDevices: 1 },
    }),
  ).toEqual(planAutoLayoutV2(locked, resolver, fixed));
  expect(generator).not.toHaveBeenCalled();
});

it("starts both styles concurrently and keeps the deterministic layout over a worse blueprint", async () => {
  const { document, ids } = cycleFixture();
  const baseline = planAutoLayoutV2(document, resolver, quick);
  let release!: () => void;
  const flatStarted = new Promise<void>((resolve) => {
    release = resolve;
  });
  const poor = { stages: [{ kind: "column", members: ids }] };
  const result = await planAutoLayoutV2WithLlm(document, resolver, {
    ...quick,
    llmBlueprint: {
      async generator({ style }) {
        if (style === "hierarchical") {
          await flatStarted;
          return poor;
        }
        release();
        return JSON.stringify(poor);
      },
      maxSaCandidates: 1,
    },
  });
  expect(result.blueprintSelection).toMatchObject({ winner: "deterministic" });
  expect(result.edits).toEqual(baseline.edits);
  expect(result.diagnostics).toEqual(baseline.diagnostics);
  const replay = replayEdits(document, resolver, result.edits);
  expect(replay.ok).toBe(true);
  expect(checkGate0Integrity(document, replay.document, resolver).ok).toBe(
    true,
  );
  expect(result.blueprintSelection?.selectedEnergy).toEqual(
    computeEnergyV2(replay.document, resolver),
  );
});

it("selects a strictly better Gate-0-passing SA finalist even if the other style fails", async () => {
  const ids = Array.from({ length: 8 }, (_, i) => `r${i}`);
  const document = circuit(
    Object.fromEntries(ids.map((id) => [id, "resistor"])),
    {
      net0: ["r0.2", "r1.2", "r2.2", "r4.2"],
      net1: ["r3.2", "r4.1"],
      net2: ["r2.1", "r7.1"],
      net3: ["r0.1", "r3.1", "r5.1", "r6.2", "r7.2"],
      net4: ["r1.1", "r5.2", "r6.1"],
    },
  );
  const baseline = planAutoLayoutV2(document, resolver, quick);
  const result = await planAutoLayoutV2WithLlm(document, resolver, {
    ...quick,
    llmBlueprint: {
      maxSaCandidates: 1,
      async generator({ style }) {
        if (style === "hierarchical") throw new Error("Provider unavailable");
        return { stages: ids.map((id) => ({ kind: "column", members: [id] })) };
      },
    },
  });
  const before = replayEdits(document, resolver, baseline.edits);
  const after = replayEdits(document, resolver, result.edits);
  for (const replay of [before, after]) {
    expect(replay.ok).toBe(true);
    expect(checkGate0Integrity(document, replay.document, resolver).ok).toBe(
      true,
    );
  }
  const baselineEnergy = computeEnergyV2(before.document, resolver);
  const selectedEnergy = computeEnergyV2(after.document, resolver);
  expect(compareEnergyV2(selectedEnergy, baselineEnergy)).toBe(-1);
  expect(result.blueprintSelection).toEqual({
    winner: "flat",
    candidate: "sa",
    baselineEnergy,
    selectedEnergy,
  });
  expect(result.diagnostics.at(-1)?.code).toBe(
    "AUTO_LAYOUT_LLM_BLUEPRINT_SKIPPED",
  );
});

it("falls back with per-style warnings when a provider throws or returns an incomplete blueprint", async () => {
  const { document } = cycleFixture();
  const baseline = planAutoLayoutV2(document, resolver, quick);
  const result = await planAutoLayoutV2WithLlm(document, resolver, {
    ...quick,
    llmBlueprint: {
      async generator({ style }) {
        if (style === "hierarchical") throw new Error("Provider unavailable");
        return { stages: [{ kind: "column", members: ["r0"] }] };
      },
    },
  });
  expect(result.edits).toEqual(baseline.edits);
  expect(result.diagnostics.slice(baseline.diagnostics.length)).toMatchObject([
    {
      severity: "warning",
      code: "AUTO_LAYOUT_LLM_BLUEPRINT_SKIPPED",
      message: "hierarchical: Provider unavailable",
    },
    {
      severity: "warning",
      code: "AUTO_LAYOUT_LLM_BLUEPRINT_SKIPPED",
      message: expect.stringContaining("Missing devices"),
    },
  ]);
});

it("falls back at the search deadline even when the generator never settles", async () => {
  vi.useFakeTimers();
  try {
    const { document } = cycleFixture();
    const baseline = planAutoLayoutV2(document, resolver, quick);
    const signals: AbortSignal[] = [];
    const result = planAutoLayoutV2WithLlm(document, resolver, {
      search: { ...quick.search, deadline: Date.now() + 1000 },
      llmBlueprint: {
        styles: ["flat"],
        generator({ signal }) {
          signals.push(signal);
          return new Promise(() => {});
        },
      },
    });
    await vi.advanceTimersByTimeAsync(1000);
    const selected = await result;
    expect(signals).toHaveLength(1);
    expect(signals[0]?.aborted).toBe(true);
    expect(selected.edits).toEqual(baseline.edits);
    expect(selected.diagnostics.at(-1)).toMatchObject({
      code: "AUTO_LAYOUT_LLM_BLUEPRINT_SKIPPED",
      message: "flat: Search deadline expired",
    });
  } finally {
    vi.useRealTimers();
  }
});

it("times out a stalled provider even when no search deadline or signal is supplied", async () => {
  vi.useFakeTimers();
  try {
    const { document } = cycleFixture();
    const baseline = planAutoLayoutV2(document, resolver, quick);
    const signals: AbortSignal[] = [];
    const result = planAutoLayoutV2WithLlm(document, resolver, {
      ...quick,
      llmBlueprint: {
        styles: ["hierarchical", "flat"],
        requestTimeoutMs: 500,
        generator({ style, signal }) {
          signals.push(signal);
          if (style === "hierarchical") return new Promise(() => {});
          return Promise.resolve({
            stages: ["r0", "r1", "r2", "r3", "r4", "r5", "r6", "r7"].map(
              (id) => ({ kind: "column" as const, members: [id] }),
            ),
            bandCount: 1,
          });
        },
      },
    });
    await vi.advanceTimersByTimeAsync(500);
    const selected = await result;
    expect(signals).toHaveLength(2);
    expect(signals[0]?.aborted).toBe(true);
    expect(selected.edits.length).toBeGreaterThan(0);
    expect(selected.diagnostics).toContainEqual(
      expect.objectContaining({
        code: "AUTO_LAYOUT_LLM_BLUEPRINT_SKIPPED",
        message: "hierarchical: Blueprint request timed out",
      }),
    );
    expect(baseline.edits.length).toBeGreaterThan(0);
  } finally {
    vi.useRealTimers();
  }
});

it("rejects two-band or symmetric responses for flat style and unpaired columns in symmetric stages", () => {
  const ids = ["r0", "r1", "r2", "r3"];
  expect(() =>
    parseAndValidateStage1BlueprintV2(
      {
        stages: [
          {
            kind: "symmetric",
            leftColumns: [["r0"]],
            rightColumns: [["r1"]],
            axis: [],
            pairs: [["r0", "r1"]],
          },
          { kind: "column", members: ["r2", "r3"] },
        ],
        bandCount: 2,
        bandSplitIndex: 1,
      },
      ids,
      "flat",
    ),
  ).toThrow(/Flat blueprints/);
  expect(() =>
    parseAndValidateStage1BlueprintV2(
      {
        stages: [
          { kind: "column", members: ["r0", "r1"] },
          { kind: "column", members: ["r2", "r3"] },
        ],
        bandCount: 2,
        bandSplitIndex: 1,
      },
      ids,
      "flat",
    ),
  ).toThrow(/single band/);
  expect(() =>
    parseAndValidateStage1BlueprintV2(
      {
        stages: [
          {
            kind: "symmetric",
            leftColumns: [["r0"], ["r1"]],
            rightColumns: [["r2"]],
            axis: ["r3"],
            pairs: [["r1", "r2"]],
          },
        ],
      },
      ids,
      "hierarchical",
    ),
  ).toThrow(/must be paired/);

  // Frozen reference responses for both flat and hierarchical styles
  const flatRef = parseAndValidateStage1BlueprintV2(
    JSON.stringify({
      stages: [
        { kind: "column", members: ["r0", "r1"] },
        { kind: "column", members: ["r2", "r3"] },
      ],
      bandCount: 1,
      preferredAxis: { r0: "vertical" },
      rationale: "Two left-to-right columns.",
    }),
    ids,
    "flat",
  );
  expect(flatRef.stages).toHaveLength(2);
  const hierRef = parseAndValidateStage1BlueprintV2(
    JSON.stringify({
      stages: [
        {
          kind: "symmetric",
          leftColumns: [["r0"]],
          rightColumns: [["r1"]],
          axis: ["r2"],
          pairs: [["r0", "r1"]],
        },
        { kind: "column", members: ["r3"] },
      ],
      bandCount: 2,
      bandSplitIndex: 1,
      preferredAxis: { r3: "horizontal" },
      rationale: "Mirrored core in upper band with output bridge below.",
    }),
    ids,
    "hierarchical",
  );
  expect(hierRef.stages[0]?.kind).toBe("symmetric");
  expect(hierRef.bandCount).toBe(2);
});
