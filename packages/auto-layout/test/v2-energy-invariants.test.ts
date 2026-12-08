import { describe, expect, it } from "vitest";
import {
  CircuitProjectSchema,
  createEmptyProject,
  type RouteEndpoint,
  type SchematicDocument,
} from "@icm/model";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import {
  checkGate0Integrity,
  compareEnergyV2,
  computeEnergyV2,
  planAutoLayout,
} from "../src/index.js";
import { emitAndPolishLayoutV2 } from "../src/v2/label-and-emit.js";
import { existsSimplePathThrough } from "../src/v2/energy-feedback-path.js";
import { compileCircuitV2 } from "../src/v2/motif-compiler.js";
import { selectBestEmittedCandidateV2 } from "../src/v2/plan-v2.js";
import { generatePlacementCandidatesV2 } from "../src/v2/parametric-placer.js";
import { routeLayoutV2 } from "../src/v2/pathfinder-router.js";
import { circuit } from "./document-fixture.js";

function oneLeg(
  id: string,
  netId: string,
  start: RouteEndpoint,
  end: RouteEndpoint,
) {
  return {
    id,
    netId,
    start,
    legs: [
      {
        id: `${id}-l`,
        to: { kind: "endpoint" as const, endpoint: end },
        mode: "manual" as const,
      },
    ],
  };
}

const EP_T = (instanceId: string, pinName: string): RouteEndpoint => ({
  kind: "terminal",
  instanceId,
  pinName,
});
const EP_J = (junctionId: string): RouteEndpoint => ({
  kind: "junction",
  junctionId,
});

function makeSynResolver(doc: SchematicDocument) {
  return createProjectSymbolResolver(
    { topDocumentId: doc.id, documents: [doc] },
    builtInSymbols,
  );
}

describe("Energy v2 invariants & strict tier hierarchy", () => {
  it("marks refused drafting-interface emissions as Gate 0 FAIL and preserves the refusal without energy ranking (P1)", () => {
    const doc = circuit(
      { R1: "resistor", R2: "resistor", R3: "resistor", R4: "resistor" },
      { s1: ["R1.2", "R2.1"], s2: ["R3.2", "R4.1"] },
    );
    const place = (id: string, x: number, y: number) => {
      doc.instances.find((i) => i.id === id)!.placement = {
        position: { x, y },
        rotation: 0,
        mirror: "none",
      };
    };
    place("R1", 100, 100);
    place("R2", 340, 100);
    place("R3", 100, 200);
    place("R4", 340, 200);
    doc.junctions.push(
      {
        id: "j-iface",
        position: { x: 180, y: 100 },
        netId: "s1",
        role: "branch",
      },
      {
        id: "j-iface2",
        position: { x: 280, y: 100 },
        netId: "s2",
        role: "branch",
      },
    );
    doc.routes.push(
      {
        id: "r-iface",
        netId: "s1",
        start: { kind: "terminal", instanceId: "R1", pinName: "2" },
        legs: [
          {
            id: "l-iface",
            to: {
              kind: "endpoint",
              endpoint: { kind: "junction", junctionId: "j-iface" },
            },
            mode: "manual",
          },
        ],
      },
      {
        id: "r-iface2",
        netId: "s2",
        start: { kind: "terminal", instanceId: "R4", pinName: "1" },
        legs: [
          {
            id: "l-iface2",
            to: {
              kind: "endpoint",
              endpoint: { kind: "junction", junctionId: "j-iface2" },
            },
            mode: "manual",
          },
        ],
      },
    );
    doc.drafting = {
      objects: [
        {
          id: "frame-1",
          kind: "rectangle",
          locked: false,
          zIndex: 0,
          anchor: { kind: "free", position: { x: 230, y: 100 } },
          center: { x: 230, y: 100 },
          width: 100,
          height: 80,
          rotation: 0,
          lineStyle: "solid",
        },
      ],
    };
    const resolver = makeSynResolver(doc);
    const compiled = compileCircuitV2(doc, resolver, {});
    expect("error" in compiled).toBe(false);
    if ("error" in compiled) return;
    const candidates = generatePlacementCandidatesV2(compiled, {
      search: { seed: 1, evaluations: 0 },
    });
    expect(candidates.length).toBeGreaterThan(0);
    const routed = routeLayoutV2(compiled, candidates[0]!, resolver, {});
    const emitted = emitAndPolishLayoutV2(compiled, routed, resolver, {});
    expect(emitted).not.toBeNull();
    expect(emitted!.result.edits).toHaveLength(0);
    expect(emitted!.gate0.ok).toBe(false);
    expect(emitted!.gate0.reasons).toContain(
      "refused:AUTO_LAYOUT_DRAFTING_INTERFACE_UNSUPPORTED",
    );

    const planned = planAutoLayout(doc, resolver, {
      engine: "v2",
      search: { seed: 1, evaluations: 0 },
    });
    expect(planned.edits).toHaveLength(0);
    expect(planned.diagnostics.map((d) => d.code)).toContain(
      "AUTO_LAYOUT_DRAFTING_INTERFACE_UNSUPPORTED",
    );

    // Build a valid emitted candidate on the same netlist without drafting frame
    const { drafting: _removed, ...cleanDoc } = doc;
    const cleanResolver = makeSynResolver(cleanDoc);
    const cleanCompiled = compileCircuitV2(cleanDoc, cleanResolver, {});
    expect("error" in cleanCompiled).toBe(false);
    if ("error" in cleanCompiled) return;
    const cleanCands = generatePlacementCandidatesV2(cleanCompiled, {
      search: { seed: 1, evaluations: 0 },
    });
    const cleanRouted = routeLayoutV2(
      cleanCompiled,
      cleanCands[0]!,
      cleanResolver,
      {},
    );
    const validEmitted = emitAndPolishLayoutV2(
      cleanCompiled,
      cleanRouted,
      cleanResolver,
      {},
    );
    expect(validEmitted).not.toBeNull();
    expect(validEmitted!.gate0.ok).toBe(true);
    expect(validEmitted!.result.edits.length).toBeGreaterThan(0);

    // Emit a genuine higher-energy valid candidate via emitAndPolishLayoutV2 (with an orthogonal detour)
    // so edits, finalDocument, gate0, and energy all belong to one transaction-checked drawing.
    const cleanS1Route = cleanRouted.routes.find((r) => r.netId === "s1")!;
    const s1Pts = cleanS1Route.polylines[0]!;
    const pA = s1Pts[0]!;
    const pB = s1Pts[s1Pts.length - 1]!;
    const detourY = Math.min(pA.y, pB.y) - 60;
    const bentRouted = {
      ...cleanRouted,
      routes: cleanRouted.routes.map((r) =>
        r.netId === "s1"
          ? {
              ...r,
              polylines: [
                [pA, { x: pA.x, y: detourY }, { x: pB.x, y: detourY }, pB],
              ],
            }
          : r,
      ),
    };
    const bentEmitted = emitAndPolishLayoutV2(
      cleanCompiled,
      bentRouted,
      cleanResolver,
      {},
    );
    expect(bentEmitted).not.toBeNull();
    expect(bentEmitted!.gate0.ok).toBe(true);
    expect(bentEmitted!.result.edits.length).toBeGreaterThan(0);
    expect(
      checkGate0Integrity(cleanDoc, bentEmitted!.finalDocument, cleanResolver)
        .ok,
    ).toBe(true);
    const eRefused = computeEnergyV2(emitted!.finalDocument, resolver);
    const eBent = computeEnergyV2(bentEmitted!.finalDocument, cleanResolver);
    expect(compareEnergyV2(eRefused, eBent)).toBe(-1);
    expect(
      selectBestEmittedCandidateV2([emitted, bentEmitted], cleanResolver),
    ).toEqual({ kind: "passed", result: bentEmitted!.result });
    expect(selectBestEmittedCandidateV2([emitted], resolver)).toEqual({
      kind: "refused",
      result: emitted!.result,
    });
  });

  it("deduplicates cross-coupled crossings when an unrelated remote diagonal segment exists", () => {
    const doc = circuit(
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
    const resolver = makeSynResolver(doc);
    const setP = (
      id: string,
      x: number,
      y: number,
      mirror: "none" | "horizontal" = "none",
    ) => {
      doc.instances.find((i) => i.id === id)!.placement = {
        position: { x, y },
        rotation: 0,
        mirror,
      };
    };
    setP("VDD", 160, 40);
    setP("R1", 100, 80);
    setP("R2", 220, 80);
    setP("M1", 100, 180);
    setP("M2", 220, 180, "horizontal");
    setP("GND", 160, 240);

    doc.junctions.push(
      { id: "jd-1", position: { x: 140, y: 170 }, netId: "na", role: "branch" },
      { id: "jd-2", position: { x: 180, y: 170 }, netId: "na", role: "branch" },
      { id: "jd-3", position: { x: 160, y: 150 }, netId: "nb", role: "branch" },
      { id: "jd-4", position: { x: 160, y: 190 }, netId: "nb", role: "branch" },
      { id: "jr-1", position: { x: 400, y: 400 }, netId: "na", role: "branch" },
      { id: "jr-2", position: { x: 440, y: 440 }, netId: "na", role: "branch" },
    );
    doc.routes.push(
      oneLeg("r-na", "na", EP_T("M1", "G"), EP_J("jd-1")),
      oneLeg("r-na-mid", "na", EP_J("jd-1"), EP_J("jd-2")),
      oneLeg("r-na-end", "na", EP_J("jd-2"), EP_T("M2", "D")),
      oneLeg("r-nb", "nb", EP_T("M2", "G"), EP_J("jd-4")),
      oneLeg("r-nb-mid", "nb", EP_J("jd-4"), EP_J("jd-3")),
      oneLeg("r-nb-end", "nb", EP_J("jd-3"), EP_T("M1", "D")),
    );

    const eBase = computeEnergyV2(doc, resolver);
    expect(eBase.details.crossCoupledExemptCrossings).toBe(1);
    expect(eBase.details.signalCrossings).toBe(0);

    // Adding a remote non-intersecting diagonal on `na` must NOT re-charge the orthogonal crossing
    const withRemoteDiag: SchematicDocument = {
      ...doc,
      routes: [
        ...doc.routes,
        {
          id: "r-diag-remote",
          netId: "na",
          start: { kind: "junction", junctionId: "jr-1" },
          legs: [
            {
              id: "l-dr",
              to: {
                kind: "endpoint",
                endpoint: { kind: "junction", junctionId: "jr-2" },
              },
              mode: "manual",
            },
          ],
        },
      ],
    };
    const eRemoteDiag = computeEnergyV2(withRemoteDiag, resolver);
    expect(eRemoteDiag.details.crossCoupledExemptCrossings).toBe(1);
    expect(eRemoteDiag.details.signalCrossings).toBe(0);

    // Adding a 12-rung cyclic ladder branch (>4096 simple paths) onto `na` must preserve the exemption
    const ladderJunctions: SchematicDocument["junctions"] = [];
    const ladderRoutes: SchematicDocument["routes"] = [];
    for (let r = 0; r < 12; r++) {
      const y = 240 + r * 20;
      ladderJunctions.push(
        {
          id: `jla-${r}`,
          position: { x: -20, y },
          netId: "na",
          role: "branch",
        },
        { id: `jlb-${r}`, position: { x: 0, y }, netId: "na", role: "branch" },
      );
      ladderRoutes.push({
        id: `rl-rung-${r}`,
        netId: "na",
        start: { kind: "junction", junctionId: `jla-${r}` },
        legs: [
          {
            id: `l-rung-${r}`,
            to: {
              kind: "endpoint",
              endpoint: { kind: "junction", junctionId: `jlb-${r}` },
            },
            mode: "manual",
          },
        ],
      });
      if (r > 0) {
        ladderRoutes.push(
          {
            id: `rl-sa-${r}`,
            netId: "na",
            start: { kind: "junction", junctionId: `jla-${r - 1}` },
            legs: [
              {
                id: `l-sa-${r}`,
                to: {
                  kind: "endpoint",
                  endpoint: { kind: "junction", junctionId: `jla-${r}` },
                },
                mode: "manual",
              },
            ],
          },
          {
            id: `rl-sb-${r}`,
            netId: "na",
            start: { kind: "junction", junctionId: `jlb-${r - 1}` },
            legs: [
              {
                id: `l-sb-${r}`,
                to: {
                  kind: "endpoint",
                  endpoint: { kind: "junction", junctionId: `jlb-${r}` },
                },
                mode: "manual",
              },
            ],
          },
        );
      }
    }
    ladderRoutes.push({
      id: "rl-tie",
      netId: "na",
      start: { kind: "junction", junctionId: "jd-1" },
      legs: [
        {
          id: "l-tie",
          to: {
            kind: "endpoint",
            endpoint: { kind: "junction", junctionId: "jlb-0" },
          },
          mode: "manual",
        },
      ],
    });
    const withCyclicLadder: SchematicDocument = {
      ...doc,
      junctions: [...doc.junctions, ...ladderJunctions],
      routes: [...doc.routes, ...ladderRoutes],
    };
    const eCyclicLadder = computeEnergyV2(withCyclicLadder, resolver);
    expect(eCyclicLadder.details.crossCoupledExemptCrossings).toBe(1);
    expect(eCyclicLadder.details.signalCrossings).toBe(0);

    // Un-junctioned U-wire + crossing same-net segment must NOT create fake junctions (Round 5 P2)
    // Route M1.G (80,180) -> jd-1 (130,170) -> U (130,130)-(190,130) -> jd-2 (190,170) -> M2.D (210,160),
    // and M2.G (240,180) -> jd-4 (160,190) -> jd-3 (160,150) -> (110,140) -> M1.D (110,160) so na & nb are disjoint;
    // then add a separate un-junctioned segment ju-1 (120,160) -> ju-2 (200,160) crossing nb at (160,160) and both U-legs.
    const uWireNoJunctionDoc = circuit(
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
    const setUPos = (
      id: string,
      x: number,
      y: number,
      mirror: "none" | "horizontal" = "none",
    ) => {
      uWireNoJunctionDoc.instances.find((i) => i.id === id)!.placement = {
        position: { x, y },
        rotation: 0,
        mirror,
      };
    };
    setUPos("VDD", 160, 40);
    setUPos("R1", 100, 80);
    setUPos("R2", 220, 80);
    setUPos("M1", 100, 180);
    setUPos("M2", 220, 180, "horizontal");
    setUPos("GND", 160, 240);
    // Interlocking hairpins leave na and nb disjoint (0 crossings); ru-na-uncrossed crosses
    // nb at (155,160) & (165,160) and both vertical U-legs at (140,160) & (180,160) without junctions.
    uWireNoJunctionDoc.junctions.push(
      {
        id: "ju-c1",
        position: { x: 135, y: 160 },
        netId: "na",
        role: "branch",
      },
      {
        id: "ju-c2",
        position: { x: 190, y: 160 },
        netId: "na",
        role: "branch",
      },
    );
    const manualPoly = (
      id: string,
      netId: string,
      start: { instanceId: string; pinName: string },
      bends: Array<{ x: number; y: number }>,
      end: { instanceId: string; pinName: string },
    ) => ({
      id,
      netId,
      start: { kind: "terminal" as const, ...start },
      legs: [
        ...bends.map((position, idx) => ({
          id: `${id}-b-${idx}`,
          to: { kind: "bend" as const, bendId: `${id}-pt-${idx}`, position },
          mode: "manual" as const,
        })),
        {
          id: `${id}-end`,
          to: {
            kind: "endpoint" as const,
            endpoint: { kind: "terminal" as const, ...end },
          },
          mode: "manual" as const,
        },
      ],
    });
    uWireNoJunctionDoc.routes.push(
      manualPoly(
        "ru-na",
        "na",
        { instanceId: "M1", pinName: "G" },
        [
          { x: 80, y: 230 },
          { x: 130, y: 230 },
          { x: 130, y: 120 },
          { x: 140, y: 120 },
          { x: 140, y: 220 },
          { x: 180, y: 220 },
          { x: 180, y: 120 },
          { x: 210, y: 120 },
        ],
        { instanceId: "M2", pinName: "D" },
      ),
      manualPoly(
        "ru-nb",
        "nb",
        { instanceId: "M1", pinName: "D" },
        [
          { x: 110, y: 100 },
          { x: 155, y: 100 },
          { x: 155, y: 200 },
          { x: 165, y: 200 },
          { x: 165, y: 100 },
          { x: 240, y: 100 },
        ],
        { instanceId: "M2", pinName: "G" },
      ),
      {
        id: "ru-na-uncrossed",
        netId: "na",
        start: { kind: "junction", junctionId: "ju-c1" },
        legs: [
          {
            id: "lu-cross",
            to: {
              kind: "endpoint",
              endpoint: { kind: "junction", junctionId: "ju-c2" },
            },
            mode: "manual",
          },
        ],
      },
    );
    const eUWire = computeEnergyV2(
      uWireNoJunctionDoc,
      makeSynResolver(uWireNoJunctionDoc),
    );
    expect(eUWire.details.crossCoupledExemptCrossings).toBe(0);
    expect(eUWire.details.signalCrossings).toBe(2);
  });

  it("trades structural and route defects at N=100 devices", () => {
    // 50 stacked VDD -> RA_k -> RB_k -> GND columns = 100 devices.
    const buildHundredDeviceDoc = (
      mode:
        | "clean"
        | "brokenStack"
        | "zigZag"
        | "railCrossing"
        | "sigCrossing"
        | "envelopeBreach"
        | "manyBrokenStacks"
        | "manyBrokenZigZag"
        | "twentySixBrokenClean",
    ): SchematicDocument => {
      const syms: Record<string, string> = { VDD: "vdd-port", GND: "ground" };
      const nets: Record<string, string[]> = { vdd: ["VDD.P"], gnd: ["GND.0"] };
      for (let k = 0; k < 50; k++) {
        syms[`RA${k}`] = "npn";
        syms[`RB${k}`] = "resistor";
        nets.vdd!.push(`RA${k}.C`);
        nets[`b${k}`] = [`RA${k}.B`];
        nets[`m${k}`] = [`RA${k}.E`, `RB${k}.1`];
        nets.gnd!.push(`RB${k}.2`);
      }
      const d = circuit(syms, nets);
      const setP = (id: string, x: number, y: number) => {
        d.instances.find((i) => i.id === id)!.placement = {
          position: { x, y },
          rotation: 0,
          mirror: "none",
        };
      };
      setP("VDD", 1000, 20);
      setP("GND", 1000, 300);
      for (let k = 0; k < 50; k++) {
        const x = 100 + k * 60;
        const misalignX =
          (mode === "brokenStack" && k === 0) ||
          ((mode === "manyBrokenStacks" || mode === "manyBrokenZigZag") &&
            k < 25) ||
          (mode === "twentySixBrokenClean" && k < 26)
            ? x + 40
            : x;
        setP(`RA${k}`, x, 80);
        setP(`RB${k}`, misalignX, 160);
      }
      if (mode === "zigZag" || mode === "manyBrokenZigZag") {
        const legs = Array.from({ length: 404 }, (_, i) => ({
          id: `lz-${i}`,
          to: {
            kind: "bend" as const,
            bendId: `bz-${i}`,
            position: { x: 100 + (i % 2) * 20, y: 120 + i * 10 },
          },
          mode: "manual" as const,
        }));
        d.routes.push({
          id: "r-zig",
          netId: "m0",
          start: { kind: "terminal", instanceId: "RA0", pinName: "E" },
          legs: [
            ...legs,
            {
              id: "lz-end",
              to: {
                kind: "endpoint",
                endpoint: { kind: "terminal", instanceId: "RB0", pinName: "1" },
              },
              mode: "manual",
            },
          ],
        });
      }
      if (
        mode === "railCrossing" ||
        mode === "sigCrossing" ||
        mode === "envelopeBreach"
      ) {
        const crossNet = mode === "railCrossing" ? "vdd" : "m0";
        const signalY = mode === "envelopeBreach" ? -20 : 200;
        for (const [id, x, y, netId] of [
          ["jx-1", 60, 180, crossNet],
          ["jx-2", 60, 220, crossNet],
          ["jx-3", 40, signalY, "m1"],
          ["jx-4", 80, signalY, "m1"],
        ] as const) {
          d.junctions.push({ id, position: { x, y }, netId, role: "branch" });
        }
        d.routes.push(
          oneLeg("rx-1", crossNet, EP_J("jx-1"), EP_J("jx-2")),
          oneLeg("rx-2", "m1", EP_J("jx-3"), EP_J("jx-4")),
        );
      }
      return d;
    };

    const res = makeSynResolver(buildHundredDeviceDoc("brokenStack"));
    const eClean = computeEnergyV2(buildHundredDeviceDoc("clean"), res);
    const eBroken = computeEnergyV2(buildHundredDeviceDoc("brokenStack"), res);
    const eZigZag = computeEnergyV2(buildHundredDeviceDoc("zigZag"), res);
    const eCross = computeEnergyV2(buildHundredDeviceDoc("railCrossing"), res);
    const eSigCross = computeEnergyV2(
      buildHundredDeviceDoc("sigCrossing"),
      res,
    );
    const eBreach = computeEnergyV2(
      buildHundredDeviceDoc("envelopeBreach"),
      res,
    );
    const eManyBroken = computeEnergyV2(
      buildHundredDeviceDoc("manyBrokenStacks"),
      res,
    );

    expect(eBroken.details.brokenStacks).toBe(1);
    expect(eZigZag.details.brokenStacks).toBe(0);
    expect(eZigZag.details.bends).toBeGreaterThanOrEqual(400);
    expect(eBroken.route - eClean.route).toBeCloseTo(480 / 100);
    expect(compareEnergyV2(eBroken, eZigZag)).toBe(-1);
    expect(eSigCross.details.signalCrossings).toBe(1);
    expect(eCross.details.railCrossings).toBe(1);
    expect(eCross.details.brokenStacks).toBe(0);
    expect(eCross.topo).toBe(0);
    expect(compareEnergyV2(eBroken, eCross)).toBe(-1);
    expect(eCross.total).toBeGreaterThan(eSigCross.total);
    expect(eBreach.details.envelopeBreaches).toBe(1);
    expect(eManyBroken.details.brokenStacks).toBe(25);
    expect(eManyBroken.details.signalCrossings).toBe(0);
    expect(compareEnergyV2(eBreach, eManyBroken)).toBe(-1);

    // The marginal cost of one additional broken stack trades against the zig-zag.
    const e25BrokenZigZag = computeEnergyV2(
      buildHundredDeviceDoc("manyBrokenZigZag"),
      res,
    );
    const e26BrokenClean = computeEnergyV2(
      buildHundredDeviceDoc("twentySixBrokenClean"),
      res,
    );
    expect(e25BrokenZigZag.details.brokenStacks).toBe(25);
    expect(e26BrokenClean.details.brokenStacks).toBe(26);
    expect(e26BrokenClean.details.bends).toBe(0);
    expect(e25BrokenZigZag.details.bends).toBeGreaterThanOrEqual(400);
    expect(e26BrokenClean.route - eManyBroken.route).toBeCloseTo(480 / 100);
    expect(compareEnergyV2(e26BrokenClean, e25BrokenZigZag)).toBe(-1);

    // Strict comparator monotonicity when improving route slightly across space ties (Round 5 P2)
    const tierA = { ...eCross, topo: 0, struct: 0, route: 10, space: 0.1 };
    const tierAImproved = { ...tierA, route: 9.99 };
    const tierB = { ...eCross, topo: 0, struct: 0, route: 10, space: 0.9 };
    expect(compareEnergyV2(tierA, tierB)).toBe(-1);
    expect(compareEnergyV2(tierAImproved, tierB)).toBe(-1);
  }, 15_000);

  it("enforces strict 1e-9 feedback-path conductor tolerance, schema-valid split-base-net control, and exact 45-degree coordinates (Round 6 & 7 P2)", () => {
    // 1. Sub-millimeter non-coincident segments & outside-segment midpoints return false
    expect(
      existsSimplePathThrough(
        [
          {
            startNodeId: "n0",
            endNodeId: "n1",
            points: [
              { x: 0, y: 0 },
              { x: 10, y: 0 },
            ],
          },
          {
            startNodeId: "n2",
            endNodeId: "n3",
            points: [
              { x: 10.0004, y: 0 },
              { x: 20, y: 0 },
            ],
          },
        ],
        "n0",
        { x: 5, y: 0 },
        "n3",
      ),
    ).toBe(false);
    const lBend = [
      {
        startNodeId: "n0",
        endNodeId: "n1",
        points: [
          { x: 0, y: 0 },
          { x: 10, y: 0 },
          { x: 10, y: 10 },
        ],
      },
    ];
    expect(existsSimplePathThrough(lBend, "n0", { x: 5, y: 0 }, "n1")).toBe(
      true,
    );
    expect(
      existsSimplePathThrough(lBend, "n0", { x: 5, y: 0.0000005 }, "n1"),
    ).toBe(false);
    expect(
      existsSimplePathThrough(lBend, "n0", { x: 10.0000005, y: 0 }, "n1"),
    ).toBe(false);

    // 2. Strict IEEE compareEnergyV2 transitivity across Round 6 (route, space) cycle counterexample
    const baseDoc = circuit({ R1: "resistor" }, { a: ["R1.1"], b: ["R1.2"] });
    const baseE = computeEnergyV2(baseDoc, makeSynResolver(baseDoc));
    const a = { ...baseE, topo: 0, struct: 0, route: 10, space: 0.9 };
    const b = { ...a, route: 10.000000008, space: 0.5 };
    const c = { ...a, route: 10.000000016, space: 0.1 };
    expect(compareEnergyV2(a, b)).toBe(-1);
    expect(compareEnergyV2(b, c)).toBe(-1);
    expect(compareEnergyV2(a, c)).toBe(-1);

    // 3. Schema-valid split-base-net crossing gets 0 exemptions while reconnecting on physical base net gets 1
    const buildSplitProject = () => {
      const splitDoc = circuit(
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
      const setP = (
        id: string,
        x: number,
        y: number,
        mirror: "none" | "horizontal" = "none",
      ) => {
        splitDoc.instances.find((i) => i.id === id)!.placement = {
          position: { x, y },
          rotation: 0,
          mirror,
        };
      };
      setP("VDD", 160, 40);
      setP("R1", 100, 80);
      setP("R2", 220, 80);
      setP("M1", 100, 180);
      setP("M2", 220, 180, "horizontal");
      setP("GND", 160, 240);

      splitDoc.nets.push({ id: "na_alias", terminals: [] });
      splitDoc.annotations.push(
        {
          id: "lbl-na",
          kind: "net-label",
          binding: { kind: "net-name", netId: "na" },
          anchor: {
            kind: "free",
            position: { x: 140, y: 160 },
          },
          netId: "na",
          alignment: "middle",
          rotation: 0,
          locked: false,
        },
        {
          id: "lbl-na-alias",
          kind: "net-label",
          binding: { kind: "net-name", netId: "na_alias" },
          anchor: {
            kind: "free",
            position: { x: 180, y: 160 },
          },
          netId: "na_alias",
          alignment: "middle",
          rotation: 0,
          locked: false,
        },
      );
      splitDoc.connectivityEvidence.push(
        {
          id: "claim-na",
          kind: "name-claim",
          netId: "na",
          name: "CROSS_A",
          owner: { kind: "net-label", annotationId: "lbl-na" },
          scope: "local",
        },
        {
          id: "claim-na-alias",
          kind: "name-claim",
          netId: "na_alias",
          name: "CROSS_A",
          owner: { kind: "net-label", annotationId: "lbl-na-alias" },
          scope: "local",
        },
      );
      splitDoc.junctions.push(
        {
          id: "jd-1",
          position: { x: 140, y: 170 },
          netId: "na",
          role: "branch",
        },
        {
          id: "jd-2",
          position: { x: 180, y: 170 },
          netId: "na",
          role: "branch",
        },
        {
          id: "jd-s1",
          position: { x: 140, y: 170 },
          netId: "na_alias",
          role: "branch",
        },
        {
          id: "jd-s2",
          position: { x: 180, y: 170 },
          netId: "na_alias",
          role: "branch",
        },
        {
          id: "jd-3",
          position: { x: 160, y: 150 },
          netId: "nb",
          role: "branch",
        },
        {
          id: "jd-4",
          position: { x: 160, y: 190 },
          netId: "nb",
          role: "branch",
        },
      );
      splitDoc.routes.push(
        oneLeg("r-v1", "vdd", EP_T("VDD", "P"), EP_T("R1", "1")),
        oneLeg("r-v2", "vdd", EP_T("VDD", "P"), EP_T("R2", "1")),
        oneLeg("r-g1", "gnd", EP_T("GND", "0"), EP_T("M1", "S")),
        oneLeg("r-g2", "gnd", EP_T("GND", "0"), EP_T("M2", "S")),
        oneLeg("r-na-left", "na", EP_T("M1", "G"), EP_J("jd-1")),
        oneLeg("r-na-alias-bridge", "na_alias", EP_J("jd-s1"), EP_J("jd-s2")),
        oneLeg("r-na-right", "na", EP_J("jd-2"), EP_T("M2", "D")),
        oneLeg("r-nb", "nb", EP_T("M2", "G"), EP_J("jd-4")),
        oneLeg("r-nb-mid", "nb", EP_J("jd-4"), EP_J("jd-3")),
        oneLeg("r-nb-end", "nb", EP_J("jd-3"), EP_T("M1", "D")),
      );
      return {
        ...createEmptyProject("p-split", "Split"),
        topDocumentId: splitDoc.id,
        documents: [splitDoc],
      };
    };

    const splitProj = buildSplitProject();
    expect(CircuitProjectSchema.safeParse(splitProj).success).toBe(true);
    const eSplit = computeEnergyV2(
      splitProj.documents[0]!,
      makeSynResolver(splitProj.documents[0]!),
    );
    expect(eSplit.details.crossCoupledExemptCrossings).toBe(0);
    expect(eSplit.details.signalCrossings).toBe(1);

    const reconProj = structuredClone(splitProj);
    const reconDoc = reconProj.documents[0]!;
    reconDoc.routes = reconDoc.routes.map((r) =>
      r.id === "r-na-alias-bridge"
        ? oneLeg("r-na-bridge", "na", EP_J("jd-1"), EP_J("jd-2"))
        : r,
    );
    reconDoc.junctions = reconDoc.junctions.filter(
      (j) => j.id !== "jd-s1" && j.id !== "jd-s2",
    );
    expect(CircuitProjectSchema.safeParse(reconProj).success).toBe(true);
    const eRecon = computeEnergyV2(reconDoc, makeSynResolver(reconDoc));
    expect(eRecon.details.crossCoupledExemptCrossings).toBe(1);
    expect(eRecon.details.signalCrossings).toBe(0);

    // 4. Schema-valid 45-degree resistors with non-integer crossing y = 165.85786437626905 stays exempt
    const degDoc = circuit(
      {
        VDD: "vdd-port",
        GND: "ground",
        M1: "nmos",
        M2: "nmos",
        R1: "resistor",
        R2: "resistor",
        R3: "resistor",
        R4: "resistor",
      },
      {
        vdd: ["VDD.P", "R1.1", "R2.1", "R3.2", "R4.2"],
        gnd: ["GND.0", "M1.S", "M2.S"],
        na: ["M1.G", "R3.1", "R4.1", "M2.D", "R2.2"],
        nb: ["M2.G", "M1.D", "R1.2"],
      },
    );
    const setDeg = (
      id: string,
      x: number,
      y: number,
      rotation: 0 | 45 = 0,
      mirror: "none" | "horizontal" = "none",
    ) => {
      degDoc.instances.find((i) => i.id === id)!.placement = {
        position: { x, y },
        rotation,
        mirror,
      };
    };
    setDeg("VDD", 160, 40);
    setDeg("R1", 100, 80);
    setDeg("R2", 220, 80);
    setDeg("R3", 120, 180, 45);
    setDeg("R4", 200, 180, 45);
    setDeg("M1", 100, 180);
    setDeg("M2", 220, 180, 0, "horizontal");
    setDeg("GND", 160, 240);
    degDoc.junctions.push(
      {
        id: "jd-b1",
        position: { x: 160, y: 190 },
        netId: "nb",
        role: "branch",
      },
      {
        id: "jd-b2",
        position: { x: 160, y: 150 },
        netId: "nb",
        role: "branch",
      },
    );
    degDoc.routes.push(
      oneLeg("rd-a1", "na", EP_T("M1", "G"), EP_T("R3", "1")),
      oneLeg("rd-a2", "na", EP_T("R3", "1"), EP_T("R4", "1")),
      oneLeg("rd-a3", "na", EP_T("R4", "1"), EP_T("M2", "D")),
      oneLeg("rd-b1", "nb", EP_T("M2", "G"), EP_J("jd-b1")),
      oneLeg("rd-b2", "nb", EP_J("jd-b1"), EP_J("jd-b2")),
      oneLeg("rd-b3", "nb", EP_J("jd-b2"), EP_T("M1", "D")),
    );
    const degProj = {
      ...createEmptyProject("p-deg45", "Deg45"),
      topDocumentId: degDoc.id,
      documents: [degDoc],
    };
    expect(CircuitProjectSchema.safeParse(degProj).success).toBe(true);
    const eDeg = computeEnergyV2(degDoc, makeSynResolver(degDoc));
    expect(eDeg.details.crossCoupledExemptCrossings).toBe(1);
    expect(eDeg.details.signalCrossings).toBe(0);
  });
});
