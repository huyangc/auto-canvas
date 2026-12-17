import {
  createLabelClearanceContext,
  resolveEndpointConnection,
  resolveVisualAnchor,
  visibleInstanceBounds,
} from "@icm/derived";
import { executeTransaction } from "@icm/edit-engine";
import {
  createEmptyProject,
  plainNameDocument,
  type Instance,
  type SchematicDocument,
} from "@icm/model";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { describe, expect, it } from "vitest";
import {
  checkGate0Integrity,
  computeEnergyV2,
  planAutoLayout,
} from "../src/index.js";
import type { AutoLayoutOptions } from "../src/types.js";
import { circuit } from "./document-fixture.js";

const resolver = createProjectSymbolResolver(
  createEmptyProject("synthetic", "Synthetic"),
  builtInSymbols,
);
const device = (doc: SchematicDocument, id: string) =>
  doc.instances.find((instance) => instance.id === id)!;
const pose = (doc: SchematicDocument, id: string) => device(doc, id).placement!;
const setPose = (
  doc: SchematicDocument,
  id: string,
  x: number,
  y: number,
  rotation: NonNullable<Instance["placement"]>["rotation"] = 0,
) => {
  device(doc, id).placement = { position: { x, y }, rotation, mirror: "none" };
};

function layout(doc: SchematicDocument, options: AutoLayoutOptions = {}) {
  const result = planAutoLayout(doc, resolver, {
    engine: "v2",
    search: { seed: 7, evaluations: 12 },
    ...options,
  });
  expect(
    result.diagnostics.filter(
      ({ severity, code }) =>
        severity === "error" || code === "AUTO_LAYOUT_V2_FALLBACK",
    ),
  ).toEqual([]);
  const tx = executeTransaction(
    doc,
    {
      transactionId: "layout",
      documentId: doc.id,
      expectedRevision: doc.revision,
      actor: { kind: "agent", id: "layout-test" },
      edits: result.edits,
    },
    { symbolResolver: resolver },
  );
  expect(tx.ok).toBe(true);
  const gate = checkGate0Integrity(doc, tx.document, resolver);
  expect(gate.ok, gate.reasons.join(", ")).toBe(true);
  return tx.document;
}

function declareInterface(
  doc: SchematicDocument,
  ...ports: [string, string, "input" | "output" | "inout"][]
) {
  doc.netlist = {
    name: "Synthetic",
    formalParameters: [],
    terminals: ports.map(([instance, netId, direction]) => ({
      id: "cell-" + instance,
      name: netId,
      direction,
      netId,
      interfaceInstanceIds: [instance],
    })),
  };
}

describe("v2 exterior port seats", () => {
  it("keeps directed signal ports and their labels outside the core with no wire or body strikes", () => {
    const doc = circuit(
      {
        input: "port",
        output: "port",
        amp: "nmos",
        pull: "resistor",
        low: "ground",
        high: "vdd-port",
      },
      {
        input_signal: ["input.P", "amp.G"],
        output_signal: ["output.P", "amp.D", "pull.2"],
        vdd: ["high.P", "pull.1"],
        vss: ["low.0", "amp.S"],
      },
    );
    declareInterface(
      doc,
      ["input", "input_signal", "input"],
      ["output", "output_signal", "output"],
    );
    doc.annotations = doc.netlist!.terminals.map(({ id, netId }) => ({
      id: "label-" + id,
      kind: "net-label",
      binding: { kind: "cell-terminal-name", terminalId: id },
      netId,
      anchor: {
        kind: "object",
        objectId: doc.netlist!.terminals.find((terminal) => terminal.id === id)!
          .interfaceInstanceIds[0]!,
        localOffset: { x: 0, y: 0 },
        fallbackPosition: { x: 0, y: 0 },
      },
      rotation: 180,
      alignment: "middle",
      locked: false,
    }));
    const drawn = layout(doc);
    const boxes = new Map(
      visibleInstanceBounds(drawn, resolver).map(({ id, bounds }) => [
        id,
        bounds,
      ]),
    );
    const core = [boxes.get("amp")!, boxes.get("pull")!];
    expect(
      boxes.get("input")!.x + boxes.get("input")!.width,
    ).toBeLessThanOrEqual(Math.min(...core.map(({ x }) => x)));
    expect(boxes.get("output")!.x).toBeGreaterThanOrEqual(
      Math.max(...core.map(({ x, width }) => x + width)),
    );
    const clearance = createLabelClearanceContext(drawn, resolver);
    for (const id of ["label-cell-input", "label-cell-output"]) {
      const label = drawn.annotations.find(
        (annotation) => annotation.id === id,
      )!;
      expect(clearance.findingsAt(label)).toMatchObject({
        struck: [],
        overlapped: [],
      });
    }
  });
});

describe("v2 rail datums", () => {
  it.each([false, true])(
    "aligns exposed rail drops and preserves a blocked seat (blocked=%s)",
    (blocked) => {
      const doc = circuit(
        {
          left: "resistor",
          right: "resistor",
          upLeft: "vdd-port",
          upRight: "vdd-port",
          downLeft: "ground",
          downRight: "ground",
        },
        {
          highA: ["left.1", "upLeft.P"],
          highB: ["right.1", "upRight.P"],
          lowA: ["left.2", "downLeft.0"],
          lowB: ["right.2", "downRight.0"],
        },
      );
      setPose(doc, "left", 0, 0);
      setPose(doc, "right", 240, 100);
      const fixed = new Set(["left", "right"]);
      if (blocked) {
        doc.instances.push({
          id: "obstacle",
          symbolId: "ground",
          placement: null,
        });
        setPose(doc, "obstacle", 0, 150);
        fixed.add("obstacle");
      }
      const drawn = layout(doc, { fixedInstanceIds: fixed });
      const y = (id: string) => pose(drawn, id).position.y;
      expect(y("upLeft")).toBe(y("upRight"));
      if (blocked) expect(y("downLeft")).toBeLessThan(y("downRight"));
      else expect(y("downLeft")).toBe(y("downRight"));
      expect(y("upRight")).toBeLessThan(y("left"));
      expect(y("downLeft")).toBeGreaterThan(y("left"));
      expect(y("downRight")).toBeGreaterThan(y("right"));
    },
  );

  it("places a negative supply interface below its core and the positive supply above it", () => {
    const doc = circuit(
      { load: "resistor", low: "port", high: "vdd-port" },
      {
        vdd: ["load.1", "high.P"],
        vss: ["load.2", "low.P"],
      },
    );
    declareInterface(doc, ["low", "vss", "inout"]);
    const drawn = layout(doc);
    expect(pose(drawn, "low").position.y).toBeGreaterThan(
      pose(drawn, "load").position.y,
    );
    expect(pose(drawn, "high").position.y).toBeLessThan(
      pose(drawn, "load").position.y,
    );
  });
});

describe("v2 stage geometry", () => {
  it("faces independent differential gates outward", () => {
    const doc = circuit(
      {
        a: "nmos",
        b: "nmos",
        i: "port",
        j: "port",
        p: "resistor",
        q: "resistor",
        tail: "current-source",
        high: "vdd-port",
        low: "ground",
      },
      {
        a_in: ["i.P", "a.G"],
        b_in: ["j.P", "b.G"],
        a_out: ["a.D", "p.2"],
        b_out: ["b.D", "q.2"],
        tail_node: ["a.S", "b.S", "tail.+"],
        vdd: ["high.P", "p.1", "q.1"],
        vss: ["low.0", "tail.-"],
      },
    );
    declareInterface(doc, ["i", "a_in", "input"], ["j", "b_in", "input"]);
    const drawn = layout(doc);
    const [left, right] = ["a", "b"].sort(
      (a, b) => pose(drawn, a).position.x - pose(drawn, b).position.x,
    );
    const exit = (id: string) =>
      resolveEndpointConnection(drawn, resolver, {
        kind: "terminal",
        instanceId: id,
        pinName: "G",
      })?.outward;
    expect(exit(left!)).toEqual({ x: -1, y: 0 });
    expect(exit(right!)).toEqual({ x: 1, y: 0 });
  });

  it.each([false, true])(
    "levels repeated gain-device, pull-up and shunt rows with feedback=%s",
    (feedback) => {
      const symbols: Record<string, string> = {
        high: "vdd-port",
        low: "ground",
      };
      const nets: Record<string, string[]> = {
        vdd: ["high.P"],
        vss: ["low.0"],
      };
      for (let index = 0; index < 3; index++) {
        symbols["amp" + index] = "nmos";
        symbols["pull" + index] = "resistor";
        symbols["cap" + index] = "capacitor";
        nets.vdd!.push("pull" + index + ".1");
        nets.vss!.push("amp" + index + ".S", "cap" + index + ".2");
        nets["gain" + index] = [
          "amp" + index + ".D",
          "pull" + index + ".2",
          "cap" + index + ".1",
          ...(index < 2 || feedback
            ? ["amp" + ((index + 1) % 3) + ".G"]
            : ["output.P"]),
        ];
      }
      if (!feedback) {
        symbols.input = symbols.output = "port";
        nets.enter = ["input.P", "amp0.G"];
      }
      const doc = circuit(symbols, nets);
      if (!feedback)
        declareInterface(
          doc,
          ["input", "enter", "input"],
          ["output", "gain2", "output"],
        );
      const drawn = layout(doc);
      const [amp, pull, shunt] = ["amp", "pull", "cap"].map((prefix) =>
        [0, 1, 2].map((index) => pose(drawn, prefix + index).position.y),
      );
      for (const row of [amp!, pull!, shunt!])
        expect(new Set(row).size).toBe(1);
      expect(pull![0]).toBeLessThan(amp![0]!);
      expect(shunt![0]).toBeGreaterThan(amp![0]!);
    },
    15_000,
  );
});

describe("v2 probe anchoring", () => {
  it("holds the source offset to a nearby annotation after the device moves", () => {
    const doc = circuit(
      { load: "resistor", other: "capacitor", probe: "ground" },
      {
        joined: ["load.1", "other.1"],
      },
    );
    setPose(doc, "load", 280, 160);
    setPose(doc, "other", -120, -120);
    setPose(doc, "probe", 360, 220);
    doc.drafting = {
      objects: [
        {
          id: "probe-note",
          kind: "text",
          content: plainNameDocument("+ Vx -"),
          anchor: {
            kind: "object",
            objectId: "load",
            localOffset: { x: 70, y: 60 },
            fallbackPosition: { x: 350, y: 220 },
          },
          alignment: "middle",
          zIndex: 0,
          rotation: 0,
          locked: false,
        },
      ],
    };
    const drawn = layout(doc);
    expect(pose(drawn, "load").position).not.toEqual(
      pose(doc, "load").position,
    );
    const note = drawn.drafting!.objects.find(({ id }) => id === "probe-note")!;
    const point = resolveVisualAnchor(drawn, resolver, note.anchor).position;
    const grid = drawn.presentation.grid;
    expect(pose(drawn, "probe").position).toEqual({
      x: Math.round((point.x + 10) / grid) * grid,
      y: Math.round(point.y / grid) * grid,
    });
    expect(
      drawn.nets.some(({ terminals }) =>
        terminals.some(({ instanceId }) => instanceId === "probe"),
      ),
    ).toBe(false);
  });
});

describe("v2 orientation exemptions", () => {
  it("exempts a horizontal bridge between independent same-polarity source nodes", () => {
    const doc = circuit(
      { left: "nmos", right: "nmos", bridge: "nmos" },
      {
        a: ["left.S", "bridge.D"],
        b: ["right.S", "bridge.S"],
        control: ["bridge.G"],
        inA: ["left.G"],
        inB: ["right.G"],
        outA: ["left.D"],
        outB: ["right.D"],
      },
    );
    setPose(doc, "left", -100, 0);
    setPose(doc, "right", 100, 0);
    setPose(doc, "bridge", 0, 120, 90);
    expect(
      computeEnergyV2(doc, resolver).details.transistorOrientationViolations,
    ).toBe(0);
    doc.nets.find(({ id }) => id === "b")!.terminals[0] = {
      instanceId: "right",
      pinName: "D",
    };
    doc.nets = doc.nets.filter(({ id }) => id !== "outB");
    expect(
      computeEnergyV2(doc, resolver).details.transistorOrientationViolations,
    ).toBe(1);
  });

  it("exempts translated reciprocal gain stages only while they share a horizontal row", () => {
    const doc = circuit(
      { a: "nmos", b: "nmos", low: "ground" },
      {
        left: ["a.D", "b.G"],
        right: ["b.D", "a.G"],
        vss: ["a.S", "b.S", "low.0"],
      },
    );
    setPose(doc, "a", 0, 0);
    setPose(doc, "b", 180, 20);
    setPose(doc, "low", 90, 180);
    expect(computeEnergyV2(doc, resolver).details.symmetryViolations).toBe(0);
    pose(doc, "b").position.y += 40;
    expect(
      computeEnergyV2(doc, resolver).details.symmetryViolations,
    ).toBeGreaterThan(0);
  });
});
