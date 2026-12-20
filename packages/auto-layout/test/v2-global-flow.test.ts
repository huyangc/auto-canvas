import { createEmptyProject, type SchematicDocument } from "@icm/model";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { describe, expect, it } from "vitest";
import { compileCircuitV2 } from "../src/v2/motif-compiler.js";
import { generatePlacementCandidatesV2 } from "../src/v2/parametric-placer.js";
import { signalStartsV2 } from "../src/v2/placer-flow.js";
import { initialFlowLayouts } from "../src/v2/placer-flow-starts.js";
import { contactPlan } from "../src/v2/placer-flow-contacts.js";
import { placementSignatureV2 } from "../src/v2/placer-small-exact.js";
import { circuit } from "./document-fixture.js";
import { cascade, namedPorts } from "./v2-search-fixtures.js";

const resolver = createProjectSymbolResolver(
  createEmptyProject("flow", "Signal flow"),
  builtInSymbols,
);
const options = { search: { seed: 1, evaluations: 2 } };

function compile(document: SchematicDocument) {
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
  it.each([false, true])(
    "groups corresponding loads on one return, excluding parallel loads (parallel %s)",
    (parallel) => {
      const ir = compile(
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
            out: ["first.Y", "next.A", "a.1", ...(parallel ? ["other.1"] : [])],
            end: ["next.Y", "b.2"],
          },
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
  });
});
