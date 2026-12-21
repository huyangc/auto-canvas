import {
  createEmptyProject,
  createRoutePath,
  type Point,
  type RouteEndpoint,
  type SchematicDocument,
} from "@icm/model";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { describe, expect, it } from "vitest";
import { placement } from "../src/geometry.js";
import {
  checkGate0Integrity,
  compareEnergyV2,
  computeEnergyV2,
} from "../src/index.js";
import { emitAndPolishLayoutV2 } from "../src/v2/label-and-emit.js";
import { compileCircuitV2 } from "../src/v2/motif-compiler.js";
import { routeLayoutV2 } from "../src/v2/pathfinder-router.js";
import { polishStructuralClarityV2 } from "../src/v2/post-topology-structure.js";
import type { PlacementCandidateV2 } from "../src/v2/types.js";
import { circuit } from "./document-fixture.js";

const resolver = createProjectSymbolResolver(
  createEmptyProject("neon-clarity-eval", "NeonClarityEval"),
  builtInSymbols,
);

const terminal = (instanceId: string, pinName: string): RouteEndpoint => ({
  kind: "terminal",
  instanceId,
  pinName,
});

const junctionEp = (junctionId: string): RouteEndpoint => ({
  kind: "junction",
  junctionId,
});

function manualRoute(
  id: string,
  netId: string,
  start: RouteEndpoint,
  end: RouteEndpoint,
  bends: readonly Point[] = [],
) {
  return createRoutePath({
    id,
    netId,
    start,
    end,
    bends: [...bends],
    modes: Array.from({ length: bends.length + 1 }, () => "manual" as const),
  });
}

function setPlace(
  doc: SchematicDocument,
  id: string,
  x: number,
  y: number,
  rotation: 0 | 90 | 180 | 270 = 0,
  mirror: "none" | "horizontal" = "none",
) {
  const inst = doc.instances.find((item) => item.id === id);
  if (inst) {
    inst.placement = { position: { x, y }, rotation, mirror };
  }
}

describe("T291 Cycle 2 Round 3 Neon-calibrated visual, readability, and structural-clarity evaluation", () => {
  it("scores a row-aligned parallel R||L||C tank strictly better than a vertically staggered tank and adopts row alignment in structural polish", () => {
    const doc = circuit(
      {
        vdd: "vdd-port",
        l1: "inductor-compact",
        r1: "resistor",
        c1: "capacitor",
        m1: "nmos",
        gnd: "ground",
      },
      {
        sup: ["vdd.P", "l1.1", "r1.1", "c1.1"],
        tank: ["l1.2", "r1.2", "c1.2", "m1.D"],
        inG: ["m1.G"],
        ret: ["m1.S", "gnd.0"],
      },
    );
    const options = { search: { seed: 1, evaluations: 8 } };
    const ir = compileCircuitV2(doc, resolver, options);
    if ("error" in ir) throw new Error(ir.error.message);

    const staggeredSeed: PlacementCandidateV2 = {
      placements: new Map([
        ["vdd", placement(210, 40)],
        ["l1", placement(210, 120)],
        ["c1", placement(260, 120)],
        ["r1", placement(160, 190)],
        ["m1", placement(180, 280)],
        ["gnd", placement(190, 360)],
      ]),
      reservedLabelBoxes: [],
      addedMarkers: [],
      proxyEnergy: 0,
      tag: "staggered-rlc",
    };
    const alignedSeed: PlacementCandidateV2 = {
      placements: new Map([
        ["vdd", placement(210, 40)],
        ["r1", placement(160, 120)],
        ["l1", placement(210, 120)],
        ["c1", placement(260, 120)],
        ["m1", placement(180, 280)],
        ["gnd", placement(190, 360)],
      ]),
      reservedLabelBoxes: [],
      addedMarkers: [],
      proxyEnergy: 0,
      tag: "aligned-rlc",
    };

    const emStag = emitAndPolishLayoutV2(
      ir,
      routeLayoutV2(ir, staggeredSeed, resolver, options),
      resolver,
      options,
    );
    const emAlign = emitAndPolishLayoutV2(
      ir,
      routeLayoutV2(ir, alignedSeed, resolver, options),
      resolver,
      options,
    );
    expect(emStag?.gate0.ok).toBe(true);
    expect(emAlign?.gate0.ok).toBe(true);
    if (!emStag || !emAlign) return;

    const eStag = computeEnergyV2(emStag.finalDocument, resolver);
    const eAlign = computeEnergyV2(emAlign.finalDocument, resolver);
    expect(eStag.details.misalignedLoads).toBeGreaterThan(0);
    expect(eAlign.details.misalignedLoads).toBe(0);
    expect(compareEnergyV2(eAlign, eStag)).toBe(-1);

    const polished = polishStructuralClarityV2(
      ir,
      { result: emStag.result, final: emStag.finalDocument },
      resolver,
      options,
      (r) => emitAndPolishLayoutV2(ir, r, resolver, options),
      (o) => ({ result: o.result, final: o.finalDocument }),
      () => false,
    );
    const ePolished = computeEnergyV2(polished.final, resolver);
    expect(ePolished.details.misalignedLoads).toBe(0);
    expect(checkGate0Integrity(doc, polished.final, resolver).reasons).toEqual(
      [],
    );
  });

  it("does not charge collinearAbutments on opposite-direction sibling-pin elbows of the same op-amp while catching real free-end wire abutments", () => {
    const opDoc = circuit(
      {
        x1: "opamp",
        cIn: "capacitor",
        rFb: "resistor",
        gnd: "ground",
        pIn: "port",
        pOut: "port",
      },
      {
        src: ["pIn.P", "cIn.2"],
        inv: ["cIn.1", "x1.IN-", "rFb.1"],
        nonInv: ["x1.IN+", "gnd.0"],
        out: ["x1.OUT", "rFb.2", "pOut.P"],
      },
    );
    setPlace(opDoc, "x1", 200, 200);
    setPlace(opDoc, "cIn", 120, 190, 90);
    setPlace(opDoc, "rFb", 200, 130, 90);
    setPlace(opDoc, "gnd", 140, 260);
    setPlace(opDoc, "pIn", 70, 190);
    setPlace(opDoc, "pOut", 290, 200, 0, "horizontal");
    opDoc.junctions.push({
      id: "j-out",
      netId: "out",
      position: { x: 250, y: 200 },
      role: "branch",
    });
    // At x=140: cIn.1 sits at (140,190) with degree-2 elbow going right to x1.IN-(160,190) and UP to (140,130),
    // while nonInv has degree-2 elbow at (140,210) going right to x1.IN+(160,210) and DOWN to gnd(140,240):
    // gap = 20px <= 25px, both anchored horizontally into sibling pins IN- and IN+ of x1!
    opDoc.routes.push(
      manualRoute("w-pin", "src", terminal("pIn", "P"), terminal("cIn", "2")),
      manualRoute("w-xm", "inv", terminal("cIn", "1"), terminal("x1", "IN-")),
      manualRoute("w-fbl", "inv", terminal("cIn", "1"), terminal("rFb", "1"), [
        { x: 140, y: 130 },
      ]),
      manualRoute(
        "w-xp",
        "nonInv",
        terminal("x1", "IN+"),
        terminal("gnd", "0"),
        [{ x: 140, y: 210 }],
      ),
      manualRoute("w-xo", "out", terminal("x1", "OUT"), junctionEp("j-out")),
      manualRoute("w-po", "out", junctionEp("j-out"), terminal("pOut", "P")),
      manualRoute("w-fbr", "out", terminal("rFb", "2"), junctionEp("j-out"), [
        { x: 250, y: 130 },
      ]),
    );

    const eOp = computeEnergyV2(opDoc, resolver);
    expect(eOp.details.collinearAbutments).toBe(0);

    // Real free-wire collinear abutment between two unrelated resistor bends 20px apart at x=140 must still be caught!
    const badAbut = circuit(
      { r1: "resistor", r2: "resistor", r3: "resistor", r4: "resistor" },
      { a: ["r1.2", "r2.1"], b: ["r3.1", "r4.2"] },
    );
    setPlace(badAbut, "r1", 100, 100);
    setPlace(badAbut, "r2", 220, 170, 90);
    setPlace(badAbut, "r3", 100, 260);
    setPlace(badAbut, "r4", 220, 190, 90);
    badAbut.routes = [
      manualRoute("wa", "a", terminal("r1", "2"), terminal("r2", "1"), [
        { x: 100, y: 140 },
        { x: 140, y: 140 },
        { x: 140, y: 170 },
      ]),
      manualRoute("wb", "b", terminal("r3", "1"), terminal("r4", "2"), [
        { x: 100, y: 220 },
        { x: 140, y: 220 },
        { x: 140, y: 190 },
      ]),
    ];
    expect(computeEnergyV2(badAbut, resolver).details.collinearAbutments).toBe(
      1,
    );
  });

  it("prefers a 0-crossing planar perimeter arch over a 1-crossing direct wire on compact circuits", () => {
    const crossed = circuit(
      {
        rLeft: "resistor",
        rMidTop: "resistor",
        rMidBot: "resistor",
        rRight: "resistor",
      },
      {
        bridge: ["rLeft.1", "rRight.1"],
        midCol: ["rMidTop.2", "rMidBot.1"],
      },
    );
    setPlace(crossed, "rLeft", 150, 210);
    setPlace(crossed, "rMidTop", 200, 160);
    setPlace(crossed, "rMidBot", 200, 230);
    setPlace(crossed, "rRight", 250, 210);
    crossed.routes.push(
      manualRoute(
        "wm",
        "midCol",
        terminal("rMidTop", "2"),
        terminal("rMidBot", "1"),
      ),
      manualRoute(
        "wb",
        "bridge",
        terminal("rLeft", "1"),
        terminal("rRight", "1"),
      ),
    );

    const planarArch = structuredClone(crossed);
    planarArch.routes = [
      manualRoute(
        "wm",
        "midCol",
        terminal("rMidTop", "2"),
        terminal("rMidBot", "1"),
      ),
      manualRoute(
        "wb",
        "bridge",
        terminal("rLeft", "1"),
        terminal("rRight", "1"),
        [
          { x: 150, y: 120 },
          { x: 250, y: 120 },
        ],
      ),
    ];

    const eCrossed = computeEnergyV2(crossed, resolver);
    const ePlanar = computeEnergyV2(planarArch, resolver);
    expect(eCrossed.details.crossings).toBe(1);
    expect(ePlanar.details.crossings).toBe(0);
    expect(compareEnergyV2(ePlanar, eCrossed)).toBe(-1);
  });

  it("prices offCenterPassives, standaloneRightGates, tightSymbolWires, and crowdedJunctions", () => {
    // 1. Off-center feedback resistor vs centered feedback resistor over op-amp
    const makeOpFeedback = (rX: number) => {
      const doc = circuit(
        { x1: "opamp", rFb: "resistor", pIn: "port", pOut: "port" },
        {
          inv: ["pIn.P", "x1.IN-", "rFb.1"],
          out: ["x1.OUT", "rFb.2", "pOut.P"],
          plus: ["x1.IN+"],
        },
      );
      setPlace(doc, "x1", 300, 200);
      setPlace(doc, "rFb", rX, 130, 90);
      setPlace(doc, "pIn", 180, 190);
      setPlace(doc, "pOut", 400, 200, 0, "horizontal");
      doc.junctions.push(
        {
          id: "ji",
          netId: "inv",
          position: { x: 230, y: 190 },
          role: "branch",
        },
        {
          id: "jo",
          netId: "out",
          position: { x: 360, y: 200 },
          role: "branch",
        },
      );
      doc.routes.push(
        manualRoute("wi1", "inv", terminal("pIn", "P"), junctionEp("ji")),
        manualRoute("wi2", "inv", junctionEp("ji"), terminal("x1", "IN-")),
        manualRoute("wi3", "inv", junctionEp("ji"), terminal("rFb", "1"), [
          { x: 230, y: 130 },
        ]),
        manualRoute("wo1", "out", terminal("x1", "OUT"), junctionEp("jo")),
        manualRoute("wo2", "out", junctionEp("jo"), terminal("pOut", "P")),
        manualRoute("wo3", "out", terminal("rFb", "2"), junctionEp("jo"), [
          { x: 360, y: 130 },
        ]),
      );
      return doc;
    };
    const eCentered = computeEnergyV2(makeOpFeedback(300), resolver);
    const eOffCenter = computeEnergyV2(makeOpFeedback(250), resolver);
    expect(eCentered.details.offCenterPassives).toBe(0);
    expect(eOffCenter.details.offCenterPassives).toBe(1);
    expect(compareEnergyV2(eCentered, eOffCenter)).toBe(-1);

    // 2. Standalone MOSFET with backwards right-facing gate vs canonical left-facing gate
    const makeStandaloneMos = (mirror: "none" | "horizontal") => {
      const doc = circuit(
        {
          vdd: "vdd-port",
          rLoad: "resistor",
          m1: "nmos",
          rGate: "resistor",
          gnd: "ground",
        },
        {
          sup: ["vdd.P", "rLoad.1"],
          drain: ["rLoad.2", "m1.D"],
          gate: ["rGate.2", "m1.G"],
          gIn: ["rGate.1"],
          ret: ["m1.S", "gnd.0"],
        },
      );
      setPlace(doc, "vdd", 200, 40);
      setPlace(doc, "rLoad", 200, 110);
      setPlace(doc, "m1", mirror === "none" ? 190 : 210, 210, 0, mirror);
      setPlace(doc, "rGate", 110, 210, 90);
      setPlace(doc, "gnd", 200, 290);
      doc.routes.push(
        manualRoute("w1", "sup", terminal("vdd", "P"), terminal("rLoad", "1")),
        manualRoute("w2", "drain", terminal("rLoad", "2"), terminal("m1", "D")),
        manualRoute("w3", "ret", terminal("m1", "S"), terminal("gnd", "0")),
        manualRoute(
          "w4",
          "gate",
          terminal("rGate", "2"),
          terminal("m1", "G"),
          mirror === "none"
            ? []
            : [
                { x: 130, y: 170 },
                { x: 240, y: 170 },
                { x: 240, y: 210 },
              ],
        ),
      );
      return doc;
    };
    const eGateLeft = computeEnergyV2(makeStandaloneMos("none"), resolver);
    const eGateRight = computeEnergyV2(
      makeStandaloneMos("horizontal"),
      resolver,
    );
    expect(eGateLeft.details.standaloneRightGates).toBe(0);
    expect(eGateRight.details.standaloneRightGates).toBe(1);
    expect(compareEnergyV2(eGateLeft, eGateRight)).toBe(-1);

    // 3. Crowded 1-grid double solder dots vs well-spaced T-junctions + tight foreign-body hugging wire
    const makeDotsAndClearance = (dotStep: number, wireY: number) => {
      const doc = circuit(
        {
          pL: "port",
          pR: "port",
          rA: "resistor",
          rB: "resistor",
          xMid: "inverter",
        },
        {
          bus: ["pL.P", "pR.P", "rA.1", "rB.2"],
          a2: ["rA.2"],
          b1: ["rB.1"],
          xIn: ["xMid.A"],
          xOut: ["xMid.Y"],
        },
      );
      setPlace(doc, "pL", 80, 100);
      setPlace(doc, "pR", 340, 100, 0, "horizontal");
      setPlace(doc, "rA", 180, 200);
      setPlace(doc, "rB", 180 + dotStep, 50);
      // xMid body top is around y = 122 when placed at y = 140 -> wire at y=121 hugs within ~1px!
      setPlace(doc, "xMid", 280, 140);
      doc.junctions.push(
        {
          id: "j1",
          netId: "bus",
          position: { x: 180, y: wireY },
          role: "branch",
        },
        {
          id: "j2",
          netId: "bus",
          position: { x: 180 + dotStep, y: wireY },
          role: "branch",
        },
      );
      doc.routes.push(
        manualRoute("wl", "bus", terminal("pL", "P"), junctionEp("j1"), [
          { x: 80, y: wireY },
        ]),
        manualRoute("wm", "bus", junctionEp("j1"), junctionEp("j2")),
        manualRoute("wr", "bus", junctionEp("j2"), terminal("pR", "P"), [
          { x: 340, y: wireY },
        ]),
        manualRoute("wa", "bus", junctionEp("j1"), terminal("rA", "1")),
        manualRoute("wb", "bus", junctionEp("j2"), terminal("rB", "2")),
      );
      return doc;
    };
    const eCleanBus = computeEnergyV2(makeDotsAndClearance(40, 90), resolver);
    const eCrowdedTight = computeEnergyV2(
      makeDotsAndClearance(10, 121),
      resolver,
    );
    expect(eCleanBus.details.crowdedJunctions).toBe(0);
    expect(eCleanBus.details.tightSymbolWires).toBe(0);
    expect(eCrowdedTight.details.crowdedJunctions).toBe(1);
    expect(eCrowdedTight.details.tightSymbolWires).toBe(1);
    expect(compareEnergyV2(eCleanBus, eCrowdedTight)).toBe(-1);
  });

  it("counts fourWayJunctions per physical Base Net and scopes elevatedGroundMarkers per non-rail connected component", () => {
    // Part A: Two distinct Base Nets joined only by net-label name crossing without a solder dot must have fourWayJunctions = 0
    const splitLogicalCross = circuit(
      { p1: "port", p2: "port", p3: "port", p4: "port" },
      { horizNet: ["p1.P", "p2.P"], vertNet: ["p3.P", "p4.P"] },
    );
    setPlace(splitLogicalCross, "p1", 60, 160);
    setPlace(splitLogicalCross, "p2", 260, 160, 0, "horizontal");
    setPlace(splitLogicalCross, "p3", 160, 60, 90);
    setPlace(splitLogicalCross, "p4", 160, 260, 270);
    splitLogicalCross.connectivityEvidence.push(
      {
        id: "c1",
        kind: "name-claim",
        name: "SHARED_SIG",
        netId: "horizNet",
        scope: "local",
        owner: { kind: "net-label", annotationId: "a1" },
      },
      {
        id: "c2",
        kind: "name-claim",
        name: "SHARED_SIG",
        netId: "vertNet",
        scope: "local",
        owner: { kind: "net-label", annotationId: "a2" },
      },
    );
    splitLogicalCross.routes.push(
      manualRoute("wh", "horizNet", terminal("p1", "P"), terminal("p2", "P")),
      manualRoute("wv", "vertNet", terminal("p3", "P"), terminal("p4", "P")),
    );
    expect(
      computeEnergyV2(splitLogicalCross, resolver).details.fourWayJunctions,
    ).toBe(0);

    // Part B: Two vertically stacked independent non-rail channels in the same column must not mark the upper channel's ground as elevated
    const dualChannel = circuit(
      {
        rTop: "resistor",
        gTop: "ground",
        rBot: "resistor",
        gBot: "ground",
      },
      {
        topSig: ["rTop.1"],
        botSig: ["rBot.1"],
        GND: ["rTop.2", "gTop.0", "rBot.2", "gBot.0"],
      },
    );
    dualChannel.connectivityEvidence.push({
      id: "ev-g",
      kind: "name-claim",
      name: "0",
      netId: "GND",
      scope: "global",
      powerDomain: "ground",
      owner: { kind: "power-marker", objectId: "gTop" },
    });
    setPlace(dualChannel, "rTop", 200, 100);
    setPlace(dualChannel, "gTop", 200, 160);
    setPlace(dualChannel, "rBot", 200, 280);
    setPlace(dualChannel, "gBot", 200, 340);
    dualChannel.routes.push(
      manualRoute("wt", "GND", terminal("rTop", "2"), terminal("gTop", "0")),
      manualRoute("wb", "GND", terminal("rBot", "2"), terminal("gBot", "0")),
    );
    expect(
      computeEnergyV2(dualChannel, resolver).details.elevatedGroundMarkers,
    ).toBe(0);
  });

  it("handles junction-bridged ground trees, per-channel rail sources, port-ended inline passives, subdivided tight wires, and pin-contact solder dots", () => {
    // 1 & 2. Junction-bridged upper ground tree + separate multi-device right channel must not cross-penalize gTop or vLeft
    const multiSheet = circuit(
      {
        vLeft: "vdc",
        rTop1: "resistor",
        rTop2: "resistor",
        gTop: "ground",
        rBot1: "resistor",
        rBot2: "resistor",
        rBot3: "resistor",
        rBot4: "resistor",
        gBot: "ground",
      },
      {
        vddL: ["vLeft.+", "rTop1.1", "rTop2.1"],
        botTop: ["rBot1.1", "rBot2.1", "rBot3.1", "rBot4.1"],
        GND: [
          "vLeft.-",
          "rTop1.2",
          "rTop2.2",
          "gTop.0",
          "rBot1.2",
          "rBot2.2",
          "rBot3.2",
          "rBot4.2",
          "gBot.0",
        ],
      },
    );
    multiSheet.connectivityEvidence.push({
      id: "ev-g-multi",
      kind: "name-claim",
      name: "0",
      netId: "GND",
      scope: "global",
      powerDomain: "ground",
      owner: { kind: "power-marker", objectId: "gTop" },
    });
    setPlace(multiSheet, "vLeft", 160, 100);
    setPlace(multiSheet, "rTop1", 100, 100);
    setPlace(multiSheet, "rTop2", 130, 100);
    setPlace(multiSheet, "gTop", 115, 160);
    setPlace(multiSheet, "rBot1", 115, 290);
    setPlace(multiSheet, "rBot2", 320, 290);
    setPlace(multiSheet, "rBot3", 380, 290);
    setPlace(multiSheet, "rBot4", 440, 290);
    setPlace(multiSheet, "gBot", 320, 350);
    multiSheet.junctions.push({
      id: "jg",
      netId: "GND",
      position: { x: 115, y: 140 },
      role: "branch",
    });
    multiSheet.routes.push(
      manualRoute(
        "wv",
        "vddL",
        terminal("vLeft", "+"),
        terminal("rTop2", "1"),
        [
          { x: 160, y: 70 },
          { x: 130, y: 70 },
        ],
      ),
      manualRoute(
        "wv2",
        "vddL",
        terminal("rTop2", "1"),
        terminal("rTop1", "1"),
        [
          { x: 130, y: 70 },
          { x: 100, y: 70 },
        ],
      ),
      manualRoute("wg1", "GND", terminal("rTop1", "2"), junctionEp("jg"), [
        { x: 100, y: 140 },
      ]),
      manualRoute("wg2", "GND", terminal("rTop2", "2"), junctionEp("jg"), [
        { x: 130, y: 140 },
      ]),
      manualRoute("wg3", "GND", junctionEp("jg"), terminal("vLeft", "-"), [
        { x: 160, y: 140 },
      ]),
      manualRoute("wgm", "GND", junctionEp("jg"), terminal("gTop", "0")),
      manualRoute(
        "wbt",
        "botTop",
        terminal("rBot1", "1"),
        terminal("rBot4", "1"),
        [
          { x: 115, y: 260 },
          { x: 440, y: 260 },
        ],
      ),
      manualRoute(
        "wbt2",
        "botTop",
        terminal("rBot2", "1"),
        terminal("rBot3", "1"),
        [
          { x: 320, y: 260 },
          { x: 380, y: 260 },
        ],
      ),
      manualRoute("wbg", "GND", terminal("rBot1", "2"), terminal("gBot", "0"), [
        { x: 115, y: 330 },
        { x: 320, y: 330 },
      ]),
      manualRoute(
        "wbg2",
        "GND",
        terminal("rBot2", "2"),
        terminal("rBot4", "2"),
        [
          { x: 320, y: 330 },
          { x: 440, y: 330 },
        ],
      ),
      manualRoute(
        "wbg3",
        "GND",
        terminal("rBot3", "2"),
        terminal("gBot", "0"),
        [
          { x: 380, y: 330 },
          { x: 320, y: 330 },
        ],
      ),
    );
    const eMulti = computeEnergyV2(multiSheet, resolver);
    expect(eMulti.details.elevatedGroundMarkers).toBe(0);
    expect(eMulti.details.buriedRailSources).toBe(0);

    // 3. Lopsided series resistor between signal port and MOSFET gate
    const makePortInline = (rx: number) => {
      const doc = circuit(
        { pIn: "port", rSig: "resistor", m1: "nmos", gnd: "ground" },
        {
          inNet: ["pIn.P", "rSig.1"],
          gNet: ["rSig.2", "m1.G"],
          dNet: ["m1.D"],
          sNet: ["m1.S", "gnd.0"],
        },
      );
      setPlace(doc, "pIn", 60, 140);
      setPlace(doc, "rSig", rx, 140, 270);
      setPlace(doc, "m1", 280, 140);
      setPlace(doc, "gnd", 290, 190);
      doc.routes.push(
        manualRoute("wi", "inNet", terminal("pIn", "P"), terminal("rSig", "1")),
        manualRoute("wg", "gNet", terminal("rSig", "2"), terminal("m1", "G")),
        manualRoute("ws", "sNet", terminal("m1", "S"), terminal("gnd", "0")),
      );
      return doc;
    };
    expect(
      computeEnergyV2(makePortInline(150), resolver).details.offCenterPassives,
    ).toBe(0);
    expect(
      computeEnergyV2(makePortInline(220), resolver).details.offCenterPassives,
    ).toBe(1);

    // 4 & 5. Subdivided collinear foreign wire hugging inverter + rendered pin-contact dot near branch dot
    const pinDotAndSubdiv = circuit(
      {
        pMid: "port",
        pDown: "port",
        pL: "port",
        pR: "port",
        rTap: "resistor",
        xInv: "inverter",
      },
      {
        bus: ["pL.P", "pMid.P", "pDown.P", "pR.P", "rTap.2"],
        tap1: ["rTap.1"],
        xi: ["xInv.A"],
        xo: ["xInv.Y"],
      },
    );
    setPlace(pinDotAndSubdiv, "pL", 80, 120);
    setPlace(pinDotAndSubdiv, "pMid", 180, 120, 270);
    setPlace(pinDotAndSubdiv, "pDown", 180, 170, 90);
    setPlace(pinDotAndSubdiv, "pR", 340, 120, 0, "horizontal");
    setPlace(pinDotAndSubdiv, "rTap", 190, 60);
    setPlace(pinDotAndSubdiv, "xInv", 280, 138);
    pinDotAndSubdiv.junctions.push(
      { id: "jt", netId: "bus", position: { x: 190, y: 120 }, role: "branch" },
      { id: "js1", netId: "bus", position: { x: 265, y: 120 }, role: "branch" },
      { id: "js2", netId: "bus", position: { x: 272, y: 120 }, role: "branch" },
      { id: "js3", netId: "bus", position: { x: 279, y: 120 }, role: "branch" },
    );
    pinDotAndSubdiv.routes.push(
      manualRoute("w1", "bus", terminal("pL", "P"), terminal("pMid", "P")),
      manualRoute("wd", "bus", terminal("pMid", "P"), terminal("pDown", "P")),
      manualRoute("w2", "bus", terminal("pMid", "P"), junctionEp("jt")),
      manualRoute("wtap", "bus", junctionEp("jt"), terminal("rTap", "2")),
      manualRoute("w3", "bus", junctionEp("jt"), junctionEp("js1")),
      manualRoute("w4", "bus", junctionEp("js1"), junctionEp("js2")),
      manualRoute("w5", "bus", junctionEp("js2"), junctionEp("js3")),
      manualRoute("w6", "bus", junctionEp("js3"), terminal("pR", "P")),
    );
    const eSubdiv = computeEnergyV2(pinDotAndSubdiv, resolver);
    expect(eSubdiv.details.tightSymbolWires).toBe(1);
    expect(eSubdiv.details.crowdedJunctions).toBe(1);
  });
});
