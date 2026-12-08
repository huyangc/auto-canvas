import { visibleInstanceBounds } from "@icm/derived";
import type { SchematicDocument } from "@icm/model";
import { expect, it } from "vitest";
import { draftingBounds } from "../src/geometry.js";
import { checkGate0Integrity, planAutoLayout } from "../src/index.js";
import { replayEdits } from "../src/transaction.js";
import type { AutoLayoutOptions, AutoLayoutResult } from "../src/types.js";
import { computeCleanupV2 } from "../src/v2/motif-poses.js";
import { planAutoLayoutV2 } from "../src/v2/plan-v2.js";
import { rectsOverlap } from "../src/v2/placer-scoring.js";
import {
  loadDifferentialPairFixture,
  loadLowPassFixture,
} from "./corpus-fixture.js";

const quick = {
  engine: "v2",
  search: { seed: 1, evaluations: 0 },
} satisfies AutoLayoutOptions;
const allFixedIds = (document: SchematicDocument) =>
  new Set(document.instances.map(({ id }) => id));
type Resolver = ReturnType<typeof loadLowPassFixture>["resolver"];

function withoutRoutes(document: SchematicDocument, resolver: Resolver) {
  const cleanup = computeCleanupV2(document, resolver);
  if ("error" in cleanup) throw new Error(cleanup.error.message);
  expect(cleanup.cleaned.routes).toEqual([]);
  return cleanup.cleaned;
}

function deliveredNative(
  document: SchematicDocument,
  resolver: Resolver,
  result: AutoLayoutResult,
) {
  expect(
    result.diagnostics.filter(
      ({ severity, code }) =>
        severity === "error" || code === "AUTO_LAYOUT_V2_FALLBACK",
    ),
  ).toEqual([]);
  expect(result.edits.some(({ kind }) => kind === "set_route_path")).toBe(true);
  const replay = replayEdits(document, resolver, result.edits);
  expect(replay.diagnostics).toEqual([]);
  expect(replay.ok).toBe(true);
  const gate = checkGate0Integrity(document, replay.document, resolver);
  expect(gate.reasons).toEqual([]);
  expect(gate.ok).toBe(true);
  return replay.document;
}

it("rejects known and unknown v2 ablations and accepts an empty set", () => {
  const { document, resolver } = loadLowPassFixture();
  for (const id of ["R44", "unknown-rule"]) {
    const plan = () =>
      planAutoLayout(document, resolver, { ...quick, ablate: new Set([id]) });
    expect(plan).toThrow(RangeError);
    expect(plan).toThrow('Rule ablation is not supported for engine: "v2"');
  }
  expect(
    planAutoLayout(document, resolver, { ...quick, ablate: new Set() }),
  ).toEqual(planAutoLayout(document, resolver, quick));
});

it("refuses a fixed instance in the Placement Tray before any fallback", () => {
  const { document, resolver } = loadLowPassFixture();
  const [first, ...others] = document.instances;
  if (!first) throw new Error("Expected a fixture instance");
  const input = {
    ...document,
    instances: [{ ...first, placement: null }, ...others],
  };
  for (const presentation of [undefined, "netlist"] as const) {
    const result = planAutoLayout(input, resolver, {
      ...quick,
      ...(presentation && { presentation }),
      partition: { blocks: [] },
      fixedInstanceIds: new Set([first.id]),
    });
    expect(result.edits).toEqual([]);
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        severity: "error",
        code: "AUTO_LAYOUT_FIXED_UNPLACED",
        rule: "R1",
        message: expect.stringContaining(first.id),
      }),
    ]);
  }
});

it("routes an unrouted RC lowpass with every instance fixed", () => {
  const { document, resolver } = loadLowPassFixture();
  const source = withoutRoutes(document, resolver);
  expect(
    checkGate0Integrity(source, source, resolver).missingConnections,
  ).toBeGreaterThan(0);
  const after = deliveredNative(
    source,
    resolver,
    planAutoLayout(source, resolver, {
      ...quick,
      fixedInstanceIds: allFixedIds(source),
    }),
  );
  expect(after.instances).toEqual(source.instances);
});

it("reroutes an already routed differential pair with every instance fixed", () => {
  const { document, resolver } = loadDifferentialPairFixture();
  expect(document.routes.length).toBeGreaterThan(0);
  expect(checkGate0Integrity(document, document, resolver).ok).toBe(true);
  const result = planAutoLayout(document, resolver, {
    ...quick,
    fixedInstanceIds: allFixedIds(document),
  });
  expect(
    result.edits.some(({ kind }) => kind === "remove_route_geometry"),
  ).toBe(true);
  expect(deliveredNative(document, resolver, result).instances).toEqual(
    document.instances,
  );
});

it("keeps movable instances a grid step clear of directly or indirectly locked drafting", () => {
  const { document, resolver } = loadLowPassFixture();
  const position = { x: 95, y: 170 };
  const rectangle = {
    id: "locked-rectangle",
    kind: "rectangle",
    locked: true,
    zIndex: 0,
    anchor: { kind: "free", position },
    center: position,
    width: 30,
    height: 20,
    rotation: 0,
    lineStyle: "solid",
  } as const;
  for (const lock of ["object", "group", "constraint"] as const) {
    const source: SchematicDocument = {
      ...document,
      drafting: { objects: [{ ...rectangle, locked: lock === "object" }] },
    };
    if (lock === "group") {
      source.layoutGroups = [
        ...document.layoutGroups,
        {
          id: "drafting-owner",
          kind: "custom",
          locked: true,
          objectIds: [rectangle.id],
        },
      ];
    }
    if (lock === "constraint") {
      const companion = {
        ...rectangle,
        id: "other-rectangle",
        locked: false,
        anchor: { kind: "free" as const, position: { x: 900, y: 900 } },
        center: { x: 900, y: 900 },
      };
      source.drafting?.objects.push(companion);
      source.constraints = [
        ...document.constraints,
        {
          id: "drafting-owner",
          kind: "keep-clear",
          locked: true,
          objectIds: [rectangle.id, companion.id],
        },
      ];
    }
    const after = deliveredNative(
      source,
      resolver,
      planAutoLayout(source, resolver, quick),
    );
    expect(after.drafting).toEqual(source.drafting);
    const obstacles = draftingBounds(source, resolver);
    for (const device of visibleInstanceBounds(after, resolver)) {
      expect(
        obstacles.some(({ bounds }) =>
          rectsOverlap(device.bounds, bounds, source.presentation.grid),
        ),
        `${lock} lock clearance for ${device.id}`,
      ).toBe(false);
    }
  }
});

it("checks Gate 0 on both fallback paths and reports replay failures", () => {
  const { document, resolver } = loadLowPassFixture();
  const source = withoutRoutes(document, resolver);
  const routed = planAutoLayout(source, resolver, {
    ...quick,
    fixedInstanceIds: allFixedIds(source),
  });
  for (const options of [
    { ...quick, partition: { blocks: [] } },
    { ...quick, search: { ...quick.search, signal: AbortSignal.abort() } },
  ]) {
    const noEdits = planAutoLayoutV2(source, resolver, options, () => ({
      edits: [],
      groups: [],
      diagnostics: [],
    }));
    expect(noEdits.edits).toEqual([]);
    expect(noEdits.diagnostics).toEqual([
      expect.objectContaining({
        severity: "error",
        code: "AUTO_LAYOUT_RULE_UNSATISFIED",
        message: expect.stringContaining("missingConnections="),
      }),
    ]);
    const rejected = planAutoLayoutV2(source, resolver, options, () => ({
      edits: [{ kind: "remove_route_geometry", routeId: "absent-route" }],
      groups: [],
      diagnostics: [],
    }));
    expect(rejected.edits).toEqual([]);
    expect(rejected.diagnostics).toEqual([
      expect.objectContaining({
        severity: "error",
        code: "AUTO_LAYOUT_RULE_UNSATISFIED",
        message: expect.stringContaining("transaction rejected"),
      }),
    ]);
    const passed = planAutoLayoutV2(source, resolver, options, () => routed);
    expect(passed.edits).toEqual(routed.edits);
    expect(passed.diagnostics).toEqual([
      expect.objectContaining({
        severity: "warning",
        code: "AUTO_LAYOUT_V2_FALLBACK",
      }),
    ]);
  }
});
