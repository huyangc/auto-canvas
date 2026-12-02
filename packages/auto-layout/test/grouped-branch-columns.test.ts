import { expect, it } from "vitest";
import { builtInSymbols, InMemorySymbolResolver } from "@icm/symbols";
import { defaultLayoutSearch, planAutoLayout } from "../src/index.js";
import { auditRouting, missingConnections } from "../src/routing-audit.js";
import { equivalentTerminals, preview } from "../src/transaction.js";
import {
  groupedBranchColumns,
  preservesColumnAxes,
} from "../src/grouped-branch-columns.js";
import { pinPoints, placement, withPlacements } from "../src/geometry.js";
import { circuit } from "./document-fixture.js";

const resolver = new InMemorySymbolResolver(builtInSymbols);

function strongArm() {
  return circuit(
    {
      M1: "pmos",
      M2: "pmos",
      M3: "pmos",
      M4: "pmos",
      M6: "pmos",
      M7: "nmos",
      M8: "nmos",
      M9: "nmos",
      M10: "nmos",
      M11: "nmos",
      M12: "pmos",
    },
    {
      clock: ["M3.G", "M4.G", "M6.G", "M11.G", "M12.G"],
      bias: [
        "M1.S",
        "M2.S",
        "M3.S",
        "M4.S",
        "M6.S",
        "M12.S",
        "M1.B",
        "M2.B",
        "M3.B",
        "M4.B",
        "M6.B",
        "M12.B",
      ],
      plus: ["M1.D", "M2.G", "M7.D", "M8.G", "M12.D"],
      minus: ["M1.G", "M2.D", "M3.D", "M7.G", "M8.D"],
      right: ["M4.D", "M8.S", "M9.D"],
      left: ["M6.D", "M7.S", "M10.D"],
      tail: ["M9.S", "M10.S", "M11.D"],
      Vinp: ["M9.G"],
      Vinn: ["M10.G"],
      "0": ["M7.B", "M8.B", "M9.B", "M10.B", "M11.B", "M11.S"],
    },
  );
}

it("keeps the StrongARM input pair together under its two matched latch branches", () => {
  const source = strongArm();
  const plan = planAutoLayout(source, resolver, {
    search: defaultLayoutSearch(source),
  });
  expect(plan.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
  const applied = preview(source, resolver, plan.edits);
  expect(applied.ok).toBe(true);
  if (!applied.ok) return;
  const after = applied.document;
  const pins = pinPoints(after, resolver);
  const contact = (id: string, name: string) =>
    pins.find((p) => p.instanceId === id && p.pinName === name)!.point;
  const audit = auditRouting(after, resolver);
  expect(audit.crossings).toBeLessThanOrEqual(9);
  expect(audit.bends).toBeLessThanOrEqual(7);
  for (const [input, latch] of [
    ["M10", "M7"],
    ["M9", "M8"],
  ] as const) {
    expect(contact(input, "D").x).toBe(contact(latch, "S").x);
    expect(contact(input, "D").y).toBeGreaterThan(contact(latch, "S").y);
  }
  expect(missingConnections(after, resolver)).toBe(0);
  expect(equivalentTerminals(source, after, resolver)).toBe(true);
  expect(audit.unsafeProblems).toEqual([]);
}, 30_000);

it("continues to an independent branch when reseating inputs would shift their axis", () => {
  const latch = strongArm();
  const other = circuit(
    { upper: "pmos", lower: "nmos" },
    { series: ["upper.D", "lower.D"] },
  );
  const placed = {
    ...latch,
    instances: [...latch.instances, ...other.instances],
    nets: [...latch.nets, ...other.nets],
  };
  const seats = new Map(
    placed.instances.map((i, index) => [i.id, placement(100 * index, 0)]),
  );
  // The input pair is centered at 260. The series partners are centered at
  // 270, so that otherwise collision-free matched proposal cannot win.
  seats.set("M7", placement(220, 200));
  seats.set("M8", placement(320, 200));
  seats.set("M10", placement(120, 300));
  seats.set("M9", placement(400, 300));
  seats.set("M11", placement(260, 400));
  seats.set("upper", placement(700, 200));
  seats.set("lower", placement(850, 300));
  const before = withPlacements(placed, seats);
  const columns = groupedBranchColumns(before, resolver);
  expect(columns).toBeDefined();
  const after = withPlacements(before, columns!);
  expect(preservesColumnAxes(before, after, resolver)).toBe(true);
  expect(columns!.get("M9")).toEqual(seats.get("M9"));
  const drains = pinPoints(after, resolver).filter(
    (p) => ["lower", "upper"].includes(p.instanceId) && p.pinName === "D",
  );
  expect(drains).toHaveLength(2);
  expect(drains[0]!.point.x).toBe(drains[1]!.point.x);
});

function separatedBranches(matchedLoads = true) {
  const source = circuit(
    { inA: "nmos", inB: "nmos", loadA: "pmos", loadB: "pmos", tail: "nmos" },
    {
      left: ["inA.D", "loadA.D"],
      right: ["inB.D", "loadB.D"],
      common: ["inA.S", "inB.S", "tail.D"],
      inputA: ["inA.G"],
      inputB: ["inB.G"],
      bias: ["tail.G"],
      rail: ["loadA.S", "loadB.S"],
      loadBias: ["loadA.G", "loadB.G"],
      ground: ["tail.S"],
    },
    matchedLoads ? {} : { loadA: "pfast", loadB: "pslow" },
  );
  return withPlacements(
    source,
    new Map([
      ["inA", placement(200, 100)],
      ["inB", placement(300, 100)],
      ["loadA", placement(0, 0)],
      ["loadB", placement(100, 0)],
      ["tail", placement(240, 200)],
    ]),
  );
}

it("skips a shift that would split the recognized input and load stage", () => {
  expect(groupedBranchColumns(separatedBranches(), resolver)).toBeUndefined();
});

it("translates a complete input stage to align both drains with independent loads", () => {
  const placed = separatedBranches(false);
  const columns = groupedBranchColumns(placed, resolver);
  expect(columns).toBeDefined();
  const final = withPlacements(placed, columns!);
  expect(preservesColumnAxes(placed, final, resolver)).toBe(true);
  const points = pinPoints(final, resolver);
  const drain = (id: string) =>
    points.find((p) => p.instanceId === id && p.pinName === "D")!.point;
  expect(drain("inA").x).toBe(drain("loadA").x);
  expect(drain("inB").x).toBe(drain("loadB").x);
  expect(
    columns!.get("inB")!.position.x - columns!.get("inA")!.position.x,
  ).toBe(100);
  expect(
    columns!.get("loadB")!.position.x - columns!.get("loadA")!.position.x,
  ).toBe(100);
  expect(
    groupedBranchColumns(
      {
        ...placed,
        instances: [...placed.instances].reverse(),
        nets: [...placed.nets].reverse(),
      },
      resolver,
    ),
  ).toEqual(columns);
});

it("keeps a fixed member of a potential branch move at its exact pose", () => {
  const placed = separatedBranches();
  const fixed = placed.instances.find((i) => i.id === "inA")!;
  const plan = planAutoLayout(placed, resolver, {
    search: defaultLayoutSearch(placed),
    fixedInstanceIds: new Set([fixed.id]),
  });
  expect(plan.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
  const applied = preview(placed, resolver, plan.edits);
  expect(applied.ok).toBe(true);
  if (applied.ok)
    expect(
      applied.document.instances.find((i) => i.id === fixed.id)!.placement,
    ).toEqual(fixed.placement);
}, 30_000);

it("preserves each stage axis while allowing a centered pair to change width or row", () => {
  const before = separatedBranches();
  const accepted = (
    first: ReturnType<typeof placement>,
    second: ReturnType<typeof placement>,
  ) =>
    preservesColumnAxes(
      before,
      withPlacements(
        before,
        new Map([
          ["inA", first],
          ["inB", second],
        ]),
      ),
      resolver,
    );
  // Incumbent inputs are at x=200,300 on the same row.
  expect(accepted(placement(220, 200), placement(280, 200))).toBe(true);
  expect(accepted(placement(250, 200), placement(250, 200))).toBe(false);
  expect(accepted(placement(280, 200), placement(220, 200))).toBe(false);
  expect(accepted(placement(220, 200), placement(280, 200, "horizontal"))).toBe(
    false,
  );
  expect(accepted(placement(220, 200), placement(280, 200, "none", 90))).toBe(
    false,
  );
  expect(accepted(placement(220, 200), placement(280, 210))).toBe(false);
  expect(accepted(placement(230, 200), placement(290, 200))).toBe(false);
});
