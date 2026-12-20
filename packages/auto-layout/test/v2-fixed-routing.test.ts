import { deriveElectricalTopologyProjection } from "@icm/derived";
import {
  createEmptyProject,
  createRoutePath,
  equalJsonValue,
  type Point,
  type RouteEndpoint,
  type SchematicDocument,
} from "@icm/model";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { describe, expect, it } from "vitest";
import { preservePortSeats } from "../src/drawing-ports.js";
import { pinPoints } from "../src/geometry.js";
import { checkGate0Integrity, computeEnergyV2 } from "../src/index.js";
import { parallelWireClearance } from "../src/parallel-wire-clearance.js";
import { ambiguousContact } from "../src/shared-track.js";
import { improveSignalTracks } from "../src/signal-tracks.js";
import { replayEdits } from "../src/transaction.js";
import { compileCircuitV2 } from "../src/v2/motif-compiler.js";
import { moduleFlowCandidatesV2 } from "../src/v2/module-flow.js";
import { circuit } from "./document-fixture.js";

const resolver = createProjectSymbolResolver(
  createEmptyProject("fixed-routing", "FixedRouting"),
  builtInSymbols,
);
const v2Options = {
  engine: "v2" as const,
  search: { seed: 1, evaluations: 8 },
};

function makePortHarness(
  ports: Record<string, { net: string; pos: Point; rot: 0 | 90 | 180 | 270 }>,
  extraNets: Record<string, string[]> = {},
) {
  const symbols: Record<string, string> = {};
  const nets: Record<string, string[]> = structuredClone(extraNets);
  for (const [id, { net }] of Object.entries(ports)) {
    symbols[id] = "port";
    const list = nets[net] ?? [];
    list.push(`${id}.P`);
    nets[net] = list;
  }
  const doc = circuit(symbols, nets);
  doc.presentation.grid = 10;
  doc.netlist = {
    name: "fixed_routing_fixture",
    formalParameters: [],
    terminals: Object.entries(ports).map(([id, { net }]) => ({
      id: `term-${id}`,
      name: id,
      netId: net,
      direction: "inout" as const,
      interfaceInstanceIds: [id],
    })),
  };
  const ir = compileCircuitV2(doc, resolver, v2Options);
  if ("error" in ir) throw Error(ir.error.message);

  for (const [id, { pos, rot }] of Object.entries(ports)) {
    const inst = doc.instances.find((i) => i.id === id);
    if (!inst) throw Error(`missing port ${id}`);
    inst.placement = { position: pos, rotation: rot, mirror: "none" };
  }
  if (doc.instances.length) {
    doc.layoutGroups.push({
      id: "locked-ports",
      kind: "custom",
      objectIds: doc.instances.map((i) => i.id),
      locked: true,
    });
  }

  const pts = new Map(
    pinPoints(doc, resolver).map((p) => [
      `${p.instanceId}.${p.pinName}`,
      p.point,
    ]),
  );
  const pinAt = (id: string, pin = "P"): Point => {
    const pt = pts.get(`${id}.${pin}`);
    if (!pt) throw Error(`missing pin ${id}.${pin}`);
    return pt;
  };
  const terminal = (instanceId: string, pinName = "P"): RouteEndpoint => ({
    kind: "terminal",
    instanceId,
    pinName,
  });
  const tap = (
    id: string,
    netId: string,
    x: number,
    y: number,
    locked = false,
  ): RouteEndpoint => {
    doc.junctions.push({
      id,
      netId,
      position: { x, y },
      ...(locked
        ? { role: "route-anchor" as const }
        : { role: "branch" as const }),
    });
    return { kind: "junction", junctionId: id };
  };

  const runR182 = (target: SchematicDocument = doc) => {
    const seedRoute = target.routes.find((r) =>
      r.legs.every((l) => l.mode !== "locked"),
    );
    if (!seedRoute) throw Error("missing editable seed route");
    const seedResult = {
      edits: [{ kind: "set_route_path" as const, route: seedRoute }],
      groups: [],
      diagnostics: [],
    };
    return improveSignalTracks(
      target,
      resolver,
      seedResult,
      target,
      () => false,
      target,
      0,
      "R182",
      preservePortSeats(resolver, () => false),
      (drawing) =>
        moduleFlowCandidatesV2(ir, drawing, resolver, () => false, "joint"),
    );
  };

  return { doc, ir, pinAt, terminal, tap, runR182 };
}

describe("V2 fixed-device joint routing", () => {
  it("reroutes a crossed 2-point straight wire and a multi-bend wire jointly without moving devices", () => {
    const { doc, ir, tap, runR182 } = makePortHarness(
      {
        anchorPort: { net: "anchor", pos: { x: -200, y: -200 }, rot: 0 },
      },
      { bar: [], sig: [] },
    );
    // Add fixed interior resistors connected to bar and sig so terminal outward normals and body clearances are exercised without moving any instance.
    doc.instances.push(
      {
        id: "rBarW",
        symbolId: "resistor",
        placement: { position: { x: -60, y: 0 }, rotation: 90, mirror: "none" },
      },
      {
        id: "rBarE",
        symbolId: "resistor",
        placement: { position: { x: 60, y: 0 }, rotation: 90, mirror: "none" },
      },
    );
    doc.layoutGroups[0]?.objectIds.push("rBarW", "rBarE");
    const barNet = doc.nets.find((n) => n.id === "bar");
    if (!barNet) throw Error("missing bar net");
    barNet.terminals.push(
      { instanceId: "rBarW", pinName: "1" },
      { instanceId: "rBarE", pinName: "2" },
    );
    const pts = new Map(
      pinPoints(doc, resolver).map((p) => [
        `${p.instanceId}.${p.pinName}`,
        p.point,
      ]),
    );
    const bw = pts.get("rBarW.1");
    const be = pts.get("rBarE.2");
    if (!bw || !be) throw Error("missing resistor pins");
    expect(bw).toEqual({ x: -40, y: 0 });
    expect(be).toEqual({ x: 40, y: 0 });
    const midX = 0;

    // bar is a 2-point straight terminal-to-terminal lead; sig takes a multi-bend detour that still crosses bar.
    doc.routes.push(
      createRoutePath({
        id: "bar-route",
        netId: "bar",
        start: { kind: "terminal", instanceId: "rBarW", pinName: "1" },
        end: { kind: "terminal", instanceId: "rBarE", pinName: "2" },
        bends: [],
        modes: ["auto"],
      }),
      createRoutePath({
        id: "sig-route",
        netId: "sig",
        start: tap("sigN", "sig", midX, -20, true),
        end: tap("sigS", "sig", midX, 40, true),
        bends: [
          { x: midX, y: -10 },
          { x: midX - 20, y: -10 },
          { x: midX - 20, y: 30 },
          { x: midX + 20, y: 30 },
          { x: midX + 20, y: 20 },
          { x: midX, y: 20 },
        ],
        modes: ["auto", "auto", "auto", "auto", "auto", "auto", "auto"],
      }),
    );

    const beforeInstances = structuredClone(doc.instances);
    const beforeEnergy = computeEnergyV2(doc, resolver);
    expect(beforeEnergy.details.crossings).toBe(1);

    const proposals = moduleFlowCandidatesV2(
      ir,
      doc,
      resolver,
      () => false,
      "joint",
    );
    expect(
      proposals.some((p) => p.prefix.every((e) => e.kind !== "move_instance")),
    ).toBe(true);

    const improved = runR182();
    expect(improved.final).not.toBe(doc);
    expect(equalJsonValue(improved.final.instances, beforeInstances)).toBe(
      true,
    );
    expect(checkGate0Integrity(doc, improved.final, resolver).reasons).toEqual(
      [],
    );

    const afterEnergy = computeEnergyV2(improved.final, resolver);
    expect(afterEnergy.details.crossings).toBe(0);
    expect(afterEnergy.details.wireLength).toBeLessThanOrEqual(
      beforeEnergy.details.wireLength,
    );
    expect(afterEnergy.total).toBeLessThan(beforeEnergy.total);
  });

  it("unblocks an uncrossed multi-bend detour around a 2-point straight wire and is symmetric under route reversal", () => {
    const buildFixture = (reverseDetour: boolean) => {
      const h = makePortHarness(
        {
          anchorPort: { net: "anchor", pos: { x: -200, y: -200 }, rot: 0 },
        },
        { bar: [], sig: [] },
      );
      const barW = h.tap("barW", "bar", -40, 0, true);
      const barE = h.tap("barE", "bar", 30, 0, true);
      const sigN = h.tap("sigN", "sig", 0, -20, true);
      const sigS = h.tap("sigS", "sig", 0, 40, true);
      const bends: Point[] = [
        { x: 0, y: -10 },
        { x: 50, y: -10 },
        { x: 50, y: 30 },
        { x: -30, y: 30 },
        { x: -30, y: 20 },
        { x: 0, y: 20 },
      ];
      h.doc.routes.push(
        createRoutePath({
          id: "bar-route",
          netId: "bar",
          start: barW,
          end: barE,
          bends: [],
          modes: ["auto"],
        }),
        createRoutePath({
          id: "sig-route",
          netId: "sig",
          start: reverseDetour ? sigS : sigN,
          end: reverseDetour ? sigN : sigS,
          bends: reverseDetour ? [...bends].reverse() : bends,
          modes: ["auto", "auto", "auto", "auto", "auto", "auto", "auto"],
        }),
      );
      return h;
    };

    const fwd = buildFixture(false);
    const rev = buildFixture(true);

    const beforeFwd = computeEnergyV2(fwd.doc, resolver);
    expect(beforeFwd.details.crossings).toBe(0);
    expect(beforeFwd.details.visibleCorners).toBe(6);

    const afterFwdDoc = fwd.runR182().final;
    const afterRevDoc = rev.runR182().final;
    expect(afterFwdDoc).not.toBe(fwd.doc);
    expect(afterRevDoc).not.toBe(rev.doc);

    expect(equalJsonValue(afterFwdDoc.instances, fwd.doc.instances)).toBe(true);
    expect(equalJsonValue(afterRevDoc.instances, rev.doc.instances)).toBe(true);
    expect(checkGate0Integrity(fwd.doc, afterFwdDoc, resolver).reasons).toEqual(
      [],
    );
    expect(checkGate0Integrity(rev.doc, afterRevDoc, resolver).reasons).toEqual(
      [],
    );

    const afterFwd = computeEnergyV2(afterFwdDoc, resolver);
    const afterRev = computeEnergyV2(afterRevDoc, resolver);
    expect(afterFwd.details.crossings).toBe(0);
    expect(afterFwd.details.visibleCorners).toBeLessThan(
      beforeFwd.details.visibleCorners,
    );
    expect(afterFwd.details.wireLength).toBeLessThan(
      beforeFwd.details.wireLength,
    );
    expect(afterRev.details).toMatchObject({
      crossings: afterFwd.details.crossings,
      visibleCorners: afterFwd.details.visibleCorners,
      wireLength: afterFwd.details.wireLength,
    });
  });

  it("resolves 3-wire adjacent channel contention while preserving 2-grid parallel clearance and 0 rail crossings", () => {
    const { doc, tap, runR182 } = makePortHarness(
      {
        anchorPort: { net: "anchor", pos: { x: -200, y: -200 }, rot: 0 },
      },
      { s1: [], s2: [], s3: [], vdd: [] },
    );
    // Mark vdd as a global supply rail so effectiveRails enforces railCrossings.
    doc.connectivityEvidence.push(
      {
        id: "vdd-src",
        kind: "spice-source",
        netId: "vdd",
        sourceNetId: "vdd",
      },
      {
        id: "vdd-claim",
        kind: "name-claim",
        netId: "vdd",
        name: "VDD",
        scope: "global",
        powerDomain: "vdd",
        owner: { kind: "global-declaration", sourceNetId: "vdd" },
      },
    );

    // Locked VDD rail along y = -20.
    doc.routes.push(
      createRoutePath({
        id: "vdd-rail",
        netId: "vdd",
        start: tap("vddL", "vdd", -40, -20, true),
        end: tap("vddR", "vdd", 140, -20, true),
        bends: [],
        modes: ["locked"],
      }),
      // s1 wants y = 0 (0,0 -> 100,0), currently detours down to y = 60 crossing s3 twice.
      createRoutePath({
        id: "s1-route",
        netId: "s1",
        start: tap("s1L", "s1", 0, 0, true),
        end: tap("s1R", "s1", 100, 0, true),
        bends: [
          { x: 0, y: 60 },
          { x: 100, y: 60 },
        ],
        modes: ["auto", "auto", "auto"],
      }),
      // s2 wants y = 20 (20,20 -> 80,20), currently occupies y = 0 blocking s1.
      createRoutePath({
        id: "s2-route",
        netId: "s2",
        start: tap("s2L", "s2", 20, 20, true),
        end: tap("s2R", "s2", 80, 20, true),
        bends: [
          { x: 20, y: 0 },
          { x: 80, y: 0 },
        ],
        modes: ["auto", "auto", "auto"],
      }),
      // s3 is a 2-point straight wire on y = 30 (-20,30 -> 120,30) within 1 grid of s2's y = 20 channel; shifting s3 to y = 40 unlocks all three at >= 2-grid spacing (-20, 0, 20, 40).
      createRoutePath({
        id: "s3-route",
        netId: "s3",
        start: tap("s3L", "s3", -20, 30, true),
        end: tap("s3R", "s3", 120, 30, true),
        bends: [],
        modes: ["auto"],
      }),
    );

    const before = computeEnergyV2(doc, resolver);
    expect(before.details.crossings).toBe(2);
    expect(before.details.railCrossings).toBe(0);
    expect(parallelWireClearance(doc, resolver).shortfallGrid2).toBe(0);

    const improved = runR182();
    expect(improved.final).not.toBe(doc);
    expect(equalJsonValue(improved.final.instances, doc.instances)).toBe(true);
    expect(checkGate0Integrity(doc, improved.final, resolver).reasons).toEqual(
      [],
    );

    const after = computeEnergyV2(improved.final, resolver);
    expect(after.details.crossings).toBe(0);
    expect(after.details.railCrossings).toBe(0);
    expect(parallelWireClearance(improved.final, resolver).shortfallGrid2).toBe(
      0,
    );
    expect(after.details.visibleCorners).toBeLessThan(
      before.details.visibleCorners,
    );
    expect(after.details.wireLength).toBeLessThan(before.details.wireLength);
  });

  it("pulls back a detoured feedback T-junction jointly with a crossed signal and clears crowdedCrossings", () => {
    const { doc, tap, runR182 } = makePortHarness(
      {
        pAnchor: { net: "fb", pos: { x: 110, y: 30 }, rot: 180 },
      },
      { sig: [], vss: [] },
    );

    // Movable branch T-junction j_fb starts far left at (20, 30), blocking sig's x = 20 channel,
    // while sig detours through x = 30 (1 grid from j_fb -> crowded crossing!) and x = 70 (1 grid from x = 60, blocking j_fb -> (60, 30) alone!).
    const jFb: RouteEndpoint = { kind: "junction", junctionId: "j_fb" };
    doc.junctions.push({
      id: "j_fb",
      netId: "fb",
      position: { x: 20, y: 30 },
      role: "branch",
    });

    doc.routes.push(
      createRoutePath({
        id: "vss-wall",
        netId: "vss",
        start: tap("vssT", "vss", 0, -60, true),
        end: tap("vssB", "vss", 0, 120, true),
        bends: [],
        modes: ["locked"],
      }),
      createRoutePath({
        id: "fb-top",
        netId: "fb",
        start: jFb,
        end: tap("fbT", "fb", 60, 0, true),
        bends: [{ x: 20, y: 0 }],
        modes: ["auto", "auto"],
      }),
      createRoutePath({
        id: "fb-mid",
        netId: "fb",
        start: jFb,
        end: tap("fbM", "fb", 90, 30, true),
        bends: [],
        modes: ["auto"],
      }),
      createRoutePath({
        id: "fb-bot",
        netId: "fb",
        start: jFb,
        end: tap("fbB", "fb", 60, 60, true),
        bends: [{ x: 20, y: 60 }],
        modes: ["auto", "auto"],
      }),
      createRoutePath({
        id: "sig-route",
        netId: "sig",
        start: tap("sigT", "sig", 20, -40, true),
        end: tap("sigB", "sig", 20, 100, true),
        bends: [
          { x: 70, y: -40 },
          { x: 70, y: 20 },
          { x: 30, y: 20 },
          { x: 30, y: 40 },
          { x: 70, y: 40 },
          { x: 70, y: 100 },
        ],
        modes: ["auto", "auto", "auto", "auto", "auto", "auto", "auto"],
      }),
    );

    const before = computeEnergyV2(doc, resolver);
    expect(before.details.crossings).toBe(1);
    expect(before.details.crowdedCrossings).toBe(1);

    const improved = runR182();
    expect(improved.final).not.toBe(doc);
    expect(equalJsonValue(improved.final.instances, doc.instances)).toBe(true);
    expect(checkGate0Integrity(doc, improved.final, resolver).reasons).toEqual(
      [],
    );

    const after = computeEnergyV2(improved.final, resolver);
    expect(after.details.crossings).toBe(0);
    expect(after.details.crowdedCrossings).toBe(0);
    expect(after.details.visibleCorners).toBe(0);
    expect(after.details.wireLength).toBeLessThan(before.details.wireLength);
  });

  it("never merges disjoint physical trees sharing a logical net or creates unjoined same-net T-contacts", () => {
    const { doc, ir, tap } = makePortHarness(
      {
        pSig: { net: "sig", pos: { x: -40, y: 0 }, rot: 0 },
      },
      { vdd_a: [], vdd_b: [] },
    );
    // Two distinct Base Nets sharing Logical Net "VDD".
    for (const id of ["vdd_a", "vdd_b"]) {
      doc.connectivityEvidence.push(
        {
          id: `${id}-src`,
          kind: "spice-source",
          netId: id,
          sourceNetId: id,
        },
        {
          id: `${id}-claim`,
          kind: "name-claim",
          netId: id,
          name: "VDD",
          scope: "global",
          powerDomain: "vdd",
          owner: { kind: "global-declaration", sourceNetId: id },
        },
      );
    }

    const sigMid = tap("sigMid", "sig", 20, 40, true);
    doc.routes.push(
      createRoutePath({
        id: "vdd-a-line",
        netId: "vdd_a",
        start: tap("va1", "vdd_a", 0, 0, true),
        end: tap("va2", "vdd_a", 80, 0, true),
        bends: [
          { x: 0, y: 30 },
          { x: 80, y: 30 },
        ],
        modes: ["auto", "auto", "auto"],
      }),
      createRoutePath({
        id: "vdd-b-blocker",
        netId: "vdd_b",
        start: tap("vb1", "vdd_b", 20, 0, true),
        end: tap("vb2", "vdd_b", 60, 0, true),
        bends: [],
        modes: ["locked"],
      }),
      // Same-net trunk on y = 40; sig-branch must not shortcut via an unjoined interior T-contact onto sig-trunk.
      createRoutePath({
        id: "sig-trunk",
        netId: "sig",
        start: sigMid,
        end: tap("stR", "sig", 100, 40, true),
        bends: [],
        modes: ["locked"],
      }),
      createRoutePath({
        id: "sig-branch",
        netId: "sig",
        start: sigMid,
        end: tap("sbE", "sig", 60, 80, true),
        bends: [
          { x: 20, y: 100 },
          { x: 60, y: 100 },
        ],
        modes: ["auto", "auto", "auto"],
      }),
    );

    const beforeProj = deriveElectricalTopologyProjection(doc, resolver);
    const proposals = moduleFlowCandidatesV2(
      ir,
      doc,
      resolver,
      () => false,
      "joint",
    );
    expect(proposals).toEqual(
      moduleFlowCandidatesV2(ir, doc, resolver, () => false, "joint"),
    );

    for (const { prefix, routes } of proposals) {
      const tx = replayEdits(doc, resolver, [
        ...prefix,
        ...routes.map((route) => ({ kind: "set_route_path" as const, route })),
      ]);
      expect(tx.ok).toBe(true);
      if (!tx.ok) continue;
      expect(checkGate0Integrity(doc, tx.document, resolver).reasons).toEqual(
        [],
      );
      expect(ambiguousContact(tx.document, resolver, routes)).toBe(false);
      const afterProj = deriveElectricalTopologyProjection(
        tx.document,
        resolver,
      );
      expect(new Set(afterProj.endpointToPhysicalComponent.values()).size).toBe(
        new Set(beforeProj.endpointToPhysicalComponent.values()).size,
      );
    }

    expect(
      moduleFlowCandidatesV2(ir, doc, resolver, () => true, "joint"),
    ).toEqual([]);
    expect(
      moduleFlowCandidatesV2(
        ir,
        doc,
        resolver,
        () => false,
        "joint",
        Date.now() + 100,
      ),
    ).toEqual([]);
  });
});
