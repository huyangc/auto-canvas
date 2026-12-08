import { describe, expect, it } from "vitest";
import { deviceRegistry } from "@icm/devices";
import {
  CircuitProjectSchema,
  createEmptyDocument,
  createEmptyProject,
  semanticTextDocument,
  type CircuitProject,
  type Instance,
  type Point,
  type RouteEndpoint,
  type SchematicDocument,
} from "@icm/model";
import { createDesignNetlistExport } from "@icm/netlist";
import {
  builtInSymbols,
  createProjectSymbolResolver,
  type SymbolResolver,
} from "@icm/symbols";
import {
  checkGate0Integrity,
  compareWithHumanReference,
  computeEnergyV2,
} from "../src/index.js";
import { classifyNets } from "../src/net-roles.js";
import { deriveEffectiveRails } from "../src/v2/energy-device-roles.js";
import { classifyCrossingsV2 } from "../src/v2/energy-routing.js";
import { deduplicatedBaseNetWireLengths } from "../src/v2/energy-wire-merge.js";

function shiftPt(p: Point, dx: number, dy: number): Point {
  return { x: p.x + dx, y: p.y + dy };
}

function instAt(
  id: string,
  symbolId: string,
  x: number,
  y: number,
  extra?: Partial<Instance>,
): Instance {
  return {
    id,
    symbolId,
    placement: { position: { x, y }, rotation: 0, mirror: "none" },
    ...extra,
  };
}

function resAt(
  id: string,
  ref: string,
  x: number,
  y: number,
  val = "1k",
): Instance {
  return instAt(id, "resistor", x, y, {
    reference: ref,
    netlist: { parameters: { value: val } },
  });
}

function powerClaim(
  id: string,
  netId: string,
  name: string,
  powerDomain: "vdd" | "ground",
  objectId: string,
) {
  return {
    id,
    kind: "name-claim" as const,
    netId,
    name,
    scope: "global" as const,
    powerDomain,
    owner: { kind: "power-marker" as const, objectId },
  };
}

function addTwoPinRoute(
  doc: SchematicDocument,
  id: string,
  netId: string,
  from: RouteEndpoint,
  to: RouteEndpoint,
  bends: readonly Point[] = [],
) {
  doc.routes.push({
    id,
    netId,
    start: from,
    legs: [
      ...bends.map((b, idx) => ({
        id: `${id}_l${idx}`,
        to: { kind: "bend" as const, bendId: `${id}_b${idx}`, position: b },
        mode: "manual" as const,
      })),
      {
        id: `${id}_end`,
        to: { kind: "endpoint" as const, endpoint: to },
        mode: "manual" as const,
      },
    ],
  });
}

function assertValidAndExportDiffers(
  origProj: CircuitProject,
  mutProj: CircuitProject,
  exportOpts: Parameters<typeof createDesignNetlistExport>[1],
) {
  const po = CircuitProjectSchema.safeParse(origProj);
  const pm = CircuitProjectSchema.safeParse(mutProj);
  expect(po.success, JSON.stringify(po.success ? [] : po.error.issues)).toBe(
    true,
  );
  expect(pm.success, JSON.stringify(pm.success ? [] : pm.error.issues)).toBe(
    true,
  );

  const eo = createDesignNetlistExport(origProj, exportOpts);
  const em = createDesignNetlistExport(mutProj, exportOpts);
  expect(eo.status, JSON.stringify(eo)).toBe("ready");
  expect(em.status, JSON.stringify(em)).toBe("ready");
  if (eo.status === "ready" && em.status === "ready") {
    expect(em.file.text).not.toBe(eo.file.text);
  }

  const res2 = createProjectSymbolResolver(mutProj, builtInSymbols);
  const resNoCtx = createProjectSymbolResolver(
    { documents: [], topDocumentId: origProj.topDocumentId },
    builtInSymbols,
  );
  expect(
    checkGate0Integrity(origProj.documents[0]!, origProj.documents[0]!, res2)
      .ok,
  ).toBe(true);
  expect(
    compareWithHumanReference(
      origProj.documents[0]!,
      origProj.documents[0]!,
      res2,
    ).outcome,
  ).toBe("tie");
  expect(
    checkGate0Integrity(origProj.documents[0]!, mutProj.documents[0]!, res2).ok,
  ).toBe(false);
  expect(
    checkGate0Integrity(
      origProj.documents[0]!,
      mutProj.documents[0]!,
      resNoCtx,
      mutProj,
    ).ok,
  ).toBe(false);
  expect(
    compareWithHumanReference(
      origProj.documents[0]!,
      mutProj.documents[0]!,
      res2,
    ).outcome,
  ).toBe("worse");
}

describe("v2 calibration round 12 regressions (Round 11 P1 + P2 probes)", () => {
  it("P1 #1: parent net hint capturing child-declared .global VDD fails Gate 0", () => {
    const child = createEmptyDocument("doc-child", "ChildCell");
    child.netlist = {
      name: "child_cell",
      formalParameters: [],
      terminals: [
        {
          id: "term-cin",
          name: "IN",
          direction: "input",
          netId: "nc_in",
          interfaceInstanceIds: ["PinIn"],
        },
      ],
    };
    child.instances.push(
      instAt("PinIn", "port", 40, 100),
      resAt("Rc", "R1", 100, 100),
      instAt("VddC", "vdd-port", 100, 20),
    );
    child.nets.push(
      {
        id: "nc_in",
        terminals: [
          { instanceId: "PinIn", pinName: "P" },
          { instanceId: "Rc", pinName: "1" },
        ],
      },
      {
        id: "nc_vdd",
        terminals: [
          { instanceId: "Rc", pinName: "2" },
          { instanceId: "VddC", pinName: "P" },
        ],
      },
    );
    child.connectivityEvidence.push(
      powerClaim("ev-c-vdd", "nc_vdd", "VDD", "vdd", "VddC"),
    );

    const childSym = structuredClone(
      builtInSymbols.find((s) => s.id === "resistor")!,
    );
    childSym.id = "child-in-sym";
    childSym.name = "ChildIn";
    childSym.pins = [{ ...childSym.pins[0]!, name: "IN" }];

    const parent = createEmptyDocument("doc-parent", "ParentCell");
    parent.netlist = {
      name: "parent_cell",
      formalParameters: [],
      terminals: [],
    };
    parent.instances.push(
      instAt("X1", "child-in-sym", 240, 200, {
        reference: "X1",
        netlist: {
          binding: { kind: "subcircuit", childDocumentId: child.id },
          parameters: {},
        },
      }),
      resAt("Rp", "R1", 100, 100),
      resAt("Rp2", "R2", 100, 260),
      instAt("GndP", "ground", 100, 360),
    );
    parent.nets.push(
      {
        id: "n1",
        terminals: [
          { instanceId: "Rp", pinName: "1" },
          { instanceId: "X1", pinName: "IN" },
        ],
      },
      {
        id: "n2",
        terminals: [
          { instanceId: "Rp", pinName: "2" },
          { instanceId: "Rp2", pinName: "1" },
        ],
      },
      {
        id: "n3",
        terminals: [
          { instanceId: "Rp2", pinName: "2" },
          { instanceId: "GndP", pinName: "0" },
        ],
      },
    );
    addTwoPinRoute(
      parent,
      "rp1",
      "n1",
      { kind: "terminal", instanceId: "Rp", pinName: "1" },
      { kind: "terminal", instanceId: "X1", pinName: "IN" },
      [
        { x: 100, y: 50 },
        { x: 240, y: 50 },
      ],
    );
    addTwoPinRoute(
      parent,
      "rp2",
      "n2",
      { kind: "terminal", instanceId: "Rp", pinName: "2" },
      { kind: "terminal", instanceId: "Rp2", pinName: "1" },
    );
    addTwoPinRoute(
      parent,
      "rp3",
      "n3",
      { kind: "terminal", instanceId: "Rp2", pinName: "2" },
      { kind: "terminal", instanceId: "GndP", pinName: "0" },
    );
    parent.connectivityEvidence.push(
      powerClaim("ev-p-gnd", "n3", "0", "ground", "GndP"),
    );

    const buildProj = (withHint: boolean) => {
      const proj = createEmptyProject("proj-global-cap", "ParentCell");
      const pDoc = structuredClone(parent);
      if (withHint) {
        pDoc.connectivityEvidence.push({
          id: "ev-hint-vdd",
          kind: "net-name-hint",
          netId: "n1",
          sourceName: "VDD",
          origin: "spice-import",
        });
      }
      proj.componentDefinitions = [{ symbol: structuredClone(childSym) }];
      proj.documents = [pDoc, structuredClone(child)];
      proj.topDocumentId = pDoc.id;
      return proj;
    };

    assertValidAndExportDiffers(buildProj(false), buildProj(true), {
      format: "spice",
    });
  });

  it("P1 #2: implicit MOS supply reservation disambiguates hint onto switch phase VDD__2", () => {
    const buildProj = (withHint: boolean) => {
      const proj = createEmptyProject("proj-imp-sw", "ImpSwitch");
      const doc = proj.documents[0]!;
      doc.netlist = { name: "imp_sw", formalParameters: [], terminals: [] };
      doc.instances.push(
        instAt("S1", "ideal-switch", 100, 100, { reference: "S1" }),
        resAt("R1", "R1", 100, 240),
        instAt("Xinv", "inverter", 300, 100, { reference: "X1" }),
        instAt("Gnd", "ground", 100, 360),
      );
      doc.annotations.push({
        id: "ann-sw",
        kind: "instance-label",
        anchor: {
          kind: "object",
          objectId: "S1",
          localOffset: { x: 0, y: -35 },
          fallbackPosition: { x: 100, y: 65 },
        },
        content: semanticTextDocument("VDD__2", "instance-label"),
        sizeScale: 1,
        alignment: "middle",
        rotation: 0,
        locked: false,
      });
      doc.nets.push(
        {
          id: "n1",
          terminals: [
            { instanceId: "S1", pinName: "1" },
            { instanceId: "R1", pinName: "1" },
            { instanceId: "Xinv", pinName: "A" },
          ],
        },
        {
          id: "n_gnd",
          terminals: [
            { instanceId: "S1", pinName: "2" },
            { instanceId: "R1", pinName: "2" },
            { instanceId: "Gnd", pinName: "0" },
          ],
        },
      );
      doc.noConnects.push({
        id: "nc-xinv-y",
        endpoint: { kind: "terminal", instanceId: "Xinv", pinName: "Y" },
      });
      doc.junctions.push(
        { id: "jn1", position: { x: 40, y: 100 }, netId: "n1", role: "branch" },
        {
          id: "jg1",
          position: { x: 100, y: 300 },
          netId: "n_gnd",
          role: "branch",
        },
      );
      addTwoPinRoute(
        doc,
        "rn1_s",
        "n1",
        { kind: "terminal", instanceId: "S1", pinName: "1" },
        { kind: "junction", junctionId: "jn1" },
      );
      addTwoPinRoute(
        doc,
        "rn1_r",
        "n1",
        { kind: "junction", junctionId: "jn1" },
        { kind: "terminal", instanceId: "R1", pinName: "1" },
        [
          { x: 40, y: 190 },
          { x: 100, y: 190 },
        ],
      );
      addTwoPinRoute(
        doc,
        "rn1_x",
        "n1",
        { kind: "junction", junctionId: "jn1" },
        { kind: "terminal", instanceId: "Xinv", pinName: "A" },
        [
          { x: 40, y: 10 },
          { x: 250, y: 10 },
          { x: 250, y: 100 },
        ],
      );
      addTwoPinRoute(
        doc,
        "rg_s",
        "n_gnd",
        { kind: "terminal", instanceId: "S1", pinName: "2" },
        { kind: "junction", junctionId: "jg1" },
        [
          { x: 180, y: 100 },
          { x: 180, y: 300 },
        ],
      );
      addTwoPinRoute(
        doc,
        "rg_r",
        "n_gnd",
        { kind: "terminal", instanceId: "R1", pinName: "2" },
        { kind: "junction", junctionId: "jg1" },
      );
      addTwoPinRoute(
        doc,
        "rg_g",
        "n_gnd",
        { kind: "junction", junctionId: "jg1" },
        { kind: "terminal", instanceId: "Gnd", pinName: "0" },
      );
      doc.connectivityEvidence.push(
        powerClaim("ev-gnd", "n_gnd", "0", "ground", "Gnd"),
      );
      if (withHint) {
        doc.connectivityEvidence.push({
          id: "ev-vdd-hint",
          kind: "net-name-hint",
          netId: "n1",
          sourceName: "VDD",
          origin: "spice-import",
        });
      }
      return proj;
    };

    assertValidAndExportDiffers(buildProj(false), buildProj(true), {
      format: "spice",
    });
  });

  it("P1 #3: Spectre portCase=upper collides internal INPUT hint onto formal lowercase input", () => {
    const buildProj = (withHint: boolean) => {
      const proj = createEmptyProject("proj-portcase", "PortCase");
      const doc = proj.documents[0]!;
      doc.netlist = {
        name: "port_case",
        formalParameters: [],
        terminals: [
          {
            id: "term-in",
            name: "input",
            direction: "input",
            netId: "n_formal",
            interfaceInstanceIds: ["PinIn"],
          },
        ],
      };
      doc.instances.push(
        instAt("PinIn", "port", 40, 60),
        resAt("Rf", "R1", 120, 120, "1k"),
        resAt("Ri", "R2", 240, 120, "2k"),
        resAt("Ri2", "R3", 360, 120, "3k"),
        instAt("Gnd", "ground", 240, 240),
      );
      doc.nets.push(
        {
          id: "n_formal",
          terminals: [
            { instanceId: "PinIn", pinName: "P" },
            { instanceId: "Rf", pinName: "1" },
          ],
        },
        {
          id: "n1",
          terminals: [
            { instanceId: "Ri", pinName: "1" },
            { instanceId: "Ri2", pinName: "1" },
          ],
        },
        {
          id: "n_gnd",
          terminals: [
            { instanceId: "Rf", pinName: "2" },
            { instanceId: "Ri", pinName: "2" },
            { instanceId: "Ri2", pinName: "2" },
            { instanceId: "Gnd", pinName: "0" },
          ],
        },
      );
      doc.junctions.push({
        id: "jg",
        position: { x: 240, y: 180 },
        netId: "n_gnd",
        role: "branch",
      });
      addTwoPinRoute(
        doc,
        "rf_in",
        "n_formal",
        { kind: "terminal", instanceId: "PinIn", pinName: "P" },
        { kind: "terminal", instanceId: "Rf", pinName: "1" },
        [{ x: 120, y: 60 }],
      );
      addTwoPinRoute(
        doc,
        "rn1",
        "n1",
        { kind: "terminal", instanceId: "Ri", pinName: "1" },
        { kind: "terminal", instanceId: "Ri2", pinName: "1" },
        [
          { x: 240, y: 60 },
          { x: 360, y: 60 },
        ],
      );
      addTwoPinRoute(
        doc,
        "rg1",
        "n_gnd",
        { kind: "terminal", instanceId: "Rf", pinName: "2" },
        { kind: "junction", junctionId: "jg" },
        [{ x: 120, y: 180 }],
      );
      addTwoPinRoute(
        doc,
        "rg2",
        "n_gnd",
        { kind: "terminal", instanceId: "Ri", pinName: "2" },
        { kind: "junction", junctionId: "jg" },
      );
      addTwoPinRoute(
        doc,
        "rg3",
        "n_gnd",
        { kind: "terminal", instanceId: "Ri2", pinName: "2" },
        { kind: "junction", junctionId: "jg" },
        [{ x: 360, y: 180 }],
      );
      addTwoPinRoute(
        doc,
        "rg4",
        "n_gnd",
        { kind: "junction", junctionId: "jg" },
        { kind: "terminal", instanceId: "Gnd", pinName: "0" },
      );
      doc.connectivityEvidence.push(
        powerClaim("ev-gnd", "n_gnd", "0", "ground", "Gnd"),
      );
      if (withHint) {
        doc.connectivityEvidence.push({
          id: "ev-input-hint",
          kind: "net-name-hint",
          netId: "n1",
          sourceName: "INPUT",
          origin: "spice-import",
        });
      }
      return proj;
    };

    assertValidAndExportDiffers(buildProj(false), buildProj(true), {
      format: "spectre",
      portCase: "upper",
    });
  });

  it("P2 #1: shallow shared-bend crossing with exact determinant 1 still scores 1", () => {
    const emptyDoc = createEmptyDocument("doc-shallow", "ShallowBend");
    const res = createProjectSymbolResolver(
      { documents: [emptyDoc], topDocumentId: emptyDoc.id },
      builtInSymbols,
    );
    const roles = classifyNets(emptyDoc, res);
    const rails = deriveEffectiveRails(emptyDoc, res, roles);
    const crossings = classifyCrossingsV2(emptyDoc, res, roles, rails, [
      {
        netId: "netA",
        logicalNet: "netA",
        startNodeId: "a0",
        endNodeId: "a2",
        points: [],
        segments: [
          { from: { x: 1000001, y: 1 }, to: { x: 0, y: 0 } },
          { from: { x: 0, y: 0 }, to: { x: -1, y: 1 } },
        ],
      },
      {
        netId: "netB",
        logicalNet: "netB",
        startNodeId: "b0",
        endNodeId: "b2",
        points: [],
        segments: [
          { from: { x: 1000000, y: 1 }, to: { x: 0, y: 0 } },
          { from: { x: 0, y: 0 }, to: { x: -1, y: -1 } },
        ],
      },
    ]);
    expect(crossings.signalCrossings).toBe(1);
  });

  it("P2 #2: distant unconnected resistor at (0,0) does not disturb (+1e9,+1e9) crossing count", () => {
    const buildFork = (withDistantResistor: boolean) => {
      const proj = createEmptyProject("proj-far-fork", "FarFork");
      const doc = proj.documents[0]!;
      const off = 1_000_000_000;
      const pts = [
        { id: "A1", net: "nA", x: off + 100, y: off + 100 },
        { id: "A2", net: "nA", x: off + 300, y: off + 300 },
        { id: "B1", net: "nB", x: off + 100, y: off + 300 },
        { id: "B2", net: "nB", x: off + 300, y: off + 100 },
      ];
      doc.nets.push({ id: "nA", terminals: [] }, { id: "nB", terminals: [] });
      for (const spec of pts) {
        doc.instances.push({
          ...resAt(spec.id, spec.id, spec.x, spec.y),
          placement: {
            position: { x: spec.x, y: spec.y },
            rotation: 45,
            mirror: "none",
          },
        });
        doc.nets
          .find((n) => n.id === spec.net)!
          .terminals.push({ instanceId: spec.id, pinName: "1" });
        doc.noConnects.push({
          id: `nc_${spec.id}`,
          endpoint: { kind: "terminal", instanceId: spec.id, pinName: "2" },
        });
      }
      addTwoPinRoute(
        doc,
        "rA",
        "nA",
        { kind: "terminal", instanceId: "A1", pinName: "1" },
        { kind: "terminal", instanceId: "A2", pinName: "1" },
        [shiftPt({ x: 200, y: 200 }, off, off)],
      );
      addTwoPinRoute(
        doc,
        "rB",
        "nB",
        { kind: "terminal", instanceId: "B1", pinName: "1" },
        { kind: "terminal", instanceId: "B2", pinName: "1" },
        [shiftPt({ x: 200, y: 200 }, off, off)],
      );
      if (withDistantResistor) {
        doc.instances.push(resAt("R_far", "R99", 0, 0));
        doc.noConnects.push(
          {
            id: "nc_f1",
            endpoint: { kind: "terminal", instanceId: "R_far", pinName: "1" },
          },
          {
            id: "nc_f2",
            endpoint: { kind: "terminal", instanceId: "R_far", pinName: "2" },
          },
        );
      }
      return proj;
    };

    const p1 = buildFork(false);
    const p2 = buildFork(true);
    expect(CircuitProjectSchema.safeParse(p1).success).toBe(true);
    expect(CircuitProjectSchema.safeParse(p2).success).toBe(true);

    const e1 = computeEnergyV2(
      p1.documents[0]!,
      createProjectSymbolResolver(p1, builtInSymbols),
    );
    const e2 = computeEnergyV2(
      p2.documents[0]!,
      createProjectSymbolResolver(p2, builtInSymbols),
    );
    expect(e1.details.signalCrossings).toBeGreaterThanOrEqual(1);
    expect(e2.details.signalCrossings).toBe(e1.details.signalCrossings);
  });

  it("P2 #3 & #4: rotation-invariant near-collinear wire merging and exact distinct diagonal separation", () => {
    const rot45 = (p: Point): Point => ({
      x: (p.x - p.y) * Math.SQRT1_2,
      y: (p.x + p.y) * Math.SQRT1_2,
    });
    const makePairLen = (gap: number, rotate: boolean) => {
      const f = rotate ? rot45 : (p: Point) => p;
      return (
        deduplicatedBaseNetWireLengths([
          {
            netId: "n",
            logicalNet: "n",
            startNodeId: "s0",
            endNodeId: "e0",
            points: [],
            segments: [{ from: f({ x: -10, y: 0 }), to: f({ x: 10, y: 0 }) }],
          },
          {
            netId: "n",
            logicalNet: "n",
            startNodeId: "s1",
            endNodeId: "e1",
            points: [],
            segments: [
              { from: f({ x: -10, y: gap }), to: f({ x: 10, y: gap }) },
            ],
          },
        ]).get("n") ?? 0
      );
    };

    expect(makePairLen(6e-10, false)).toBeCloseTo(20, 6);
    expect(makePairLen(6e-10, true)).toBeCloseTo(20, 6);
    expect(makePairLen(2e-9, false)).toBeCloseTo(40, 6);
    expect(makePairLen(2e-9, true)).toBeCloseTo(40, 6);

    const diagLens = deduplicatedBaseNetWireLengths([
      {
        netId: "nDiag",
        logicalNet: "nDiag",
        startNodeId: "d0",
        endNodeId: "d1",
        points: [],
        segments: [
          { from: { x: 0, y: 0 }, to: { x: 1_000_000_000, y: 1_000_000_001 } },
          { from: { x: 0, y: 0 }, to: { x: 999_999_968, y: 999_999_969 } },
        ],
      },
    ]);
    expect(diagLens.get("nDiag")).toBeCloseTo(
      Math.hypot(1_000_000_000, 1_000_000_001) +
        Math.hypot(999_999_968, 999_999_969),
      3,
    );
  });

  it("P2 #5: split identically-named base nets vs shared base net produce identical potential metrics", () => {
    const buildMidProj = (splitMid: boolean) => {
      const proj = createEmptyProject("proj-mid", "MidCell");
      const doc = proj.documents[0]!;
      doc.instances.push(
        instAt("Vdd", "vdd-port", 100, 400),
        instAt("Gnd", "ground", 100, 0),
        resAt("R1", "R1", 100, 100),
        resAt("R2", "R2", 100, 300),
      );
      const midIds = splitMid ? ["n_mid1", "n_mid2"] : ["n_mid"];
      doc.nets = [
        {
          id: "n_vdd",
          terminals: [
            { instanceId: "Vdd", pinName: "P" },
            { instanceId: "R2", pinName: "2" },
          ],
        },
        {
          id: "n_gnd",
          terminals: [
            { instanceId: "Gnd", pinName: "0" },
            { instanceId: "R1", pinName: "2" },
          ],
        },
        {
          id: midIds[0]!,
          terminals: [
            { instanceId: "R1", pinName: "1" },
            ...(splitMid ? [] : [{ instanceId: "R2", pinName: "1" }]),
          ],
        },
        ...(splitMid
          ? [{ id: "n_mid2", terminals: [{ instanceId: "R2", pinName: "1" }] }]
          : []),
      ];
      doc.annotations.push(
        ...midIds.map((netId, idx) => ({
          id: `lbl_${netId}`,
          kind: "net-label" as const,
          anchor: {
            kind: "free" as const,
            position: { x: 120 + idx * 40, y: 200 },
          },
          netId,
          content: semanticTextDocument("MID", "net-label"),
          sizeScale: 1,
          alignment: "middle" as const,
          rotation: 0 as const,
          locked: false,
        })),
      );
      doc.connectivityEvidence.push(
        powerClaim("ev-vdd", "n_vdd", "VDD", "vdd", "Vdd"),
        powerClaim("ev-vss", "n_gnd", "0", "ground", "Gnd"),
        ...midIds.map((netId) => ({
          id: `ev-${netId}`,
          kind: "name-claim" as const,
          netId,
          name: "MID",
          scope: "local" as const,
          owner: { kind: "net-label" as const, annotationId: `lbl_${netId}` },
        })),
      );
      return proj;
    };

    const pShared = buildMidProj(false);
    const pSplit = buildMidProj(true);
    expect(CircuitProjectSchema.safeParse(pShared).success).toBe(true);
    expect(CircuitProjectSchema.safeParse(pSplit).success).toBe(true);

    const expShared = createDesignNetlistExport(pShared, { format: "spice" });
    const expSplit = createDesignNetlistExport(pSplit, { format: "spice" });
    expect(expShared.status, JSON.stringify(expShared)).toBe("ready");
    expect(expSplit.status, JSON.stringify(expSplit)).toBe("ready");
    if (expShared.status === "ready" && expSplit.status === "ready") {
      expect(expSplit.file.text).toBe(expShared.file.text);
    }

    const rShared = createProjectSymbolResolver(pShared, builtInSymbols);
    const rSplit = createProjectSymbolResolver(pSplit, builtInSymbols);
    const eShared = computeEnergyV2(pShared.documents[0]!, rShared);
    const eSplit = computeEnergyV2(pSplit.documents[0]!, rSplit);
    expect(eSplit.details.potentialInversions).toBe(
      eShared.details.potentialInversions,
    );
    expect(eSplit.details.potentialInversions).toBeGreaterThan(0);

    const cmpShared = compareWithHumanReference(
      pShared.documents[0]!,
      pShared.documents[0]!,
      rShared,
    );
    const cmpSplit = compareWithHumanReference(
      pSplit.documents[0]!,
      pSplit.documents[0]!,
      rSplit,
    );
    expect(cmpSplit.fidelity.potentialPairs).toBe(
      cmpShared.fidelity.potentialPairs,
    );
    expect(cmpSplit.fidelity.potentialPairs).toBe(1);
    expect(cmpSplit.fidelity.potentialOrderAgreement).toBe(1);
  });

  it("P2 #6: 180-deg project-defined NMOS matches built-in orientation penalty and topo energy", () => {
    const builtInSym = builtInSymbols.find((s) => s.id === "nmos")!;
    const builtInDesc = deviceRegistry.bySymbolId("nmos")!;

    const buildNmosProj = (custom: boolean) => {
      const proj = createEmptyProject("proj-custom-mos", "CustomMos");
      const symId = custom ? "custom-nmos" : "nmos";
      if (custom) {
        proj.componentDefinitions = [
          {
            symbol: { ...structuredClone(builtInSym), id: symId },
            electrical: {
              id: symId,
              symbolId: symId,
              deviceClass: "mos",
              mosBulkClass: "nmos",
              referencePrefix: "M",
              pinOrder: [...builtInDesc.pinOrder],
              targetPolicy: "required-model",
              parameters: [],
              dialects: ["spice", "spectre"],
              capabilities: {
                supportsModel: true,
                supportsBulkBinding: true,
                supportsValueAnnotation: false,
              },
            },
          },
        ];
      }
      const doc = proj.documents[0]!;
      doc.instances.push({
        id: "M1",
        symbolId: symId,
        reference: "M1",
        placement: {
          position: { x: 100, y: 100 },
          rotation: 180,
          mirror: "none",
        },
      });
      for (const pin of ["D", "G", "S", "B"]) {
        doc.noConnects.push({
          id: `nc_${pin}`,
          endpoint: { kind: "terminal", instanceId: "M1", pinName: pin },
        });
      }
      return proj;
    };

    const pBuiltIn = buildNmosProj(false);
    const pCustom = buildNmosProj(true);
    expect(CircuitProjectSchema.safeParse(pCustom).success).toBe(true);

    const eBuiltIn = computeEnergyV2(
      pBuiltIn.documents[0]!,
      createProjectSymbolResolver(pBuiltIn, builtInSymbols),
    );
    const eCustom2Arg = computeEnergyV2(
      pCustom.documents[0]!,
      createProjectSymbolResolver(pCustom, builtInSymbols),
    );
    const resWithoutDefs = createProjectSymbolResolver(
      { documents: pCustom.documents, topDocumentId: pCustom.topDocumentId },
      builtInSymbols,
    );
    const customSym = pCustom.componentDefinitions![0]!.symbol;
    const customOnlyResolver: SymbolResolver = {
      resolve: (id, v) =>
        id === "custom-nmos"
          ? { definition: customSym }
          : resWithoutDefs.resolve(id, v),
    };
    const eCustom3Arg = computeEnergyV2(
      pCustom.documents[0]!,
      customOnlyResolver,
      pCustom,
    );

    expect(eBuiltIn.details.transistorOrientationViolations).toBe(1);
    expect(eBuiltIn.route).toBeCloseTo(1_800);
    expect(eCustom2Arg.details.transistorOrientationViolations).toBe(1);
    expect(eCustom2Arg.route).toBeCloseTo(1_800);
    expect(eCustom3Arg.details.transistorOrientationViolations).toBe(1);
    expect(eCustom3Arg.route).toBeCloseTo(1_800);
  });
});
