import {
  createEmptyProject,
  SchematicDocumentSchema,
  type SchematicDocument,
} from "@icm/model";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { describe, expect, it } from "vitest";
import { compileCircuitV2 } from "../src/v2/motif-compiler.js";
import { generatePlacementCandidatesV2 } from "../src/v2/parametric-placer.js";
import { signalStartsV2 } from "../src/v2/placer-flow.js";
import { generateFunctionalCandidatesV2 } from "../src/v2/placer-functional.js";
import { initialFlowLayouts } from "../src/v2/placer-flow-starts.js";
import {
  contactPlan,
  canSearchSignalFlow,
} from "../src/v2/placer-flow-contacts.js";
import { placementSignatureV2 } from "../src/v2/placer-small-exact.js";
import { circuit } from "./document-fixture.js";
import { cascade, namedPorts } from "./v2-search-fixtures.js";

const resolver = createProjectSymbolResolver(
  createEmptyProject("flow", "Signal flow"),
  builtInSymbols,
);
const options = { search: { seed: 1, evaluations: 2 } };

function compile(document: SchematicDocument) {
  SchematicDocumentSchema.parse(document);
  const result = compileCircuitV2(document, resolver, options);
  if ("error" in result) throw new Error(result.error.message);
  return result;
}

// Two mirrored loads, a shared tail reference and local capacitive returns.
// Every stage has an obvious left/right pair, even without user positions.
function differentialChain(bipolar: boolean) {
  const parts: Record<string, string> = {
    v: "vdd-port",
    zero: "ground",
    inputA: "port",
    inputB: "port",
    bias: "resistor",
  };
  const nets: Record<string, string[]> = {
    power: ["v.P", "bias.1"],
    common: ["zero.0"],
    inA: ["inputA.P"],
    inB: ["inputB.P"],
    ref: ["bias.2"],
  };
  const [n, p, s, g, d] = bipolar
    ? (["npn", "pnp", "E", "B", "C"] as const)
    : (["nmos", "pmos", "S", "G", "D"] as const);
  function transistor(
    id: string,
    kind: string,
    source: string,
    control: string,
    drain: string,
  ) {
    parts[id] = kind;
    for (const [net, pin] of [
      [source, s],
      [control, g],
      [drain, d],
    ] as const)
      (nets[net] ??= []).push(`${id}.${pin}`);
  }
  transistor("set", n, "common", "ref", "ref");
  for (const i of [0, 1]) {
    transistor("tail" + i, n, "common", "ref", "shared" + i);
    for (const side of ["A", "B"]) {
      const prev = i ? "out0" + side : "in" + side,
        out = "out" + i + side;
      transistor("signal" + i + side, n, "shared" + i, prev, out);
      transistor("load" + i + side, p, "power", "out" + i + "A", out);
      if (i) {
        const cap = "feedback" + i + side;
        parts[cap] = "capacitor";
        nets[prev]!.push(cap + ".1");
        nets[out]!.push(cap + ".2");
      }
    }
  }
  for (const side of ["A", "B"]) {
    parts["output" + side] = "port-filled";
    nets["out1" + side]!.push("output" + side + ".P");
  }
  return namedPorts(circuit(parts, nets), [
    ["inA", "input", "inputA"],
    ["inB", "input", "inputB"],
    ["out1A", "output", "outputA"],
    ["out1B", "output", "outputB"],
  ]);
}

describe("signal path starts", () => {
  it("does not let a tried contact layout tighten the original functional cutoff", () => {
    const ir = compile(cascade(4));
    const wide = { search: { seed: 1, evaluations: 4 } };
    const [first, second] = generateFunctionalCandidatesV2(ir, wide, []);
    if (!first || !second) throw Error("expected two independent floorplans");
    const seen = { ...first, tag: "signal-contacts", proxyEnergy: -1_000_000 };
    const choices = generateFunctionalCandidatesV2(ir, options, [], [], seen);
    expect(generateFunctionalCandidatesV2(ir, options, [], [seen])).toEqual([]);
    expect(choices).toEqual([second]);
  });

  it("skips the strip search on a shared stage axis", () => {
    const ir = compile(differentialChain(false));
    const primary = generatePlacementCandidatesV2(ir, options);
    expect(signalStartsV2(ir, options, primary).length).toBeGreaterThan(0);
    const owner = ir.stages[0]!.id;
    const sharedStageAxes = new Map(
      ir.stages.slice(0, 2).map((s) => [s.id, owner]),
    );
    expect(
      canSearchSignalFlow({ ...ir, sharedStageAxes }, options, primary[0]),
    ).toBe(false);
    expect(
      signalStartsV2({ ...ir, sharedStageAxes }, options, primary),
    ).toEqual([]);
  }, 15_000);

  it("limits visible contacts per physical tree before searching stage orders", () => {
    const allowed = compile(cascade(31));
    const crowded = compile(cascade(32));
    expect(canSearchSignalFlow(allowed, options)).toBe(true);
    expect(canSearchSignalFlow(crowded, options)).toBe(false);
  });

  it("checks the selected primary, not an earlier marker trial", () => {
    const ir = compile(differentialChain(false));
    const primary = generatePlacementCandidatesV2(ir, options);
    const selected = primary[0]!;
    const earlier = {
      ...selected,
      addedMarkers: [
        {
          id: "extra-ground",
          symbolId: "ground" as const,
          netId: "common",
          hostInstanceId: "set",
          hostPinName: "S",
          placement: selected.placements.get("zero")!,
        },
      ],
    };
    const expected = signalStartsV2(ir, options, primary);
    expect(expected.length).toBeGreaterThan(0);
    expect(
      signalStartsV2(ir, options, [earlier, ...primary], selected),
    ).toEqual(expected);
    expect(signalStartsV2(ir, options, primary, earlier)).toEqual([]);
  }, 15_000);

  it("uses a separate shunt row shortlist within the original evaluation count", () => {
    const symbols: Record<string, string> = {
      drive: "port",
      v: "vdd-port",
      zero: "ground",
    };
    const nets: Record<string, string[]> = {
      power: ["v.P"],
      low: ["zero.0"],
      input: ["drive.P"],
    };
    let input = "input";
    for (let i = 0; i < 3; i++) {
      const out = "stage" + i;
      symbols["n" + i] = "npn";
      symbols["r" + i] = "resistor";
      symbols["p" + i] = "pnp";
      symbols["c" + i] = "capacitor";
      nets[input]!.push("n" + i + ".B", "c" + i + ".2");
      nets.power!.push("p" + i + ".E");
      nets.low!.push("r" + i + ".2");
      nets["source" + i] = ["n" + i + ".E", "r" + i + ".1"];
      nets[out] = [
        "n" + i + ".C",
        "p" + i + ".B",
        "p" + i + ".C",
        "c" + i + ".1",
      ];
      input = out;
    }
    symbols.read = "port-filled";
    nets[input]!.push("read.P");
    const ir = compile(
      namedPorts(circuit(symbols, nets), [
        ["input", "input", "drive"],
        [input, "output", "read"],
      ]),
    );
    const wide = { search: { seed: 1, evaluations: 12 } };
    const primary = generatePlacementCandidatesV2(ir, wide);
    const first = primary[0]!;
    expect(contactPlan(ir, first, undefined)?.patterns.shunts).toHaveLength(1);
    const starts = (evaluations: number) =>
      initialFlowLayouts(
        ir,
        { search: { seed: 1, evaluations } },
        primary,
        first,
        [],
      ).map(placementSignatureV2);
    const all = starts(12);
    expect(all).toHaveLength(8);
    expect(new Set(all).size).toBe(8);
    expect(starts(4)).toEqual(all.slice(0, 4));
  });

  it.each([false, true])(
    "groups corresponding loads on one return, excluding parallel loads (parallel %s)",
    (parallel) => {
      const ir = compile(
        namedPorts(
          circuit(
            {
              first: "inverter",
              next: "inverter",
              zero: "ground",
              drive: "port",
              a: "resistor",
              b: "resistor",
              other: "resistor",
            },
            {
              low: ["zero.0", "a.2", "b.1", "other.2"],
              input: ["drive.P", "first.A", ...(parallel ? [] : ["other.1"])],
              out: [
                "first.Y",
                "next.A",
                "a.1",
                ...(parallel ? ["other.1"] : []),
              ],
              end: ["next.Y", "b.2"],
            },
          ),
          [["input", "input", "drive"]],
        ),
      );
      const seed = generatePlacementCandidatesV2(ir, options)[0]!;
      for (const [i, id] of ["a", "b", "other"].entries()) {
        const { rotation, mirror } = ir.instances
          .get(id)!
          .poses.find(
            (p) => p.pinOffsets.get(id === "b" ? "1" : "2")?.outward.y === 1,
          )!;
        seed.placements.set(id, {
          rotation,
          mirror,
          position: { x: i * 100, y: 100 },
        });
      }
      const plan = contactPlan(ir, seed, undefined)!;
      expect(
        plan.patterns.shunts.map((row) =>
          row.map((t) => t.body.device.id).sort(),
        ),
      ).toEqual(parallel ? [] : [["a", "b"]]);
    },
  );

  it.each(["resistor", "capacitor"])(
    "distinguishes a through path ending in a %s from a return in the same row",
    (second) => {
      const ir = compile(
        circuit(
          { bridge: "resistor", first: "resistor", second },
          {
            drive: ["bridge.1", "first.1"],
            tap: ["second.1", "first.2"],
            sense: ["bridge.2", "second.2"],
          },
        ),
      );
      const seed = generatePlacementCandidatesV2(ir, options)[0]!;
      for (const [i, id] of ["bridge", "first", "second"].entries()) {
        const { rotation, mirror } = ir.instances
          .get(id)!
          .poses.find((p) => p.pinOffsets.get("1")?.outward.x === -1)!;
        seed.placements.set(id, {
          rotation,
          mirror,
          position: { x: i * 100, y: 0 },
        });
      }
      const plan = contactPlan(ir, seed, undefined)!;
      expect(
        plan.groups.rows.map((row) => row.map((p) => p.device.id)),
      ).toEqual([["first", "second"]]);
    },
  );

  it("can adjust the perimeter around an intact differential stage without moving one leg alone", () => {
    const doc = namedPorts(
      circuit(
        {
          top: "vdd-port",
          zero: "ground",
          current: "current-source",
          left: "nmos",
          right: "nmos",
          loadL: "pmos",
          loadR: "pmos",
          plus: "port",
          minus: "port",
          sense: "port-filled",
        },
        {
          high: ["top.P", "loadL.S", "loadR.S"],
          low: ["zero.0", "current.-"],
          driveL: ["plus.P", "left.G"],
          driveR: ["minus.P", "right.G"],
          common: ["left.S", "right.S", "current.+"],
          bias: ["loadL.D", "left.D", "loadL.G", "loadR.G"],
          out: ["loadR.D", "right.D", "sense.P"],
        },
      ),
      [
        ["driveL", "input", "plus"],
        ["driveR", "input", "minus"],
        ["out", "output", "sense"],
      ],
    );
    const ir = compile(doc);
    const primary = generatePlacementCandidatesV2(ir, options);
    const start = primary[0]!;
    const prior = structuredClone(primary);
    const search = { seed: 1, evaluations: 6 };
    const starts = initialFlowLayouts(ir, { search }, primary, start, []);
    expect(starts.length).toBeGreaterThan(0);
    expect(starts.length).toBeLessThanOrEqual(search.evaluations);
    const expanded = initialFlowLayouts(
      ir,
      { search: { ...search, evaluations: 24 } },
      primary,
      start,
      [],
    ).map(placementSignatureV2);
    expect(expanded.slice(0, starts.length)).toEqual(
      starts.map(placementSignatureV2),
    );
    expect(expanded.length).toBeGreaterThan(16);
    expect(expanded.length).toBeLessThanOrEqual(24);
    expect(new Set(expanded).size).toBe(expanded.length);
    expect(primary).toEqual(prior);
    for (const next of starts) {
      for (const [a, b] of [
        ["left", "right"],
        ["loadL", "loadR"],
      ] as const) {
        const x = next.placements.get(a)!,
          y = next.placements.get(b)!;
        expect(x.position.y).toEqual(y.position.y);
        expect(x.position.x).toBeLessThan(y.position.x);
        expect(x.rotation).toBe(start.placements.get(a)?.rotation);
        expect(y.mirror).toBe(start.placements.get(b)?.mirror);
      }
    }
    for (const cfg of [
      { search: { ...search, evaluations: 2 } },
      { search: { ...search, deadline: Date.now() + 10_000 } },
      { search: { ...search, signal: AbortSignal.abort() } },
      { search, fixedInstanceIds: new Set(["left"]) },
    ])
      expect(initialFlowLayouts(ir, cfg, primary, start, [])).toEqual([]);
  });
  it.each([true, false])(
    "places the bias feed beside the first stage, with both pairs intact (BJT %s)",
    (bipolar) => {
      const doc = differentialChain(bipolar);
      for (const reverse of [false, true]) {
        if (reverse) {
          doc.instances.reverse();
          doc.nets.reverse();
        }
        const ir = compile(doc);
        const primary = generatePlacementCandidatesV2(ir, options);
        const starts = signalStartsV2(ir, options, primary);
        expect(starts.length).toBeGreaterThan(0);
        expect(starts.length).toBeLessThanOrEqual(2);
        const signatures = [...primary, ...starts].map(placementSignatureV2);
        expect(new Set(signatures).size).toBe(signatures.length);
        for (const { placements } of starts) {
          const point = (id: string) => placements.get(id)!.position;
          expect(point("set").x).toBeLessThan(point("signal0A").x);
          expect(point("signal0B").x).toBeLessThan(point("signal1A").x);
          for (const i of [0, 1]) {
            const a = point("signal" + i + "A"),
              b = point("signal" + i + "B");
            expect(a.y).toBe(b.y);
            expect(point("tail" + i).x).toBeGreaterThan(a.x);
            expect(point("tail" + i).x).toBeLessThan(b.x);
          }
        }
      }
    },
    15_000,
  );

  it("does not buy additional routes for quick, timed, cancelled or already covered searches", () => {
    const ir = compile(differentialChain(false));
    const primary = generatePlacementCandidatesV2(ir, options);
    const starts = signalStartsV2(ir, options, primary);
    expect(starts.length).toBeGreaterThan(0);
    expect(signalStartsV2(ir, options, [...primary, ...starts])).toEqual([]);
    for (const search of [
      { evaluations: 0 },
      { evaluations: 1 },
      { deadline: Date.now() + 10_000 },
      { signal: AbortSignal.abort() },
    ])
      expect(
        signalStartsV2(
          ir,
          { search: { ...options.search, ...search } },
          primary,
        ),
      ).toEqual([]);
    expect(signalStartsV2(compile(cascade(1)), options, [])).toEqual([]);
  }, 15_000);
});
