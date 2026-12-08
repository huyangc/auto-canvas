import { describe, expect, it } from "vitest";
import { DocumentHistory, executeTransaction } from "@icm/edit-engine";
import { createEmptyProject } from "@icm/model";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import {
  checkGate0Integrity,
  computeEnergyV2,
  planAutoLayout,
} from "../src/index.js";
import { netlistPresentation } from "../src/netlist-presentation.js";
import {
  corpusCases,
  loadCommonSourceFixture,
  loadCorpusFixture,
  loadDifferentialPairFixture,
} from "./corpus-fixture.js";
import { circuit } from "./document-fixture.js";

describe("First-principles Auto-Layout Engine v2", () => {
  it("plans representative corpus circuits natively in quick mode with Gate 0 integrity and zero fallbacks", () => {
    for (const fixture of corpusCases.slice(0, 3)) {
      const { document, resolver } = loadCorpusFixture(fixture);
      const result = planAutoLayout(document, resolver, {
        engine: "v2",
        search: { seed: 1, evaluations: 0 },
      });
      const errors = result.diagnostics.filter((d) => d.severity === "error");
      expect(errors, `errors on ${fixture.id}`).toEqual([]);
      expect(
        result.diagnostics.some((d) => d.code === "AUTO_LAYOUT_V2_FALLBACK"),
        `fallback triggered on ${fixture.id}`,
      ).toBe(false);
      expect(result.edits.length).toBeGreaterThan(0);

      const tx = executeTransaction(
        document,
        {
          transactionId: `test-v2-${fixture.id}`,
          documentId: document.id,
          expectedRevision: document.revision,
          actor: { kind: "agent", id: "v2-test" },
          edits: result.edits,
        },
        { symbolResolver: resolver },
      );
      expect(tx.ok, `tx failed on ${fixture.id}`).toBe(true);
      expect(tx.applied).toBe(true);

      const gate0 = checkGate0Integrity(document, tx.document, resolver);
      expect(
        gate0.ok,
        `Gate 0 failed on ${fixture.id}: ${gate0.reasons.join("; ")}`,
      ).toBe(true);
    }
  }, 30_000);

  it("is strictly deterministic for a fixed seed and supports DocumentHistory undo/redo", () => {
    const { document, resolver } = loadDifferentialPairFixture();
    const run1 = planAutoLayout(document, resolver, {
      engine: "v2",
      search: { seed: 42, evaluations: 12 },
    });
    const run2 = planAutoLayout(document, resolver, {
      engine: "v2",
      search: { seed: 42, evaluations: 12 },
    });
    expect(run1.edits).toEqual(run2.edits);

    const history = new DocumentHistory(document, { symbolResolver: resolver });
    const commit = history.transact({
      transactionId: "v2-history-test",
      documentId: document.id,
      expectedRevision: document.revision,
      actor: { kind: "agent", id: "v2-test" },
      edits: run1.edits,
    });
    expect(commit.ok).toBe(true);
    expect(history.canUndo).toBe(true);
    const afterApply = history.document;

    expect(
      history.transact({
        transactionId: "v2-history-undo",
        documentId: document.id,
        expectedRevision: history.document.revision,
        actor: { kind: "agent", id: "v2-test" },
        edits: [{ kind: "undo" }],
      }).ok,
    ).toBe(true);
    expect(history.document.instances).toEqual(document.instances);
    expect(history.document.routes).toEqual(document.routes);

    expect(
      history.transact({
        transactionId: "v2-history-redo",
        documentId: document.id,
        expectedRevision: history.document.revision,
        actor: { kind: "agent", id: "v2-test" },
        edits: [{ kind: "redo" }],
      }).ok,
    ).toBe(true);
    expect(history.document.instances).toEqual(afterApply.instances);
    expect(history.document.routes).toEqual(afterApply.routes);
  }, 15_000);

  it("respects fixedInstanceIds without moving or rotating fixed components", () => {
    const { document, resolver, probes } = loadDifferentialPairFixture();
    const fixedIds = probes.fixedDevices;
    const result = planAutoLayout(document, resolver, {
      engine: "v2",
      fixedInstanceIds: new Set(fixedIds),
      search: { seed: 1, evaluations: 8 },
    });
    const tx = executeTransaction(
      document,
      {
        transactionId: "v2-fixed-test",
        documentId: document.id,
        expectedRevision: document.revision,
        actor: { kind: "agent", id: "v2-test" },
        edits: result.edits,
      },
      { symbolResolver: resolver },
    );
    expect(tx.ok).toBe(true);
    for (const id of fixedIds) {
      const before = document.instances.find((i) => i.id === id)?.placement;
      const after = tx.document.instances.find((i) => i.id === id)?.placement;
      expect(after).toEqual(before);
    }
    expect(checkGate0Integrity(document, tx.document, resolver).ok).toBe(true);
  }, 15_000);

  it("plans netlist-only unplaced documents with presentation: 'netlist'", () => {
    const doc = circuit(
      { M1: "nmos", M2: "nmos", R1: "resistor", C1: "capacitor" },
      {
        gnd: ["M1.S", "M2.S", "C1.2"],
        vdd: ["R1.1"],
        out: ["R1.2", "M1.D", "M2.D", "C1.1"],
        vin: ["M1.G", "M2.G"],
      },
    );
    doc.connectivityEvidence.push(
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
    );
    const { resolver } = loadCommonSourceFixture();
    const result = planAutoLayout(doc, resolver, {
      engine: "v2",
      presentation: "netlist",
      search: { seed: 1, evaluations: 8 },
    });
    expect(result.diagnostics.filter((d) => d.severity === "error")).toEqual(
      [],
    );
    expect(
      result.diagnostics.some((d) => d.code === "AUTO_LAYOUT_V2_FALLBACK"),
    ).toBe(false);

    const tx = executeTransaction(
      doc,
      {
        transactionId: "v2-netlist-only",
        documentId: doc.id,
        expectedRevision: doc.revision,
        actor: { kind: "agent", id: "v2-test" },
        edits: result.edits,
      },
      { symbolResolver: resolver },
    );
    expect(tx.ok).toBe(true);
    const presented = netlistPresentation(doc, resolver).document ?? doc;
    const gate0 = checkGate0Integrity(presented, tx.document, resolver);
    expect(gate0.ok, gate0.reasons.join("; ")).toBe(true);
  }, 60_000);

  it("emits AUTO_LAYOUT_V2_FALLBACK diagnostic when partition delegates to v1 (Round 10 P2 #4)", () => {
    const doc = circuit(
      { M1: "nmos", R1: "resistor" },
      {
        vdd: ["R1.1"],
        out: ["R1.2", "M1.D"],
        gnd: ["M1.S"],
        vin: ["M1.G"],
      },
    );
    const { resolver } = loadCommonSourceFixture();
    const result = planAutoLayout(doc, resolver, {
      engine: "v2",
      partition: {
        blocks: [
          { id: "b1", role: "gain", members: doc.instances.map((i) => i.id) },
        ],
      },
    });
    expect(
      result.diagnostics.some((d) => d.code === "AUTO_LAYOUT_V2_FALLBACK"),
    ).toBe(true);
  });

  it("places a single unplaced movable instance and verifies Gate 0", () => {
    const proj = createEmptyProject("proj-single-unplaced", "SingleUnplaced");
    const doc = proj.documents[0]!;
    doc.instances.push({
      id: "R1",
      symbolId: "resistor",
      reference: "R1",
      placement: null,
      netlist: { parameters: { value: "1k" } },
    });
    doc.noConnects.push(
      {
        id: "nc1",
        endpoint: { kind: "terminal", instanceId: "R1", pinName: "1" },
      },
      {
        id: "nc2",
        endpoint: { kind: "terminal", instanceId: "R1", pinName: "2" },
      },
    );
    const { resolver } = loadCommonSourceFixture();
    const result = planAutoLayout(doc, resolver, { engine: "v2" });
    expect(result.edits.length).toBeGreaterThan(0);
    const tx = executeTransaction(
      doc,
      {
        transactionId: "v2-single",
        documentId: doc.id,
        expectedRevision: doc.revision,
        actor: { kind: "agent", id: "v2-test" },
        edits: result.edits,
      },
      { symbolResolver: resolver },
    );
    expect(tx.ok).toBe(true);
    expect(checkGate0Integrity(doc, tx.document, resolver).ok).toBe(true);
  });

  it("seeds signalDistancesV2 uniformly across vector-bus ports and unrelated formal inputs", () => {
    const mkBus = (expr: string, withMos: boolean) => {
      const p = createEmptyProject("proj-bus", "BusFlow");
      const d = p.documents[0]!;
      d.netlist = {
        name: "bf",
        formalParameters: [],
        terminals: [
          {
            id: "t-v",
            name: "BUS",
            direction: "input",
            netId: "n0",
            interfaceInstanceIds: ["P0"],
            signal: {
              expression: expr,
              members: [
                { id: "m0", name: "n0", netId: "n0" },
                { id: "m1", name: "n1", netId: "n1" },
              ],
            },
          },
        ],
      };
      d.instances.push(
        {
          id: "P0",
          symbolId: "port",
          placement: {
            position: { x: 40, y: 100 },
            rotation: 0,
            mirror: "none",
          },
        },
        {
          id: "B1",
          symbolId: "inverter",
          reference: "X1",
          placement: {
            position: { x: 320, y: 100 },
            rotation: 0,
            mirror: "none",
          },
        },
        {
          id: "B2",
          symbolId: "inverter",
          reference: "X2",
          placement: {
            position: { x: 140, y: 100 },
            rotation: 0,
            mirror: "none",
          },
        },
      );
      d.nets.push(
        { id: "n0", terminals: [{ instanceId: "P0", pinName: "P" }] },
        { id: "n1", terminals: [{ instanceId: "B1", pinName: "A" }] },
        {
          id: "nm",
          terminals: [
            { instanceId: "B1", pinName: "Y" },
            { instanceId: "B2", pinName: "A" },
          ],
        },
        { id: "no", terminals: [{ instanceId: "B2", pinName: "Y" }] },
      );
      if (withMos) {
        d.netlist.terminals.push({
          id: "t-m",
          name: "MG",
          direction: "input",
          netId: "nmg",
          interfaceInstanceIds: ["PM"],
        });
        d.instances.push(
          {
            id: "PM",
            symbolId: "port",
            placement: {
              position: { x: 40, y: 260 },
              rotation: 0,
              mirror: "none",
            },
          },
          {
            id: "M1",
            symbolId: "nmos",
            reference: "M1",
            placement: {
              position: { x: 180, y: 260 },
              rotation: 0,
              mirror: "none",
            },
          },
        );
        d.nets.push({
          id: "nmg",
          terminals: [
            { instanceId: "PM", pinName: "P" },
            { instanceId: "M1", pinName: "G" },
          ],
        });
        for (const pin of ["D", "S", "B"]) {
          d.noConnects.push({
            id: `nc_${pin}`,
            endpoint: { kind: "terminal", instanceId: "M1", pinName: pin },
          });
        }
      }
      return computeEnergyV2(d, createProjectSymbolResolver(p, builtInSymbols));
    };
    const [eb1, eb2, eb3] = [
      mkBus("IN,UNUSED", false),
      mkBus("UNUSED,IN", false),
      mkBus("UNUSED,IN", true),
    ];
    expect(eb1.details.forwardFlowInversions).toBeGreaterThan(0);
    expect([
      eb2.details.forwardFlowInversions,
      eb3.details.forwardFlowInversions,
    ]).toEqual([
      eb1.details.forwardFlowInversions,
      eb1.details.forwardFlowInversions,
    ]);
  });
});
