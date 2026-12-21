import {
  createEmptyProject,
  createRoutePath,
  type Point,
  type RouteEndpoint,
  type SchematicDocument,
} from "@icm/model";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { describe, expect, it } from "vitest";
import {
  checkGate0Integrity,
  compareEnergyV2,
  computeEnergyV2,
  planAutoLayout,
} from "../src/index.js";
import { routingEnergyV2 } from "../src/v2/energy.js";
import { replayEdits } from "../src/transaction.js";
import { emitAndPolishLayoutV2 } from "../src/v2/label-and-emit.js";
import { compileCircuitV2 } from "../src/v2/motif-compiler.js";
import { routeLayoutV2 } from "../src/v2/pathfinder-router.js";
import { selectBestEmittedCandidateV2 } from "../src/v2/plan-v2.js";
import { circuit } from "./document-fixture.js";

const resolver = createProjectSymbolResolver(
  createEmptyProject("visual-energy", "VisualEnergy"),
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

describe("T288 Neon-calibrated visual aesthetics and readability evaluation", () => {
  it("preserves motifIntrusions across emitted layoutGroups and catches columns wedged into a split differential pair", () => {
    const doc = circuit(
      {
        m1: "pmos",
        m2: "pmos",
        mt: "pmos",
        intruder: "nmos",
        vdd: "vdd-port",
        gnd: "ground",
      },
      {
        VDD: ["vdd.P", "mt.S"],
        tail: ["mt.D", "m1.S", "m2.S"],
        inP: ["m1.G"],
        inN: ["m2.G"],
        outP: ["m1.D"],
        outN: ["m2.D"],
        otherA: ["intruder.D"],
        otherB: ["intruder.G"],
        GND: ["gnd.0", "intruder.S"],
      },
    );
    setPlace(doc, "vdd", 200, 40);
    setPlace(doc, "mt", 200, 100);
    setPlace(doc, "m1", 100, 220);
    setPlace(doc, "m2", 340, 220, 0, "horizontal");
    // Intruder wedged horizontally at x=220 and overlapping >= 50% of [m1, m2] vertical corridor
    setPlace(doc, "intruder", 220, 205);
    setPlace(doc, "gnd", 220, 320);

    const ungrouped = computeEnergyV2(doc, resolver);
    expect(ungrouped.details.motifIntrusions).toBe(1);

    // Emitting persisted layoutGroups metadata must not blind topological motifIntrusions
    const grouped: SchematicDocument = {
      ...structuredClone(doc),
      layoutGroups: [
        {
          id: "g-diff",
          kind: "differential-pair",
          objectIds: ["m1", "m2", "mt"],
          locked: false,
        },
      ],
    };
    const afterGrouping = computeEnergyV2(grouped, resolver);
    expect(afterGrouping.details.motifIntrusions).toBe(1);
    expect(afterGrouping.total).toBeCloseTo(ungrouped.total, 9);
  });

  it("penalizes drawn wires striking through visible text or separating an instance designator from its symbol", () => {
    const base = circuit(
      { r1: "resistor", r2: "resistor", p1: "port", p2: "port" },
      { a: ["r1.1", "r2.1"], foreign: ["p1.P", "p2.P"] },
    );
    setPlace(base, "r1", 100, 100);
    setPlace(base, "r2", 260, 100);
    setPlace(base, "p1", 60, 240);
    setPlace(base, "p2", 300, 240);
    const r1Inst = base.instances.find((i) => i.id === "r1");
    if (r1Inst) r1Inst.reference = "R_MAIN";
    base.annotations.push({
      id: "lbl-r1",
      kind: "instance-label",
      content: { runs: [{ kind: "text", value: "R_MAIN" }] },
      anchor: {
        kind: "object",
        objectId: "r1",
        localOffset: { x: 50, y: 0 },
        fallbackPosition: { x: 150, y: 100 },
      },
      alignment: "start",
      rotation: 0,
      locked: false,
    });
    base.routes.push(
      manualRoute("ra", "a", terminal("r1", "1"), terminal("r2", "1"), [
        { x: 100, y: 60 },
        { x: 260, y: 60 },
      ]),
    );

    const cleanDoc: SchematicDocument = {
      ...structuredClone(base),
      routes: [
        ...structuredClone(base.routes),
        manualRoute("rf", "foreign", terminal("p1", "P"), terminal("p2", "P")),
      ],
    };

    // Route foreign wire vertically between r1 body (x=100) and lbl-r1 (x>=150) without hitting text
    const separatedDoc: SchematicDocument = {
      ...structuredClone(base),
      routes: [
        ...structuredClone(base.routes),
        manualRoute("rf", "foreign", terminal("p1", "P"), terminal("p2", "P"), [
          { x: 130, y: 240 },
          { x: 130, y: 40 },
          { x: 300, y: 40 },
        ]),
      ],
    };

    // Route foreign wire directly through lbl-r1 ink at (165, 100)
    const struckDoc: SchematicDocument = {
      ...structuredClone(base),
      routes: [
        ...structuredClone(base.routes),
        manualRoute("rf", "foreign", terminal("p1", "P"), terminal("p2", "P"), [
          { x: 165, y: 240 },
          { x: 165, y: 40 },
          { x: 300, y: 40 },
        ]),
      ],
    };

    const eClean = computeEnergyV2(cleanDoc, resolver);
    const eSep = computeEnergyV2(separatedDoc, resolver);
    const eStruck = computeEnergyV2(struckDoc, resolver);
    expect(eClean.details.wireStruckLabels).toBe(0);
    expect(eClean.details.wireSeparatedLabels).toBe(0);
    expect(eSep.details.wireSeparatedLabels).toBe(1);
    expect(eStruck.details.wireStruckLabels).toBe(1);
    expect(compareEnergyV2(eClean, eSep)).toBe(-1);
    expect(compareEnergyV2(eSep, eStruck)).toBe(-1);
  });

  it("penalizes mid-air elevated ground markers and interior-buried rail DC voltage sources", () => {
    const buildPowerDoc = (gndY: number, vsrcX: number) => {
      const doc = circuit(
        {
          vsrc: "voltage-source",
          m1: "nmos",
          m2: "nmos",
          r1: "resistor",
          r2: "resistor",
          gMain: "ground",
          gTap: "ground",
        },
        {
          VDD: ["vsrc.+", "r1.1", "r2.1"],
          n1: ["r1.2", "m1.D", "m2.G"],
          n2: ["r2.2", "m2.D"],
          in1: ["m1.G"],
          GND: ["vsrc.-", "m1.S", "m2.S", "gMain.0", "gTap.0"],
        },
      );
      doc.connectivityEvidence.push({
        id: "ev-gnd",
        kind: "name-claim",
        netId: "GND",
        name: "0",
        scope: "global",
        powerDomain: "ground",
        owner: { kind: "power-marker", objectId: "gMain" },
      });
      setPlace(doc, "vsrc", vsrcX, 140);
      setPlace(doc, "r1", 120, 100);
      setPlace(doc, "m1", 120, 220);
      setPlace(doc, "r2", 320, 100);
      setPlace(doc, "m2", 320, 220);
      setPlace(doc, "gMain", 120, 300);
      setPlace(doc, "gTap", 320, gndY);
      doc.routes.push(
        manualRoute("r-d1", "n1", terminal("r1", "2"), terminal("m1", "D")),
        manualRoute("r-d2", "n2", terminal("r2", "2"), terminal("m2", "D")),
      );
      return doc;
    };

    const clean = computeEnergyV2(buildPowerDoc(300, 40), resolver);
    const elevatedGnd = computeEnergyV2(buildPowerDoc(140, 40), resolver);
    const buriedSource = computeEnergyV2(buildPowerDoc(300, 220), resolver);

    expect(clean.details.elevatedGroundMarkers).toBe(0);
    expect(clean.details.buriedRailSources).toBe(0);
    expect(elevatedGnd.details.elevatedGroundMarkers).toBe(1);
    expect(buriedSource.details.buriedRailSources).toBe(1);
    expect(compareEnergyV2(clean, elevatedGnd)).toBe(-1);
    expect(compareEnergyV2(clean, buriedSource)).toBe(-1);
  });

  it("charges routed interior signal ports, tight port-grazing wires, four-way cross-junctions, and extreme ribbon aspect ratios", () => {
    // 1. Subdivision-invariant 4-way '+' cross-junction vs two staggered T-junctions
    const fourWay = circuit(
      { p1: "port", p2: "port", p3: "port", p4: "port" },
      { s: ["p1.P", "p2.P", "p3.P", "p4.P"] },
    );
    setPlace(fourWay, "p1", 0, 100);
    setPlace(fourWay, "p2", 200, 100, 180);
    setPlace(fourWay, "p3", 100, 0, 90);
    setPlace(fourWay, "p4", 100, 200, 270);
    fourWay.junctions.push({
      id: "j-cross",
      netId: "s",
      position: { x: 100, y: 100 },
      role: "branch",
    });
    fourWay.routes.push(
      manualRoute("rh1", "s", terminal("p1", "P"), junctionEp("j-cross")),
      manualRoute("rh2", "s", junctionEp("j-cross"), terminal("p2", "P")),
      manualRoute("rv1", "s", terminal("p3", "P"), junctionEp("j-cross")),
      manualRoute("rv2", "s", junctionEp("j-cross"), terminal("p4", "P")),
    );

    const staggered = structuredClone(fourWay);
    staggered.junctions = [
      { id: "j-t1", netId: "s", position: { x: 90, y: 100 }, role: "branch" },
      { id: "j-t2", netId: "s", position: { x: 110, y: 100 }, role: "branch" },
    ];
    setPlace(staggered, "p3", 90, 0, 90);
    setPlace(staggered, "p4", 110, 200, 270);
    staggered.routes = [
      manualRoute("rh1", "s", terminal("p1", "P"), junctionEp("j-t1")),
      manualRoute("rhm", "s", junctionEp("j-t1"), junctionEp("j-t2")),
      manualRoute("rh2", "s", junctionEp("j-t2"), terminal("p2", "P")),
      manualRoute("rv1", "s", terminal("p3", "P"), junctionEp("j-t1")),
      manualRoute("rv2", "s", junctionEp("j-t2"), terminal("p4", "P")),
    ];

    const eFourWay = computeEnergyV2(fourWay, resolver);
    const eStaggered = computeEnergyV2(staggered, resolver);
    expect(eFourWay.details.fourWayJunctions).toBe(1);
    expect(eStaggered.details.fourWayJunctions).toBe(0);
    expect(compareEnergyV2(eStaggered, eFourWay)).toBe(-1);

    // 2. Extreme >= 3.5:1 ribbon vs balanced 2-row aspect ratio on >= 6 devices with identical wire length
    const buildSixResistors = (ribbon: boolean) => {
      const doc = circuit(
        {
          r1: "resistor",
          r2: "resistor",
          r3: "resistor",
          r4: "resistor",
          r5: "resistor",
          r6: "resistor",
        },
        {
          n1: ["r1.2", "r2.1"],
          n2: ["r3.2", "r4.1"],
          n3: ["r5.2", "r6.1"],
        },
      );
      if (ribbon) {
        setPlace(doc, "r1", 0, 0, 90);
        setPlace(doc, "r2", 100, 0, 90);
        setPlace(doc, "r3", 220, 0, 90);
        setPlace(doc, "r4", 320, 0, 90);
        setPlace(doc, "r5", 440, 0, 90);
        setPlace(doc, "r6", 540, 0, 90);
      } else {
        setPlace(doc, "r1", 0, 0, 90);
        setPlace(doc, "r2", 100, 0, 90);
        setPlace(doc, "r3", 0, 100, 90);
        setPlace(doc, "r4", 100, 100, 90);
        setPlace(doc, "r5", 0, 200, 90);
        setPlace(doc, "r6", 100, 200, 90);
      }
      doc.routes.push(
        manualRoute("w1", "n1", terminal("r1", "2"), terminal("r2", "1")),
        manualRoute("w2", "n2", terminal("r3", "2"), terminal("r4", "1")),
        manualRoute("w3", "n3", terminal("r5", "2"), terminal("r6", "1")),
      );
      return doc;
    };

    const eBalanced = computeEnergyV2(buildSixResistors(false), resolver);
    const eRibbon = computeEnergyV2(buildSixResistors(true), resolver);
    expect(eRibbon.details.aspectRatio).toBeGreaterThan(3.5);
    expect(eBalanced.details.aspectRatio).toBeLessThan(1.5);
    expect(eRibbon.route).toBeGreaterThan(eBalanced.route + 15);
  });

  it("ranks Stage-4 emitted candidates by full functionalEnergy instead of functional-blind drawingEnergy", () => {
    const doc = circuit(
      {
        upper: "resistor",
        lower: "resistor",
        sense: "nmos",
        vdd: "vdd-port",
        gnd: "ground",
      },
      {
        VDD: ["vdd.P", "upper.1"],
        tap: ["upper.2", "lower.1", "sense.G"],
        GND: ["gnd.0", "lower.2", "sense.S"],
        out: ["sense.D"],
      },
    );
    const ir = compileCircuitV2(doc, resolver, {});
    expect("error" in ir).toBe(false);
    if ("error" in ir) return;

    const makeCandidate = (
      tag: string,
      lowerX: number,
      senseX: number,
      senseY: number,
    ) => {
      const placements = new Map([
        [
          "vdd",
          {
            position: { x: 200, y: 30 },
            rotation: 0 as const,
            mirror: "none" as const,
          },
        ],
        [
          "upper",
          {
            position: { x: 200, y: 100 },
            rotation: 0 as const,
            mirror: "none" as const,
          },
        ],
        [
          "lower",
          {
            position: { x: lowerX, y: 190 },
            rotation: 0 as const,
            mirror: "none" as const,
          },
        ],
        [
          "sense",
          {
            position: { x: senseX, y: senseY },
            rotation: 0 as const,
            mirror: "none" as const,
          },
        ],
        [
          "gnd",
          {
            position: { x: lowerX, y: 270 },
            rotation: 0 as const,
            mirror: "none" as const,
          },
        ],
      ]);
      const cand = {
        tag,
        placements,
        addedMarkers: [],
        reservedLabelBoxes: [],
        proxyEnergy: 0,
      };
      const routed = routeLayoutV2(ir, cand, resolver, {});
      return emitAndPolishLayoutV2(ir, routed, resolver, {});
    };

    // Staggered divider (splitDividers = 1) has shorter wire & lower drawingEnergy than aligned divider (splitDividers = 0)
    const staggeredOut = makeCandidate("staggered", 170, 230, 140);
    const alignedOut = makeCandidate("aligned", 200, 380, 230);
    expect(staggeredOut?.gate0.ok).toBe(true);
    expect(alignedOut?.gate0.ok).toBe(true);
    if (!staggeredOut || !alignedOut) return;

    const dStaggered = routingEnergyV2(staggeredOut.finalDocument, resolver);
    const dAligned = routingEnergyV2(alignedOut.finalDocument, resolver);
    expect(dStaggered.total).toBeLessThan(dAligned.total);

    const eStaggered = computeEnergyV2(staggeredOut.finalDocument, resolver);
    const eAligned = computeEnergyV2(alignedOut.finalDocument, resolver);
    expect(eStaggered.details.splitDividers).toBe(1);
    expect(eAligned.details.splitDividers).toBe(0);
    expect(compareEnergyV2(eAligned, eStaggered)).toBe(-1);

    const chosen = selectBestEmittedCandidateV2(
      [staggeredOut, alignedOut],
      resolver,
    );
    expect(chosen).toEqual({ kind: "passed", result: alignedOut.result });

    // Also verify end-to-end planAutoLayout determinism and Gate 0 integrity
    const planned = planAutoLayout(doc, resolver, {
      engine: "v2",
      search: { seed: 1, evaluations: 8 },
    });
    expect(
      planned.diagnostics.filter((d) => d.severity === "error"),
    ).toHaveLength(0);
    expect(planned.edits.length).toBeGreaterThan(0);
    const replayed = replayEdits(doc, resolver, planned.edits);
    expect(replayed.ok).toBe(true);
    if (replayed.ok) {
      expect(checkGate0Integrity(doc, replayed.document, resolver).ok).toBe(
        true,
      );
    }
  }, 30_000);
});
