import {
  createEmptyProject,
  createRoutePath,
  type RouteEndpoint,
  type SchematicDocument,
} from "@icm/model";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { describe, expect, it } from "vitest";
import { checkedDrawing } from "../src/drawing-guards.js";
import { placement } from "../src/geometry.js";
import { checkGate0Integrity, computeEnergyV2 } from "../src/index.js";
import { replayEdits } from "../src/transaction.js";
import { emitAndPolishLayoutV2 } from "../src/v2/label-and-emit.js";
import { compileCircuitV2 } from "../src/v2/motif-compiler.js";
import { routeLayoutV2 } from "../src/v2/pathfinder-router.js";
import { polishSettledSteinerRoutesV2 } from "../src/v2/post-topology-steiner.js";
import { polishStructuralClarityV2 } from "../src/v2/post-topology-structure.js";
import { applyPowerRailPresentationV2 } from "../src/v2/power-rail-presentation.js";
import type { PlacementCandidateV2 } from "../src/v2/types.js";
import { circuit } from "./document-fixture.js";

const resolver = createProjectSymbolResolver(
  createEmptyProject("planar-junctions", "PlanarJunctions"),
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

function setPlace(
  doc: SchematicDocument,
  id: string,
  x: number,
  y: number,
  rotation: 0 | 90 | 180 | 270 = 0,
  mirror: "none" | "horizontal" = "none",
) {
  const inst = doc.instances.find((item) => item.id === id);
  if (!inst) throw new Error(`Missing instance ${id}`);
  inst.placement = { position: { x, y }, rotation, mirror };
}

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

describe("T290 planar crossing elimination, 4-way cross-junction T-staggering, and power-rail hardening", () => {
  it("splits a 4-way '+' cross-junction into two staggered T-junctions without adding crossings", () => {
    const source = wirePortTerminals(
      circuit(
        {
          pLeft: "port",
          pRight: "port",
          rTop: "resistor",
          rBot: "resistor",
        },
        {
          bus: ["pLeft.P", "pRight.P", "rTop.2", "rBot.1"],
          topFloat: ["rTop.1"],
          botFloat: ["rBot.2"],
        },
      ),
    );
    setPlace(source, "pLeft", 80, 200);
    setPlace(source, "pRight", 320, 200, 0, "horizontal");
    // Place rTop directly at x=200 (0 bends) and horizontal rBot at (250,250,rot=270 -> pin 1 at (230,250)) with 1 bend into (200,200) -> visibleCorners=1, fourWayJunctions=1
    setPlace(source, "rTop", 200, 110);
    setPlace(source, "rBot", 250, 250, 270);

    const initEdits = [
      {
        kind: "add_junction" as const,
        junctionId: "j-cross",
        netId: "bus",
        position: { x: 200, y: 200 },
        role: "branch" as const,
      },
      {
        kind: "set_route_path" as const,
        route: createRoutePath({
          id: "w-l",
          netId: "bus",
          start: terminal("pLeft", "P"),
          end: junctionEp("j-cross"),
          bends: [],
          modes: ["manual"],
        }),
      },
      {
        kind: "set_route_path" as const,
        route: createRoutePath({
          id: "w-r",
          netId: "bus",
          start: junctionEp("j-cross"),
          end: terminal("pRight", "P"),
          bends: [],
          modes: ["manual"],
        }),
      },
      {
        kind: "set_route_path" as const,
        route: createRoutePath({
          id: "w-t",
          netId: "bus",
          start: terminal("rTop", "2"),
          end: junctionEp("j-cross"),
          bends: [],
          modes: ["manual"],
        }),
      },
      {
        kind: "set_route_path" as const,
        route: createRoutePath({
          id: "w-b",
          netId: "bus",
          start: terminal("rBot", "1"),
          end: junctionEp("j-cross"),
          bends: [{ x: 200, y: 250 }],
          modes: ["manual", "manual"],
        }),
      },
    ];

    const rep = replayEdits(source, resolver, initEdits);
    expect(rep.ok).toBe(true);
    if (!rep.ok) return;
    const beforeE = computeEnergyV2(rep.document, resolver);
    expect(beforeE.details.fourWayJunctions).toBe(1);

    const ir = compileCircuitV2(source, resolver, {});
    if ("error" in ir) throw new Error(ir.error.message);

    const polished = polishSettledSteinerRoutesV2(
      ir,
      source,
      resolver,
      { edits: initEdits, groups: [], diagnostics: [] },
      rep.document,
      () => false,
      source,
    );
    const afterE = computeEnergyV2(polished.final, resolver);
    expect(afterE.details.fourWayJunctions).toBe(0);
    expect(afterE.details.crossings).toBe(0);
    expect(afterE.total).toBeLessThan(beforeE.total);
    expect(
      checkGate0Integrity(source, polished.final, resolver).reasons,
    ).toEqual([]);
  });

  it("eliminates a residual 1-crossing bridge net via an outer-corridor perimeter arch in settled Steiner polish", () => {
    const source = circuit(
      {
        rLeft: "resistor",
        rMidTop: "resistor",
        rMidBot: "resistor",
        rRight: "resistor",
      },
      {
        bridge: ["rLeft.1", "rRight.1"],
        midCol: ["rMidTop.2", "rMidBot.1"],
        mTop: ["rMidTop.1"],
        mBot: ["rMidBot.2"],
        lBot: ["rLeft.2"],
        rBot: ["rRight.2"],
      },
    );
    // Mid vertical wire spans y=190..250 at x=210 between two internal resistors; rLeft.1 (80,200) and rRight.1 (340,200)
    // sit inside [190..250], so stayInCorridor=true traps `bridge` into crossing `midCol` at (210,200), whereas an overhead arch at y=140 is 0-crossing!
    setPlace(source, "rLeft", 80, 220);
    setPlace(source, "rMidTop", 210, 170);
    setPlace(source, "rMidBot", 210, 270);
    setPlace(source, "rRight", 340, 220);

    const initEdits = [
      {
        kind: "set_route_path" as const,
        route: createRoutePath({
          id: "w-mid",
          netId: "midCol",
          start: terminal("rMidTop", "2"),
          end: terminal("rMidBot", "1"),
          bends: [],
          modes: ["manual"],
        }),
      },
      {
        kind: "set_route_path" as const,
        route: createRoutePath({
          id: "w-bridge",
          netId: "bridge",
          start: terminal("rLeft", "1"),
          end: terminal("rRight", "1"),
          bends: [],
          modes: ["manual"],
        }),
      },
    ];
    const rep = replayEdits(source, resolver, initEdits);
    expect(rep.ok).toBe(true);
    if (!rep.ok) return;
    const beforeE = computeEnergyV2(rep.document, resolver);
    expect(beforeE.details.crossings).toBe(1);

    const ir = compileCircuitV2(source, resolver, {});
    if ("error" in ir) throw new Error(ir.error.message);

    const polished = polishSettledSteinerRoutesV2(
      ir,
      source,
      resolver,
      { edits: initEdits, groups: [], diagnostics: [] },
      rep.document,
      () => false,
      source,
    );
    const afterE = computeEnergyV2(polished.final, resolver);
    expect(afterE.details.crossings).toBe(0);
    expect(afterE.total).toBeLessThan(beforeE.total);
    expect(
      checkGate0Integrity(source, polished.final, resolver).reasons,
    ).toEqual([]);
  });

  it("planarizes a reversed-gate MOSFET by reflecting it across its conducting channel column", () => {
    const doc = wirePortTerminals(
      circuit(
        {
          vdd: "vdd-port",
          rLoad: "resistor",
          m1: "nmos",
          drv: "inverter",
          vin: "port",
          gnd: "ground",
        },
        {
          sup: ["vdd.P", "rLoad.1"],
          out: ["rLoad.2", "m1.D"],
          drvNet: ["drv.Y", "m1.G"],
          inNet: ["vin.P", "drv.A"],
          ret: ["m1.S", "gnd.0"],
        },
      ),
    );
    const options = { search: { seed: 1, evaluations: 8 } };
    const ir = compileCircuitV2(doc, resolver, options);
    if ("error" in ir) throw new Error(ir.error.message);

    // drv is on the LEFT (x=130), while m1 has mirror="horizontal" (gate facing RIGHT at x=250, channel at x=220),
    // forcing drv.Y->m1.G to cross the vertical drain/source column at x=220!
    const reversedSeed: PlacementCandidateV2 = {
      placements: new Map([
        ["vdd", placement(220, 40)],
        ["rLoad", placement(220, 120)],
        [
          "m1",
          { position: { x: 230, y: 230 }, rotation: 0, mirror: "horizontal" },
        ],
        ["drv", placement(130, 230)],
        ["vin", placement(60, 230)],
        ["gnd", placement(220, 310)],
      ]),
      reservedLabelBoxes: [],
      addedMarkers: [],
      proxyEnergy: 0,
      tag: "reversed-gate",
    };
    const routed = routeLayoutV2(ir, reversedSeed, resolver, options);
    const emitted = emitAndPolishLayoutV2(ir, routed, resolver, options);
    expect(emitted?.gate0.ok).toBe(true);
    if (!emitted) return;

    const beforeE = computeEnergyV2(emitted.finalDocument, resolver);
    expect(beforeE.details.crossings).toBeGreaterThan(0);

    const polished = polishStructuralClarityV2(
      ir,
      { result: emitted.result, final: emitted.finalDocument },
      resolver,
      options,
      (r) => emitAndPolishLayoutV2(ir, r, resolver, options),
      (o) => ({ result: o.result, final: o.finalDocument }),
      () => false,
    );
    const afterE = computeEnergyV2(polished.final, resolver);
    expect(afterE.details.crossings).toBe(0);
    expect(afterE.total).toBeLessThan(beforeE.total);
    expect(checkGate0Integrity(doc, polished.final, resolver).reasons).toEqual(
      [],
    );
  });

  it("falls back to exact-span power-rail when overhangs would cross a nearby wire and preserves route-owned VDD claims on U-splits", () => {
    // Part A: Route-owned VDD claim on a U-shaped route + nearby foreign vertical wire 1 grid right of r2!
    const doc = wirePortTerminals(
      circuit(
        {
          r1: "resistor",
          r2: "resistor",
          pTop: "port",
          pBot: "port",
        },
        {
          vdd: ["r1.1", "r2.1"],
          lFloat: ["r1.2"],
          rFloat: ["r2.2"],
          foreign: ["pTop.P", "pBot.P"],
        },
      ),
    );
    setPlace(doc, "r1", 100, 150);
    setPlace(doc, "r2", 160, 150);
    // Foreign vertical wire runs at x=170 from y=40 to y=240 (1 grid right of r2 at x=160, so a +20 overhang to x=180 would cross it at (170,90)!)
    setPlace(doc, "pTop", 170, 40, 90);
    setPlace(doc, "pBot", 170, 240, 270);

    doc.annotations.push({
      id: "lbl-vdd",
      kind: "power-label",
      netId: "vdd",
      binding: { kind: "net-name", netId: "vdd" },
      anchor: { kind: "free", position: { x: 130, y: 80 } },
      alignment: "middle",
      rotation: 0,
      locked: false,
    });

    const uRoute = createRoutePath({
      id: "rv-u",
      netId: "vdd",
      start: terminal("r1", "1"),
      end: terminal("r2", "1"),
      bends: [
        { x: 100, y: 90 },
        { x: 160, y: 90 },
      ],
      modes: ["auto", "auto", "auto"],
    });
    const fRoute = createRoutePath({
      id: "w-foreign",
      netId: "foreign",
      start: terminal("pTop", "P"),
      end: terminal("pBot", "P"),
      bends: [],
      modes: ["auto"],
    });
    doc.routes.push(uRoute, fRoute);
    // Route-owned VDD claim (`owner.objectId === "rv-u"`)
    doc.connectivityEvidence.push({
      id: "claim-vdd-route",
      kind: "name-claim",
      name: "VDD",
      netId: "vdd",
      scope: "local",
      owner: { kind: "power-marker", objectId: "rv-u" },
      powerDomain: "vdd",
    });

    expect(computeEnergyV2(doc, resolver).details.crossings).toBe(0);
    expect(checkGate0Integrity(doc, doc, resolver).reasons).toEqual([]);

    let seq = 0;
    const out = applyPowerRailPresentationV2({
      source: doc,
      current: doc,
      edits: [],
      resolver,
      fresh: (tag) => `${tag}-${++seq}`,
    });

    expect(
      out.document.routes.some(
        (r) => r.netId === "vdd" && r.presentation === "power-rail",
      ),
    ).toBe(true);
    // Overhang must be rejected in favor of exact-span so crossings stay 0!
    expect(computeEnergyV2(out.document, resolver).details.crossings).toBe(0);
    // Route-owned VDD claim must survive without Gate 0 loss!
    expect(checkGate0Integrity(doc, out.document, resolver).reasons).toEqual(
      [],
    );
  });

  it("aligns a staggered single-branch DC stack when the MOS gate is tied to VDD and preserves multi-row aspect-ratio bounds", () => {
    const doc = circuit(
      {
        vdd: "vdd-port",
        r1: "resistor",
        m2: "nmos",
        m1: "nmos",
        gnd: "ground",
      },
      {
        sup: ["vdd.P", "r1.1", "m2.G", "m1.G"],
        nTop: ["r1.2", "m2.D"],
        nMid: ["m2.S", "m1.D"],
        ret: ["m1.S", "gnd.0"],
      },
    );
    const options = { search: { seed: 1, evaluations: 8 } };
    const ir = compileCircuitV2(doc, resolver, options);
    if ("error" in ir) throw new Error(ir.error.message);

    const staggeredSeed: PlacementCandidateV2 = {
      placements: new Map([
        ["vdd", placement(160, 40)],
        ["r1", placement(160, 120)],
        ["m2", placement(220, 210)],
        ["m1", placement(280, 300)],
        ["gnd", placement(290, 380)],
      ]),
      reservedLabelBoxes: [],
      addedMarkers: [],
      proxyEnergy: 0,
      tag: "gate-vdd-stack",
    };
    const routed = routeLayoutV2(ir, staggeredSeed, resolver, options);
    const emitted = emitAndPolishLayoutV2(ir, routed, resolver, options);
    expect(emitted?.gate0.ok).toBe(true);
    if (!emitted) return;
    expect(
      computeEnergyV2(emitted.finalDocument, resolver).details.brokenStacks,
    ).toBeGreaterThan(0);

    const polished = polishStructuralClarityV2(
      ir,
      { result: emitted.result, final: emitted.finalDocument },
      resolver,
      options,
      (r) => emitAndPolishLayoutV2(ir, r, resolver, options),
      (o) => ({ result: o.result, final: o.finalDocument }),
      () => false,
    );
    const afterE = computeEnergyV2(polished.final, resolver);
    expect(afterE.details.brokenStacks).toBe(0);
    expect(checkGate0Integrity(doc, polished.final, resolver).reasons).toEqual(
      [],
    );

    // Multi-row <6-instance layout stretched past 3.0 aspect ratio must still be rejected by checkedDrawing
    const stretchedMultiRow = structuredClone(polished.final);
    const vddInst = stretchedMultiRow.instances.find((i) => i.id === "vdd");
    if (vddInst?.placement) {
      vddInst.placement = {
        ...vddInst.placement,
        position: {
          x: vddInst.placement.position.x + 1200,
          y: vddInst.placement.position.y,
        },
      };
    }
    expect(
      checkedDrawing(
        emitted.finalDocument,
        stretchedMultiRow,
        ir.presentedSource,
        resolver,
        () => false,
        "v2-reroute",
        { regrouped: 0, extraWire: 2000 },
      ),
    ).toBeUndefined();
  });
});
