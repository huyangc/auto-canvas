import { describe, expect, it } from "vitest";
import { deviceRegistry } from "@icm/devices";
import {
  CircuitProjectSchema,
  createEmptyDocument,
  createEmptyProject,
  semanticTextDocument,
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

const instAt = (
  id: string,
  symbolId: string,
  x: number,
  y: number,
  extra?: Partial<Instance>,
): Instance => ({
  id,
  symbolId,
  placement: { position: { x, y }, rotation: 0, mirror: "none" },
  ...extra,
});

const resAt = (
  id: string,
  ref: string,
  x: number,
  y: number,
  val = "1k",
): Instance =>
  instAt(id, "resistor", x, y, {
    reference: ref,
    netlist: { parameters: { value: val } },
  });

const gndClaim = (id: string, netId: string, objectId: string) => ({
  id,
  kind: "name-claim" as const,
  netId,
  name: "0",
  scope: "global" as const,
  powerDomain: "ground" as const,
  owner: { kind: "power-marker" as const, objectId },
});

const netLbl = (
  id: string,
  netId: string,
  text: string,
  x: number,
  y: number,
) => ({
  id,
  kind: "net-label" as const,
  anchor: { kind: "free" as const, position: { x, y } },
  netId,
  content: semanticTextDocument(text, "net-label"),
  sizeScale: 1,
  alignment: "middle" as const,
  rotation: 0 as const,
  locked: false,
});

const lblClaim = (
  id: string,
  netId: string,
  name: string,
  annotationId: string,
) => ({
  id,
  kind: "name-claim" as const,
  netId,
  name,
  scope: "local" as const,
  owner: { kind: "net-label" as const, annotationId },
});

function routePts(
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
      ...bends.map((b, i) => ({
        id: `${id}_l${i}`,
        to: { kind: "bend" as const, bendId: `${id}_b${i}`, position: b },
        mode: "manual" as const,
      })),
      {
        id: `${id}_e`,
        to: { kind: "endpoint" as const, endpoint: to },
        mode: "manual" as const,
      },
    ],
  });
}

describe("v2 calibration round 13 regressions (Round 12 2 P1 + 6 P2 probes)", () => {
  it("P1 #1: editing a child local net to capture parent-declared .global VDD fails Gate 0", () => {
    const buildProj = (withChildHint: boolean) => {
      const child = createEmptyDocument("doc-child", "ChildSub");
      child.netlist = {
        name: "child_sub",
        formalParameters: [],
        terminals: [
          {
            id: "tc-in",
            name: "IN",
            direction: "input",
            netId: "nc_in",
            interfaceInstanceIds: ["CIn"],
          },
        ],
      };
      child.instances.push(
        instAt("CIn", "port", 40, 60),
        resAt("Rc1", "R1", 120, 120),
        resAt("Rc2", "R2", 240, 120),
        instAt("CGnd", "ground", 240, 220),
      );
      child.nets.push(
        {
          id: "nc_in",
          terminals: [
            { instanceId: "CIn", pinName: "P" },
            { instanceId: "Rc1", pinName: "1" },
          ],
        },
        {
          id: "nc_loc",
          terminals: [
            { instanceId: "Rc1", pinName: "2" },
            { instanceId: "Rc2", pinName: "1" },
          ],
        },
        {
          id: "nc_gnd",
          terminals: [
            { instanceId: "Rc2", pinName: "2" },
            { instanceId: "CGnd", pinName: "0" },
          ],
        },
      );
      child.connectivityEvidence.push(gndClaim("ev-cg", "nc_gnd", "CGnd"));
      if (withChildHint) {
        child.connectivityEvidence.push({
          id: "ev-child-vdd",
          kind: "net-name-hint",
          netId: "nc_loc",
          sourceName: "VDD",
          origin: "spice-import",
        });
      }
      routePts(
        child,
        "rc_in",
        "nc_in",
        { kind: "terminal", instanceId: "CIn", pinName: "P" },
        { kind: "terminal", instanceId: "Rc1", pinName: "1" },
        [{ x: 120, y: 60 }],
      );
      routePts(
        child,
        "rc_loc",
        "nc_loc",
        { kind: "terminal", instanceId: "Rc1", pinName: "2" },
        { kind: "terminal", instanceId: "Rc2", pinName: "1" },
        [
          { x: 120, y: 180 },
          { x: 180, y: 180 },
          { x: 180, y: 60 },
          { x: 240, y: 60 },
        ],
      );
      routePts(
        child,
        "rc_gnd",
        "nc_gnd",
        { kind: "terminal", instanceId: "Rc2", pinName: "2" },
        { kind: "terminal", instanceId: "CGnd", pinName: "0" },
      );

      const childSym = structuredClone(
        builtInSymbols.find((s) => s.id === "resistor")!,
      );
      childSym.id = "child-sub-sym";
      childSym.pins = [{ ...childSym.pins[0]!, name: "IN" }];

      const parent = createEmptyDocument("doc-parent", "ParentTop");
      parent.netlist = {
        name: "parent_top",
        formalParameters: [],
        terminals: [],
      };
      parent.instances.push(
        instAt("PVdd", "vdd-port", 100, 40),
        resAt("Rp", "R1", 100, 120),
        instAt("X1", "child-sub-sym", 240, 120, {
          reference: "X1",
          netlist: {
            binding: { kind: "subcircuit", childDocumentId: child.id },
            parameters: {},
          },
        }),
      );
      parent.nets.push({
        id: "np_vdd",
        terminals: [
          { instanceId: "PVdd", pinName: "P" },
          { instanceId: "Rp", pinName: "1" },
          { instanceId: "X1", pinName: "IN" },
        ],
      });
      parent.noConnects.push({
        id: "nc-rp2",
        endpoint: { kind: "terminal", instanceId: "Rp", pinName: "2" },
      });
      parent.connectivityEvidence.push({
        id: "ev-pv",
        kind: "name-claim",
        netId: "np_vdd",
        name: "VDD",
        scope: "global",
        powerDomain: "vdd",
        owner: { kind: "power-marker", objectId: "PVdd" },
      });

      const proj = createEmptyProject("proj-parent-global", "ParentTop");
      proj.componentDefinitions = [{ symbol: childSym }];
      proj.documents = [parent, child];
      proj.topDocumentId = parent.id;
      return proj;
    };

    const pOrig = buildProj(false);
    const pMut = buildProj(true);
    expect(CircuitProjectSchema.safeParse(pOrig).success).toBe(true);
    expect(CircuitProjectSchema.safeParse(pMut).success).toBe(true);
    const eo = createDesignNetlistExport(pOrig, { format: "spice" });
    const em = createDesignNetlistExport(pMut, { format: "spice" });
    expect(eo.status).toBe("ready");
    expect(em.status).toBe("ready");
    if (eo.status === "ready" && em.status === "ready")
      expect(em.file.text).not.toBe(eo.file.text);

    const origChild = pOrig.documents[1]!;
    const mutChild = pMut.documents[1]!;
    const resMut = createProjectSymbolResolver(pMut, builtInSymbols);
    const resNoCtx = createProjectSymbolResolver(
      { documents: [], topDocumentId: pMut.topDocumentId },
      builtInSymbols,
    );
    expect(checkGate0Integrity(origChild, origChild, resMut).ok).toBe(true);
    expect(checkGate0Integrity(origChild, mutChild, resMut).ok).toBe(false);
    expect(checkGate0Integrity(origChild, mutChild, resNoCtx, pMut).ok).toBe(
      false,
    );
    expect(compareWithHumanReference(origChild, mutChild, resMut).outcome).toBe(
      "worse",
    );
    expect(
      compareWithHumanReference(origChild, mutChild, resNoCtx, pMut).outcome,
    ).toBe("worse");
  });

  it("P1 #2: context-free resolver with explicit project rejects chopper input shorted to bound child clock", () => {
    const buildChopperProj = (withClockShort: boolean) => {
      const child = createEmptyDocument("doc-chop-cell", "ChopCell");
      const pinNames = ["INP", "INN", "OUTP", "OUTN", "CK"];
      child.netlist = {
        name: "chop_cell",
        formalParameters: [],
        terminals: pinNames.map((name, i) => ({
          id: `t_${name}`,
          name,
          direction: "passive" as const,
          netId: `cn_${name}`,
          interfaceInstanceIds: [`CP_${i}`],
        })),
      };
      pinNames.forEach((name, i) => {
        child.instances.push(
          instAt(`CP_${i}`, "port", 40, 80 + i * 60),
          resAt(`CR_${i}`, `R${i + 1}`, 140, 80 + i * 60),
        );
        child.nets.push({
          id: `cn_${name}`,
          terminals: [
            { instanceId: `CP_${i}`, pinName: "P" },
            { instanceId: `CR_${i}`, pinName: "1" },
          ],
        });
      });
      child.instances.push(instAt("CGnd", "ground", 260, 200));
      child.nets.push({
        id: "cn_gnd",
        terminals: [
          ...pinNames.map((_, i) => ({ instanceId: `CR_${i}`, pinName: "2" })),
          { instanceId: "CGnd", pinName: "0" },
        ],
      });
      child.connectivityEvidence.push(gndClaim("ev-cg", "cn_gnd", "CGnd"));

      const parent = createEmptyDocument("doc-chop-top", "ChopTop");
      parent.netlist = {
        name: "chop_top",
        formalParameters: [],
        terminals: [],
      };
      parent.instances.push(
        instAt("CH1", "chopper", 160, 140, {
          reference: "X1",
          netlist: {
            binding: { kind: "subcircuit", childDocumentId: child.id },
            parameters: {},
          },
        }),
        resAt("Rdrv", "R1", 40, 100),
        instAt("Gnd", "ground", 40, 240),
      );
      parent.annotations.push({
        id: "ann-ch",
        kind: "instance-label",
        anchor: {
          kind: "object",
          objectId: "CH1",
          localOffset: { x: 0, y: -35 },
          fallbackPosition: { x: 160, y: 105 },
        },
        content: semanticTextDocument("CLK1", "instance-label"),
        sizeScale: 1,
        alignment: "middle",
        rotation: 0,
        locked: false,
      });
      parent.nets.push(
        {
          id: "n1",
          terminals: [
            { instanceId: "CH1", pinName: "INP" },
            { instanceId: "Rdrv", pinName: "1" },
          ],
        },
        {
          id: "n_gnd",
          terminals: [
            { instanceId: "Rdrv", pinName: "2" },
            { instanceId: "Gnd", pinName: "0" },
          ],
        },
      );
      for (const p of ["INN", "OUTP", "OUTN"])
        parent.noConnects.push({
          id: `nc_${p}`,
          endpoint: { kind: "terminal", instanceId: "CH1", pinName: p },
        });
      parent.connectivityEvidence.push(gndClaim("ev-tg", "n_gnd", "Gnd"));
      if (withClockShort)
        parent.connectivityEvidence.push({
          id: "ev-clk1-hint",
          kind: "net-name-hint",
          netId: "n1",
          sourceName: "CLK1",
          origin: "spice-import",
        });

      const proj = createEmptyProject("proj-chop", "ChopTop");
      proj.documents = [parent, child];
      proj.topDocumentId = parent.id;
      return proj;
    };

    const pOrig = buildChopperProj(false);
    const pMut = buildChopperProj(true);
    expect(CircuitProjectSchema.safeParse(pOrig).success).toBe(true);
    expect(CircuitProjectSchema.safeParse(pMut).success).toBe(true);
    const eo = createDesignNetlistExport(pOrig, { format: "spice" });
    const em = createDesignNetlistExport(pMut, { format: "spice" });
    expect(eo.status).toBe("ready");
    expect(em.status).toBe("ready");
    if (eo.status === "ready" && em.status === "ready")
      expect(em.file.text).not.toBe(eo.file.text);

    const resCtx = createProjectSymbolResolver(pMut, builtInSymbols);
    const resNoCtx = createProjectSymbolResolver(
      { documents: [], topDocumentId: pMut.topDocumentId },
      builtInSymbols,
    );
    expect(
      checkGate0Integrity(pOrig.documents[0]!, pMut.documents[0]!, resCtx).ok,
    ).toBe(false);
    expect(
      checkGate0Integrity(
        pOrig.documents[0]!,
        pMut.documents[0]!,
        resNoCtx,
        pMut,
      ).ok,
    ).toBe(false);
    expect(
      compareWithHumanReference(
        pOrig.documents[0]!,
        pMut.documents[0]!,
        resNoCtx,
        pMut,
      ).outcome,
    ).toBe("worse");
  });

  it("P2 #1: case-only hint edit CLK1 -> Clk1 on private node shared by switch & pin passes Gate 0", () => {
    const buildSwCaseProj = (hintName: string) => {
      const proj = createEmptyProject("proj-sw-case", "SwCase");
      const doc = proj.documents[0]!;
      doc.netlist = { name: "sw_case", formalParameters: [], terminals: [] };
      doc.instances.push(
        instAt("S1", "ideal-switch", 100, 100, { reference: "S1" }),
        resAt("R1", "R1", 100, 240),
        instAt("Gnd", "ground", 100, 360),
      );
      doc.annotations.push({
        id: "ann-s1",
        kind: "instance-label",
        anchor: {
          kind: "object",
          objectId: "S1",
          localOffset: { x: 0, y: -35 },
          fallbackPosition: { x: 100, y: 65 },
        },
        content: semanticTextDocument("CLK1", "instance-label"),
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
      doc.junctions.push({
        id: "jg",
        position: { x: 100, y: 300 },
        netId: "n_gnd",
        role: "branch",
      });
      routePts(
        doc,
        "r_n1",
        "n1",
        { kind: "terminal", instanceId: "S1", pinName: "1" },
        { kind: "terminal", instanceId: "R1", pinName: "1" },
        [
          { x: 40, y: 100 },
          { x: 40, y: 190 },
          { x: 100, y: 190 },
        ],
      );
      routePts(
        doc,
        "r_g1",
        "n_gnd",
        { kind: "terminal", instanceId: "S1", pinName: "2" },
        { kind: "junction", junctionId: "jg" },
        [
          { x: 180, y: 100 },
          { x: 180, y: 300 },
        ],
      );
      routePts(
        doc,
        "r_g2",
        "n_gnd",
        { kind: "terminal", instanceId: "R1", pinName: "2" },
        { kind: "junction", junctionId: "jg" },
      );
      routePts(
        doc,
        "r_g3",
        "n_gnd",
        { kind: "junction", junctionId: "jg" },
        { kind: "terminal", instanceId: "Gnd", pinName: "0" },
      );
      doc.connectivityEvidence.push(gndClaim("ev-g", "n_gnd", "Gnd"), {
        id: "ev-h",
        kind: "net-name-hint",
        netId: "n1",
        sourceName: hintName,
        origin: "spice-import",
      });
      return proj;
    };

    const pOrig = buildSwCaseProj("CLK1");
    const pMut = buildSwCaseProj("Clk1");
    const res = createProjectSymbolResolver(pMut, builtInSymbols);
    expect(
      checkGate0Integrity(pOrig.documents[0]!, pOrig.documents[0]!, res).ok,
    ).toBe(true);
    expect(
      checkGate0Integrity(pOrig.documents[0]!, pMut.documents[0]!, res).ok,
    ).toBe(true);
    expect(
      checkGate0Integrity(pOrig.documents[0]!, pMut.documents[0]!, res, pMut)
        .ok,
    ).toBe(true);
    expect(
      compareWithHumanReference(pOrig.documents[0]!, pMut.documents[0]!, res)
        .outcome,
    ).toBe("tie");
  });

  it("P2 #2: shallow shared-bend determinant 1 at (20000001,1)/(20000000,1) stays 1 across (0, 1/2048) translation", () => {
    const emptyDoc = createEmptyDocument("doc-shallow-2048", "Shallow2048");
    const res = createProjectSymbolResolver(
      { documents: [emptyDoc], topDocumentId: emptyDoc.id },
      builtInSymbols,
    );
    const roles = classifyNets(emptyDoc, res);
    const rails = deriveEffectiveRails(emptyDoc, res, roles);
    const runAtOffset = (dy: number) =>
      classifyCrossingsV2(emptyDoc, res, roles, rails, [
        {
          netId: "netA",
          logicalNet: "netA",
          startNodeId: "a0",
          endNodeId: "a2",
          points: [],
          segments: [
            { from: { x: 20_000_001, y: 1 + dy }, to: { x: 0, y: dy } },
            { from: { x: 0, y: dy }, to: { x: -1, y: 1 + dy } },
          ],
        },
        {
          netId: "netB",
          logicalNet: "netB",
          startNodeId: "b0",
          endNodeId: "b2",
          points: [],
          segments: [
            { from: { x: 20_000_000, y: 1 + dy }, to: { x: 0, y: dy } },
            { from: { x: 0, y: dy }, to: { x: -1, y: -1 + dy } },
          ],
        },
      ]).signalCrossings;

    expect(runAtOffset(0)).toBe(1);
    expect(runAtOffset(1 / 2048)).toBe(1);
  });

  it("P2 #3: subdividing two diverging same-net branches near common origin preserves length and normalizedDetour", () => {
    const makeFiveTermDoc = (subdivide: boolean) => {
      const proj = createEmptyProject("proj-diverge", "Diverge");
      const doc = proj.documents[0]!;
      doc.instances.push(
        resAt("R0", "R1", 0, 20),
        resAt("R1", "R2", 5_000_000, 70),
        resAt("R2", "R3", 5_000_000, 20),
        resAt("R3", "R4", 1_000_000, 30),
        resAt("R4", "R5", 1_000_000, 20),
      );
      doc.nets.push({
        id: "n0",
        terminals: ["R0", "R1", "R2", "R3", "R4"].map((id) => ({
          instanceId: id,
          pinName: "1",
        })),
      });
      for (const id of ["R0", "R1", "R2", "R3", "R4"])
        doc.noConnects.push({
          id: `nc_${id}`,
          endpoint: { kind: "terminal", instanceId: id, pinName: "2" },
        });
      if (!subdivide) {
        routePts(
          doc,
          "rb1",
          "n0",
          { kind: "terminal", instanceId: "R0", pinName: "1" },
          { kind: "terminal", instanceId: "R1", pinName: "1" },
        );
        routePts(
          doc,
          "rb2",
          "n0",
          { kind: "terminal", instanceId: "R0", pinName: "1" },
          { kind: "terminal", instanceId: "R2", pinName: "1" },
        );
      } else {
        routePts(
          doc,
          "rb1a",
          "n0",
          { kind: "terminal", instanceId: "R0", pinName: "1" },
          { kind: "terminal", instanceId: "R3", pinName: "1" },
        );
        routePts(
          doc,
          "rb1b",
          "n0",
          { kind: "terminal", instanceId: "R3", pinName: "1" },
          { kind: "terminal", instanceId: "R1", pinName: "1" },
        );
        routePts(
          doc,
          "rb2a",
          "n0",
          { kind: "terminal", instanceId: "R0", pinName: "1" },
          { kind: "terminal", instanceId: "R4", pinName: "1" },
        );
        routePts(
          doc,
          "rb2b",
          "n0",
          { kind: "terminal", instanceId: "R4", pinName: "1" },
          { kind: "terminal", instanceId: "R2", pinName: "1" },
        );
      }
      return proj;
    };

    const pPlain = makeFiveTermDoc(false);
    const pSub = makeFiveTermDoc(true);
    expect(CircuitProjectSchema.safeParse(pPlain).success).toBe(true);
    expect(CircuitProjectSchema.safeParse(pSub).success).toBe(true);
    const ePlain = computeEnergyV2(
      pPlain.documents[0]!,
      createProjectSymbolResolver(pPlain, builtInSymbols),
    );
    const eSub = computeEnergyV2(
      pSub.documents[0]!,
      createProjectSymbolResolver(pSub, builtInSymbols),
    );
    expect(eSub.details.normalizedDetour).toBeCloseTo(
      ePlain.details.normalizedDetour,
      6,
    );
    expect(ePlain.details.normalizedDetour).toBeGreaterThan(0.9999);

    const lensPlain = deduplicatedBaseNetWireLengths([
      {
        netId: "n0",
        logicalNet: "n0",
        startNodeId: "s",
        endNodeId: "e1",
        points: [],
        segments: [
          { from: { x: 0, y: 0 }, to: { x: 5_000_000, y: 250 } },
          { from: { x: 0, y: 0 }, to: { x: 5_000_000, y: -250 } },
        ],
      },
    ]);
    const lensSub = deduplicatedBaseNetWireLengths([
      {
        netId: "n0",
        logicalNet: "n0",
        startNodeId: "s",
        endNodeId: "e1",
        points: [],
        segments: [
          { from: { x: 0, y: 0 }, to: { x: 1e-5, y: 5e-10 } },
          { from: { x: 1e-5, y: 5e-10 }, to: { x: 5_000_000, y: 250 } },
          { from: { x: 0, y: 0 }, to: { x: 1e-5, y: -5e-10 } },
          { from: { x: 1e-5, y: -5e-10 }, to: { x: 5_000_000, y: -250 } },
        ],
      },
    ]);
    expect(lensSub.get("n0")!).toBeCloseTo(lensPlain.get("n0")!, 3);
    expect(lensSub.get("n0")!).toBeGreaterThan(9_999_000);
  });

  it("P2 #4: renaming an unrelated labeled base net zzz -> aaa preserves cross-coupled exemption", () => {
    const buildCcProj = (stubBaseId: string) => {
      const proj = createEmptyProject("proj-cc-id", "CcPair");
      const doc = proj.documents[0]!;
      doc.instances.push(
        instAt("M1", "nmos", 100, 100, { reference: "M1" }),
        instAt("M2", "nmos", 220, 100, {
          reference: "M2",
          placement: {
            position: { x: 220, y: 100 },
            rotation: 0,
            mirror: "horizontal",
          },
        }),
        resAt("Rstub", "R1", 400, 100),
        instAt("Gnd", "ground", 160, 220),
      );
      doc.nets.push(
        {
          id: "net_ga",
          terminals: [
            { instanceId: "M1", pinName: "G" },
            { instanceId: "M2", pinName: "D" },
          ],
        },
        {
          id: "net_gb",
          terminals: [
            { instanceId: "M2", pinName: "G" },
            { instanceId: "M1", pinName: "D" },
          ],
        },
        { id: stubBaseId, terminals: [{ instanceId: "Rstub", pinName: "1" }] },
        {
          id: "n_vss",
          terminals: [
            { instanceId: "M1", pinName: "S" },
            { instanceId: "M2", pinName: "S" },
            { instanceId: "Gnd", pinName: "0" },
          ],
        },
      );
      doc.noConnects.push(
        {
          id: "nc_b1",
          endpoint: { kind: "terminal", instanceId: "M1", pinName: "B" },
        },
        {
          id: "nc_b2",
          endpoint: { kind: "terminal", instanceId: "M2", pinName: "B" },
        },
        {
          id: "nc_rs2",
          endpoint: { kind: "terminal", instanceId: "Rstub", pinName: "2" },
        },
      );
      doc.annotations.push(
        netLbl("lbl_ga", "net_ga", "MID", 160, 60),
        netLbl("lbl_stub", stubBaseId, "MID", 400, 60),
      );
      doc.connectivityEvidence.push(
        gndClaim("ev-g", "n_vss", "Gnd"),
        lblClaim("ev-ga", "net_ga", "MID", "lbl_ga"),
        lblClaim("ev-stub", stubBaseId, "MID", "lbl_stub"),
      );
      routePts(
        doc,
        "r_ga",
        "net_ga",
        { kind: "terminal", instanceId: "M1", pinName: "G" },
        { kind: "terminal", instanceId: "M2", pinName: "D" },
        [
          { x: 80, y: 120 },
          { x: 210, y: 80 },
        ],
      );
      routePts(
        doc,
        "r_gb",
        "net_gb",
        { kind: "terminal", instanceId: "M2", pinName: "G" },
        { kind: "terminal", instanceId: "M1", pinName: "D" },
        [
          { x: 240, y: 120 },
          { x: 110, y: 80 },
        ],
      );
      return proj;
    };

    const pZ = buildCcProj("zzz");
    const pA = buildCcProj("aaa");
    expect(CircuitProjectSchema.safeParse(pZ).success).toBe(true);
    expect(CircuitProjectSchema.safeParse(pA).success).toBe(true);
    const eZ = computeEnergyV2(
      pZ.documents[0]!,
      createProjectSymbolResolver(pZ, builtInSymbols),
    );
    const eA = computeEnergyV2(
      pA.documents[0]!,
      createProjectSymbolResolver(pA, builtInSymbols),
    );
    expect(eA.details.signalCrossings).toBe(eZ.details.signalCrossings);
    expect(eA.details.signalCrossings).toBe(0);
    expect(eA.details.crossCoupledExemptCrossings).toBe(
      eZ.details.crossCoupledExemptCrossings,
    );
    expect(eA.details.crossCoupledExemptCrossings).toBe(1);
  });

  it("P2 #5: renaming buffer input base net sharing formal port label IN preserves forward flow score", () => {
    const buildFlowProj = (bufBaseId: string) => {
      const proj = createEmptyProject("proj-flow-base", "FlowBase");
      const doc = proj.documents[0]!;
      doc.netlist = {
        name: "flow_base",
        formalParameters: [],
        terminals: [
          {
            id: "t-in",
            name: "IN",
            direction: "input",
            netId: "n_port",
            interfaceInstanceIds: ["PIn"],
          },
        ],
      };
      doc.instances.push(
        instAt("PIn", "port", 40, 100),
        instAt("B1", "inverter", 160, 100, { reference: "X1" }),
        instAt("B2", "inverter", 280, 100, { reference: "X2" }),
        instAt("POut", "port", 400, 100),
      );
      doc.nets.push(
        { id: "n_port", terminals: [{ instanceId: "PIn", pinName: "P" }] },
        { id: bufBaseId, terminals: [{ instanceId: "B1", pinName: "A" }] },
        {
          id: "n_mid",
          terminals: [
            { instanceId: "B1", pinName: "Y" },
            { instanceId: "B2", pinName: "A" },
          ],
        },
        {
          id: "n_out",
          terminals: [
            { instanceId: "B2", pinName: "Y" },
            { instanceId: "POut", pinName: "P" },
          ],
        },
      );
      doc.annotations.push(
        netLbl("lbl_p", "n_port", "IN", 40, 60),
        netLbl("lbl_b", bufBaseId, "IN", 160, 60),
      );
      doc.connectivityEvidence.push(
        lblClaim("ev_p", "n_port", "IN", "lbl_p"),
        lblClaim("ev_b", bufBaseId, "IN", "lbl_b"),
      );
      return proj;
    };

    const pZ = buildFlowProj("zzz_buf");
    const pA = buildFlowProj("aaa_buf");
    const eZ = computeEnergyV2(
      pZ.documents[0]!,
      createProjectSymbolResolver(pZ, builtInSymbols),
    );
    const eA = computeEnergyV2(
      pA.documents[0]!,
      createProjectSymbolResolver(pA, builtInSymbols),
    );
    expect(eA.details.forwardFlowInversions).toBe(
      eZ.details.forwardFlowInversions,
    );
    expect(eA.details.forwardFlowOpportunities).toBe(
      eZ.details.forwardFlowOpportunities,
    );
    expect(eA.details.forwardFlowOpportunities).toBeGreaterThan(0);
    expect([eA.topo, eZ.topo]).toEqual([0, 0]);
  });

  it("P2 #6: project-defined PNP custom-q without 'pnp' in ID infers P polarity from symbol pins", () => {
    const builtInPnpSym = builtInSymbols.find((s) => s.id === "pnp")!;
    const builtInPnpDesc = deviceRegistry.bySymbolId("pnp")!;
    const buildPnpDoc = (custom: boolean, rotation: 0 | 180) => {
      const proj = createEmptyProject("proj-custom-q", "CustomQ");
      const symId = custom ? "custom-q" : "pnp";
      if (custom) {
        proj.componentDefinitions = [
          {
            symbol: {
              ...structuredClone(builtInPnpSym),
              id: symId,
              name: "Custom Bipolar",
            },
            electrical: {
              id: symId,
              symbolId: symId,
              deviceClass: "bjt",
              referencePrefix: "Q",
              pinOrder: [...builtInPnpDesc.pinOrder],
              targetPolicy: "required-model",
              parameters: [],
              dialects: ["spice", "spectre"],
              capabilities: {
                supportsModel: true,
                supportsBulkBinding: false,
                supportsValueAnnotation: true,
              },
            },
          },
        ];
      }
      const doc = proj.documents[0]!;
      doc.instances.push({
        id: "Q1",
        symbolId: symId,
        reference: "Q1",
        placement: { position: { x: 100, y: 100 }, rotation, mirror: "none" },
      });
      for (const pin of ["C", "B", "E"])
        doc.noConnects.push({
          id: `nc_${pin}`,
          endpoint: { kind: "terminal", instanceId: "Q1", pinName: pin },
        });
      return proj;
    };

    const [pBiUp, pBiRot, pCuUp, pCuRot] = [
      buildPnpDoc(false, 0),
      buildPnpDoc(false, 180),
      buildPnpDoc(true, 0),
      buildPnpDoc(true, 180),
    ];
    expect(CircuitProjectSchema.safeParse(pCuUp).success).toBe(true);
    const resCu2 = createProjectSymbolResolver(pCuUp, builtInSymbols);
    const resBase = createProjectSymbolResolver(
      { documents: pCuUp.documents, topDocumentId: pCuUp.topDocumentId },
      builtInSymbols,
    );
    const customSym = pCuUp.componentDefinitions![0]!.symbol;
    const customOnlyResolver: SymbolResolver = {
      resolve: (id, v) =>
        id === "custom-q" ? { definition: customSym } : resBase.resolve(id, v),
    };

    expect(
      computeEnergyV2(
        pBiUp.documents[0]!,
        createProjectSymbolResolver(pBiUp, builtInSymbols),
      ).details.transistorOrientationViolations,
    ).toBe(0);
    expect(
      computeEnergyV2(
        pBiRot.documents[0]!,
        createProjectSymbolResolver(pBiRot, builtInSymbols),
      ).route,
    ).toBeCloseTo(1_800);
    expect(
      computeEnergyV2(pCuUp.documents[0]!, resCu2).details
        .transistorOrientationViolations,
    ).toBe(0);
    expect(computeEnergyV2(pCuRot.documents[0]!, resCu2).route).toBeCloseTo(
      1_800,
    );
    expect(
      computeEnergyV2(pCuUp.documents[0]!, customOnlyResolver, pCuUp).details
        .transistorOrientationViolations,
    ).toBe(0);
    expect(
      computeEnergyV2(pCuRot.documents[0]!, customOnlyResolver, pCuRot).route,
    ).toBeCloseTo(1_800);
    expect(
      compareWithHumanReference(
        pCuUp.documents[0]!,
        pCuRot.documents[0]!,
        resCu2,
      ).outcome,
    ).toBe("worse");
    expect(
      compareWithHumanReference(
        pCuUp.documents[0]!,
        pCuRot.documents[0]!,
        customOnlyResolver,
        pCuUp,
      ).outcome,
    ).toBe("worse");
  });
});
