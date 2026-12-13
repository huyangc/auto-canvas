import * as emission from "../src/v2/label-and-emit.js";
import * as postRoute from "../src/v2/post-route-refine.js";
import * as router from "../src/v2/pathfinder-router.js";
import { diagnoseVisualQuality } from "@icm/derived";
import { importSpiceSources } from "@icm/spice";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { expect, it, vi } from "vitest";
import {
  checkGate0Integrity,
  planAutoLayout,
  planAutoLayoutV2,
} from "../src/index.js";
import { netlistPresentation } from "../src/netlist-presentation.js";
import { replayEdits } from "../src/transaction.js";
import type { AutoLayoutResult } from "../src/types.js";

const options = {
  presentation: "netlist" as const,
  search: { evaluations: 2, seed: 1 },
};

// Rotating this cell can place VDD above GND, but moves long pin names
// onto the same short horizontal edge. Translation cannot separate them.
async function divider(pinOrder = "vdd gnd sense output") {
  const path = "divider.sp";
  const pins = pinOrder.split(" ");
  const lines = [
    "* Divider",
    ".subckt tap " + pinOrder,
    "R1 vdd sense 1k",
    "R2 vdd output 1k",
    "R3 vdd gnd 1k",
    ".ends tap",
    "X1 " + pins.map((p) => (p === "gnd" ? "0" : p)).join(" ") + " tap",
    "V1 vdd 0 1.8",
    "R4 sense 0 2k",
    "R5 output 0 2k",
    ".end",
  ];
  const { project } = await importSpiceSources(
    [{ path, bytes: new TextEncoder().encode(lines.join("\n")) }],
    path,
  );
  if (!project) throw new Error("Divider import failed");
  const source = project.documents.find((d) => d.id === project.topDocumentId)!;
  const resolver = createProjectSymbolResolver(project, builtInSymbols);
  return { source, resolver };
}

function missingConnection(): AutoLayoutResult {
  return {
    edits: [],
    groups: [],
    diagnostics: [
      {
        code: "AUTO_LAYOUT_CONNECTION_REFUSED",
        severity: "error",
        rule: "R10",
        message: "Unrouted terminal",
      },
    ],
  };
}

function expectReadable(
  plan: AutoLayoutResult,
  { source, resolver }: Awaited<ReturnType<typeof divider>>,
) {
  expect(
    plan.diagnostics.filter(
      (d) => d.severity === "error" || d.code === "AUTO_LAYOUT_V2_FALLBACK",
    ),
  ).toEqual([]);
  expect(plan.edits.length).toBeGreaterThan(0);
  const applied = replayEdits(source, resolver, plan.edits);
  if (!applied.ok) throw new Error(JSON.stringify(applied.diagnostics));
  const presented = netlistPresentation(source, resolver).document;
  expect(
    checkGate0Integrity(presented, applied.document, resolver).reasons,
  ).toEqual([]);
  expect(
    diagnoseVisualQuality(applied.document, resolver).filter(
      (d) => d.code === "VISUAL_LABEL_OVERLAP",
    ),
  ).toEqual([]);
  expect(applied.document.instances.map((i) => i.symbolId)).toEqual(
    presented.instances.map((i) => i.symbolId),
  );
  expect(applied.document.instances.map((i) => i.documentStyle)).toEqual(
    presented.instances.map((i) => i.documentStyle),
  );
}

it.each(["vdd gnd sense output", "vdd sense output gnd"])(
  "keeps cell pin names readable in the native planner with pins %s",
  async (order) => {
    const input = await divider(order);
    const { source, resolver } = input;
    expectReadable(planAutoLayoutV2(source, resolver, options), input);
  },
);

it.each([0.5, 2])(
  "uses the copied cell's font size for pin names on a canvas at %sx",
  async (fontScale) => {
    const input = await divider();
    const source = structuredClone(input.source);
    source.presentation.styleOverrides = { fontScale };
    source.instances.find((i) => i.id === "X1")!.documentStyle = {
      fontScale: 1,
    };
    const { resolver } = input;
    expectReadable(planAutoLayoutV2(source, resolver, options), {
      source,
      resolver,
    });
  },
);

it("recovers an incomplete fallback without hiding its missing wires", async () => {
  const input = await divider();
  const { source, resolver } = input;
  const fallback = vi.fn(missingConnection);
  const plan = planAutoLayoutV2(source, resolver, options, fallback);
  expect(fallback).toHaveBeenCalledTimes(1);
  expectReadable(plan, input);
});

it("keeps an already valid fallback and its provenance", async () => {
  const { source, resolver } = await divider();
  const legacy = planAutoLayout(source, resolver, { ...options, engine: "v1" });
  const plan = planAutoLayoutV2(source, resolver, options, () => legacy);
  expect(plan.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
  expect(
    plan.diagnostics.some((d) => d.code === "AUTO_LAYOUT_V2_FALLBACK"),
  ).toBe(true);
  expect(plan.edits).toEqual(legacy.edits);
});

it.each(["stop", "quick", "refusal"])(
  "keeps the original failure when recovery is unavailable (%s)",
  async (mode) => {
    const { source, resolver } = await divider();
    const abort = new AbortController();
    const failure = missingConnection();
    if (mode === "refusal")
      failure.diagnostics[0]!.code = "AUTO_LAYOUT_FIXED_UNPLACED";
    const plan = planAutoLayoutV2(
      source,
      resolver,
      {
        ...options,
        search: {
          ...options.search,
          signal: abort.signal,
          evaluations: mode === "quick" ? 0 : 2,
        },
      },
      () => {
        if (mode === "stop") abort.abort();
        return failure;
      },
    );
    expect(plan.diagnostics).toEqual(failure.diagnostics);
    expect(plan.edits).toEqual([]);
  },
);

it("keeps the caller's routing budget for deterministic recovery placements", async () => {
  const input = await divider();
  const { source, resolver } = input;
  const route = vi.spyOn(router, "routeLayoutV2");
  const refine = vi.spyOn(postRoute, "refineRoutedLayoutV2");
  try {
    let initial = 0;
    const plan = planAutoLayoutV2(source, resolver, options, () => {
      initial = route.mock.calls.length;
      return missingConnection();
    });
    expectReadable(plan, input);
    expect(initial).toBeGreaterThan(0);
    const recovery = route.mock.calls.slice(initial);
    expect(recovery.length).toBeGreaterThan(0);
    expect(refine).not.toHaveBeenCalled();
    expect(recovery.length).toBeLessThanOrEqual(2);
    for (const [, , , opts] of recovery)
      expect(opts.search?.evaluations).toBe(options.search.evaluations);
  } finally {
    refine.mockRestore();
    route.mockRestore();
  }
});

it("stops before a second preview when cancelled during recovery emission", async () => {
  const { source, resolver } = await divider();
  const abort = new AbortController();
  const failure = missingConnection();
  const emit = emission.emitAndPolishLayoutV2;
  const previews = vi.spyOn(emission, "emitAndPolishLayoutV2");
  try {
    const plan = planAutoLayoutV2(
      source,
      resolver,
      { ...options, search: { ...options.search, signal: abort.signal } },
      () => {
        previews.mockClear().mockImplementationOnce((...args) => {
          const result = emit(...args);
          abort.abort();
          return result;
        });
        return failure;
      },
    );
    expect(abort.signal.aborted).toBe(true);
    expect(previews).toHaveBeenCalledTimes(1);
    expect(plan.diagnostics).toEqual(failure.diagnostics);
    expect(plan.edits).toEqual([]);
  } finally {
    previews.mockRestore();
  }
});
