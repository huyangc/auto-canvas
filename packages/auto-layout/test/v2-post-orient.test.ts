import {
  createEmptyProject,
  createRoutePath,
  type RouteEndpoint,
} from "@icm/model";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { describe, expect, it } from "vitest";
import { preservePortSeats } from "../src/drawing-ports.js";
import { pinPoints } from "../src/geometry.js";
import {
  checkGate0Integrity,
  computeEnergyV2,
  planAutoLayout,
} from "../src/index.js";
import { parallelWireClearance } from "../src/parallel-wire-clearance.js";
import { improveSignalTracks } from "../src/signal-tracks.js";
import { replayEdits } from "../src/transaction.js";
import { keepLocalStubs, localStubs } from "../src/v2/intent-stubs.js";
import { corridorPaths } from "../src/v2/joint-routing.js";
import { moduleFlowCandidatesV2 } from "../src/v2/module-flow.js";
import { compileCircuitV2 } from "../src/v2/motif-compiler.js";
import { generatePlacementCandidatesV2 } from "../src/v2/parametric-placer.js";
import { routeLayoutV2 } from "../src/v2/pathfinder-router.js";
import { guideGraph } from "../src/v2/topology-graph.js";
import { circuit } from "./document-fixture.js";

const resolver = createProjectSymbolResolver(
  createEmptyProject("post-orient", "PostOrient"),
  builtInSymbols,
);

const v2Options = {
  engine: "v2" as const,
  search: { seed: 1, evaluations: 8 },
};

const terminal = (instanceId: string, pinName: string): RouteEndpoint => ({
  kind: "terminal",
  instanceId,
  pinName,
});

describe("T285 post-topology orientation, symmetric pairs, and guard-aware reconnection", () => {
  it("exposes two-grid corridor tracks and avoids tight body / parallel-wire traps during module shifts", () => {
    const tracks = corridorPaths(
      { x: 0, y: 0 },
      { x: 100, y: 40 },
      [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
        { x: 100, y: 40 },
      ],
      10,
      true,
    );
    expect(
      tracks.some((p) => p.length === 4 && p[1]?.y === -20 && p[2]?.y === -20),
    ).toBe(true);

    // Moving driver pMove from y=20 to y=0 aligns its main signal to pEast (y=0),
    // while its auxiliary lead to pAux (100, 40) faces:
    // - elbow via y=40 blocked by locked obstacle body at (45, 35) (within 0.75*grid),
    // - +1*grid corridor y=-10 violating <2*grid parallel clearance against locked wire at y=0? No, locked bar at y=10 (x=20..90),
    //   so direct elbow via y=0 is blocked by pEast/main, y=20 is 1*grid from y=10, and y=-20 is >=2*grid clear!
    const doc = circuit(
      {
        pMove: "port",
        pEast: "port",
        pAux: "port",
        pBarL: "port",
        pBarR: "port",
        rBlock: "resistor",
      },
      {
        sig: ["pMove.P", "pEast.P"],
        aux: ["pMove.P", "pAux.P"],
        bar: ["pBarL.P", "pBarR.P"],
        blk: ["rBlock.1", "rBlock.2"],
      },
    );
    // Keep pMove on two separate nets by using an inverter instead of a 1-pin port!
    const invDoc = circuit(
      {
        uMove: "resistor",
        pIn: "port",
        pOut: "port",
        pBarL: "port",
        pBarR: "port",
        rBlock: "resistor",
      },
      {
        netIn: ["pIn.P", "uMove.1"],
        netOut: ["uMove.2", "pOut.P"],
        netBar: ["pBarL.P", "pBarR.P"],
        netBlk: ["rBlock.1", "rBlock.2"],
      },
    );
    invDoc.presentation.grid = 10;
    invDoc.netlist = {
      name: "guard_corridor_fixture",
      formalParameters: [],
      terminals: ["pIn", "pOut", "pBarL", "pBarR"].map((id, idx) => ({
        id: `t-${id}`,
        name: id,
        netId: ["netIn", "netOut", "netBar", "netBar"][idx] ?? "netBar",
        direction: "inout" as const,
        interfaceInstanceIds: [id],
      })),
    };
    const ir = compileCircuitV2(invDoc, resolver, v2Options);
    if ("error" in ir) throw Error(ir.error.message);

    const place = (
      id: string,
      x: number,
      y: number,
      rotation: 0 | 90 | 180 | 270 = 0,
    ) => {
      const inst = invDoc.instances.find((i) => i.id === id);
      if (!inst) throw Error(`missing ${id}`);
      inst.placement = { position: { x, y }, rotation, mirror: "none" };
    };
    // Place outer envelope guard + locked objects so enclosingBox top-left stays fixed
    place("pIn", -120, 0, 0);
    place("pBarL", 50, -80, 0);
    place("pBarR", 160, -10, 180);
    place("uMove", 0, 20, 270);
    place("pOut", 160, 50, 180);
    // Block the lower elbow (y=50 around x=90) while leaving the +2*grid corridor y=20 clear
    place("rBlock", 90, 60, 90);
    invDoc.layoutGroups.push({
      id: "locked-env",
      kind: "custom",
      objectIds: ["pIn", "pOut", "pBarL", "pBarR", "rBlock"],
      locked: true,
    });

    const pts = new Map(
      pinPoints(invDoc, resolver).map((p) => [
        `${p.instanceId}.${p.pinName}`,
        p.point,
      ]),
    );
    const pt = (k: string) => {
      const v = pts.get(k);
      if (!v) throw Error(`missing pin ${k}`);
      return v;
    };

    const inP = pt("pIn.P");
    const u1 = pt("uMove.1");
    const u2 = pt("uMove.2");
    const uA = u1.x < u2.x ? u1 : u2;
    const uY = u1.x < u2.x ? u2 : u1;
    const pinLeft = u1.x < u2.x ? "1" : "2";
    const pinRight = u1.x < u2.x ? "2" : "1";
    const outP = pt("pOut.P");
    const barL = pt("pBarL.P");
    const barR = pt("pBarR.P");
    const blk1 = pt("rBlock.1");
    const blk2 = pt("rBlock.2");

    invDoc.routes.push(
      // Bent input lead from pIn (y=0) to uMove.A (y=20)
      createRoutePath({
        id: "r-in",
        netId: "netIn",
        start: terminal("pIn", "P"),
        end: terminal("uMove", pinLeft),
        bends: [
          { x: -60, y: inP.y },
          { x: -60, y: uA.y },
        ],
        modes: ["auto", "auto", "auto"],
      }),
      // Detoured 4-bend output lead from uMove right pin (y=20) to pOut (y=40) around rBlock
      createRoutePath({
        id: "r-out",
        netId: "netOut",
        start: terminal("uMove", pinRight),
        end: terminal("pOut", "P"),
        bends: [
          { x: uY.x + 10, y: uY.y },
          { x: uY.x + 10, y: 90 },
          { x: outP.x - 10, y: 90 },
          { x: outP.x - 10, y: outP.y },
        ],
        modes: ["auto", "auto", "auto", "auto", "auto"],
      }),
      // Locked horizontal bar at y = -10 spanning x = 70..150, so y = 0 has only 1*grid clearance!
      createRoutePath({
        id: "r-bar",
        netId: "netBar",
        start: terminal("pBarL", "P"),
        end: terminal("pBarR", "P"),
        bends: [
          { x: barL.x + 10, y: barL.y },
          { x: barL.x + 10, y: barR.y },
        ],
        modes: ["locked", "locked", "locked"],
      }),
      createRoutePath({
        id: "r-blk",
        netId: "netBlk",
        start: terminal("rBlock", "1"),
        end: terminal("rBlock", "2"),
        bends: [
          {
            x: blk1.x + (blk1.x < blk2.x ? -10 : 10),
            y: blk1.y,
          },
          {
            x: blk1.x + (blk1.x < blk2.x ? -10 : 10),
            y: blk1.y + 20,
          },
          {
            x: blk2.x + (blk2.x > blk1.x ? 10 : -10),
            y: blk2.y + 20,
          },
          {
            x: blk2.x + (blk2.x > blk1.x ? 10 : -10),
            y: blk2.y,
          },
        ],
        modes: ["locked", "locked", "locked", "locked", "locked"],
      }),
    );

    const beforePar = parallelWireClearance(invDoc, resolver).shortfallGrid2;
    const beforeCorners = computeEnergyV2(invDoc, resolver).details
      .visibleCorners;
    const seedRoute = invDoc.routes[0];
    if (!seedRoute) throw Error("missing seed route");
    const next = improveSignalTracks(
      invDoc,
      resolver,
      {
        edits: [{ kind: "set_route_path", route: seedRoute }],
        groups: [],
        diagnostics: [],
      },
      invDoc,
      () => false,
      invDoc,
      0,
      "R182",
      preservePortSeats(resolver, () => false),
      (d) =>
        moduleFlowCandidatesV2(ir, d, resolver, () => false, "joint-groups"),
    );
    expect(checkGate0Integrity(invDoc, next.final, resolver).reasons).toEqual(
      [],
    );
    expect(
      parallelWireClearance(next.final, resolver).shortfallGrid2,
    ).toBeLessThanOrEqual(beforePar);
    expect(
      computeEnergyV2(next.final, resolver).details.visibleCorners,
    ).toBeLessThan(beforeCorners);
    void doc;
  });

  it("shifts a matched differential pair jointly along Y without moving its tail junction or breaking symmetry", () => {
    const doc = circuit(
      {
        m1: "nmos",
        m2: "nmos",
        mt: "nmos",
        vb: "port",
        inP: "port",
        inN: "port",
        outP: "port",
        outN: "port",
        vss: "ground",
      },
      {
        vip: ["inP.P", "m1.G"],
        vin: ["inN.P", "m2.G"],
        vop: ["m1.D", "outP.P"],
        von: ["m2.D", "outN.P"],
        tail: ["m1.S", "m2.S", "mt.D"],
        vbias: ["vb.P", "mt.G"],
        gnd: ["mt.S", "vss.0"],
      },
    );
    doc.presentation.grid = 10;
    doc.netlist = {
      name: "diff_pair_joint_shift",
      formalParameters: [],
      terminals: (
        [
          ["inP", "vip"],
          ["inN", "vin"],
          ["outP", "vop"],
          ["outN", "von"],
          ["vb", "vbias"],
        ] as const
      ).map(([id, netId]) => ({
        id: `t-${id}`,
        name: id,
        netId,
        direction: "inout" as const,
        interfaceInstanceIds: [id],
      })),
    };
    const ir = compileCircuitV2(doc, resolver, v2Options);
    if ("error" in ir) throw Error(ir.error.message);
    expect(
      ir.stages.some((s) =>
        s.symmetry?.pairs.some(
          ([a, b]) => (a === "m1" && b === "m2") || (a === "m2" && b === "m1"),
        ),
      ),
    ).toBe(true);

    const setPlacement = (
      id: string,
      x: number,
      y: number,
      rotation: 0 | 90 | 180 | 270 = 0,
      mirror: "none" | "horizontal" = "none",
    ) => {
      const inst = doc.instances.find((i) => i.id === id);
      if (!inst) throw Error(`missing ${id}`);
      inst.placement = { position: { x, y }, rotation, mirror };
    };
    setPlacement("outP", -40, -100, 90);
    setPlacement("outN", 40, -100, 90);
    // m1 and m2 sit 20 units below inP / inN, creating symmetric jogs on both gate leads!
    setPlacement("m1", -50, 20, 0, "none");
    setPlacement("m2", 50, 20, 0, "horizontal");
    setPlacement("inP", -140, 0, 0);
    setPlacement("inN", 140, 0, 180);
    setPlacement("mt", -10, 130, 0, "none");
    setPlacement("vb", -100, 130, 0);
    setPlacement("vss", 0, 200, 0);

    const pts = new Map(
      pinPoints(doc, resolver).map((p) => [
        `${p.instanceId}.${p.pinName}`,
        p.point,
      ]),
    );
    const p = (k: string) => {
      const v = pts.get(k);
      if (!v) throw Error(`missing ${k}`);
      return v;
    };

    doc.junctions.push({
      id: "j-tail",
      netId: "tail",
      position: { x: 0, y: 80 },
      role: "route-anchor",
    });
    doc.layoutGroups.push({
      id: "locked-ports",
      kind: "custom",
      objectIds: ["inP", "inN", "outP", "outN", "mt", "vb", "vss"],
      locked: true,
    });

    const m1G = p("m1.G"),
      m2G = p("m2.G"),
      inPP = p("inP.P"),
      inNP = p("inN.P"),
      m1D = p("m1.D"),
      m2D = p("m2.D"),
      m1S = p("m1.S"),
      m2S = p("m2.S");

    doc.routes.push(
      createRoutePath({
        id: "r-vip",
        netId: "vip",
        start: terminal("inP", "P"),
        end: terminal("m1", "G"),
        bends: [
          { x: -100, y: inPP.y },
          { x: -100, y: m1G.y },
        ],
        modes: ["auto", "auto", "auto"],
      }),
      createRoutePath({
        id: "r-vin",
        netId: "vin",
        start: terminal("inN", "P"),
        end: terminal("m2", "G"),
        bends: [
          { x: 100, y: inNP.y },
          { x: 100, y: m2G.y },
        ],
        modes: ["auto", "auto", "auto"],
      }),
      createRoutePath({
        id: "r-vop",
        netId: "vop",
        start: terminal("outP", "P"),
        end: terminal("m1", "D"),
        bends: m1D.x === p("outP.P").x ? [] : [{ x: m1D.x, y: p("outP.P").y }],
        modes: m1D.x === p("outP.P").x ? ["auto"] : ["auto", "auto"],
      }),
      createRoutePath({
        id: "r-von",
        netId: "von",
        start: terminal("outN", "P"),
        end: terminal("m2", "D"),
        bends: m2D.x === p("outN.P").x ? [] : [{ x: m2D.x, y: p("outN.P").y }],
        modes: m2D.x === p("outN.P").x ? ["auto"] : ["auto", "auto"],
      }),
      createRoutePath({
        id: "r-s1",
        netId: "tail",
        start: terminal("m1", "S"),
        end: { kind: "junction", junctionId: "j-tail" },
        bends: [{ x: m1S.x, y: 80 }],
        modes: ["auto", "auto"],
      }),
      createRoutePath({
        id: "r-s2",
        netId: "tail",
        start: terminal("m2", "S"),
        end: { kind: "junction", junctionId: "j-tail" },
        bends: [{ x: m2S.x, y: 80 }],
        modes: ["auto", "auto"],
      }),
      createRoutePath({
        id: "r-tail-d",
        netId: "tail",
        start: { kind: "junction", junctionId: "j-tail" },
        end: terminal("mt", "D"),
        bends: p("mt.D").x === 0 ? [] : [{ x: p("mt.D").x, y: 80 }],
        modes: p("mt.D").x === 0 ? ["locked"] : ["locked", "locked"],
      }),
      createRoutePath({
        id: "r-vb",
        netId: "vbias",
        start: terminal("vb", "P"),
        end: terminal("mt", "G"),
        bends: [],
        modes: ["locked"],
      }),
      createRoutePath({
        id: "r-vss",
        netId: "gnd",
        start: terminal("mt", "S"),
        end: terminal("vss", "0"),
        bends: [],
        modes: ["locked"],
      }),
    );

    const beforeE = computeEnergyV2(doc, resolver);
    const proposals = moduleFlowCandidatesV2(
      ir,
      doc,
      resolver,
      () => false,
      "joint-groups",
    );
    const pairProposal = proposals.find(
      (pr) =>
        pr.prefix.some(
          (e) => e.kind === "move_instance" && e.instanceId === "m1",
        ) &&
        pr.prefix.some(
          (e) => e.kind === "move_instance" && e.instanceId === "m2",
        ),
    );
    expect(pairProposal).toBeDefined();
    if (!pairProposal) return;
    const tx = replayEdits(doc, resolver, [
      ...pairProposal.prefix,
      ...pairProposal.routes.map((route) => ({
        kind: "set_route_path" as const,
        route,
      })),
    ]);
    expect(tx.ok).toBe(true);
    if (!tx.ok) return;
    const afterE = computeEnergyV2(tx.document, resolver);
    expect(afterE.details.symmetryViolations).toBe(0);
    expect(afterE.details.visibleCorners).toBeLessThan(
      beforeE.details.visibleCorners,
    );
  });

  it("reflects a symmetric differential pair jointly across both channels while keeping channel contacts fixed", () => {
    const doc = circuit(
      {
        m1: "nmos",
        m2: "nmos",
        mt: "nmos",
        vb: "port",
        inP: "port",
        inN: "port",
        outP: "port",
        outN: "port",
        vss: "ground",
      },
      {
        vip: ["inP.P", "m1.G"],
        vin: ["inN.P", "m2.G"],
        vop: ["m1.D", "outP.P"],
        von: ["m2.D", "outN.P"],
        tail: ["m1.S", "m2.S", "mt.D"],
        vbias: ["vb.P", "mt.G"],
        gnd: ["mt.S", "vss.0"],
      },
    );
    doc.presentation.grid = 10;
    doc.netlist = {
      name: "diff_pair_joint_orient",
      formalParameters: [],
      terminals: (
        [
          ["inP", "vip"],
          ["inN", "vin"],
          ["outP", "vop"],
          ["outN", "von"],
          ["vb", "vbias"],
        ] as const
      ).map(([id, netId]) => ({
        id: `t-${id}`,
        name: id,
        netId,
        direction: "inout" as const,
        interfaceInstanceIds: [id],
      })),
    };
    const ir = compileCircuitV2(doc, resolver, v2Options);
    if ("error" in ir) throw Error(ir.error.message);

    const setPlacement = (
      id: string,
      x: number,
      y: number,
      rotation: 0 | 90 | 180 | 270 = 0,
      mirror: "none" | "horizontal" = "none",
    ) => {
      const inst = doc.instances.find((i) => i.id === id);
      if (!inst) throw Error(`missing ${id}`);
      inst.placement = { position: { x, y }, rotation, mirror };
    };
    // Place m1 and m2 facing INWARD (m1 mirrored so its gate faces right; m2 unmirrored so its gate faces left),
    // forcing both gate leads from outer ports inP (-160, 0) and inN (160, 0) to detour around the channels!
    setPlacement("m1", -40, 0, 0, "horizontal");
    setPlacement("m2", 40, 0, 0, "none");
    setPlacement("inP", -160, 0, 0);
    setPlacement("inN", 160, 0, 180);
    setPlacement("outP", -50, -100, 90);
    setPlacement("outN", 50, -100, 90);
    setPlacement("mt", -10, 130, 0, "none");
    setPlacement("vb", -100, 130, 0);
    setPlacement("vss", 0, 200, 0);

    const pts = new Map(
      pinPoints(doc, resolver).map((p) => [
        `${p.instanceId}.${p.pinName}`,
        p.point,
      ]),
    );
    const p = (k: string) => {
      const v = pts.get(k);
      if (!v) throw Error(`missing ${k}`);
      return v;
    };

    const m1D = p("m1.D"),
      m2D = p("m2.D"),
      m1S = p("m1.S"),
      m2S = p("m2.S"),
      m1G = p("m1.G"),
      m2G = p("m2.G");
    // Re-center outP and outN directly over m1.D and m2.D so drains are vertical lines
    setPlacement("outP", m1D.x, -100, 90);
    setPlacement("outN", m2D.x, -100, 90);
    doc.junctions.push({
      id: "j-tail",
      netId: "tail",
      position: { x: 0, y: 80 },
      role: "route-anchor",
    });

    doc.routes.push(
      createRoutePath({
        id: "r-vip",
        netId: "vip",
        start: terminal("inP", "P"),
        end: terminal("m1", "G"),
        bends: [
          { x: -110, y: 0 },
          { x: -110, y: 50 },
          { x: m1G.x + 20, y: 50 },
          { x: m1G.x + 20, y: m1G.y },
        ],
        modes: ["auto", "auto", "auto", "auto", "auto"],
      }),
      createRoutePath({
        id: "r-vin",
        netId: "vin",
        start: terminal("inN", "P"),
        end: terminal("m2", "G"),
        bends: [
          { x: 110, y: 0 },
          { x: 110, y: 50 },
          { x: m2G.x - 20, y: 50 },
          { x: m2G.x - 20, y: m2G.y },
        ],
        modes: ["auto", "auto", "auto", "auto", "auto"],
      }),
      createRoutePath({
        id: "r-vop",
        netId: "vop",
        start: terminal("outP", "P"),
        end: terminal("m1", "D"),
        bends: [],
        modes: ["auto"],
      }),
      createRoutePath({
        id: "r-von",
        netId: "von",
        start: terminal("outN", "P"),
        end: terminal("m2", "D"),
        bends: [],
        modes: ["auto"],
      }),
      createRoutePath({
        id: "r-s1",
        netId: "tail",
        start: terminal("m1", "S"),
        end: { kind: "junction", junctionId: "j-tail" },
        bends: [{ x: m1S.x, y: 80 }],
        modes: ["auto", "auto"],
      }),
      createRoutePath({
        id: "r-s2",
        netId: "tail",
        start: terminal("m2", "S"),
        end: { kind: "junction", junctionId: "j-tail" },
        bends: [{ x: m2S.x, y: 80 }],
        modes: ["auto", "auto"],
      }),
      createRoutePath({
        id: "r-tail-d",
        netId: "tail",
        start: { kind: "junction", junctionId: "j-tail" },
        end: terminal("mt", "D"),
        bends: p("mt.D").x === 0 ? [] : [{ x: p("mt.D").x, y: 80 }],
        modes: p("mt.D").x === 0 ? ["locked"] : ["locked", "locked"],
      }),
      createRoutePath({
        id: "r-vb",
        netId: "vbias",
        start: terminal("vb", "P"),
        end: terminal("mt", "G"),
        bends: [],
        modes: ["locked"],
      }),
      createRoutePath({
        id: "r-vss",
        netId: "gnd",
        start: terminal("mt", "S"),
        end: terminal("vss", "0"),
        bends: [],
        modes: ["locked"],
      }),
    );

    const beforeContacts = pinPoints(doc, resolver).filter(
      (pt) =>
        (pt.instanceId === "m1" || pt.instanceId === "m2") &&
        (pt.pinName === "D" || pt.pinName === "S"),
    );
    const proposals = moduleFlowCandidatesV2(
      ir,
      doc,
      resolver,
      () => false,
      "orient",
    );
    const straightPair = proposals.find(
      (pr) =>
        pr.prefix.some((e) => "instanceId" in e && e.instanceId === "m1") &&
        pr.prefix.some((e) => "instanceId" in e && e.instanceId === "m2"),
    );
    expect(straightPair).toBeDefined();
    if (!straightPair) return;
    const tx = replayEdits(doc, resolver, [
      ...straightPair.prefix,
      ...straightPair.routes.map((route) => ({
        kind: "set_route_path" as const,
        route,
      })),
    ]);
    expect(tx.ok).toBe(true);
    if (!tx.ok) return;
    const afterContacts = pinPoints(tx.document, resolver).filter(
      (pt) =>
        (pt.instanceId === "m1" || pt.instanceId === "m2") &&
        (pt.pinName === "D" || pt.pinName === "S"),
    );
    expect(afterContacts).toEqual(beforeContacts);
    const afterE = computeEnergyV2(tx.document, resolver);
    expect(afterE.details.symmetryViolations).toBe(0);
    expect(afterE.details.visibleCorners).toBeLessThan(
      computeEnergyV2(doc, resolver).details.visibleCorners,
    );
  });

  it("recognizes and preserves repeated named-ground stubs on canonical ground rails", () => {
    const doc = circuit(
      {
        vdd: "vdd-port",
        m1: "pmos",
        m2: "pmos",
        g1: "ground",
        g2: "ground",
        r1: "resistor",
        r2: "resistor",
      },
      {
        VDD: ["vdd.P", "m1.S", "m2.S"],
        bias: ["m1.G", "m2.G", "m1.D"],
        n1: ["m1.D", "r1.1"],
        n2: ["m2.D", "r2.1"],
        GND: ["r1.2", "g1.0", "r2.2", "g2.0"],
      },
    );
    doc.presentation.grid = 10;
    doc.connectivityEvidence.push(
      {
        id: "vdd-src",
        kind: "spice-source",
        netId: "VDD",
        sourceNetId: "VDD",
      },
      {
        id: "vdd-claim",
        kind: "name-claim",
        netId: "VDD",
        name: "VDD",
        scope: "global",
        powerDomain: "vdd",
        owner: { kind: "global-declaration", sourceNetId: "VDD" },
      },
      {
        id: "gnd-src",
        kind: "spice-source",
        netId: "GND",
        sourceNetId: "0",
      },
      {
        id: "gnd-claim",
        kind: "name-claim",
        netId: "GND",
        name: "VSS",
        scope: "global",
        powerDomain: "ground",
        owner: { kind: "global-declaration", sourceNetId: "0" },
      },
    );
    const ir = compileCircuitV2(doc, resolver, v2Options);
    if ("error" in ir) throw Error(ir.error.message);

    const candidate = generatePlacementCandidatesV2(ir, v2Options)[0];
    if (!candidate) throw Error("missing placement candidate");
    const routed = routeLayoutV2(ir, candidate, resolver, v2Options);
    const graph = guideGraph(ir, routed);
    expect(graph).toBeDefined();
    if (!graph) return;

    // Ensure repeated ground rails whose markerSymbolId is canonical "ground"
    // still recognize "named-ground" instances on local 2-pin physical trees.
    const gndNet = ir.nets.get("GND");
    if (gndNet) gndNet.markerSymbolId = "ground";
    const gndInsts = [...ir.instances.values()]
      .filter((i) => i.symbolId === "ground")
      .sort((a, b) => a.id.localeCompare(b.id));
    expect(gndInsts.length).toBeGreaterThanOrEqual(2);
    for (const g of gndInsts) g.symbolId = "named-ground";

    const stubs = [...localStubs(ir, graph)];
    expect(stubs.map((s) => s.marker.id).sort()).toEqual(
      gndInsts.map((g) => g.id),
    );
    const checkStubs = keepLocalStubs(ir, graph);
    expect(checkStubs).toBeDefined();
    expect(checkStubs?.(graph)).toBe(true);
  });

  it("runs post-topology polish deterministically while keeping locked instances completely stationary", () => {
    const doc = circuit(
      {
        inP: "port",
        inN: "port",
        outP: "port",
        outN: "port",
        vb: "port",
        vdd: "vdd-port",
        gnd: "ground",
        m1: "nmos",
        m2: "nmos",
        mt: "nmos",
        r1: "resistor",
        r2: "resistor",
      },
      {
        vip: ["inP.P", "m1.G"],
        vin: ["inN.P", "m2.G"],
        vop: ["outP.P", "m1.D", "r1.2"],
        von: ["outN.P", "m2.D", "r2.2"],
        VDD: ["vdd.P", "r1.1", "r2.1"],
        tail: ["m1.S", "m2.S", "mt.D"],
        vbias: ["vb.P", "mt.G"],
        GND: ["gnd.0", "mt.S"],
      },
    );
    doc.netlist = {
      name: "post_topology_polish_check",
      formalParameters: [],
      terminals: (
        [
          ["inP", "vip"],
          ["inN", "vin"],
          ["outP", "vop"],
          ["outN", "von"],
          ["vb", "vbias"],
        ] as const
      ).map(([id, netId]) => ({
        id: `t-${id}`,
        name: id,
        netId,
        direction: "inout" as const,
        interfaceInstanceIds: [id],
      })),
    };
    const planA = planAutoLayout(doc, resolver, v2Options);
    const planB = planAutoLayout(doc, resolver, v2Options);
    expect(planA.edits).toEqual(planB.edits);
    const tx = replayEdits(doc, resolver, planA.edits);
    expect(tx.ok).toBe(true);
    if (!tx.ok) return;
    expect(checkGate0Integrity(doc, tx.document, resolver).reasons).toEqual([]);

    // Re-plan with fixedInstanceIds locking r1 and r2: neither locked instance may move or rotate!
    const lockedDoc = structuredClone(tx.document);
    const beforeLocked = new Map(
      lockedDoc.instances
        .filter((i) => i.id === "r1" || i.id === "r2")
        .map((i) => [i.id, structuredClone(i.placement)]),
    );
    const fixedPlan = planAutoLayout(lockedDoc, resolver, {
      ...v2Options,
      fixedInstanceIds: new Set(["r1", "r2"]),
    });
    const fixedTx = replayEdits(lockedDoc, resolver, fixedPlan.edits);
    const afterLockedDoc = fixedTx.ok ? fixedTx.document : lockedDoc;
    for (const [id, placement] of beforeLocked) {
      expect(
        afterLockedDoc.instances.find((i) => i.id === id)?.placement,
      ).toEqual(placement);
    }
  }, 30_000);
});
