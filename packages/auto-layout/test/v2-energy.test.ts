import { describe, expect, it } from "vitest";
import { executeTransaction } from "@icm/edit-engine";
import { routeEnd, type SchematicDocument } from "@icm/model";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import {
  checkGate0Integrity,
  compareWithHumanReference,
  computeEnergyV2,
} from "../src/index.js";
import {
  loadDifferentialPairFixture,
  loadInverterChainFixture,
  loadLowPassFixture,
} from "./corpus-fixture.js";
import { circuit } from "./document-fixture.js";

function branchJunction(id: string, x: number, y: number, netId: string) {
  return { id, position: { x, y }, netId, role: "branch" as const };
}

function manualTBR(
  id: string,
  netId: string,
  startInst: string,
  startPin: string,
  bendPt: { x: number; y: number },
  end:
    | { kind: "terminal"; instanceId: string; pinName: string }
    | { kind: "junction"; junctionId: string },
) {
  return {
    id,
    netId,
    start: {
      kind: "terminal" as const,
      instanceId: startInst,
      pinName: startPin,
    },
    legs: [
      {
        id: `${id}-b`,
        to: { kind: "bend" as const, bendId: `${id}-pt`, position: bendPt },
        mode: "manual" as const,
      },
      {
        id: `${id}-e`,
        to: { kind: "endpoint" as const, endpoint: end },
        mode: "manual" as const,
      },
    ],
  };
}

function manualJJRoute(
  id: string,
  netId: string,
  fromId: string,
  toId: string,
) {
  return {
    id,
    netId,
    start: { kind: "junction" as const, junctionId: fromId },
    legs: [
      {
        id: `${id}-leg`,
        to: {
          kind: "endpoint" as const,
          endpoint: { kind: "junction" as const, junctionId: toId },
        },
        mode: "manual" as const,
      },
    ],
  };
}

function buildRailAndStackCircuit(nmosFlip = false): SchematicDocument {
  const doc = circuit(
    {
      VDD1: "vdd-port",
      GND1: "ground",
      M1: "nmos",
      Q1: "npn",
      R1: "resistor",
    },
    {
      "net-vdd": ["VDD1.P", "M1.D"],
      "net-mid": ["M1.S", "Q1.C", "Q1.B"],
      "net-emit": ["Q1.E", "R1.1"],
      "net-gnd": ["R1.2", "GND1.0"],
    },
  );
  doc.connectivityEvidence.push(
    {
      id: "claim-vdd",
      kind: "name-claim",
      netId: "net-vdd",
      name: "VDD",
      scope: "global",
      powerDomain: "vdd",
      owner: { kind: "power-marker", objectId: "VDD1" },
    },
    {
      id: "claim-gnd",
      kind: "name-claim",
      netId: "net-gnd",
      name: "0",
      scope: "global",
      powerDomain: "ground",
      owner: { kind: "power-marker", objectId: "GND1" },
    },
  );
  const place = (
    id: string,
    x: number,
    y: number,
    rotation: 0 | 90 | 180 | 270 = 0,
  ) => {
    doc.instances.find((i) => i.id === id)!.placement = {
      position: { x, y },
      rotation,
      mirror: "none",
    };
  };
  place("VDD1", 180, 100);
  place("M1", 170, 140, nmosFlip ? 180 : 0);
  place("Q1", 180, 220);
  place("R1", 180, 260);
  place("GND1", 180, 300);
  return doc;
}

describe("Energy v2 & Gate 0", () => {
  it.each([35, 35.125, 2 ** 25 - 1, 2 ** 25, 2 ** 30])(
    "counts a split crossing once and a terminating branch as a touch at span %s",
    (span) => {
      const doc = circuit({}, { a: [], b: [] });
      const resolver = createProjectSymbolResolver(
        { topDocumentId: doc.id, documents: [doc] },
        builtInSymbols,
      );
      doc.junctions = [
        branchJunction("left", -span, 0, "a"),
        branchJunction("mid", 0, 0, "a"),
        branchJunction("right", span, 0, "a"),
        branchJunction("top", 0, -span, "b"),
        branchJunction("end", 0, span, "b"),
      ];
      doc.routes = [
        manualJJRoute("a1", "a", "left", "mid"),
        manualJJRoute("a2", "a", "mid", "right"),
        manualJJRoute("b1", "b", "top", "end"),
      ];
      expect(computeEnergyV2(doc, resolver).details.signalCrossings).toBe(1);
      const touch = {
        ...doc,
        junctions: doc.junctions.map((j) =>
          j.id === "end" ? branchJunction("end", 0, 0, "b") : j,
        ),
      };
      expect(computeEnergyV2(touch, resolver).details.signalCrossings).toBe(0);
    },
  );

  it("catches broken connectivity, logical shorts, dangling ERC wires, unplaced devices, and label ownership regressions in Gate 0", () => {
    const { document, resolver, probes } = loadDifferentialPairFixture();
    const clean = checkGate0Integrity(document, document, resolver);
    expect(clean.ok).toBe(true);
    expect(clean.missingConnections).toBe(0);
    expect(clean.floatingPins).toBe(0);
    expect(clean.unsafeProblems).toBe(0);
    expect(clean.terminalEquivalent).toBe(true);

    // 1. Stripped routes: must fail Gate 0 AND lose to valid human in compareWithHumanReference
    const stripped = executeTransaction(
      document,
      {
        transactionId: "v2-energy-strip",
        documentId: document.id,
        expectedRevision: document.revision,
        actor: { kind: "agent", id: "test" },
        edits: document.routes.map((r) => ({
          kind: "remove_route_geometry" as const,
          routeId: r.id,
        })),
      },
      { symbolResolver: resolver },
    );
    expect(stripped.ok).toBe(true);
    const broken = checkGate0Integrity(document, stripped.document, resolver);
    expect(broken.ok).toBe(false);
    expect(broken.missingConnections + broken.floatingPins).toBeGreaterThan(0);
    const cmpStripped = compareWithHumanReference(
      document,
      stripped.document,
      resolver,
    );
    expect(cmpStripped.outcome).toBe("worse");

    // 2. Hidden net-label VDD short on the differential input net: must fail logical partition check
    const hiddenShortDoc: SchematicDocument = {
      ...document,
      annotations: [
        ...document.annotations,
        {
          id: "hidden-vdd-label",
          kind: "net-label",
          netId: probes.inputNet,
          binding: { kind: "net-name", netId: probes.inputNet },
          anchor: {
            kind: "object",
            objectId: probes.inputPort,
            localOffset: { x: 0, y: 20 },
            fallbackPosition: { x: 340, y: 320 },
          },
          alignment: "start",
          rotation: 0,
          locked: false,
        },
      ],
      connectivityEvidence: [
        ...document.connectivityEvidence,
        {
          id: "hidden-short-claim",
          kind: "name-claim",
          netId: probes.inputNet,
          name: "VDD",
          scope: "local",
          powerDomain: "vdd",
          owner: { kind: "net-label", annotationId: "hidden-vdd-label" },
        },
      ],
    };
    const g0Short = checkGate0Integrity(document, hiddenShortDoc, resolver);
    expect(g0Short.ok).toBe(false);
    expect(g0Short.terminalEquivalent).toBe(false);
    expect(g0Short.reasons).toContain("logicalTerminalEquivalent=false");

    // 3. Disconnected dangling wire ERC_DANGLING_WIRE: must fail Gate 0
    const danglingDoc: SchematicDocument = {
      ...document,
      junctions: [
        ...document.junctions,
        {
          id: "j-dang-1",
          position: { x: 2000, y: 2000 },
          netId: probes.crossingNets[0],
          role: "branch",
        },
        {
          id: "j-dang-2",
          position: { x: 2010, y: 2000 },
          netId: probes.crossingNets[0],
          role: "branch",
        },
      ],
      routes: [
        ...document.routes,
        {
          id: "r-dang-1",
          netId: probes.crossingNets[0],
          start: { kind: "junction", junctionId: "j-dang-1" },
          legs: [
            {
              id: "leg-dang-1",
              to: {
                kind: "endpoint",
                endpoint: { kind: "junction", junctionId: "j-dang-2" },
              },
              mode: "manual",
            },
          ],
        },
      ],
    };
    const g0Dang = checkGate0Integrity(document, danglingDoc, resolver);
    expect(g0Dang.ok).toBe(false);
    expect(g0Dang.introducedErcCount).toBeGreaterThan(0);
    expect(
      g0Dang.reasons.some((r) => r.includes("ERC:ERC_DANGLING_WIRE")),
    ).toBe(true);

    // 3b. Replacing existing dangling junctions/wires with new IDs elsewhere must still fail Gate 0 & lose in comparison
    const movedNewIdsDoc: SchematicDocument = {
      ...document,
      junctions: [
        ...document.junctions,
        {
          id: "j-dang-3",
          position: { x: 2100, y: 2000 },
          netId: probes.crossingNets[0],
          role: "branch",
        },
        {
          id: "j-dang-4",
          position: { x: 2110, y: 2000 },
          netId: probes.crossingNets[0],
          role: "branch",
        },
      ],
      routes: [
        ...document.routes,
        {
          id: "r-dang-2",
          netId: probes.crossingNets[0],
          start: { kind: "junction", junctionId: "j-dang-3" },
          legs: [
            {
              id: "leg-dang-2",
              to: {
                kind: "endpoint",
                endpoint: { kind: "junction", junctionId: "j-dang-4" },
              },
              mode: "manual",
            },
          ],
        },
      ],
    };
    const g0MovedNew = checkGate0Integrity(
      danglingDoc,
      movedNewIdsDoc,
      resolver,
    );
    expect(g0MovedNew.ok).toBe(false);
    expect(g0MovedNew.introducedErcCount).toBeGreaterThan(0);
    expect(
      g0MovedNew.reasons.some((r) => r.includes("ERC:ERC_DANGLING_WIRE")),
    ).toBe(true);
    expect(
      compareWithHumanReference(danglingDoc, movedNewIdsDoc, resolver).outcome,
    ).toBe("worse");

    // 3c. Moving the same dangling junction IDs elsewhere also introduces new location ERC defects
    const movedSameIdsDoc: SchematicDocument = {
      ...danglingDoc,
      junctions: danglingDoc.junctions.map((j) =>
        j.id === "j-dang-1" || j.id === "j-dang-2"
          ? { ...j, position: { x: j.position.x + 100, y: j.position.y } }
          : j,
      ),
    };
    const g0MovedSame = checkGate0Integrity(
      danglingDoc,
      movedSameIdsDoc,
      resolver,
    );
    expect(g0MovedSame.ok).toBe(false);
    expect(g0MovedSame.introducedErcCount).toBeGreaterThan(0);

    // 4. Setting an instance placement to null must fail Gate 0
    const unplacedDoc: SchematicDocument = {
      ...document,
      instances: document.instances.map((i) =>
        i.id === probes.unplacedDevice ? { ...i, placement: null } : i,
      ),
    };
    const g0Unplaced = checkGate0Integrity(document, unplacedDoc, resolver);
    expect(g0Unplaced.ok).toBe(false);
    expect(g0Unplaced.reasons).toContain("unplacedInstances=1");

    // 5. Moving an existing `own-far` label onto a foreign wire (`foreign-closer`) must fail Gate 0
    const moveLabelDoc: SchematicDocument = {
      ...document,
      annotations: document.annotations.map((a) =>
        a.id === probes.outputLabel && a.anchor.kind === "object"
          ? { ...a, anchor: { ...a.anchor, localOffset: { x: -45, y: 50 } } }
          : a,
      ),
    };
    const g0Label = checkGate0Integrity(document, moveLabelDoc, resolver);
    expect(g0Label.ok).toBe(false);
    expect(g0Label.introducedLabelOwnership).toBeGreaterThan(0);
  });

  it("checks clean corpus schematics and order-independent / pose-verified fidelity in compareWithHumanReference", () => {
    const pairFixture = loadDifferentialPairFixture();
    const e5 = computeEnergyV2(pairFixture.document, pairFixture.resolver);
    expect(e5.topo).toBe(0);
    expect(e5.struct).toBe(0);
    expect(e5.details.collinearAbutments).toBe(0);

    // Rotating a paired device by 180 degrees breaks symmetry orientation -> symmetryRetention drops below 1.0
    const rotatedDevice = executeTransaction(
      pairFixture.document,
      {
        transactionId: "v2-rot-paired-device",
        documentId: pairFixture.document.id,
        expectedRevision: pairFixture.document.revision,
        actor: { kind: "agent", id: "test" },
        edits: [
          {
            kind: "rotate_instance",
            instanceId: pairFixture.probes.rotatedDevice,
            rotation: 180,
          },
        ],
      },
      { symbolResolver: pairFixture.resolver },
    );
    expect(rotatedDevice.ok).toBe(true);
    const cmpRotatedDevice = compareWithHumanReference(
      pairFixture.document,
      rotatedDevice.document,
      pairFixture.resolver,
    );
    expect(cmpRotatedDevice.fidelity.symmetryRetention).toBeLessThan(1);

    // The passive filter fits the aspect ratio band and has no gain-stage flow.
    const rc = loadLowPassFixture();
    const erc = computeEnergyV2(rc.document, rc.resolver);
    expect(erc.space).toBe(0);
    expect(erc.topo).toBe(0);
    expect(erc.details.forwardFlowOpportunities).toBe(0);
    const reversedRc: SchematicDocument = {
      ...rc.document,
      instances: rc.document.instances.map((i) =>
        i.placement
          ? {
              ...i,
              placement: {
                ...i.placement,
                position: {
                  x: 800 - i.placement.position.x,
                  y: i.placement.position.y,
                },
              },
            }
          : i,
      ),
    };
    const eRevRc = computeEnergyV2(reversedRc, rc.resolver);
    expect(eRevRc.details.forwardFlowInversions).toBe(0);

    // Reordering the inverter chain instances preserves its fidelity.
    const twoInv = loadInverterChainFixture();
    const cmpOrig = compareWithHumanReference(
      twoInv.document,
      twoInv.document,
      twoInv.resolver,
    );
    const rotatedInstances: SchematicDocument = {
      ...twoInv.document,
      instances: [
        ...twoInv.document.instances.slice(2),
        ...twoInv.document.instances.slice(0, 2),
      ],
    };
    const cmpRotated = compareWithHumanReference(
      rotatedInstances,
      rotatedInstances,
      twoInv.resolver,
    );
    expect(cmpRotated.fidelity.potentialPairs).toBe(
      cmpOrig.fidelity.potentialPairs,
    );
    expect(cmpRotated.fidelity.signalPairs).toBe(cmpOrig.fidelity.signalPairs);
  });

  it("handles rail-connected NMOS orientation, zero-gap stacks, display-text tamper resistance, and >40 BFS uniformity", () => {
    const base = buildRailAndStackCircuit(false);
    const flipped = buildRailAndStackCircuit(true);
    const resolver = createProjectSymbolResolver(
      {
        topDocumentId: base.id,
        documents: [base],
      },
      builtInSymbols,
    );
    const eBase = computeEnergyV2(base, resolver);
    const eFlip = computeEnergyV2(flipped, resolver);
    expect(eBase.details.transistorOrientationViolations).toBe(0);
    expect(eBase.details.potentialInversions).toBe(0);
    expect(eBase.details.brokenStacks).toBe(0);
    expect(eFlip.details.transistorOrientationViolations).toBe(1);
    expect(eFlip.route).toBeGreaterThan(eBase.route);

    // Changing visual label text of VDD1 to "VSS" (keeping powerDomain: "vdd") must not flip supply polarity
    const tamperedText: SchematicDocument = {
      ...base,
      annotations: [
        {
          id: "lbl-vdd1",
          kind: "power-label",
          netId: "net-vdd",
          binding: { kind: "net-name", netId: "net-vdd" },
          anchor: {
            kind: "object",
            objectId: "VDD1",
            localOffset: { x: 10, y: 0 },
            fallbackPosition: { x: 210, y: 100 },
          },
          formatOverride: {
            runs: [{ kind: "text", value: "VSS" }],
          },
          alignment: "start",
          rotation: 0,
          locked: false,
        },
      ],
    };
    expect(computeEnergyV2(tamperedText, resolver).topo).toBe(eBase.topo);

    // N=40 vs N=41 dummy instances must preserve identical passive series potential checks
    const makeThreeResistorChain = (extraCount: number): SchematicDocument => {
      const syms: Record<string, string> = {
        VDD: "vdd-port",
        GND: "ground",
        R1: "resistor",
        R2: "resistor",
        R3: "resistor",
      };
      const nets: Record<string, string[]> = {
        vdd: ["VDD.P", "R1.1"],
        n1: ["R1.2", "R2.1"],
        n2: ["R2.2", "R3.1"],
        gnd: ["R3.2", "GND.0"],
      };
      for (let k = 0; k < extraCount; k++) {
        syms[`DX${k}`] = "resistor";
        nets[`dn${k}`] = [`DX${k}.1`, `DX${k}.2`];
      }
      const d = circuit(syms, nets);
      const setPos = (
        id: string,
        x: number,
        y: number,
        rotation: 0 | 180 = 0,
      ) => {
        d.instances.find((i) => i.id === id)!.placement = {
          position: { x, y },
          rotation,
          mirror: "none",
        };
      };
      setPos("VDD", 100, 40);
      setPos("R1", 100, 80);
      setPos("R3", 100, 160);
      setPos("R2", 100, 220); // Placed below R3 despite being upstream of R3 in series chain!
      setPos("GND", 100, 260);
      for (let k = 0; k < extraCount; k++) {
        setPos(`DX${k}`, 400 + k * 40, 100);
      }
      return d;
    };
    const e40 = computeEnergyV2(makeThreeResistorChain(35), resolver);
    const e41 = computeEnergyV2(makeThreeResistorChain(36), resolver);
    expect(e40.details.potentialInversions).toBeGreaterThan(0);
    expect(e41.details.potentialInversions).toBe(
      e40.details.potentialInversions,
    );

    // Explicit vdd-port / powerDomain: "vdd" must outrank conflicting VSS terminal alias
    const conflictRailDoc = buildRailAndStackCircuit(true);
    conflictRailDoc.netlist = {
      name: "SynConflict",
      formalParameters: [],
      terminals: [
        {
          id: "term-vss",
          name: "VSS",
          netId: "net-vdd",
          direction: "inout",
          interfaceInstanceIds: [],
        },
      ],
    };
    expect(
      computeEnergyV2(conflictRailDoc, resolver).details
        .transistorOrientationViolations,
    ).toBe(1);

    // Shared gate-bias wire alone across non-motif transistors must not count as a directional signal flow pair
    const biasOnlyDoc = circuit(
      { M1: "nmos", M2: "nmos" },
      {
        g: ["M1.G", "M2.G"],
        d1: ["M1.D"],
        s1: ["M1.S"],
        d2: ["M2.D"],
        s2: ["M2.S"],
      },
    );
    biasOnlyDoc.instances[0]!.placement = {
      position: { x: 100, y: 100 },
      rotation: 0,
      mirror: "none",
    };
    biasOnlyDoc.instances[1]!.placement = {
      position: { x: 300, y: 100 },
      rotation: 0,
      mirror: "none",
    };
    expect(
      compareWithHumanReference(biasOnlyDoc, biasOnlyDoc, resolver).fidelity
        .signalPairs,
    ).toBe(0);
  });

  it("resists route-encoding cheats: collinear H/V/diagonal crossing vertices, degree-2 corner splits, fan-out exemptions, and scale invariance", () => {
    const pairFixture = loadDifferentialPairFixture();
    const makeCrossDoc = (
      diag: boolean,
      splitAtCross: boolean,
    ): SchematicDocument => {
      const [nA, nB] = pairFixture.probes.crossingNets;
      const jA1 = branchJunction("jc-a1", 2000, diag ? 2000 : 2020, nA);
      const jA2 = branchJunction("jc-a2", 2040, diag ? 2040 : 2020, nA);
      const jB1 = branchJunction("jc-b1", 2020, 1980, nB);
      const jB2 = branchJunction("jc-b2", 2020, 2060, nB);
      return {
        ...pairFixture.document,
        junctions: [...pairFixture.document.junctions, jA1, jA2, jB1, jB2],
        routes: [
          ...pairFixture.document.routes,
          splitAtCross
            ? {
                id: "rc-a",
                netId: nA,
                start: { kind: "junction", junctionId: "jc-a1" },
                legs: [
                  {
                    id: "rc-a-l0",
                    to: {
                      kind: "bend",
                      bendId: "rc-a-b0",
                      position: { x: 2020, y: 2020 },
                    },
                    mode: "manual",
                  },
                  {
                    id: "rc-a-l1",
                    to: {
                      kind: "endpoint",
                      endpoint: { kind: "junction", junctionId: "jc-a2" },
                    },
                    mode: "manual",
                  },
                ],
              }
            : manualJJRoute("rc-a", nA, "jc-a1", "jc-a2"),
          manualJJRoute("rc-b", nB, "jc-b1", "jc-b2"),
        ],
      };
    };

    // 1a. Orthogonal crossing + collinear split at exact intersection
    const eOrthoBase = computeEnergyV2(
      makeCrossDoc(false, false),
      pairFixture.resolver,
    );
    const eOrthoSplit = computeEnergyV2(
      makeCrossDoc(false, true),
      pairFixture.resolver,
    );
    expect(eOrthoBase.details.signalCrossings).toBe(1);
    expect(eOrthoSplit.details.signalCrossings).toBe(1);
    expect(eOrthoSplit.total).toBe(eOrthoBase.total);

    // 1b. Diagonal crossing + collinear split at exact intersection (2020, 2020)
    const eDiagBase = computeEnergyV2(
      makeCrossDoc(true, false),
      pairFixture.resolver,
    );
    const eDiagSplit = computeEnergyV2(
      makeCrossDoc(true, true),
      pairFixture.resolver,
    );
    expect(eDiagBase.details.signalCrossings).toBe(1);
    expect(eDiagSplit.details.signalCrossings).toBe(1);
    expect(eDiagSplit.details.bends).toBe(eDiagBase.details.bends);
    expect(eDiagSplit.total).toBe(eDiagBase.total);

    // 2. Splitting an orthogonal route at its corner keeps visibleCorners identical
    const e5 = computeEnergyV2(pairFixture.document, pairFixture.resolver);
    const idx = pairFixture.document.routes.findIndex(
      (r) => r.id === pairFixture.probes.cornerRoute,
    );
    expect(idx).toBeGreaterThanOrEqual(0);
    const origRoute = pairFixture.document.routes[idx]!;
    const splitCornerDoc: SchematicDocument = {
      ...pairFixture.document,
      junctions: [
        ...pairFixture.document.junctions,
        {
          id: "j-split-bend",
          position: { x: 430, y: 240 },
          netId: origRoute.netId,
          role: "branch",
        },
      ],
      routes: [
        ...pairFixture.document.routes.filter((_, i) => i !== idx),
        {
          id: "route-split-a",
          netId: origRoute.netId,
          start: origRoute.start,
          legs: [
            {
              id: "leg-split-a",
              to: {
                kind: "endpoint",
                endpoint: { kind: "junction", junctionId: "j-split-bend" },
              },
              mode: "manual",
            },
          ],
        },
        {
          id: "route-split-b",
          netId: origRoute.netId,
          start: { kind: "junction", junctionId: "j-split-bend" },
          legs: [
            {
              id: "leg-split-b",
              to: { kind: "endpoint", endpoint: routeEnd(origRoute) },
              mode: "manual",
            },
          ],
        },
      ],
    };
    const eSplit = computeEnergyV2(splitCornerDoc, pairFixture.resolver);
    expect(eSplit.details.visibleCorners).toBe(e5.details.visibleCorners);

    // 3. Cross-coupled-pair fan-out branch crossing inside member box must NOT receive exemption
    const ccp = circuit(
      {
        VDD: "vdd-port",
        GND: "ground",
        M1: "nmos",
        M2: "nmos",
        R1: "resistor",
        R2: "resistor",
      },
      {
        vdd: ["VDD.P", "R1.1", "R2.1"],
        gnd: ["GND.0", "M1.S", "M2.S"],
        na: ["M1.G", "M2.D", "R2.2"],
        nb: ["M2.G", "M1.D", "R1.2"],
      },
    );
    const resolver = createProjectSymbolResolver(
      { topDocumentId: ccp.id, documents: [ccp] },
      builtInSymbols,
    );
    const setCcp = (
      id: string,
      x: number,
      y: number,
      mirror: "none" | "horizontal" = "none",
    ) => {
      ccp.instances.find((i) => i.id === id)!.placement = {
        position: { x, y },
        rotation: 0,
        mirror,
      };
    };
    setCcp("VDD", 160, 40);
    setCcp("R1", 100, 80);
    setCcp("R2", 220, 80);
    setCcp("M1", 100, 180);
    setCcp("M2", 220, 180, "horizontal");
    setCcp("GND", 160, 240);
    ccp.junctions.push(
      branchJunction("jf-a2", 140, 170, "na"),
      branchJunction("jf-b2", 160, 190, "nb"),
    );
    ccp.routes.push(
      manualTBR(
        "rcp-fb-a",
        "na",
        "M1",
        "G",
        { x: 160, y: 120 },
        {
          kind: "terminal",
          instanceId: "M2",
          pinName: "D",
        },
      ),
      manualTBR(
        "rcp-fb-b",
        "nb",
        "M2",
        "G",
        { x: 160, y: 220 },
        {
          kind: "terminal",
          instanceId: "M1",
          pinName: "D",
        },
      ),
      manualTBR(
        "rcp-fan-a",
        "na",
        "M2",
        "D",
        { x: 210, y: 170 },
        {
          kind: "junction",
          junctionId: "jf-a2",
        },
      ),
      manualTBR(
        "rcp-fan-b",
        "nb",
        "M1",
        "D",
        { x: 160, y: 150 },
        {
          kind: "junction",
          junctionId: "jf-b2",
        },
      ),
    );
    const eCcp = computeEnergyV2(ccp, resolver);
    expect(eCcp.details.crossCoupledExemptCrossings).toBe(0);
    expect(eCcp.details.signalCrossings).toBe(1);

    // 4. Synthetic 10,000-unit outlier excursion must increase both route and space (zero held-out fixtures)
    const synOutBase = buildRailAndStackCircuit(false);
    synOutBase.junctions.push({
      id: "j-out",
      position: { x: 220, y: 200 },
      netId: "net-mid",
      role: "branch",
    });
    synOutBase.routes.push({
      id: "r-out",
      netId: "net-mid",
      start: { kind: "terminal", instanceId: "M1", pinName: "D" },
      legs: [
        {
          id: "l-out",
          to: {
            kind: "endpoint",
            endpoint: { kind: "junction", junctionId: "j-out" },
          },
          mode: "manual",
        },
      ],
    });
    const synOutStretched: SchematicDocument = {
      ...synOutBase,
      junctions: synOutBase.junctions.map((j) =>
        j.id === "j-out"
          ? { ...j, position: { x: j.position.x + 10_000, y: j.position.y } }
          : j,
      ),
    };
    const eOutBase = computeEnergyV2(synOutBase, resolver);
    const eOutStretched = computeEnergyV2(synOutStretched, resolver);
    expect(eOutStretched.route).toBeGreaterThan(eOutBase.route);
    expect(eOutStretched.space).toBeGreaterThan(eOutBase.space);

    // 5. Tier precedence (1 railCrossing > 84 zig-zag corners > 1 clean signalCrossing) & duplication invariance
    const makeUnitCopy = (suffix: string, dx: number) => {
      const syms: Record<string, string> = {
        [`VDD${suffix}`]: "vdd-port",
        [`GND${suffix}`]: "ground",
        [`R1${suffix}`]: "resistor",
        [`R2${suffix}`]: "resistor",
      };
      const nets: Record<string, string[]> = {
        [`nv${suffix}`]: [`VDD${suffix}.P`, `R1${suffix}.1`],
        [`nm${suffix}`]: [`R1${suffix}.2`, `R2${suffix}.1`],
        [`ng${suffix}`]: [`R2${suffix}.2`, `GND${suffix}.0`],
      };
      return { syms, nets, dx, suffix };
    };
    const buildCopyDoc = (withSecondCopy: boolean) => {
      const c1 = makeUnitCopy("A", 0);
      const syms = { ...c1.syms };
      const nets = { ...c1.nets };
      if (withSecondCopy) {
        const c2 = makeUnitCopy("B", 500);
        Object.assign(syms, c2.syms);
        Object.assign(nets, c2.nets);
      }
      const d = circuit(syms, nets);
      const placeCopy = (suffix: string, dx: number) => {
        const setP = (id: string, x: number, y: number) => {
          d.instances.find((i) => i.id === id)!.placement = {
            position: { x: x + dx, y },
            rotation: 0,
            mirror: "none",
          };
        };
        setP(`VDD${suffix}`, 100, 40);
        setP(`R1${suffix}`, 100, 80);
        setP(`R2${suffix}`, 100, 140);
        setP(`GND${suffix}`, 100, 180);
        d.routes.push({
          id: `r-det-${suffix}`,
          netId: `nm${suffix}`,
          start: { kind: "terminal", instanceId: `R1${suffix}`, pinName: "2" },
          legs: [
            {
              id: `l-b0-${suffix}`,
              to: {
                kind: "bend",
                bendId: `b0-${suffix}`,
                position: { x: 140 + dx, y: 110 },
              },
              mode: "manual",
            },
            {
              id: `l-b1-${suffix}`,
              to: {
                kind: "endpoint",
                endpoint: {
                  kind: "terminal",
                  instanceId: `R2${suffix}`,
                  pinName: "1",
                },
              },
              mode: "manual",
            },
          ],
        });
      };
      placeCopy("A", 0);
      if (withSecondCopy) placeCopy("B", 500);
      return d;
    };
    const singleDoc = buildCopyDoc(false);
    const dupDoc = buildCopyDoc(true);
    const eSingle = computeEnergyV2(singleDoc, resolver);
    const eDup = computeEnergyV2(dupDoc, resolver);
    expect(Math.abs(eDup.topo - eSingle.topo)).toBeLessThan(1e-9);
    expect(Math.abs(eDup.struct - eSingle.struct)).toBeLessThan(1e-9);
    expect(Math.abs(eDup.route - eSingle.route)).toBeLessThan(1e-9);

    const zigZagDoc = buildCopyDoc(false);
    const zigLegs = Array.from({ length: 84 }, (_, k) => ({
      id: `lz-${k}`,
      to: {
        kind: "bend" as const,
        bendId: `bz-${k}`,
        position: { x: 120 + (k % 2) * 20, y: 110 + k * 10 },
      },
      mode: "manual" as const,
    }));
    zigZagDoc.routes = [
      {
        id: "rz",
        netId: "nmA",
        start: { kind: "terminal", instanceId: "R1A", pinName: "2" },
        legs: [
          ...zigLegs,
          {
            id: "lz-end",
            to: {
              kind: "endpoint",
              endpoint: { kind: "terminal", instanceId: "R2A", pinName: "1" },
            },
            mode: "manual",
          },
        ],
      },
    ];
    const crossTierDoc = circuit(
      {
        VDD: "vdd-port",
        GND: "ground",
        RA: "resistor",
        RB: "resistor",
        RC: "resistor",
      },
      {
        nv: ["VDD.P", "RA.1"],
        s1: ["RA.2", "RB.1"],
        s2: ["RB.2", "RC.1"],
        ng: ["RC.2", "GND.0"],
      },
    );
    const placeCross = (id: string, x: number, y: number) => {
      crossTierDoc.instances.find((i) => i.id === id)!.placement = {
        position: { x, y },
        rotation: 0,
        mirror: "none",
      };
    };
    placeCross("VDD", 100, 40);
    placeCross("RA", 100, 80);
    placeCross("RB", 100, 140);
    placeCross("RC", 100, 200);
    placeCross("GND", 100, 240);
    crossTierDoc.junctions.push(
      branchJunction("jx-a1", 200, 200, "s1"),
      branchJunction("jx-a2", 240, 200, "s1"),
      branchJunction("jx-b1", 220, 180, "s2"),
      branchJunction("jx-b2", 220, 220, "s2"),
    );
    crossTierDoc.routes = [
      manualJJRoute("rx-a", "s1", "jx-a1", "jx-a2"),
      manualJJRoute("rx-b", "s2", "jx-b1", "jx-b2"),
    ];
    const eCrossTier = computeEnergyV2(crossTierDoc, resolver);
    crossTierDoc.junctions = crossTierDoc.junctions.map((j) =>
      j.netId === "s2" ? { ...j, netId: "nv" } : j,
    );
    crossTierDoc.routes = crossTierDoc.routes.map((r) =>
      r.id === "rx-b" ? { ...r, netId: "nv" } : r,
    );
    const eZigZag = computeEnergyV2(zigZagDoc, resolver);
    const eRailCross = computeEnergyV2(crossTierDoc, resolver);
    expect(eZigZag.details.signalCrossings).toBe(0);
    expect(eZigZag.details.bends).toBeGreaterThanOrEqual(80);
    expect(eCrossTier.details.signalCrossings).toBe(1);
    expect(eRailCross.details.railCrossings).toBe(1);
    expect(eRailCross.topo).toBe(0);
    expect(eZigZag.total).toBeGreaterThan(eRailCross.total);
    expect(eRailCross.total).toBeGreaterThan(eCrossTier.total);
  });
});
