import {
  createLabelClearanceContext,
  diagnoseLabelClearance,
  visibleInstanceBounds,
} from "@icm/derived";
import { executeTransaction } from "@icm/edit-engine";
import {
  createEmptyProject,
  createRoutePath,
  type Annotation,
  type Point,
  type SchematicDocument,
} from "@icm/model";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { describe, expect, it } from "vitest";
import { pinPoints } from "../src/geometry.js";
import {
  checkGate0Integrity,
  computeEnergyV2,
  planAutoLayout,
} from "../src/index.js";
import { compileCircuitV2 } from "../src/v2/motif-compiler.js";
import { buildInitialState, mutateTopology } from "../src/v2/placer-stages.js";
import { resolveBiasOrFreeHorizontalSideV2 } from "../src/v2/port-seats.js";
import { circuit } from "./document-fixture.js";

const resolver = createProjectSymbolResolver(
  createEmptyProject("axis-calibration", "Axis calibration"),
  builtInSymbols,
);

function drawWithAxialRouting(
  doc: SchematicDocument,
  fixedInstanceIds?: ReadonlySet<string>,
) {
  const plan = planAutoLayout(doc, resolver, {
    engine: "v2",
    // Netlist presentation routes new wires even when all placements are fixed.
    ...(fixedInstanceIds ? { fixedInstanceIds, presentation: "netlist" } : {}),
    search: { seed: 19, evaluations: 8 },
  });
  expect(
    plan.diagnostics.filter(
      (d) => d.severity === "error" || d.code === "AUTO_LAYOUT_V2_FALLBACK",
    ),
  ).toEqual([]);
  const result = executeTransaction(
    doc,
    {
      transactionId: "draw-axial",
      documentId: doc.id,
      expectedRevision: doc.revision,
      actor: { kind: "agent", id: "axis-test" },
      edits: plan.edits,
    },
    { symbolResolver: resolver },
  );
  expect(result.ok && result.applied).toBe(true);
  expect(checkGate0Integrity(doc, result.document, resolver).ok).toBe(true);
  return result.document;
}

describe("v2 orthogonal pin alignment", () => {
  it("routes a series passive ladder with axial exits and no crossings", () => {
    const doc = circuit(
      {
        source: "voltage-source",
        resistor: "resistor",
        inductor: "inductor-compact",
        capacitor: "capacitor",
        returnMarker: "ground",
      },
      {
        drive: ["source.+", "resistor.1"],
        intermediate: ["resistor.2", "inductor.1"],
        load: ["inductor.2", "capacitor.1"],
        return: ["capacitor.2", "source.-", "returnMarker.0"],
      },
    );
    const layout = drawWithAxialRouting(doc);
    expect(computeEnergyV2(layout, resolver).details).toMatchObject({
      crossings: 0,
      sidewaysDepartures: 0,
    });
  });

  it("keeps a directional amplifier upright when driving a shunt load", () => {
    const doc = circuit(
      {
        inputPort: "port",
        amplifier: "voltage-amplifier",
        outputPort: "port",
        load: "capacitor",
        returnMarker: "ground",
      },
      {
        input: ["inputPort.P", "amplifier.IN"],
        output: ["outputPort.P", "amplifier.OUT", "load.1"],
        return: ["returnMarker.0", "load.2"],
      },
    );
    doc.netlist = {
      name: "shuntLoad",
      formalParameters: [],
      terminals: (["input", "output"] as const).map((direction) => ({
        id: `terminal-${direction}`,
        name: direction,
        netId: direction,
        direction,
        interfaceInstanceIds: [`${direction}Port`],
      })),
    };
    const layout = drawWithAxialRouting(doc);
    expect(
      layout.instances.find((inst) => inst.id === "amplifier")?.placement,
    ).toMatchObject({ rotation: 0, mirror: "none" });
  });

  it("uses one axial L-corner between offset perpendicular pins", () => {
    const doc = circuit(
      { first: "resistor", second: "resistor" },
      { link: ["first.1", "second.1"] },
    );
    doc.instances[0]!.placement = {
      position: { x: 0, y: 0 },
      rotation: 90,
      mirror: "none",
    };
    doc.instances[1]!.placement = {
      position: { x: 120, y: 120 },
      rotation: 0,
      mirror: "none",
    };
    const layout = drawWithAxialRouting(doc, new Set(["first", "second"]));
    expect(computeEnergyV2(layout, resolver).details).toMatchObject({
      crossings: 0,
      sidewaysDepartures: 0,
      bends: 1,
    });
  });
});

function segment(doc: SchematicDocument, netId: string, a: Point, b: Point) {
  const endpoints = [a, b].map((position, index) => {
    const id = `junction-${netId}-${index}`;
    doc.junctions.push({ id, position, netId, role: "branch" });
    return { kind: "junction" as const, junctionId: id };
  });
  doc.routes.push(
    createRoutePath({
      id: `wire-${netId}`,
      netId,
      start: endpoints[0]!,
      end: endpoints[1]!,
      bends: [],
      modes: ["manual"],
    }),
  );
}

describe("v2 Tier 3 calibration", () => {
  it("counts symbol strokes and wires while allowing a label inside a concave MOS pocket", () => {
    const doc = circuit({ device: "nmos" }, { signal: [] });
    doc.instances[0]!.placement = {
      position: { x: 100, y: 100 },
      rotation: 0,
      mirror: "none",
    };
    const label: Annotation = {
      id: "label",
      kind: "instance-label",
      content: { runs: [{ kind: "text", value: "i" }] },
      anchor: { kind: "free", position: { x: 0, y: 0 } },
      alignment: "middle",
      rotation: 0,
      locked: false,
    };
    doc.annotations = [label];
    const ink = createLabelClearanceContext(doc, resolver).measure(
      doc.annotations[0]!,
    ).inkBounds;
    const placeInkCenter = (x: number, y: number) => {
      doc.annotations[0]!.anchor = {
        kind: "free",
        position: {
          x: x - ink.x - ink.width / 2,
          y: y - ink.y - ink.height / 2,
        },
      };
    };
    const coarseCount = () =>
      diagnoseLabelClearance(doc, resolver).filter(
        (d) => d.code === "VISUAL_LABEL_CLEARANCE",
      ).length;
    placeInkCenter(84, 112);
    expect(coarseCount()).toBe(1);
    expect(computeEnergyV2(doc, resolver).details.labelClearance).toBe(0);

    placeInkCenter(90, 102);
    expect(coarseCount()).toBe(1);
    expect(computeEnergyV2(doc, resolver).details.labelClearance).toBe(1);

    placeInkCenter(200, 120);
    segment(doc, "signal", { x: 160, y: 120 }, { x: 240, y: 120 });
    expect(coarseCount()).toBe(1);
    expect(computeEnergyV2(doc, resolver).details.labelClearance).toBe(1);
  });

  it("increases route energy with wire span and preserves energy under uniform grid scaling", () => {
    const energy = (
      steps: number,
      grid: number,
      copies = 1,
      offset: Point = { x: 0, y: 0 },
    ) => {
      const doc = circuit(
        Object.fromEntries(
          Array.from({ length: copies * 2 }, (_, i) => [
            `part-${i}`,
            "resistor",
          ]),
        ),
        Object.fromEntries(
          Array.from({ length: copies }, (_, i) => [
            `net-${i}`,
            [`part-${2 * i}.2`, `part-${2 * i + 1}.1`],
          ]),
        ),
      );
      doc.presentation.grid = grid;
      for (let i = 0; i < copies; i++) {
        const x = offset.x + i * 400;
        const y = offset.y + 30;
        const span = steps * grid;
        doc.instances[2 * i]!.placement = {
          position: { x, y: y - 30 },
          rotation: 0,
          mirror: "none",
        };
        doc.instances[2 * i + 1]!.placement = {
          position: { x, y: y + span + 30 },
          rotation: 0,
          mirror: "none",
        };
        segment(doc, `net-${i}`, { x, y }, { x, y: y + span });
      }
      return computeEnergyV2(doc, resolver);
    };
    const [short, medium, long] = [20, 30, 40].map((steps) =>
      energy(steps, 10),
    );
    expect(short!.details.normalizedDetour).toBe(0);
    expect(medium!.details.normalizedDetour).toBe(0);
    expect(long!.details.normalizedDetour).toBe(0);
    expect(short!.route).toBeLessThan(medium!.route);
    expect(medium!.route).toBeLessThan(long!.route);
    expect(medium!.route - short!.route).toBeCloseTo((10 * 2.5) / 2);
    expect(energy(20, 20).route).toBe(short!.route);
    expect(energy(20, 10, 2).route).toBe(short!.route);
    expect(energy(20, 10, 1, { x: 300, y: -100 }).route).toBe(short!.route);
  });

  it("flags an unforced scenic out-of-bbox signal wraparound above a compact direct crossing", () => {
    const build = (wraparound: boolean) => {
      const doc = circuit(
        {
          rLeft: "resistor",
          rRight: "resistor",
          rTop: "resistor",
          rBot: "resistor",
        },
        {
          hNet: ["rLeft.2", "rRight.1"],
          vNet: ["rTop.2", "rBot.1"],
        },
      );
      doc.instances[0]!.placement = {
        position: { x: 100, y: 200 },
        rotation: 0,
        mirror: "none",
      };
      doc.instances[1]!.placement = {
        position: { x: 300, y: 200 },
        rotation: 0,
        mirror: "none",
      };
      doc.instances[2]!.placement = {
        position: { x: 200, y: 100 },
        rotation: 90,
        mirror: "none",
      };
      doc.instances[3]!.placement = {
        position: { x: 200, y: 300 },
        rotation: 90,
        mirror: "none",
      };
      const ep = (id: string, pin: string) => ({
        kind: "terminal" as const,
        instanceId: id,
        pinName: pin,
      });
      const pinPos = (id: string, pin: string) =>
        pinPoints(doc, resolver).find(
          (p) => p.instanceId === id && p.pinName === pin,
        )!.point;
      doc.routes.push(
        createRoutePath({
          id: "w-v",
          netId: "vNet",
          start: ep("rTop", "2"),
          end: ep("rBot", "1"),
          bends: [],
          modes: ["manual"],
        }),
      );
      const a = pinPos("rLeft", "2");
      const b = pinPos("rRight", "1");
      doc.routes.push(
        createRoutePath({
          id: "w-h",
          netId: "hNet",
          start: ep("rLeft", "2"),
          end: ep("rRight", "1"),
          bends: wraparound
            ? [
                { x: a.x, y: a.y - 120 },
                { x: b.x, y: b.y - 120 },
              ]
            : [],
          modes: wraparound ? ["manual", "manual", "manual"] : ["manual"],
        }),
      );
      return computeEnergyV2(doc, resolver);
    };
    const direct = build(false);
    const wrapped = build(true);
    expect(direct.details.signalCrossings).toBe(1);
    expect(direct.details.envelopeBreaches).toBe(0);
    expect(direct.details.outOfCorridorGrids).toBe(0);
    expect(wrapped.details.signalCrossings).toBe(0);
    expect(wrapped.details.envelopeBreaches).toBe(0);
    expect(wrapped.details.outOfCorridorGrids).toBeGreaterThan(20);
    expect(wrapped.route).toBeGreaterThan(direct.route);
    expect(wrapped.total).toBeGreaterThan(direct.total);
  });

  it("trades off signalCrossings cleanly against corners, sideways departures, corridor excursion, and symmetry abutments", () => {
    const buildBypassVsCross = (
      variant: "cross" | "shortBypass" | "scenicBypass",
    ) => {
      const doc = circuit(
        {
          rLeft: "resistor",
          rRight: "resistor",
          rTop: "resistor",
          rBot: "resistor",
        },
        {
          hNet: ["rLeft.1", "rRight.2"],
          vNet: ["rTop.2", "rBot.1"],
        },
      );
      doc.instances[0]!.placement = {
        position: { x: 100, y: 200 },
        rotation: 90,
        mirror: "none",
      };
      doc.instances[1]!.placement = {
        position: { x: 300, y: 200 },
        rotation: 90,
        mirror: "none",
      };
      doc.instances[2]!.placement = {
        position: { x: 200, y: 170 },
        rotation: 0,
        mirror: "none",
      };
      doc.instances[3]!.placement = {
        position: { x: 200, y: 230 },
        rotation: 0,
        mirror: "none",
      };
      const ep = (id: string, pin: string) => ({
        kind: "terminal" as const,
        instanceId: id,
        pinName: pin,
      });
      const pinPos = (id: string, pin: string) =>
        pinPoints(doc, resolver).find(
          (p) => p.instanceId === id && p.pinName === pin,
        )!.point;
      doc.routes.push(
        createRoutePath({
          id: "w-v",
          netId: "vNet",
          start: ep("rTop", "2"),
          end: ep("rBot", "1"),
          bends: [],
          modes: ["manual"],
        }),
      );
      const a = pinPos("rLeft", "1");
      const b = pinPos("rRight", "2");
      const bends =
        variant === "cross"
          ? []
          : variant === "shortBypass"
            ? [
                { x: a.x, y: a.y - 20 },
                { x: b.x, y: b.y - 20 },
              ]
            : [
                { x: a.x + 20, y: a.y },
                { x: a.x + 20, y: a.y - 80 },
                { x: a.x + 50, y: a.y - 80 },
                { x: a.x + 50, y: a.y - 120 },
                { x: b.x - 50, y: b.y - 120 },
                { x: b.x - 50, y: b.y - 80 },
                { x: b.x - 20, y: b.y - 80 },
                { x: b.x - 20, y: b.y - 160 },
                { x: b.x, y: b.y - 160 },
              ];
      doc.routes.push(
        createRoutePath({
          id: "w-h",
          netId: "hNet",
          start: ep("rLeft", "1"),
          end: ep("rRight", "2"),
          bends,
          modes: Array.from({ length: bends.length + 1 }, () => "manual"),
        }),
      );
      return computeEnergyV2(doc, resolver);
    };
    const eCross = buildBypassVsCross("cross");
    const eShort = buildBypassVsCross("shortBypass");
    const eScenic = buildBypassVsCross("scenicBypass");
    expect(eCross.details.signalCrossings).toBe(1);
    expect(eShort.details.signalCrossings).toBe(0);
    expect(eScenic.details.signalCrossings).toBe(0);
    // Under corner-first calibration (T256), a clean 0-bend crossing beats a
    // 4-corner sideways U-bypass, which in turn beats a scenic wraparound.
    expect(eCross.total).toBeLessThan(eShort.total);
    expect(eShort.total).toBeLessThan(eScenic.total);

    // A tangential turn at a grid-landed pin needs no axial lead-out.
    const makeChannelVsSideways = (sideways: boolean) => {
      const doc = circuit(
        { rA: "resistor", rB: "resistor" },
        { sig: ["rA.2", "rB.1"] },
      );
      doc.instances[0]!.placement = {
        position: { x: 100, y: 100 },
        rotation: 0,
        mirror: "none",
      };
      doc.instances[1]!.placement = {
        position: { x: 200, y: 160 },
        rotation: 0,
        mirror: "none",
      };
      const ep = (id: string, pin: string) => ({
        kind: "terminal" as const,
        instanceId: id,
        pinName: pin,
      });
      const pinPos = (id: string, pin: string) =>
        pinPoints(doc, resolver).find(
          (p) => p.instanceId === id && p.pinName === pin,
        )!.point;
      const pA = pinPos("rA", "2");
      const pB = pinPos("rB", "1");
      const bends = sideways
        ? [{ x: pB.x, y: pA.y }]
        : [
            { x: pA.x, y: pA.y + 10 },
            { x: pB.x, y: pA.y + 10 },
          ];
      doc.routes.push(
        createRoutePath({
          id: "w-s",
          netId: "sig",
          start: ep("rA", "2"),
          end: ep("rB", "1"),
          bends,
          modes: Array.from({ length: bends.length + 1 }, () => "manual"),
        }),
      );
      return computeEnergyV2(doc, resolver);
    };
    const eAxial = makeChannelVsSideways(false);
    const eSide = makeChannelVsSideways(true);
    expect(eAxial.details.sidewaysDepartures).toBe(0);
    expect(eSide.details.sidewaysDepartures).toBe(0);
    expect(eSide.total).toBeLessThanOrEqual(eAxial.total);

    // Rigid translation, 90° rotation, grid scaling, and split/duplicate segment invariance of outOfCorridorGrids
    const buildExcursion = (opts: {
      scale: number;
      dx: number;
      dy: number;
      rotate90: boolean;
      splitDuplicate: boolean;
    }) => {
      const { scale, dx, dy, rotate90, splitDuplicate } = opts;
      const doc = circuit(
        { p1: "port", p2: "port" },
        { sig: ["p1.P", "p2.P"] },
      );
      doc.presentation.grid = 10 * scale;
      const xf = (x: number, y: number): Point => {
        const sx = x * scale;
        const sy = y * scale;
        return rotate90
          ? { x: -sy + dx, y: sx + dy }
          : { x: sx + dx, y: sy + dy };
      };
      doc.instances[0]!.placement = {
        position: xf(100, 120),
        rotation: rotate90 ? 90 : 0,
        mirror: "none",
      };
      doc.instances[1]!.placement = {
        position: xf(200, 80),
        rotation: rotate90 ? 90 : 0,
        mirror: "none",
      };
      const midTopA = xf(120, 180);
      doc.routes.push(
        createRoutePath({
          id: "w-ex",
          netId: "sig",
          start: { kind: "terminal", instanceId: "p1", pinName: "P" },
          end: { kind: "terminal", instanceId: "p2", pinName: "P" },
          bends: [
            xf(100, 180),
            midTopA,
            ...(splitDuplicate ? [xf(160, 180)] : []),
            xf(200, 180),
          ],
          modes: Array.from({ length: splitDuplicate ? 5 : 4 }, () => "manual"),
        }),
      );
      if (splitDuplicate) {
        doc.junctions.push(
          { id: "jd1", netId: "sig", position: midTopA, role: "branch" },
          { id: "jd2", netId: "sig", position: xf(160, 180), role: "branch" },
        );
        doc.routes.push(
          createRoutePath({
            id: "w-dup",
            netId: "sig",
            start: { kind: "junction", junctionId: "jd1" },
            end: { kind: "junction", junctionId: "jd2" },
            bends: [],
            modes: ["manual"],
          }),
        );
      }
      return computeEnergyV2(doc, resolver);
    };
    const exBase = buildExcursion({
      scale: 1,
      dx: 0,
      dy: 0,
      rotate90: false,
      splitDuplicate: false,
    });
    const exTrans = buildExcursion({
      scale: 1,
      dx: 170,
      dy: -90,
      rotate90: false,
      splitDuplicate: false,
    });
    const exRot = buildExcursion({
      scale: 1,
      dx: 0,
      dy: 0,
      rotate90: true,
      splitDuplicate: false,
    });
    const exScaled = buildExcursion({
      scale: 2,
      dx: 0,
      dy: 0,
      rotate90: false,
      splitDuplicate: false,
    });
    const exCheat = buildExcursion({
      scale: 1,
      dx: 0,
      dy: 0,
      rotate90: false,
      splitDuplicate: true,
    });
    expect(exBase.details.outOfCorridorGrids).toBeGreaterThan(2);
    expect(exTrans.details.outOfCorridorGrids).toBeCloseTo(
      exBase.details.outOfCorridorGrids,
      6,
    );
    expect(exRot.details.outOfCorridorGrids).toBeCloseTo(
      exBase.details.outOfCorridorGrids,
      6,
    );
    expect(exScaled.details.outOfCorridorGrids).toBeCloseTo(
      exBase.details.outOfCorridorGrids,
      6,
    );
    expect(exCheat.details.outOfCorridorGrids).toBeCloseTo(
      exBase.details.outOfCorridorGrids,
      6,
    );

    // Symmetrical channel gaps >= 4*grid avoid false collinearAbutments while tight 1*grid gaps flag
    const makeGap = (gap: number) => {
      const d = circuit({}, { a: [], b: [] });
      d.junctions.push(
        { id: "ja1", netId: "a", position: { x: 0, y: 0 }, role: "branch" },
        { id: "ja2", netId: "a", position: { x: 40, y: 40 }, role: "branch" },
        {
          id: "jb1",
          netId: "b",
          position: { x: 40 + gap, y: 40 },
          role: "branch",
        },
        {
          id: "jb2",
          netId: "b",
          position: { x: 80 + gap, y: 0 },
          role: "branch",
        },
      );
      d.routes.push(
        createRoutePath({
          id: "ra",
          netId: "a",
          start: { kind: "junction", junctionId: "ja1" },
          end: { kind: "junction", junctionId: "ja2" },
          bends: [{ x: 0, y: 40 }],
          modes: ["manual", "manual"],
        }),
        createRoutePath({
          id: "rb",
          netId: "b",
          start: { kind: "junction", junctionId: "jb1" },
          end: { kind: "junction", junctionId: "jb2" },
          bends: [{ x: 80 + gap, y: 40 }],
          modes: ["manual", "manual"],
        }),
      );
      return computeEnergyV2(d, resolver).details.collinearAbutments;
    };
    expect(makeGap(10)).toBe(1);
    expect(makeGap(40)).toBe(0);
  });
});

function biasedPair(polarity: "nmos" | "pmos") {
  const lower = polarity === "nmos";
  const [rail, otherRail] = lower ? ["low", "high"] : ["high", "low"];
  const doc = circuit(
    {
      pairA: polarity,
      pairB: polarity,
      tail: polarity,
      reference: polarity,
      loadA: "resistor",
      loadB: "resistor",
      bias: "port",
      inputA: "port",
      inputB: "port",
      groundMarker: "ground",
      supplyMarker: "vdd-port",
    },
    {
      low: ["groundMarker.0"],
      high: ["supplyMarker.P"],
      shared: ["pairA.S", "pairB.S", "tail.D"],
      control: ["reference.D", "reference.G", "tail.G", "bias.P"],
      signalA: ["pairA.G", "inputA.P"],
      signalB: ["pairB.G", "inputB.P"],
      branchA: ["pairA.D", "loadA.1"],
      branchB: ["pairB.D", "loadB.1"],
    },
  );
  const connect = (id: string, ...pins: string[]) => {
    doc.nets
      .find((net) => net.id === id)!
      .terminals.push(
        ...pins.map((pin) => {
          const [instanceId, pinName] = pin.split(".");
          return { instanceId: instanceId!, pinName: pinName! };
        }),
      );
  };
  connect(rail, "reference.S", "tail.S");
  connect(otherRail, "loadA.2", "loadB.2");
  doc.mosBulkDefaults = { nmosNetId: "low", pmosNetId: "high" };
  doc.netlist = {
    name: "biasedPair",
    formalParameters: [],
    terminals: [
      {
        id: "bias-terminal",
        name: "referenceCurrent",
        netId: "control",
        direction: "passive",
        interfaceInstanceIds: ["bias"],
      },
      {
        id: "input-a",
        name: "inputA",
        netId: "signalA",
        direction: "input",
        interfaceInstanceIds: ["inputA"],
      },
      {
        id: "input-b",
        name: "inputB",
        netId: "signalB",
        direction: "input",
        interfaceInstanceIds: ["inputB"],
      },
    ],
  };
  return doc;
}

describe("v2 conducting symmetry axis", () => {
  it("chooses either bias boundary and can propose the opposite side during search", () => {
    const doc = biasedPair("nmos");
    const ir = compileCircuitV2(doc, resolver, { engine: "v2" });
    if ("error" in ir) throw new Error(JSON.stringify(ir.error));
    const bias = ir.instances.get("bias")!;
    const envelope = { minX: 0, maxX: 300 };
    expect(
      resolveBiasOrFreeHorizontalSideV2(ir, bias, 100, envelope, "right"),
    ).toBe("left");
    expect(
      resolveBiasOrFreeHorizontalSideV2(ir, bias, 200, envelope, "left"),
    ).toBe("right");

    const state = buildInitialState(ir, "flow");
    const mutated = mutateTopology(ir, state, () => 0.9);
    expect(state.flippedHorizontalPorts.size).toBe(0);
    expect([...mutated.flippedHorizontalPorts]).toEqual([bias.id]);

    doc.netlist!.terminals[0]!.direction = "output";
    const outputIR = compileCircuitV2(doc, resolver, { engine: "v2" });
    if ("error" in outputIR) throw new Error(JSON.stringify(outputIR.error));
    expect(outputIR.nets.get("control")?.role).toBe("output");
    expect(
      resolveBiasOrFreeHorizontalSideV2(
        outputIR,
        outputIR.instances.get(bias.id)!,
        100,
        envelope,
        "left",
      ),
    ).toBe("right");
  });

  it.each(["nmos", "pmos"] as const)(
    "seats a mirror-driven %s tail on the conducting axis",
    (polarity) => {
      const doc = biasedPair(polarity);
      const options = {
        engine: "v2",
        search: { seed: 19, evaluations: 8 },
      } as const;
      const ir = compileCircuitV2(doc, resolver, options);
      if ("error" in ir) throw new Error(JSON.stringify(ir.error));
      expect(
        ir.stages.find((stage) =>
          stage.symmetry?.pairs.some((pair) => pair.includes("pairA")),
        )?.symmetry?.axis,
      ).toContain("tail");
      expect(
        ir.stages.flatMap((stage) => stage.symmetry?.axis ?? []),
      ).not.toContain("reference");
      expect(ir.nets.get("control")?.role).toBe("input");

      const plan = planAutoLayout(doc, resolver, options);
      expect(
        plan.diagnostics.filter(
          (d) => d.severity === "error" || d.code === "AUTO_LAYOUT_V2_FALLBACK",
        ),
      ).toEqual([]);
      const result = executeTransaction(
        doc,
        {
          transactionId: "draw-pair",
          documentId: doc.id,
          expectedRevision: doc.revision,
          actor: { kind: "agent", id: "axis-test" },
          edits: plan.edits,
        },
        { symbolResolver: resolver },
      );
      expect(result.ok && result.applied).toBe(true);
      const layout = result.document;
      expect(checkGate0Integrity(doc, layout, resolver).ok).toBe(true);
      expect(computeEnergyV2(layout, resolver).details).toMatchObject({
        symmetryViolations: 0,
        crossings: 0,
        potentialInversions: 0,
        transistorOrientationViolations: 0,
      });

      const offAxis = structuredClone(layout);
      offAxis.instances.find(
        (instance) => instance.id === "tail",
      )!.placement!.position.x += 100;
      expect(
        computeEnergyV2(offAxis, resolver).details.symmetryViolations,
      ).toBe(1);

      const pins = pinPoints(layout, resolver);
      const pin = (id: string, name: string) =>
        pins.find((p) => p.instanceId === id && p.pinName === name)!.point;
      const axisX = (pin("pairA", "S").x + pin("pairB", "S").x) / 2;
      const drain = pin("tail", "D");
      expect(drain.x).toBe(axisX);
      expect(pin("tail", "S").x).toBe(axisX);
      if (polarity === "pmos") {
        expect(drain.y).toBeLessThan(
          Math.min(pin("pairA", "S").y, pin("pairB", "S").y),
        );
        return;
      }
      expect(drain.y).toBeGreaterThan(
        Math.max(pin("pairA", "S").y, pin("pairB", "S").y),
      );
      expect(pin("reference", "G").y).toBe(pin("tail", "G").y);
      const boxes = new Map(
        visibleInstanceBounds(layout, resolver).map(({ id, bounds }) => [
          id,
          bounds,
        ]),
      );
      const reference = boxes.get("reference")!;
      const pairLeft = Math.min(boxes.get("pairA")!.x, boxes.get("pairB")!.x);
      const pairBottom = Math.max(
        ...["pairA", "pairB"].map(
          (id) => boxes.get(id)!.y + boxes.get(id)!.height,
        ),
      );
      expect(reference.y).toBeGreaterThan(pairBottom + doc.presentation.grid);
      expect(reference.x).toBeGreaterThan(pairLeft - reference.width);
      expect(pin("bias", "P").x).toBeLessThan(Math.min(reference.x, pairLeft));
      expect(reference.x - pin("bias", "P").x).toBeLessThanOrEqual(
        8 * doc.presentation.grid,
      );
    },
    15_000,
  );

  it("seats differential inputs symmetrically and bias beside mirror diode under single-ended directed output", () => {
    const doc = circuit(
      {
        pairA: "nmos",
        pairB: "nmos",
        loadA: "pmos",
        loadB: "pmos",
        tail: "nmos",
        reference: "nmos",
        bias: "port",
        inputA: "port",
        inputB: "port",
        outPort: "port",
        groundMarker: "ground",
        supplyMarker: "vdd-port",
      },
      {
        low: ["groundMarker.0", "tail.S", "reference.S"],
        high: ["supplyMarker.P", "loadA.S", "loadB.S"],
        shared: ["pairA.S", "pairB.S", "tail.D"],
        control: ["reference.D", "reference.G", "tail.G", "bias.P"],
        signalA: ["pairA.G", "inputA.P"],
        signalB: ["pairB.G", "inputB.P"],
        mirrorNode: ["pairA.D", "loadA.D", "loadA.G", "loadB.G"],
        outNet: ["pairB.D", "loadB.D", "outPort.P"],
      },
    );
    doc.mosBulkDefaults = { nmosNetId: "low", pmosNetId: "high" };
    doc.netlist = {
      name: "singleEndedDiffAmp",
      formalParameters: [],
      terminals: [
        {
          id: "t-bias",
          name: "ib",
          netId: "control",
          direction: "input",
          interfaceInstanceIds: ["bias"],
        },
        {
          id: "t-ina",
          name: "ina",
          netId: "signalA",
          direction: "input",
          interfaceInstanceIds: ["inputA"],
        },
        {
          id: "t-inb",
          name: "inb",
          netId: "signalB",
          direction: "input",
          interfaceInstanceIds: ["inputB"],
        },
        {
          id: "t-out",
          name: "out",
          netId: "outNet",
          direction: "output",
          interfaceInstanceIds: ["outPort"],
        },
      ],
    };

    const plan = planAutoLayout(doc, resolver, {
      engine: "v2",
      search: { seed: 1, evaluations: 16 },
    });
    expect(
      plan.diagnostics.filter(
        (d) => d.severity === "error" || d.code === "AUTO_LAYOUT_V2_FALLBACK",
      ),
    ).toEqual([]);
    const result = executeTransaction(
      doc,
      {
        transactionId: "draw-single-ended",
        documentId: doc.id,
        expectedRevision: doc.revision,
        actor: { kind: "agent", id: "axis-test" },
        edits: plan.edits,
      },
      { symbolResolver: resolver },
    );
    expect(result.ok && result.applied).toBe(true);
    const layout = result.document;
    expect(checkGate0Integrity(doc, layout, resolver).ok).toBe(true);
    expect(computeEnergyV2(layout, resolver).details).toMatchObject({
      symmetryViolations: 0,
      crossings: 0,
      potentialInversions: 0,
      transistorOrientationViolations: 0,
    });

    const pins = pinPoints(layout, resolver);
    const pin = (id: string, name: string) =>
      pins.find((p) => p.instanceId === id && p.pinName === name)!.point;
    const axisX = (pin("pairA", "S").x + pin("pairB", "S").x) / 2;
    expect(pin("tail", "D").x).toBe(axisX);
    expect(pin("inputA", "P").x).toBeLessThan(pin("pairA", "G").x);
    expect(pin("inputB", "P").x).toBeGreaterThan(pin("pairB", "G").x);
    expect(pin("outPort", "P").x).toBeGreaterThan(axisX);
    expect(pin("bias", "P").x).toBeLessThan(pin("reference", "G").x);
  }, 15_000);
});
