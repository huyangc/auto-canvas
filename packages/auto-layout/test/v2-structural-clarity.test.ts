import {
  createEmptyProject,
  createRoutePath,
  type Annotation,
  type Point,
  type RouteEndpoint,
  type SchematicDocument,
} from "@icm/model";
import { renderDocumentSvg } from "@icm/render-svg";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { describe, expect, it } from "vitest";
import { clearStruckLabels } from "../src/clear-struck-labels.js";
import { placement } from "../src/geometry.js";
import {
  checkGate0Integrity,
  computeEnergyV2,
  planAutoLayout,
} from "../src/index.js";
import { replayEdits } from "../src/transaction.js";
import { supplyPlacements } from "../src/v2/intent-supply.js";
import { emitAndPolishLayoutV2 } from "../src/v2/label-and-emit.js";
import { compileCircuitV2 } from "../src/v2/motif-compiler.js";
import { routeLayoutV2 } from "../src/v2/pathfinder-router.js";
import { polishStructuralClarityV2 } from "../src/v2/post-topology-structure.js";
import { measure } from "../src/v2/topology-cost.js";
import { guideGraph } from "../src/v2/topology-graph.js";
import type { PlacementCandidateV2 } from "../src/v2/types.js";
import { circuit } from "./document-fixture.js";

const resolver = createProjectSymbolResolver(
  createEmptyProject("structural-clarity", "StructuralClarity"),
  builtInSymbols,
);

const terminal = (instanceId: string, pinName: string): RouteEndpoint => ({
  kind: "terminal",
  instanceId,
  pinName,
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

describe("T289 V2 structural clarity, bold VDD power-rail bars, and hidden-companion label repair", () => {
  it("restores and synthesizes bold power-rail VDD bars on multi-drop and singleton power-label supply nets", () => {
    // 1. Multi-drop VDD supply net with a power-label (no vdd-port symbol)
    const multi = circuit(
      {
        r1: "resistor",
        r2: "resistor",
        m1: "nmos",
        m2: "nmos",
        g1: "ground",
        g2: "ground",
      },
      {
        vdd: ["r1.1", "r2.1"],
        d1: ["r1.2", "m1.D", "m2.G"],
        d2: ["r2.2", "m2.D", "m1.G"],
        gnd: ["m1.S", "m2.S", "g1.0", "g2.0"],
      },
    );
    addVddPowerLabel(multi, "vdd", { x: 200, y: 40 });

    const multiPlan = planAutoLayout(multi, resolver, {
      engine: "v2",
      search: { seed: 1, evaluations: 8 },
    });
    expect(multiPlan.diagnostics.filter((d) => d.severity === "error")).toEqual(
      [],
    );
    const multiReplay = replayEdits(multi, resolver, multiPlan.edits);
    expect(multiReplay.ok).toBe(true);
    if (!multiReplay.ok) return;
    expect(
      checkGate0Integrity(multi, multiReplay.document, resolver).reasons,
    ).toEqual([]);
    const multiPowerRails = multiReplay.document.routes.filter(
      (r) => r.netId === "vdd" && r.presentation === "power-rail",
    );
    expect(multiPowerRails.length).toBeGreaterThan(0);
    const multiSvg = renderDocumentSvg(multiReplay.document, resolver);
    expect(multiSvg).toContain('data-route-presentation="power-rail"');

    // 2. Singleton VDD pin with a power-label (like a single CS stage pull-up resistor)
    const single = wirePortTerminals(
      circuit(
        {
          rLoad: "resistor",
          mAmp: "nmos",
          vin: "port",
          vout: "port",
          gnd: "ground",
        },
        {
          VDD_NET: ["rLoad.1"],
          out: ["rLoad.2", "mAmp.D", "vout.P"],
          inNet: ["vin.P", "mAmp.G"],
          GND_NET: ["mAmp.S", "gnd.0"],
        },
      ),
    );
    addVddPowerLabel(single, "VDD_NET", { x: 200, y: 40 });

    const singlePlan = planAutoLayout(single, resolver, {
      engine: "v2",
      search: { seed: 1, evaluations: 8 },
    });
    expect(
      singlePlan.diagnostics.filter((d) => d.severity === "error"),
    ).toEqual([]);
    const singleReplay = replayEdits(single, resolver, singlePlan.edits);
    expect(singleReplay.ok).toBe(true);
    if (!singleReplay.ok) return;
    expect(
      checkGate0Integrity(single, singleReplay.document, resolver).reasons,
    ).toEqual([]);
    expect(
      singleReplay.document.routes.some(
        (r) => r.netId === "VDD_NET" && r.presentation === "power-rail",
      ),
    ).toBe(true);
    const singleSvg = renderDocumentSvg(singleReplay.document, resolver);
    expect(singleSvg).toContain('data-route-presentation="power-rail"');
  }, 30_000);

  it("repairs a wire-separated instance-label even when its device owns a hidden instance-value companion", () => {
    const source = wirePortTerminals(
      circuit(
        { p1: "port", r1: "resistor", p2: "port", p3: "port", p4: "port" },
        { sig: ["p1.P", "r1.1"], out: ["r1.2", "p2.P"], bus: ["p3.P", "p4.P"] },
      ),
    );
    setPlace(source, "p1", 60, 200);
    setPlace(source, "r1", 180, 200, 270);
    setPlace(source, "p2", 300, 200, 180);
    setPlace(source, "p3", 60, 170);
    setPlace(source, "p4", 300, 170, 180);
    source.annotations.push(
      {
        id: "ann-r1-name",
        kind: "instance-label",
        anchor: {
          kind: "object",
          objectId: "r1",
          localOffset: { x: 0, y: -50 },
          fallbackPosition: { x: 180, y: 150 },
        },
        alignment: "middle",
        rotation: 0,
        locked: false,
        visible: true,
        content: { runs: [{ kind: "text", value: "R1" }] },
      },
      {
        id: "ann-r1-val-hidden",
        kind: "instance-value",
        anchor: {
          kind: "object",
          objectId: "r1",
          localOffset: { x: 0, y: 30 },
          fallbackPosition: { x: 180, y: 230 },
        },
        alignment: "middle",
        rotation: 0,
        locked: false,
        visible: false,
        content: { runs: [{ kind: "text", value: "10k" }] },
      },
    );

    const initialEdits = [
      createRoutePath({
        id: "w-sig",
        netId: "sig",
        start: terminal("p1", "P"),
        end: terminal("r1", "1"),
        bends: [],
        modes: ["manual"],
      }),
      createRoutePath({
        id: "w-out",
        netId: "out",
        start: terminal("r1", "2"),
        end: terminal("p2", "P"),
        bends: [],
        modes: ["manual"],
      }),
      createRoutePath({
        id: "w-bus",
        netId: "bus",
        start: terminal("p3", "P"),
        end: terminal("p4", "P"),
        bends: [],
        modes: ["manual"],
      }),
    ].map((route) => ({
      kind: "set_route_path" as const,
      route,
    }));

    const baseReplay = replayEdits(source, resolver, initialEdits);
    expect(baseReplay.ok).toBe(true);
    if (!baseReplay.ok) return;

    const beforeEnergy = computeEnergyV2(baseReplay.document, resolver);
    expect(beforeEnergy.details.wireSeparatedLabels).toBe(1);

    const cleared = clearStruckLabels(
      source,
      resolver,
      {
        result: { edits: initialEdits, groups: [], diagnostics: [] },
        final: baseReplay.document,
      },
      () => false,
      source,
      0,
    );
    const afterEnergy = computeEnergyV2(cleared.final, resolver);
    expect(afterEnergy.details.wireSeparatedLabels).toBe(0);
    expect(
      checkGate0Integrity(source, cleared.final, resolver).reasons,
    ).toEqual([]);
  });

  it("deduplicates symmetric companion expansions in supplyPlacements", () => {
    const doc = wirePortTerminals(
      circuit(
        {
          vdd: "vdd-port",
          m1: "pmos",
          m2: "pmos",
          in1: "port",
          in2: "port",
          out1: "port",
          out2: "port",
        },
        {
          sup: ["vdd.P", "m1.S", "m2.S"],
          g1: ["in1.P", "m1.G"],
          g2: ["in2.P", "m2.G"],
          d1: ["m1.D", "out1.P"],
          d2: ["m2.D", "out2.P"],
        },
      ),
    );
    const ir = compileCircuitV2(doc, resolver, {
      search: { seed: 1, evaluations: 8 },
    });
    if ("error" in ir) throw new Error(ir.error.message);
    const seed: PlacementCandidateV2 = {
      placements: new Map([
        ["vdd", placement(100, 40)],
        [
          "m1",
          { position: { x: 220, y: 140 }, rotation: 0, mirror: "horizontal" },
        ],
        ["m2", { position: { x: 340, y: 140 }, rotation: 0, mirror: "none" }],
        ["in1", placement(140, 140)],
        [
          "in2",
          { position: { x: 420, y: 140 }, rotation: 0, mirror: "horizontal" },
        ],
        ["out1", placement(220, 240)],
        ["out2", placement(340, 240)],
      ]),
      reservedLabelBoxes: [],
      addedMarkers: [],
      proxyEnergy: 0,
      tag: "sym-supply",
    };
    const routed = routeLayoutV2(ir, seed, resolver, {});
    const out = emitAndPolishLayoutV2(ir, routed, resolver, {});
    expect(out?.gate0.ok).toBe(true);
    if (!out) return;
    const g = guideGraph(ir, routed);
    expect(g).toBeDefined();
    if (!g) return;
    const proposals = [...supplyPlacements(ir, measure(ir, g), () => false)];
    const canonicalKeys = proposals.map((move) =>
      JSON.stringify(
        [...move]
          .map((c) =>
            "id" in c
              ? [
                  "p",
                  c.id,
                  c.at.position.x,
                  c.at.position.y,
                  c.at.rotation,
                  c.at.mirror,
                ]
              : ["m", c.tap.x, c.tap.y, c.at.x, c.at.y],
          )
          .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
      ),
    );
    expect(new Set(canonicalKeys).size).toBe(canonicalKeys.length);
  });

  it("aligns horizontally offset symmetric cascode/load stacks onto the differential pair columns", () => {
    const doc = wirePortTerminals(
      circuit(
        {
          vdd: "vdd-port",
          mp1: "pmos",
          mp2: "pmos",
          mn1: "nmos",
          mn2: "nmos",
          iss: "current-source",
          gnd: "ground",
          vin1: "port",
          vin2: "port",
        },
        {
          sup: ["vdd.P", "mp1.S", "mp2.S"],
          d1: ["mp1.D", "mp1.G", "mp2.G", "mn1.D"],
          d2: ["mp2.D", "mn2.D"],
          in1: ["vin1.P", "mn1.G"],
          in2: ["vin2.P", "mn2.G"],
          tail: ["mn1.S", "mn2.S", "iss.+"],
          ret: ["iss.-", "gnd.0"],
        },
      ),
    );
    const options = { search: { seed: 1, evaluations: 8 } };
    const ir = compileCircuitV2(doc, resolver, options);
    if ("error" in ir) throw new Error(ir.error.message);

    // Deliberately offset the PMOS mirror load (x = 120, 200) far left of the NMOS diff pair (x = 300, 380)
    const skewedSeed: PlacementCandidateV2 = {
      placements: new Map([
        ["vdd", placement(160, 40)],
        [
          "mp1",
          { position: { x: 120, y: 120 }, rotation: 0, mirror: "horizontal" },
        ],
        ["mp2", { position: { x: 200, y: 120 }, rotation: 0, mirror: "none" }],
        ["mn1", { position: { x: 300, y: 240 }, rotation: 0, mirror: "none" }],
        [
          "mn2",
          { position: { x: 380, y: 240 }, rotation: 0, mirror: "horizontal" },
        ],
        ["vin1", placement(230, 240)],
        [
          "vin2",
          { position: { x: 450, y: 240 }, rotation: 0, mirror: "horizontal" },
        ],
        ["iss", placement(340, 320)],
        ["gnd", placement(340, 380)],
      ]),
      reservedLabelBoxes: [],
      addedMarkers: [],
      proxyEnergy: 0,
      tag: "skewed-stack",
    };
    const routed = routeLayoutV2(ir, skewedSeed, resolver, options);
    const emitted = emitAndPolishLayoutV2(ir, routed, resolver, options);
    expect(emitted?.gate0.ok).toBe(true);
    if (!emitted) return;

    const beforeE = computeEnergyV2(emitted.finalDocument, resolver);
    expect(beforeE.details.brokenStacks).toBeGreaterThan(0);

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
    expect(afterE.total).toBeLessThan(beforeE.total);
    expect(checkGate0Integrity(doc, polished.final, resolver).reasons).toEqual(
      [],
    );
  }, 30_000);

  it("row-aligns staggered parallel R||L||C passive banks onto a shared horizontal row", () => {
    const doc = wirePortTerminals(
      circuit(
        {
          vdd: "vdd-port",
          l1: "inductor-compact",
          r1: "resistor",
          c1: "capacitor",
          m1: "nmos",
          vin: "port",
          gnd: "ground",
        },
        {
          sup: ["vdd.P", "l1.1", "r1.1", "c1.1"],
          tank: ["l1.2", "r1.2", "c1.2", "m1.D"],
          inNet: ["vin.P", "m1.G"],
          ret: ["m1.S", "gnd.0"],
        },
      ),
    );
    const options = { search: { seed: 1, evaluations: 8 } };
    const ir = compileCircuitV2(doc, resolver, options);
    if ("error" in ir) throw new Error(ir.error.message);

    // Drop r1 to a lower row y=210 while l1 and c1 sit near y=130..140
    const staggeredTank: PlacementCandidateV2 = {
      placements: new Map([
        ["vdd", placement(220, 40)],
        ["l1", placement(190, 140)],
        ["r1", placement(110, 210)],
        ["c1", placement(270, 130)],
        ["m1", placement(220, 320)],
        ["vin", placement(140, 320)],
        ["gnd", placement(220, 400)],
      ]),
      reservedLabelBoxes: [],
      addedMarkers: [],
      proxyEnergy: 0,
      tag: "staggered-tank",
    };
    const routed = routeLayoutV2(ir, staggeredTank, resolver, options);
    const emitted = emitAndPolishLayoutV2(ir, routed, resolver, options);
    expect(emitted?.gate0.ok).toBe(true);
    if (!emitted) return;

    const beforeE = computeEnergyV2(emitted.finalDocument, resolver);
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
    const tankYs = ["l1", "r1", "c1"].map(
      (id) =>
        polished.final.instances.find((i) => i.id === id)?.placement?.position
          .y,
    );
    expect(new Set(tankYs).size).toBe(1);
    expect(afterE.total).toBeLessThan(beforeE.total);
    expect(checkGate0Integrity(doc, polished.final, resolver).reasons).toEqual(
      [],
    );
  }, 30_000);

  it("unfolds same-column stacked directed-block forward cascades into a clean left-to-right row", () => {
    const doc = wirePortTerminals(
      circuit(
        {
          vin: "port",
          x1: "inverter",
          x2: "inverter",
          vout: "port",
        },
        {
          nIn: ["vin.P", "x1.A"],
          nMid: ["x1.Y", "x2.A"],
          nOut: ["x2.Y", "vout.P"],
        },
      ),
    );
    const options = { search: { seed: 1, evaluations: 8 } };
    const ir = compileCircuitV2(doc, resolver, options);
    if ("error" in ir) throw new Error(ir.error.message);

    // Stack x2 directly beneath x1 at identical x=220 forcing a backward S-bend
    const stackedSeed: PlacementCandidateV2 = {
      placements: new Map([
        ["vin", placement(140, 160)],
        ["x1", placement(220, 160)],
        ["x2", placement(220, 240)],
        [
          "vout",
          { position: { x: 320, y: 240 }, rotation: 0, mirror: "horizontal" },
        ],
      ]),
      reservedLabelBoxes: [],
      addedMarkers: [],
      proxyEnergy: 0,
      tag: "stacked-cascade",
    };
    const routed = routeLayoutV2(ir, stackedSeed, resolver, options);
    const emitted = emitAndPolishLayoutV2(ir, routed, resolver, options);
    expect(emitted?.gate0.ok).toBe(true);
    if (!emitted) return;

    const beforeE = computeEnergyV2(emitted.finalDocument, resolver);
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
    const pos1 = polished.final.instances.find((i) => i.id === "x1")?.placement
      ?.position;
    const pos2 = polished.final.instances.find((i) => i.id === "x2")?.placement
      ?.position;
    expect(pos1 && pos2 && pos2.x > pos1.x).toBe(true);
    expect(pos1?.y).toBe(pos2?.y);
    expect(afterE.details.visibleCorners).toBeLessThan(
      beforeE.details.visibleCorners,
    );
    expect(afterE.total).toBeLessThan(beforeE.total);
    expect(checkGate0Integrity(doc, polished.final, resolver).reasons).toEqual(
      [],
    );
  }, 30_000);
});
