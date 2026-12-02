import { createRoutePath } from "@icm/model";
import { builtInSymbols, InMemorySymbolResolver } from "@icm/symbols";
import { describe, expect, it } from "vitest";
import {
  compareReadingTasks,
  readingTaskMetrics,
} from "../src/readability-tasks.js";
import {
  improvesReadability,
  readabilityTerm,
} from "../src/readability-selection.js";
import { circuit } from "./document-fixture.js";

const resolver = new InMemorySymbolResolver(builtInSymbols);
describe("circuit reading tasks", () => {
  it.each(["translated", "rotated", "mirrored"])(
    "finds an intervening device in the %s input pair",
    (pose) => {
      const doc = circuit(
        { foo: "nmos", bar: "nmos", middle: "resistor" },
        {
          tail: ["foo.S", "bar.S"],
          in1: ["foo.G"],
          in2: ["bar.G"],
          out1: ["foo.D"],
          out2: ["bar.D"],
        },
      );
      const point = (x: number, y: number) =>
        pose === "rotated"
          ? { x: 80 - y, y: x + 300 }
          : { x: 80 + (pose === "mirrored" ? -x : x), y: y + 300 };
      for (const [i, inst] of doc.instances.entries()) {
        inst.placement = {
          position: point([-60, 60, 0][i]!, 0),
          rotation: pose === "rotated" ? 90 : 0,
          mirror: pose === "mirrored" ? "horizontal" : "none",
        };
      }
      const blocked = readingTaskMetrics(doc, resolver);
      expect(blocked.pairGrouping).toEqual({ opportunities: 1, violations: 1 });
      doc.instances[2]!.placement!.position = point(0, 80);
      expect(readingTaskMetrics(doc, resolver).pairGrouping).toEqual({
        opportunities: 1,
        violations: 0,
      });
    },
  );

  it.each(["split source", "aliased gates", "aliased rail"])(
    "uses resolved logical connections for a differential pair with %s",
    (scenario) => {
      const doc = circuit(
        { a: "nmos", b: "nmos", supply: "vdd-port" },
        {
          tail: scenario === "split source" ? ["a.S"] : ["a.S", "b.S"],
          other: scenario === "split source" ? ["b.S"] : ["supply.P"],
          inA: ["a.G"],
          inB: ["b.G"],
          outA: ["a.D"],
          outB: ["b.D"],
        },
      );
      const alias =
        scenario === "aliased gates" ? ["inA", "inB"] : ["tail", "other"];
      for (const netId of alias)
        doc.connectivityEvidence.push({
          id: netId,
          kind: "name-claim",
          netId,
          name: "node",
          scope: "local",
          owner: { kind: "net-label", annotationId: "name-" + netId },
        });
      expect(readingTaskMetrics(doc, resolver).pairGrouping.opportunities).toBe(
        scenario === "split source" ? 1 : 0,
      );
    },
  );

  it("follows collinear wire through a tap, and fails when the second leg detours", () => {
    const doc = circuit(
      { up: "nmos", lo: "nmos", tap: "nmos" },
      { branch: ["up.S", "lo.D", "tap.G"] },
    );
    for (const [i, inst] of doc.instances.entries())
      inst.placement = {
        position: { x: i === 2 ? 100 : 0, y: i === 0 ? 0 : 100 },
        rotation: 0,
        mirror: "none",
      };
    const junction = { kind: "junction" as const, junctionId: "j" };
    doc.junctions.push({
      id: "j",
      netId: "branch",
      position: { x: 10, y: 50 },
    });
    const end = { kind: "terminal" as const, instanceId: "lo", pinName: "D" };
    doc.routes.push(
      createRoutePath({
        id: "a",
        netId: "branch",
        start: { kind: "terminal", instanceId: "up", pinName: "S" },
        end: junction,
        bends: [],
        modes: ["manual"],
      }),
      createRoutePath({
        id: "b",
        netId: "branch",
        start: junction,
        end,
        bends: [],
        modes: ["manual"],
      }),
    );
    const straight = readingTaskMetrics(doc, resolver);
    expect(straight.branchTracing).toEqual({ violations: 0, opportunities: 1 });
    doc.routes[1] = createRoutePath({
      id: "b",
      netId: "branch",
      start: junction,
      end,
      bends: [
        { x: 30, y: 50 },
        { x: 30, y: 80 },
      ],
      modes: ["manual", "manual", "manual"],
    });
    // A different branch on this same net has a leg over the entire
    // missing interval, but the continuing wire to the lower transistor turns.
    doc.junctions.push({
      id: "other",
      netId: "branch",
      position: { x: 30, y: 100 },
    });
    doc.routes.push(
      createRoutePath({
        id: "bypass",
        netId: "branch",
        start: junction,
        end: { kind: "junction", junctionId: "other" },
        bends: [{ x: 10, y: 100 }],
        modes: ["manual", "manual"],
      }),
    );
    const bent = readingTaskMetrics(doc, resolver);
    expect(compareReadingTasks(straight, bent)).toBe("worse");
    expect(compareReadingTasks(bent, straight)).toBe("better");
  });

  it("counts all conductors and loads on a named Logical Net and requires a physical trace", () => {
    const doc = circuit(
      { up: "nmos", lo: "nmos", tap: "nmos", cap: "capacitor" },
      { wire: ["up.S", "lo.D"], label: ["tap.G"] },
    );
    for (const [i, part] of doc.instances.entries()) {
      part.placement = {
        position: { x: 0, y: i * 100 },
        rotation: 0,
        mirror: "none",
      };
    }
    for (const netId of ["wire", "label"]) {
      doc.connectivityEvidence.push({
        id: netId,
        kind: "name-claim",
        netId,
        name: "out",
        scope: "local",
        owner: { kind: "net-label", annotationId: "name-" + netId },
      });
    }
    doc.routes.push(
      createRoutePath({
        id: "trace",
        netId: "wire",
        start: { kind: "terminal", instanceId: "up", pinName: "S" },
        end: { kind: "terminal", instanceId: "lo", pinName: "D" },
        bends: [],
        modes: ["manual"],
      }),
    );
    const branch = () => readingTaskMetrics(doc, resolver).branchTracing;
    expect(branch()).toEqual({ opportunities: 1, violations: 0 });
    const remote = doc.nets[1]!.terminals;
    remote.push({ instanceId: "tap", pinName: "D" });
    expect(branch().opportunities).toBe(0);
    remote.pop();
    remote.push({ instanceId: "cap", pinName: "1" });
    expect(branch().opportunities).toBe(0);
    remote.pop();
    remote.push(doc.nets[0]!.terminals.pop()!);
    doc.routes = [];
    expect(branch()).toEqual({ opportunities: 1, violations: 1 });
  });

  it("declines to infer a two-device branch through an additional shunt load", () => {
    const doc = circuit(
      { up: "nmos", lo: "nmos", load: "capacitor" },
      { branch: ["up.S", "lo.D", "load.1"] },
    );
    expect(readingTaskMetrics(doc, resolver).branchTracing.opportunities).toBe(
      0,
    );
  });

  it("declines to guess pair membership on a shared source with three compatible inputs", () => {
    const doc = circuit(
      { one: "nmos", two: "nmos", three: "nmos" },
      {
        common: ["one.S", "two.S", "three.S"],
        a: ["one.G"],
        b: ["two.G"],
        c: ["three.G"],
        x: ["one.D"],
        y: ["two.D"],
        z: ["three.D"],
      },
    );
    expect(readingTaskMetrics(doc, resolver).pairGrouping.opportunities).toBe(
      0,
    );
    expect(readingTaskMetrics(doc, resolver).branchTracing.opportunities).toBe(
      0,
    );
  });

  it("does not waive routing guardrails merely because compacting a drawing improved its frozen score", () => {
    const before = circuit(
      { left: "nmos", right: "nmos", r: "resistor" },
      {
        tail: ["left.S", "right.S"],
        a: ["left.G"],
        b: ["right.G"],
        c: ["left.D"],
        d: ["right.D"],
      },
    );
    for (const [i, part] of before.instances.entries())
      part.placement = {
        position: { x: [0, 120, 1500][i]!, y: 0 },
        rotation: 0,
        mirror: "none",
      };
    const after = structuredClone(before);
    after.instances[2]!.placement!.position.x = 60;
    expect(readabilityTerm(after, resolver)).toBeLessThan(
      readabilityTerm(before, resolver),
    );
    expect(
      compareReadingTasks(
        readingTaskMetrics(before, resolver),
        readingTaskMetrics(after, resolver),
      ),
    ).toBe("worse");
    expect(improvesReadability(before, after, resolver)).toBe(false);
  });

  it("exposes conflicting directions, missing opportunities and ties", () => {
    const counts = (pair: number, branch: number, exposure = 2) => ({
      pairGrouping: { violations: pair, opportunities: exposure },
      branchTracing: { violations: branch, opportunities: exposure },
    });
    expect(compareReadingTasks(counts(1, 0), counts(0, 1))).toBe("trade-off");
    expect(compareReadingTasks(counts(1, 0), counts(1, 0))).toBe("equal");
    expect(compareReadingTasks(counts(1, 0), counts(0, 0, 1))).toBe(
      "insufficient",
    );
    expect(compareReadingTasks(counts(0, 0, 0), counts(0, 0, 0))).toBe(
      "insufficient",
    );
  });
});
