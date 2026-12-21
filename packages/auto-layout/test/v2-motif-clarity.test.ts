import {
  deriveElectricalTopologyProjection,
  resolveDocumentRoutingGeometry,
} from "@icm/derived";
import {
  createEmptyProject,
  createRoutePath,
  routeEndpoints,
  type Annotation,
  type Point,
  type RouteEndpoint,
  type SchematicDocument,
} from "@icm/model";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { describe, expect, it, vi } from "vitest";
import { clearStruckLabels } from "../src/clear-struck-labels.js";
import { followNetLabels } from "../src/net-label-seat.js";
import { reusePlanning } from "../src/planning-reuse.js";
import * as transactions from "../src/transaction.js";
import {
  checkGate0Integrity,
  compareEnergyV2,
  computeEnergyV2,
} from "../src/index.js";
import {
  emitAndPolishLayoutV2,
  makeFreshId,
} from "../src/v2/label-and-emit.js";
import { compileCircuitV2 } from "../src/v2/motif-compiler.js";
import { routeLayoutV2 } from "../src/v2/pathfinder-router.js";
import { polishStructuralClarityV2 } from "../src/v2/post-topology-structure.js";
import { applyPowerRailPresentationV2 } from "../src/v2/power-rail-presentation.js";
import type { PlacementCandidateV2, RoutedLayoutV2 } from "../src/v2/types.js";
import type { Placement } from "../src/types.js";
import { circuit } from "./document-fixture.js";

const place = (
  x: number,
  y: number,
  rotation: Placement["rotation"] = 0,
  mirror: Placement["mirror"] = "none",
): Placement => ({ position: { x, y }, rotation, mirror });

const resolver = createProjectSymbolResolver(
  createEmptyProject("motif-clarity", "MotifClarity"),
  builtInSymbols,
);

const terminal = (instanceId: string, pinName: string): RouteEndpoint => ({
  kind: "terminal",
  instanceId,
  pinName,
});

function wirePortTerminals(doc: SchematicDocument): SchematicDocument {
  const ports = doc.instances.filter(
    (inst) => inst.symbolId === "port" || inst.symbolId === "port-filled",
  );
  if (!ports.length) return doc;
  doc.netlist = {
    name: "test",
    formalParameters: [],
    terminals: ports.map((inst) => {
      const net = doc.nets.find((n) =>
        n.terminals.some((t) => t.instanceId === inst.id),
      );
      if (!net) throw new Error(`Port ${inst.id} has no net`);
      return {
        id: `ct-${inst.id}`,
        name: inst.id.toUpperCase(),
        netId: net.id,
        direction: "inout" as const,
        interfaceInstanceIds: [inst.id],
      };
    }),
  };
  return doc;
}

function addVddPowerLabel(
  doc: SchematicDocument,
  netId: string,
  position: Point,
): Annotation {
  const label: Annotation = {
    id: `label-${netId}`,
    kind: "power-label",
    netId,
    binding: { kind: "net-name", netId },
    anchor: { kind: "free", position },
    alignment: "middle",
    rotation: 0,
    locked: false,
  };
  doc.annotations.push(label);
  doc.connectivityEvidence.push({
    id: `claim-${netId}`,
    kind: "name-claim",
    name: "VDD",
    netId,
    scope: "local",
    owner: { kind: "power-marker", objectId: label.id },
    powerDomain: "vdd",
  });
  return label;
}

function runStructuralPolishOnSeed(
  doc: SchematicDocument,
  seed: PlacementCandidateV2,
) {
  const options = { search: { seed: 1, evaluations: 8 } };
  const ir = compileCircuitV2(doc, resolver, options);
  if ("error" in ir) throw new Error(ir.error.message);
  const routed = routeLayoutV2(ir, seed, resolver, options);
  const emit = (r: RoutedLayoutV2) =>
    emitAndPolishLayoutV2(ir, r, resolver, options);
  const initialOutcome = emit(routed);
  expect(initialOutcome?.gate0.ok).toBe(true);
  if (!initialOutcome) throw new Error("Initial emit failed");
  const finish = (o: NonNullable<ReturnType<typeof emit>>) => {
    const followed = followNetLabels(
      doc,
      resolver,
      o.result,
      options,
      () => false,
    );
    const replayed = transactions.replayEdits(doc, resolver, followed.edits);
    const baseDoc = replayed.ok ? replayed.document : o.finalDocument;
    const baseRes = replayed.ok ? followed : o.result;
    return clearStruckLabels(
      doc,
      resolver,
      { result: baseRes, final: baseDoc },
      () => false,
      ir.presentedSource,
      0,
    );
  };
  const initialDrawing = finish(initialOutcome);
  const polished = polishStructuralClarityV2(
    ir,
    initialDrawing,
    resolver,
    options,
    emit,
    finish,
    () => false,
  );
  return { ir, initialDrawing, polished };
}

describe("T292 Cycle 3 Round 1 structural motif clarity and continuous full-span VDD supply rails", () => {
  it("1. permits sidewaysDepartures within allowedCorners when row-aligning a parallel R||L||C tank bank", () => {
    const doc = wirePortTerminals(
      circuit(
        {
          gnd: "ground",
          l1: "inductor-compact",
          r1: "resistor",
          c1: "capacitor",
          m1: "nmos",
          m2: "nmos",
          i1: "current-source",
          p1: "port-filled",
        },
        {
          gndNet: ["gnd.0", "i1.-", "m1.B", "m2.B"],
          tailNet: ["i1.+", "m1.S", "m2.S"],
          tankNet: ["c1.2", "l1.2", "m1.G", "m2.D", "r1.2"],
          vddNet: ["c1.1", "l1.1", "m1.D", "r1.1"],
          inNet: ["m2.G", "p1.P"],
        },
      ),
    );
    addVddPowerLabel(doc, "vddNet", { x: 230, y: 90 });

    const seed: PlacementCandidateV2 = {
      placements: new Map([
        ["gnd", place(200, 360)],
        ["l1", place(220, 140)],
        ["r1", place(200, 200)],
        ["c1", place(250, 140)],
        ["m1", place(280, 230)],
        ["m2", place(190, 260)],
        ["i1", place(200, 320)],
        ["p1", place(150, 260)],
      ]),
      reservedLabelBoxes: [],
      addedMarkers: [],
      proxyEnergy: 0,
      tag: "staggered-parallel-tank",
    };

    const { initialDrawing, polished } = runStructuralPolishOnSeed(doc, seed);
    const beforeE = computeEnergyV2(initialDrawing.final, resolver);
    const afterE = computeEnergyV2(polished.final, resolver);

    expect(beforeE.details.misalignedLoads).toBeGreaterThan(0);
    expect(afterE.details.misalignedLoads).toBe(0);
    expect(compareEnergyV2(afterE, beforeE)).toBeLessThan(0);

    const ys = ["l1", "r1", "c1"].map(
      (id) =>
        polished.final.instances.find((i) => i.id === id)?.placement?.position
          .y,
    );
    expect(new Set(ys).size).toBe(1);
    expect(checkGate0Integrity(doc, polished.final, resolver).ok).toBe(true);
  });

  it("2. orders scrambled multi-stage CMOS inverter cascades strictly left-to-right on uniform PMOS/NMOS rows", () => {
    const doc = wirePortTerminals(
      circuit(
        {
          p1: "pmos",
          n1: "nmos",
          p2: "pmos",
          n2: "nmos",
          p3: "pmos",
          n3: "nmos",
          p4: "pmos",
          n4: "nmos",
          rin: "resistor",
          rfb: "resistor",
          g1: "ground",
          g2: "ground",
          g3: "ground",
          g4: "ground",
          inPort: "port",
          outPort: "port",
        },
        {
          vdd: ["p1.S", "p1.B", "p2.S", "p2.B", "p3.S", "p3.B", "p4.S", "p4.B"],
          inSrc: ["inPort.P", "rin.2"],
          n_in1: ["rin.1", "rfb.2", "p1.G", "n1.G"],
          n_out1: ["p1.D", "n1.D", "p2.G", "n2.G"],
          n_out2: ["p2.D", "n2.D", "p3.G", "n3.G", "rfb.1"],
          n_out3: ["p3.D", "n3.D", "p4.G", "n4.G"],
          n_out4: ["p4.D", "n4.D", "outPort.P"],
          gnd1: ["g1.0", "n1.S", "n1.B", "n2.B", "n3.B", "n4.B"],
          gnd2: ["g2.0", "n2.S"],
          gnd3: ["g3.0", "n3.S"],
          gnd4: ["g4.0", "n4.S"],
        },
      ),
    );
    addVddPowerLabel(doc, "vdd", { x: 420, y: 240 });

    const scrambledSeed: PlacementCandidateV2 = {
      placements: new Map([
        ["p1", place(420, 380)],
        ["n1", place(420, 440)],
        ["p2", place(330, 290)],
        ["n2", place(310, 360)],
        ["rin", place(370, 460)],
        ["rfb", place(360, 360)],
        ["g1", place(430, 480)],
        ["g2", place(320, 410)],
        ["inPort", place(350, 490)],
        ["p3", place(480, 310)],
        ["n3", place(480, 400)],
        ["p4", place(580, 370)],
        ["n4", place(580, 430)],
        ["g3", place(490, 480)],
        ["g4", place(590, 480)],
        ["outPort", place(610, 400, 0, "horizontal")],
      ]),
      reservedLabelBoxes: [],
      addedMarkers: [],
      proxyEnergy: 0,
      tag: "scrambled-cmos-cascade",
    };

    const { initialDrawing, polished } = runStructuralPolishOnSeed(
      doc,
      scrambledSeed,
    );
    const beforeE = computeEnergyV2(initialDrawing.final, resolver);
    const afterE = computeEnergyV2(polished.final, resolver);

    expect(afterE.total).toBeLessThan(beforeE.total - 100);
    expect(afterE.details.splitOutputColumns).toBe(0);
    expect(afterE.details.elevatedGroundMarkers).toBe(0);

    const posOf = (id: string) =>
      polished.final.instances.find((i) => i.id === id)?.placement?.position;
    const pXs = ["p1", "p2", "p3", "p4"].map((id) => posOf(id)?.x ?? 0);
    const pYs = ["p1", "p2", "p3", "p4"].map((id) => posOf(id)?.y ?? 0);
    const nYs = ["n1", "n2", "n3", "n4"].map((id) => posOf(id)?.y ?? 0);

    expect(pXs[0]).toBeLessThan(pXs[1] ?? 0);
    expect(pXs[1]).toBeLessThan(pXs[2] ?? 0);
    expect(pXs[2]).toBeLessThan(pXs[3] ?? 0);
    expect(new Set(pYs).size).toBe(1);
    expect(new Set(nYs).size).toBe(1);
    expect(checkGate0Integrity(doc, polished.final, resolver).ok).toBe(true);
  });

  it("3. synthesizes a single continuous full-span top VDD power-rail bar across stepped multi-drop supply terminals", () => {
    const doc = circuit(
      {
        r1: "resistor",
        r2: "resistor",
        r3: "resistor",
        g1: "ground",
        g2: "ground",
        g3: "ground",
      },
      {
        vdd: ["r1.1", "r2.1", "r3.1"],
        gnd1: ["r1.2", "g1.0"],
        gnd2: ["r2.2", "g2.0"],
        gnd3: ["r3.2", "g3.0"],
      },
    );
    const label = addVddPowerLabel(doc, "vdd", { x: 200, y: 70 });
    for (const [id, x, y] of [
      ["r1", 200, 140],
      ["r2", 280, 170],
      ["r3", 360, 170],
      ["g1", 200, 230],
      ["g2", 280, 230],
      ["g3", 360, 230],
    ] as const) {
      const inst = doc.instances.find((i) => i.id === id);
      if (inst) inst.placement = place(x, y);
    }
    // Stepped VDD routes: r1->r2 at y=90, but r2->r3 stepped down at y=120!
    doc.junctions.push({
      id: "j-r2",
      netId: "vdd",
      position: { x: 280, y: 120 },
      role: "branch",
    });
    const rA = createRoutePath({
      id: "rt-vdd-a",
      netId: "vdd",
      start: terminal("r1", "1"),
      end: { kind: "junction", junctionId: "j-r2" },
      bends: [
        { x: 200, y: 90 },
        { x: 280, y: 90 },
      ],
      modes: ["manual", "manual", "manual"],
    });
    const rB = createRoutePath({
      id: "rt-vdd-b",
      netId: "vdd",
      start: { kind: "junction", junctionId: "j-r2" },
      end: terminal("r2", "1"),
      bends: [],
      modes: ["manual"],
    });
    const rC = createRoutePath({
      id: "rt-vdd-c",
      netId: "vdd",
      start: { kind: "junction", junctionId: "j-r2" },
      end: terminal("r3", "1"),
      bends: [{ x: 360, y: 120 }],
      modes: ["manual", "manual"],
    });
    doc.routes.push(
      rA,
      rB,
      rC,
      createRoutePath({
        id: "rt-g1",
        netId: "gnd1",
        start: terminal("r1", "2"),
        end: terminal("g1", "0"),
        bends: [],
        modes: ["manual"],
      }),
      createRoutePath({
        id: "rt-g2",
        netId: "gnd2",
        start: terminal("r2", "2"),
        end: terminal("g2", "0"),
        bends: [],
        modes: ["manual"],
      }),
      createRoutePath({
        id: "rt-g3",
        netId: "gnd3",
        start: terminal("r3", "2"),
        end: terminal("g3", "0"),
        bends: [],
        modes: ["manual"],
      }),
    );
    // Anchor the power-label directly to rt-vdd-a to ensure route-anchored annotations survive replacement
    label.anchor = {
      kind: "route",
      routeId: "rt-vdd-a",
      legId: rA.legs[1]?.id ?? rA.legs[0]?.id ?? "",
      t: 0.5,
      normalOffset: 10,
      direction: "forward",
      orientation: "horizontal",
      fallbackPosition: { x: 240, y: 80 },
    };

    const reserved = new Set<string>([
      ...doc.instances.map((i) => i.id),
      ...doc.routes.map((r) => r.id),
      ...doc.junctions.map((j) => j.id),
      ...doc.annotations.map((a) => a.id),
    ]);
    const prailed = applyPowerRailPresentationV2({
      source: doc,
      current: doc,
      edits: [],
      resolver,
      fresh: makeFreshId(doc.id, reserved),
    });

    const railRoutes = prailed.document.routes.filter(
      (r) => r.netId === "vdd" && r.presentation === "power-rail",
    );
    expect(railRoutes.length).toBeGreaterThanOrEqual(2);
    // Every column from 200 through 360 must be covered by the top power-rail bar!
    const juncById = new Map(
      prailed.document.junctions.map((j) => [j.id, j.position]),
    );
    const barXs = railRoutes.flatMap((r) => {
      const pts: number[] = [];
      for (const ep of routeEndpoints(r)) {
        if (ep.kind === "junction") {
          const p = juncById.get(ep.junctionId);
          if (p) pts.push(p.x);
        }
      }
      return pts;
    });
    expect(Math.min(...barXs)).toBeLessThanOrEqual(200);
    expect(Math.max(...barXs)).toBeGreaterThanOrEqual(360);
    expect(
      checkGate0Integrity(doc, prailed.document, resolver).reasons,
    ).toEqual([]);
  });

  it.each([
    { outerY: 110, innerY: 130 },
    { outerY: 70, innerY: 110 },
  ])(
    "keeps separate physical VDD trees with the outer trunk at $outerY",
    ({ outerY, innerY }) => {
      const doc = circuit(
        { r1: "resistor", r2: "resistor", r3: "resistor", r4: "resistor" },
        {
          inner: ["r2.1", "r3.1"],
          outer: ["r1.1", "r4.1"],
          a: ["r1.2"],
          b: ["r2.2"],
          c: ["r3.2"],
          d: ["r4.2"],
        },
      );
      for (const [index, load] of doc.instances.entries()) {
        load.placement = place(100 + 100 * index, 150);
      }
      addVddPowerLabel(doc, "inner", { x: 250, y: 40 });
      addVddPowerLabel(doc, "outer", { x: 100, y: 40 });
      // The inner bar can move from y=130 to y=110 only when the
      // same-name outer supply leaves that track free.
      const edits = [
        createRoutePath({
          id: "short",
          netId: "inner",
          start: terminal("r2", "1"),
          end: terminal("r3", "1"),
          bends: [],
          modes: ["auto"],
        }),
        createRoutePath({
          id: "long",
          netId: "outer",
          start: terminal("r1", "1"),
          end: terminal("r4", "1"),
          bends: [
            { x: 100, y: outerY },
            { x: 400, y: outerY },
          ],
          modes: ["auto", "auto", "auto"],
        }),
      ].map((route) => ({ kind: "set_route_path" as const, route }));
      const placed = transactions.replayEdits(doc, resolver, edits);
      if (!placed.ok) throw new Error("Initial supply routes must replay");
      expect(
        checkGate0Integrity(doc, placed.document, resolver).reasons,
      ).toEqual([]);
      const rails = applyPowerRailPresentationV2({
        source: doc,
        current: placed.document,
        edits,
        resolver,
        fresh: makeFreshId(doc.id, new Set()),
      });
      const result = transactions.replayEdits(doc, resolver, rails.edits);
      if (!result.ok) throw new Error("Rail edits must replay");
      const report = checkGate0Integrity(doc, result.document, resolver);
      expect(report.logicalTerminalEquivalent).toBe(true);
      expect(report.terminalEquivalent).toBe(true);
      expect(report.reasons).toEqual([]);
      const geometry = resolveDocumentRoutingGeometry(
        result.document,
        resolver,
      );
      for (const [netId, height] of [
        ["inner", innerY],
        ["outer", outerY],
      ] as const) {
        const bars = result.document.routes.filter(
          (r) => r.netId === netId && r.presentation === "power-rail",
        );
        expect(bars.length).toBeGreaterThan(0);
        for (const bar of bars) {
          const points = geometry.routes.get(bar.id)?.centerline;
          expect(points?.every((p) => p.y === height)).toBe(true);
        }
      }
    },
  );

  function separatePortTrees() {
    const doc = wirePortTerminals(
      circuit(
        { r1: "resistor", p1: "port", r2: "resistor", p2: "port" },
        {
          VDD: ["r1.1", "p1.P", "r2.1", "p2.P"],
          a: ["r1.2"],
          b: ["r2.2"],
        },
      ),
    );
    for (const [i, instance] of doc.instances.entries()) {
      const x = 100 + 100 * i;
      instance.placement =
        instance.symbolId === "port" ? place(x, 130, 270) : place(x, 150);
    }
    addVddPowerLabel(doc, "VDD", { x: 250, y: 40 });
    const edits = ["1", "2"].map((k) => ({
      kind: "set_route_path" as const,
      route: createRoutePath({
        id: "branch" + k,
        netId: "VDD",
        start: terminal("r" + k, "1"),
        end: terminal("p" + k, "P"),
        bends: [],
        modes: ["auto"],
      }),
    }));
    const placed = transactions.replayEdits(doc, resolver, edits);
    if (!placed.ok) throw new Error("Port routes must replay");
    return {
      source: doc,
      current: placed.document,
      edits,
      resolver,
      fresh: makeFreshId(doc.id, new Set()),
    };
  }

  it("keeps separately drawn port trees on a single VDD Base Net", () => {
    const input = separatePortTrees();
    function checkTrees(document: SchematicDocument) {
      expect(
        checkGate0Integrity(input.source, document, resolver).reasons,
      ).toEqual([]);
      const { endpointToPhysicalComponent: groups } =
        deriveElectricalTopologyProjection(document, resolver);
      for (const key of ["1", "2"]) {
        const owner = groups.get("terminal:r" + key + ":1");
        expect(owner).toBeDefined();
        expect(groups.get("terminal:p" + key + ":P")).toBe(owner);
      }
      expect(groups.get("terminal:r1:1")).not.toBe(groups.get("terminal:r2:1"));
    }
    checkTrees(input.current);
    const rails = reusePlanning(() => applyPowerRailPresentationV2(input));
    const result = transactions.replayEdits(
      input.source,
      resolver,
      rails.edits,
    );
    if (!result.ok) throw new Error("Presented port routes must replay");
    checkTrees(result.document);
  });

  it.each([0, 1, 2, 3])(
    "stops after preview and %i terminal partition reads",
    (allowed) => {
      const input = separatePortTrees();
      const preview = vi.spyOn(transactions, "preview");
      const read = vi.spyOn(transactions, "terminalPartition");
      try {
        const result = applyPowerRailPresentationV2({
          ...input,
          stop: () =>
            preview.mock.calls.length > 0 && read.mock.calls.length >= allowed,
        });
        expect(preview).toHaveBeenCalledTimes(1);
        expect(read).toHaveBeenCalledTimes(allowed);
        expect(result.document).toBe(input.current);
        expect(result.edits).toEqual(input.edits);
      } finally {
        read.mockRestore();
        preview.mockRestore();
      }
    },
  );

  it("3b. preserves junction-owned VDD name-claims, keeps right-side rail captions near their original X, and seats parallel cascade feedback passives without collision", () => {
    // Part A: Junction-owned VDD name-claim + right-side route-anchored caption at x ~ 320
    const doc = circuit(
      {
        r1: "resistor",
        r2: "resistor",
        r3: "resistor",
        g1: "ground",
        g2: "ground",
        g3: "ground",
      },
      {
        vdd: ["r1.1", "r2.1", "r3.1"],
        gnd1: ["r1.2", "g1.0"],
        gnd2: ["r2.2", "g2.0"],
        gnd3: ["r3.2", "g3.0"],
      },
    );
    for (const [id, x, y] of [
      ["r1", 200, 140],
      ["r2", 280, 170],
      ["r3", 360, 170],
      ["g1", 200, 230],
      ["g2", 280, 230],
      ["g3", 360, 230],
    ] as const) {
      const inst = doc.instances.find((i) => i.id === id);
      if (inst) inst.placement = place(x, y);
    }
    doc.junctions.push({
      id: "j-r2-claim",
      netId: "vdd",
      position: { x: 280, y: 120 },
      role: "branch",
    });
    const rA = createRoutePath({
      id: "rt-vdd-a",
      netId: "vdd",
      start: terminal("r1", "1"),
      end: { kind: "junction", junctionId: "j-r2-claim" },
      bends: [
        { x: 200, y: 90 },
        { x: 280, y: 90 },
      ],
      modes: ["manual", "manual", "manual"],
    });
    const rB = createRoutePath({
      id: "rt-vdd-b",
      netId: "vdd",
      start: { kind: "junction", junctionId: "j-r2-claim" },
      end: terminal("r2", "1"),
      bends: [],
      modes: ["manual"],
    });
    const rC = createRoutePath({
      id: "rt-vdd-c",
      netId: "vdd",
      start: { kind: "junction", junctionId: "j-r2-claim" },
      end: terminal("r3", "1"),
      bends: [{ x: 360, y: 120 }],
      modes: ["manual", "manual"],
    });
    doc.routes.push(
      rA,
      rB,
      rC,
      createRoutePath({
        id: "rt-g1",
        netId: "gnd1",
        start: terminal("r1", "2"),
        end: terminal("g1", "0"),
        bends: [],
        modes: ["manual"],
      }),
      createRoutePath({
        id: "rt-g2",
        netId: "gnd2",
        start: terminal("r2", "2"),
        end: terminal("g2", "0"),
        bends: [],
        modes: ["manual"],
      }),
      createRoutePath({
        id: "rt-g3",
        netId: "gnd3",
        start: terminal("r3", "2"),
        end: terminal("g3", "0"),
        bends: [],
        modes: ["manual"],
      }),
    );
    // Junction-owned VDD name-claim + right-hand leg caption on rt-vdd-c (x in [280, 360])
    doc.connectivityEvidence.push({
      id: "claim-junc-vdd",
      kind: "name-claim",
      name: "VDD",
      netId: "vdd",
      scope: "local",
      owner: { kind: "power-marker", objectId: "j-r2-claim" },
      powerDomain: "vdd",
    });
    doc.annotations.push({
      id: "label-right-vdd",
      kind: "power-label",
      netId: "vdd",
      binding: { kind: "net-name", netId: "vdd" },
      anchor: {
        kind: "route",
        routeId: "rt-vdd-c",
        legId: rC.legs[0]?.id ?? "",
        t: 0.5,
        normalOffset: -10,
        direction: "forward",
        orientation: "horizontal",
        fallbackPosition: { x: 320, y: 110 },
      },
      alignment: "middle",
      rotation: 0,
      locked: false,
    });

    const reserved = new Set<string>([
      ...doc.instances.map((i) => i.id),
      ...doc.routes.map((r) => r.id),
      ...doc.junctions.map((j) => j.id),
      ...doc.annotations.map((a) => a.id),
    ]);
    const prailed = applyPowerRailPresentationV2({
      source: doc,
      current: doc,
      edits: [],
      resolver,
      fresh: makeFreshId(doc.id, reserved),
    });
    expect(
      checkGate0Integrity(doc, prailed.document, resolver).reasons,
    ).toEqual([]);
    const migratedLabel = prailed.document.annotations.find(
      (a) => a.id === "label-right-vdd",
    );
    const labelX =
      migratedLabel?.anchor.kind === "free"
        ? migratedLabel.anchor.position.x
        : (migratedLabel?.anchor.fallbackPosition.x ?? 0);
    // Must stay on the right half (>= 280), never jumping to the left overhang (180..200)
    expect(labelX).toBeGreaterThanOrEqual(280);

    // Part B: 2-stage CMOS inverter cascade with two parallel feedback passives (rfb || cfb)
    const dualFb = wirePortTerminals(
      circuit(
        {
          p1: "pmos",
          n1: "nmos",
          p2: "pmos",
          n2: "nmos",
          rfb: "resistor",
          cfb: "capacitor",
          g1: "ground",
          g2: "ground",
          inPort: "port",
          outPort: "port",
        },
        {
          vdd: ["p1.S", "p1.B", "p2.S", "p2.B"],
          nIn: ["inPort.P", "p1.G", "n1.G", "rfb.2", "cfb.2"],
          nMid: ["p1.D", "n1.D", "p2.G", "n2.G"],
          nOut: ["p2.D", "n2.D", "rfb.1", "cfb.1", "outPort.P"],
          gnd1: ["g1.0", "n1.S", "n1.B", "n2.B"],
          gnd2: ["g2.0", "n2.S"],
        },
      ),
    );
    addVddPowerLabel(dualFb, "vdd", { x: 360, y: 240 });
    const dualSeed: PlacementCandidateV2 = {
      placements: new Map([
        ["p1", place(430, 350)],
        ["n1", place(430, 420)],
        ["p2", place(330, 290)],
        ["n2", place(310, 360)],
        ["rfb", place(380, 460)],
        ["cfb", place(360, 310)],
        ["g1", place(440, 470)],
        ["g2", place(320, 410)],
        ["inPort", place(270, 450)],
        ["outPort", place(500, 360, 0, "horizontal")],
      ]),
      reservedLabelBoxes: [],
      addedMarkers: [],
      proxyEnergy: 0,
      tag: "dual-fb-cmos",
    };
    const { polished } = runStructuralPolishOnSeed(dualFb, dualSeed);
    const p1X =
      polished.final.instances.find((i) => i.id === "p1")?.placement?.position
        .x ?? 0;
    const p2X =
      polished.final.instances.find((i) => i.id === "p2")?.placement?.position
        .x ?? 0;
    expect(p1X).toBeLessThan(p2X);
    expect(checkGate0Integrity(dualFb, polished.final, resolver).ok).toBe(true);
  });

  it("4. centers an off-center horizontal feedback / Miller bridge passive over its active host", () => {
    const doc = wirePortTerminals(
      circuit(
        {
          amp1: "opamp",
          amp2: "opamp",
          cfb: "capacitor",
          cload: "capacitor",
          gnd: "ground",
          inPort: "port",
          outPort: "port",
        },
        {
          nIn: ["inPort.P", "cfb.2", "amp1.IN-"],
          nMid: ["cfb.1", "amp1.OUT", "amp2.IN-"],
          nOut: ["amp2.OUT", "cload.1", "outPort.P"],
          nPlus1: ["amp1.IN+"],
          nPlus2: ["amp2.IN+"],
          gndNet: ["cload.2", "gnd.0"],
        },
      ),
    );

    const offCenterSeed: PlacementCandidateV2 = {
      placements: new Map([
        ["amp1", place(430, 220)],
        ["amp2", place(530, 220)],
        ["cfb", place(460, 170, 90)],
        ["cload", place(570, 280)],
        ["gnd", place(570, 330)],
        ["outPort", place(590, 220, 0, "horizontal")],
        ["inPort", place(360, 170)],
      ]),
      reservedLabelBoxes: [],
      addedMarkers: [],
      proxyEnergy: 0,
      tag: "off-center-miller-cap",
    };

    const { initialDrawing, polished } = runStructuralPolishOnSeed(
      doc,
      offCenterSeed,
    );
    const beforeE = computeEnergyV2(initialDrawing.final, resolver);
    const afterE = computeEnergyV2(polished.final, resolver);

    expect(beforeE.details.offCenterPassives).toBeGreaterThan(0);
    expect(afterE.details.offCenterPassives).toBe(0);
    expect(compareEnergyV2(afterE, beforeE)).toBeLessThan(0);
    expect(checkGate0Integrity(doc, polished.final, resolver).ok).toBe(true);
  });

  it("5. restores horizontal-axis mirror symmetry on differential active-RC integrators", () => {
    const doc = wirePortTerminals(
      circuit(
        {
          x1: "opamp-differential",
          r1: "resistor",
          r2: "resistor",
          c1: "capacitor",
          c2: "capacitor",
          p1: "port",
          p2: "port",
          p3: "port",
          p4: "port",
        },
        {
          inN: ["p1.P", "r1.1"],
          inP: ["p2.P", "r2.1"],
          sumUpper: ["r1.2", "c1.2", "x1.IN-"],
          sumLower: ["r2.2", "c2.2", "x1.IN+"],
          outUpper: ["c1.1", "p3.P", "x1.OUT-"],
          outLower: ["c2.1", "p4.P", "x1.OUT+"],
        },
      ),
    );

    const skewedSeed: PlacementCandidateV2 = {
      placements: new Map([
        ["x1", place(560, 250)],
        ["r1", place(450, 180, 90)],
        ["r2", place(440, 260, 90)],
        ["c1", place(560, 180, 90)],
        ["c2", place(490, 290, 90)],
        ["p1", place(390, 180)],
        ["p2", place(380, 260)],
        ["p3", place(620, 240, 0, "horizontal")],
        ["p4", place(610, 290, 0, "horizontal")],
      ]),
      reservedLabelBoxes: [],
      addedMarkers: [],
      proxyEnergy: 0,
      tag: "skewed-diff-active-rc",
    };

    const { initialDrawing, polished } = runStructuralPolishOnSeed(
      doc,
      skewedSeed,
    );
    const beforeE = computeEnergyV2(initialDrawing.final, resolver);
    const afterE = computeEnergyV2(polished.final, resolver);

    expect(beforeE.details.diffPassiveAsymmetry).toBeGreaterThan(0);
    expect(afterE.details.diffPassiveAsymmetry).toBe(0);
    expect(afterE.details.offCenterPassives).toBe(0);
    expect(afterE.total).toBeLessThan(beforeE.total - 60);

    const posOf = (id: string) =>
      polished.final.instances.find((i) => i.id === id)?.placement?.position;
    expect(posOf("r1")?.x).toBe(posOf("r2")?.x);
    expect(
      Math.abs((posOf("c1")?.x ?? 0) - (posOf("c2")?.x ?? 0)),
    ).toBeLessThanOrEqual(10);
    expect(posOf("c1")?.x).toBe(posOf("c2")?.x);
    expect(((posOf("c1")?.y ?? 0) + (posOf("c2")?.y ?? 0)) / 2).toBeCloseTo(
      posOf("x1")?.y ?? 0,
      5,
    );
    expect(checkGate0Integrity(doc, polished.final, resolver).ok).toBe(true);
  });

  it("6. extracts wedged cross-coupled varactor diodes while carrying top drain inductors onto the moved channel columns", () => {
    const doc = wirePortTerminals(
      circuit(
        {
          m1: "nmos",
          m2: "nmos",
          l1: "inductor-compact",
          l2: "inductor-compact",
          d1: "diode",
          d2: "diode",
          i1: "current-source",
          gnd: "ground",
          pTune: "port",
        },
        {
          vdd: ["l1.1", "l2.1"],
          drainL: ["d1.K", "l1.2", "m1.D", "m2.G"],
          drainR: ["d2.K", "l2.2", "m2.D", "m1.G"],
          tune: ["d1.A", "d2.A", "pTune.P"],
          tail: ["i1.+", "m1.S", "m2.S"],
          gndNet: ["gnd.0", "i1.-", "m1.B", "m2.B"],
        },
      ),
    );
    addVddPowerLabel(doc, "vdd", { x: 390, y: 80 });

    const wedgedSeed: PlacementCandidateV2 = {
      placements: new Map([
        ["m1", place(280, 250, 0, "horizontal")],
        ["m2", place(500, 250, 0, "none")],
        ["l1", place(270, 140)],
        ["l2", place(510, 140)],
        ["d1", place(360, 250, 0, "horizontal")],
        ["d2", place(420, 250, 0, "none")],
        ["i1", place(390, 300)],
        ["gnd", place(390, 340)],
        ["pTune", place(540, 220, 0, "horizontal")],
      ]),
      reservedLabelBoxes: [],
      addedMarkers: [],
      proxyEnergy: 0,
      tag: "wedged-vco-varactors",
    };

    const { initialDrawing, polished } = runStructuralPolishOnSeed(
      doc,
      wedgedSeed,
    );
    const beforeE = computeEnergyV2(initialDrawing.final, resolver);
    const afterE = computeEnergyV2(polished.final, resolver);

    expect(beforeE.details.signalCrossings).toBeGreaterThan(0);
    expect(afterE.details.signalCrossings).toBeLessThan(
      beforeE.details.signalCrossings,
    );
    expect(afterE.details.motifIntrusions).toBe(0);
    expect(afterE.details.brokenStacks).toBe(0);
    expect(afterE.details.misalignedLoads).toBe(0);
    expect(afterE.total).toBeLessThan(beforeE.total - 60);
    expect(checkGate0Integrity(doc, polished.final, resolver).ok).toBe(true);
  });

  it("7. batch-reflects standalone right-facing MOS/BJT controls and aligns kinked series resistor dividers with tap-driven comparators", () => {
    const doc = wirePortTerminals(
      circuit(
        {
          q1: "npn",
          gnd1: "ground",
          p1: "port-filled",
          x1: "comparator",
          x2: "comparator",
          r1: "resistor",
          r2: "resistor",
          r3: "resistor",
          gnd2: "ground",
          p2: "port-filled",
          out1: "port",
          out2: "port",
        },
        {
          gndA: ["gnd1.0", "q1.E"],
          baseIn: ["p1.P", "q1.B"],
          sigOut: ["q1.C", "x1.IN-", "x2.IN-"],
          vrefTop: ["p2.P", "r1.1"],
          tap1: ["r1.2", "r2.1", "x1.IN+"],
          tap2: ["r2.2", "r3.1", "x2.IN+"],
          gndB: ["gnd2.0", "r3.2"],
          o1: ["x1.OUT", "out1.P"],
          o2: ["x2.OUT", "out2.P"],
        },
      ),
    );

    const kinkedSeed: PlacementCandidateV2 = {
      placements: new Map([
        ["q1", place(390, 210, 0, "horizontal")],
        ["gnd1", place(390, 330)],
        ["p1", place(320, 210)],
        ["r1", place(460, 170)],
        ["r2", place(460, 230)],
        ["r3", place(500, 280)],
        ["gnd2", place(500, 330)],
        ["p2", place(460, 130, 90)],
        ["x1", place(550, 200)],
        ["x2", place(630, 240)],
        ["out1", place(700, 200, 0, "horizontal")],
        ["out2", place(700, 240, 0, "horizontal")],
      ]),
      reservedLabelBoxes: [],
      addedMarkers: [],
      proxyEnergy: 0,
      tag: "kinked-divider-and-right-bjt",
    };

    const { initialDrawing, polished } = runStructuralPolishOnSeed(
      doc,
      kinkedSeed,
    );
    const beforeE = computeEnergyV2(initialDrawing.final, resolver);
    const afterE = computeEnergyV2(polished.final, resolver);

    expect(beforeE.details.splitDividers).toBeGreaterThan(0);
    expect(afterE.details.splitDividers).toBe(0);
    expect(afterE.details.standaloneRightGates).toBe(0);
    expect(compareEnergyV2(afterE, beforeE)).toBeLessThan(0);

    const rXs = ["r1", "r2", "r3"].map(
      (id) =>
        polished.final.instances.find((i) => i.id === id)?.placement?.position
          .x,
    );
    expect(new Set(rXs).size).toBe(1);
    expect(checkGate0Integrity(doc, polished.final, resolver).ok).toBe(true);
  });
});
