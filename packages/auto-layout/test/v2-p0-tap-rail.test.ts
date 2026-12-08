import { describe, expect, it } from "vitest";
import { executeTransaction } from "@icm/edit-engine";
import { createEmptyProject } from "@icm/model";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import {
  checkGate0Integrity,
  computeEnergyV2,
  planAutoLayout,
} from "../src/index.js";
import { circuit } from "./document-fixture.js";

function makeResolver() {
  return createProjectSymbolResolver(
    createEmptyProject("v2-p0-tap-rail", "V2 P0 Test"),
    builtInSymbols,
  );
}

describe("Engine v2 P0 intermediate tap-port & outer-rail routing invariants", () => {
  it("routes a two-stage CMOS chain with an exposed intermediate tap port without crossings", () => {
    const doc = circuit(
      {
        Pin: "port",
        Pmid: "port",
        Pout: "port",
        VDD1: "vdd-port",
        GND1: "ground",
        M1p: "pmos",
        M1n: "nmos",
        M2p: "pmos",
        M2n: "nmos",
      },
      {
        vdd: ["VDD1.P", "M1p.S", "M2p.S"],
        vss: ["GND1.0", "M1n.S", "M2n.S"],
        vin: ["Pin.P", "M1p.G", "M1n.G"],
        vmid: ["Pmid.P", "M1p.D", "M1n.D", "M2p.G", "M2n.G"],
        vout: ["Pout.P", "M2p.D", "M2n.D"],
      },
    );
    doc.netlist = {
      name: "two_stage_chain",
      formalParameters: [],
      terminals: [
        {
          id: "t-vin",
          name: "VIN",
          direction: "input",
          netId: "vin",
          interfaceInstanceIds: ["Pin"],
        },
        {
          id: "t-vmid",
          name: "VMID",
          direction: "output",
          netId: "vmid",
          interfaceInstanceIds: ["Pmid"],
        },
        {
          id: "t-vout",
          name: "VOUT",
          direction: "output",
          netId: "vout",
          interfaceInstanceIds: ["Pout"],
        },
      ],
    };
    doc.connectivityEvidence.push(
      { id: "src-vdd", kind: "spice-source", netId: "vdd", sourceNetId: "vdd" },
      {
        id: "claim-vdd",
        kind: "name-claim",
        netId: "vdd",
        name: "VDD",
        scope: "global",
        powerDomain: "vdd",
        owner: { kind: "global-declaration", sourceNetId: "vdd" },
      },
      { id: "src-vss", kind: "spice-source", netId: "vss", sourceNetId: "vss" },
      {
        id: "claim-vss",
        kind: "name-claim",
        netId: "vss",
        name: "0",
        scope: "global",
        powerDomain: "ground",
        owner: { kind: "global-declaration", sourceNetId: "vss" },
      },
    );

    const resolver = makeResolver();
    const result = planAutoLayout(doc, resolver, {
      engine: "v2",
      search: { seed: 1, evaluations: 16 },
    });
    expect(result.diagnostics.filter((d) => d.severity === "error")).toEqual(
      [],
    );
    expect(
      result.diagnostics.find((d) => d.code === "AUTO_LAYOUT_V2_FALLBACK")
        ?.message,
    ).toBeUndefined();

    const tx = executeTransaction(
      doc,
      {
        transactionId: "v2-p0-tap-check",
        documentId: doc.id,
        expectedRevision: doc.revision,
        actor: { kind: "agent", id: "v2-p0-test" },
        edits: result.edits,
      },
      { symbolResolver: resolver },
    );
    expect(tx.ok).toBe(true);
    const gate0 = checkGate0Integrity(doc, tx.document, resolver);
    expect(gate0.ok, gate0.reasons.join("; ")).toBe(true);

    const energy = computeEnergyV2(tx.document, resolver);
    expect(energy.details.signalCrossings).toBe(0);
    expect(energy.details.railCrossings).toBe(0);
  }, 30_000);

  it("routes a multi-branch current reference with top/bottom outer supply rails without rail crossings", () => {
    const doc = circuit(
      {
        VDD1: "vdd-port",
        GND1: "ground",
        Mload: "pmos",
        Mmir: "pmos",
        Qref: "npn",
        Qout: "npn",
        Rbias: "resistor",
        Rdeg: "resistor",
      },
      {
        vdd: ["VDD1.P", "Mload.S", "Mmir.S"],
        gnd: ["GND1.0", "Qref.E", "Rdeg.2"],
        n_m: ["Mload.G", "Mload.D", "Mmir.G", "Qref.C"],
        n_out: ["Mmir.D", "Qout.C", "Rbias.1"],
        n_base: ["Qref.B", "Qout.B", "Rbias.2"],
        n_deg: ["Qout.E", "Rdeg.1"],
      },
    );
    doc.connectivityEvidence.push(
      { id: "src-vdd", kind: "spice-source", netId: "vdd", sourceNetId: "vdd" },
      {
        id: "claim-vdd",
        kind: "name-claim",
        netId: "vdd",
        name: "VDD",
        scope: "global",
        powerDomain: "vdd",
        owner: { kind: "global-declaration", sourceNetId: "vdd" },
      },
      { id: "src-gnd", kind: "spice-source", netId: "gnd", sourceNetId: "gnd" },
      {
        id: "claim-gnd",
        kind: "name-claim",
        netId: "gnd",
        name: "0",
        scope: "global",
        powerDomain: "ground",
        owner: { kind: "global-declaration", sourceNetId: "gnd" },
      },
    );

    const resolver = makeResolver();
    const opts = {
      engine: "v2" as const,
      presentation: "netlist" as const,
      search: { seed: 7, evaluations: 16 },
    };
    const run1 = planAutoLayout(doc, resolver, opts);
    const run2 = planAutoLayout(doc, resolver, opts);
    expect(run1.edits).toEqual(run2.edits);
    expect(run1.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(
      run1.diagnostics.some((d) => d.code === "AUTO_LAYOUT_V2_FALLBACK"),
    ).toBe(false);

    const tx = executeTransaction(
      doc,
      {
        transactionId: "v2-p0-rail-check",
        documentId: doc.id,
        expectedRevision: doc.revision,
        actor: { kind: "agent", id: "v2-p0-test" },
        edits: run1.edits,
      },
      { symbolResolver: resolver },
    );
    expect(tx.ok).toBe(true);
    const gate0 = checkGate0Integrity(doc, tx.document, resolver);
    expect(gate0.ok, gate0.reasons.join("; ")).toBe(true);

    const energy = computeEnergyV2(tx.document, resolver);
    expect(energy.details.railCrossings).toBe(0);
    expect(energy.details.potentialInversions).toBe(0);
  }, 30_000);
});
