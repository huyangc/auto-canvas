import { describe, expect, it } from "vitest";
import {
  CircuitProjectSchema,
  createEmptyProject,
  type SchematicDocument,
} from "@icm/model";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import type { RouteEndpoint } from "@icm/model";
import {
  checkGate0Integrity,
  compareWithHumanReference,
} from "../src/index.js";
import {
  loadDifferentialPairFixture,
  loadInverterChainFixture,
} from "./corpus-fixture.js";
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

function makeSynResolver(doc: SchematicDocument) {
  return createProjectSymbolResolver(
    { topDocumentId: doc.id, documents: [doc] },
    builtInSymbols,
  );
}

describe("Gate 0 electrical definition invariants", () => {
  it("rejects electrical definition, reference, port-order, bus, bulk, coupling, switch-phase, and claim mutations in Gate 0", () => {
    const { document, resolver, probes } = loadDifferentialPairFixture();

    // 1. Mutating an instance electrical parameter (W="10u") must fail Gate 0 & lose comparison
    const paramMutated: SchematicDocument = {
      ...document,
      instances: document.instances.map((inst) =>
        inst.id === probes.referenceDevice
          ? {
              ...inst,
              netlist: {
                ...(inst.netlist ?? {
                  binding: {
                    kind: "model" as const,
                    deviceClass: "mos",
                    name: "nmos",
                  },
                  parameters: {},
                }),
                parameters: {
                  ...(inst.netlist?.parameters ?? {}),
                  W: "10u",
                },
              },
            }
          : inst,
      ),
    };
    const g0Param = checkGate0Integrity(document, paramMutated, resolver);
    expect(g0Param.ok).toBe(false);
    expect(g0Param.electricalDefinitionEquivalent).toBe(false);
    expect(g0Param.reasons).toContain("electricalDefinitionChanged=true");
    expect(
      compareWithHumanReference(document, paramMutated, resolver).outcome,
    ).toBe("worse");

    // 2. Mutating an instance reference or noConnects also fails Gate 0
    const refMutated: SchematicDocument = {
      ...document,
      instances: document.instances.map((inst) =>
        inst.id === probes.referenceDevice
          ? { ...inst, reference: "MX99" }
          : inst,
      ),
    };
    expect(
      checkGate0Integrity(document, refMutated, resolver)
        .electricalDefinitionEquivalent,
    ).toBe(false);

    const ncAdded: SchematicDocument = {
      ...document,
      noConnects: [
        ...document.noConnects,
        {
          id: "nc-fake",
          endpoint: {
            kind: "terminal",
            instanceId: probes.referenceDevice,
            pinName: "B",
          },
          reason: "authored",
        },
      ],
    };
    expect(checkGate0Integrity(document, ncAdded, resolver).ok).toBe(false);

    // 3. Reversing formal cell port order, mutating aggregate signal members, dropping mosBulkDefaults, or dropping inductorCouplings fails Gate 0 (Round 4 P1)
    const { document: twoInvDoc, resolver: twoInvRes } =
      loadInverterChainFixture();
    const reversedPorts: SchematicDocument = {
      ...twoInvDoc,
      netlist: {
        ...twoInvDoc.netlist!,
        terminals: [...twoInvDoc.netlist!.terminals].reverse(),
      },
    };
    const g0Reversed = checkGate0Integrity(twoInvDoc, reversedPorts, twoInvRes);
    expect(g0Reversed.ok).toBe(false);
    expect(g0Reversed.electricalDefinitionEquivalent).toBe(false);
    expect(g0Reversed.reasons).toContain("electricalDefinitionChanged=true");

    const rNet = {
      parameters: { value: "1k" },
    };
    // Schema-valid vector port 3-bit member-swap mutation (keeping bus<0:2>,
    // netId, and m-0 identical while swapping ONLY m-1 <-> m-2) fails Gate 0 (Round 6 P2)
    const busProj = createEmptyProject("proj-bus", "BusCell");
    const busDoc = busProj.documents[0]!;
    busDoc.instances.push(
      {
        id: "P_BUS",
        symbolId: "port",
        placement: { position: { x: 40, y: 120 }, rotation: 0, mirror: "none" },
      },
      {
        id: "R1",
        symbolId: "resistor",
        reference: "R1",
        netlist: rNet,
        placement: {
          position: { x: 160, y: 60 },
          rotation: 270,
          mirror: "none",
        },
      },
      {
        id: "R2",
        symbolId: "resistor",
        reference: "R2",
        netlist: rNet,
        placement: {
          position: { x: 160, y: 140 },
          rotation: 270,
          mirror: "none",
        },
      },
      {
        id: "R3",
        symbolId: "resistor",
        reference: "R3",
        netlist: rNet,
        placement: {
          position: { x: 160, y: 220 },
          rotation: 270,
          mirror: "none",
        },
      },
    );
    busDoc.nets.push(
      {
        id: "b0",
        terminals: [
          { instanceId: "P_BUS", pinName: "P", memberId: "m-0" },
          { instanceId: "R1", pinName: "1" },
        ],
      },
      {
        id: "b1",
        terminals: [
          { instanceId: "P_BUS", pinName: "P", memberId: "m-1" },
          { instanceId: "R2", pinName: "1" },
        ],
      },
      {
        id: "b2",
        terminals: [
          { instanceId: "P_BUS", pinName: "P", memberId: "m-2" },
          { instanceId: "R3", pinName: "1" },
        ],
      },
      {
        id: "g0",
        terminals: [
          { instanceId: "R1", pinName: "2" },
          { instanceId: "R2", pinName: "2" },
          { instanceId: "R3", pinName: "2" },
        ],
      },
    );
    busDoc.netlist = {
      name: "bus_cell",
      formalParameters: [],
      terminals: [
        {
          id: "term-bus",
          name: "bus<0:2>",
          direction: "inout",
          netId: "b0",
          interfaceInstanceIds: ["P_BUS"],
          signal: {
            expression: "bus<0:2>",
            members: [
              { id: "m-0", name: "bus<0>", netId: "b0" },
              { id: "m-1", name: "bus<1>", netId: "b1" },
              { id: "m-2", name: "bus<2>", netId: "b2" },
            ],
          },
        },
      ],
    };
    busDoc.routes.push(
      {
        id: "rb0",
        netId: "b0",
        start: {
          kind: "terminal",
          instanceId: "P_BUS",
          pinName: "P",
          memberId: "m-0",
        },
        legs: [
          {
            id: "lb0a",
            to: { kind: "bend", bendId: "bb0", position: { x: 60, y: 60 } },
            mode: "manual",
          },
          {
            id: "lb0b",
            to: {
              kind: "endpoint",
              endpoint: { kind: "terminal", instanceId: "R1", pinName: "1" },
            },
            mode: "manual",
          },
        ],
      },
      {
        id: "rb1",
        netId: "b1",
        start: {
          kind: "terminal",
          instanceId: "P_BUS",
          pinName: "P",
          memberId: "m-1",
        },
        legs: [
          {
            id: "lb1a",
            to: { kind: "bend", bendId: "bb1", position: { x: 60, y: 140 } },
            mode: "manual",
          },
          {
            id: "lb1b",
            to: {
              kind: "endpoint",
              endpoint: { kind: "terminal", instanceId: "R2", pinName: "1" },
            },
            mode: "manual",
          },
        ],
      },
      {
        id: "rb2",
        netId: "b2",
        start: {
          kind: "terminal",
          instanceId: "P_BUS",
          pinName: "P",
          memberId: "m-2",
        },
        legs: [
          {
            id: "lb2a",
            to: { kind: "bend", bendId: "bb2", position: { x: 60, y: 220 } },
            mode: "manual",
          },
          {
            id: "lb2b",
            to: {
              kind: "endpoint",
              endpoint: { kind: "terminal", instanceId: "R3", pinName: "1" },
            },
            mode: "manual",
          },
        ],
      },
      {
        id: "rg0",
        netId: "g0",
        start: { kind: "terminal", instanceId: "R1", pinName: "2" },
        legs: [
          {
            id: "lg0",
            to: {
              kind: "endpoint",
              endpoint: { kind: "terminal", instanceId: "R2", pinName: "2" },
            },
            mode: "manual",
          },
        ],
      },
      {
        id: "rg1",
        netId: "g0",
        start: { kind: "terminal", instanceId: "R2", pinName: "2" },
        legs: [
          {
            id: "lg1",
            to: {
              kind: "endpoint",
              endpoint: { kind: "terminal", instanceId: "R3", pinName: "2" },
            },
            mode: "manual",
          },
        ],
      },
    );
    const busSwapProj = structuredClone(busProj);
    const busSwapDoc = busSwapProj.documents[0]!;
    busSwapDoc.netlist!.terminals[0] = {
      id: "term-bus",
      name: "bus<0:2>",
      direction: "inout",
      netId: "b0",
      interfaceInstanceIds: ["P_BUS"],
      signal: {
        expression: "bus<0:2>",
        members: [
          { id: "m-0", name: "bus<0>", netId: "b0" },
          { id: "m-1", name: "bus<1>", netId: "b2" },
          { id: "m-2", name: "bus<2>", netId: "b1" },
        ],
      },
    };
    busSwapDoc.nets[1]!.terminals[0]!.memberId = "m-2";
    busSwapDoc.nets[2]!.terminals[0]!.memberId = "m-1";
    (busSwapDoc.routes[1]!.start as { memberId?: string }).memberId = "m-2";
    (busSwapDoc.routes[2]!.start as { memberId?: string }).memberId = "m-1";
    const busRes = createProjectSymbolResolver(busProj, builtInSymbols);
    expect(CircuitProjectSchema.safeParse(busProj).success).toBe(true);
    expect(CircuitProjectSchema.safeParse(busSwapProj).success).toBe(true);
    expect(checkGate0Integrity(busDoc, busDoc, busRes).ok).toBe(true);
    const g0BusSwap = checkGate0Integrity(busDoc, busSwapDoc, busRes);
    expect(g0BusSwap.ok).toBe(false);
    expect(g0BusSwap.terminalEquivalent).toBe(true);
    expect(g0BusSwap.logicalTerminalEquivalent).toBe(true);
    expect(g0BusSwap.electricalDefinitionEquivalent).toBe(false);

    // VCVS control polarity reversal via swapped control base-net IDs fails Gate 0 (Round 7 P1)
    const vcvsProj = createEmptyProject("proj-vcvs", "VcvsCell");
    const vcvsDoc = vcvsProj.documents[0]!;
    vcvsDoc.instances.push(
      {
        id: "V1",
        symbolId: "voltage-source",
        reference: "V1",
        netlist: { parameters: { dc: "1" } },
        placement: { position: { x: 40, y: 140 }, rotation: 0, mirror: "none" },
      },
      {
        id: "GND",
        symbolId: "ground",
        placement: { position: { x: 40, y: 250 }, rotation: 0, mirror: "none" },
      },
      {
        id: "R1",
        symbolId: "resistor",
        reference: "R1",
        netlist: { parameters: { value: "1k" } },
        placement: {
          position: { x: 120, y: 100 },
          rotation: 0,
          mirror: "none",
        },
      },
      {
        id: "R2",
        symbolId: "resistor",
        reference: "R2",
        netlist: { parameters: { value: "1k" } },
        placement: {
          position: { x: 120, y: 180 },
          rotation: 0,
          mirror: "none",
        },
      },
      {
        id: "E1",
        symbolId: "vcvs",
        reference: "E1",
        netlist: {
          parameters: { gain: "2" },
          control: {
            kind: "voltage",
            positiveNetId: "n1",
            negativeNetId: "n2",
          },
        },
        placement: {
          position: { x: 220, y: 140 },
          rotation: 0,
          mirror: "none",
        },
      },
      {
        id: "R3",
        symbolId: "resistor",
        reference: "R3",
        netlist: { parameters: { value: "1k" } },
        placement: {
          position: { x: 300, y: 140 },
          rotation: 0,
          mirror: "none",
        },
      },
    );
    vcvsDoc.nets.push(
      {
        id: "n1",
        terminals: [
          { instanceId: "V1", pinName: "+" },
          { instanceId: "R1", pinName: "1" },
        ],
      },
      {
        id: "n2",
        terminals: [
          { instanceId: "R1", pinName: "2" },
          { instanceId: "R2", pinName: "1" },
        ],
      },
      {
        id: "nout",
        terminals: [
          { instanceId: "E1", pinName: "+" },
          { instanceId: "R3", pinName: "1" },
        ],
      },
      {
        id: "gnd",
        terminals: [
          { instanceId: "GND", pinName: "0" },
          { instanceId: "V1", pinName: "-" },
          { instanceId: "R2", pinName: "2" },
          { instanceId: "E1", pinName: "-" },
          { instanceId: "R3", pinName: "2" },
        ],
      },
    );
    vcvsDoc.connectivityEvidence.push({
      id: "ev-gnd",
      kind: "name-claim",
      netId: "gnd",
      name: "0",
      scope: "global",
      powerDomain: "ground",
      owner: { kind: "power-marker", objectId: "GND" },
    });
    vcvsDoc.junctions.push(
      { id: "jg1", position: { x: 40, y: 220 }, netId: "gnd", role: "branch" },
      { id: "jg2", position: { x: 120, y: 220 }, netId: "gnd", role: "branch" },
      { id: "jg3", position: { x: 220, y: 220 }, netId: "gnd", role: "branch" },
    );
    const T = (instanceId: string, pinName: string): RouteEndpoint => ({
      kind: "terminal",
      instanceId,
      pinName,
    });
    const J = (junctionId: string): RouteEndpoint => ({
      kind: "junction",
      junctionId,
    });
    const bentRoute = (
      id: string,
      netId: string,
      start: RouteEndpoint,
      bends: { x: number; y: number }[],
      end: RouteEndpoint,
    ) => ({
      id,
      netId,
      start,
      legs: [
        ...bends.map((position, i) => ({
          id: `${id}-b${i}`,
          to: { kind: "bend" as const, bendId: `${id}-p${i}`, position },
          mode: "manual" as const,
        })),
        {
          id: `${id}-end`,
          to: { kind: "endpoint" as const, endpoint: end },
          mode: "manual" as const,
        },
      ],
    });
    vcvsDoc.routes.push(
      bentRoute("rv1", "n1", T("V1", "+"), [{ x: 40, y: 80 }], T("R1", "1")),
      oneLeg("rr1", "n2", T("R1", "2"), T("R2", "1")),
      bentRoute(
        "re1",
        "nout",
        T("E1", "+"),
        [
          { x: 220, y: 80 },
          { x: 300, y: 80 },
        ],
        T("R3", "1"),
      ),
      oneLeg("rg0", "gnd", T("V1", "-"), J("jg1")),
      oneLeg("rg1", "gnd", J("jg1"), T("GND", "0")),
      oneLeg("rg2", "gnd", T("R2", "2"), J("jg2")),
      oneLeg("rg3", "gnd", J("jg1"), J("jg2")),
      oneLeg("rg4", "gnd", T("E1", "-"), J("jg3")),
      oneLeg("rg5", "gnd", J("jg2"), J("jg3")),
      bentRoute("rg6", "gnd", J("jg3"), [{ x: 300, y: 220 }], T("R3", "2")),
    );
    const vcvsSwappedProj = structuredClone(vcvsProj);
    const vcvsSwappedDoc = vcvsSwappedProj.documents[0]!;
    vcvsSwappedDoc.nets[0]!.id = "n2";
    vcvsSwappedDoc.nets[1]!.id = "n1";
    vcvsSwappedDoc.routes[0]!.netId = "n2";
    vcvsSwappedDoc.routes[1]!.netId = "n1";
    const vcvsRes = createProjectSymbolResolver(vcvsProj, builtInSymbols);
    expect(CircuitProjectSchema.safeParse(vcvsProj).success).toBe(true);
    expect(CircuitProjectSchema.safeParse(vcvsSwappedProj).success).toBe(true);
    expect(checkGate0Integrity(vcvsDoc, vcvsDoc, vcvsRes).ok).toBe(true);
    const g0VcvsSwap = checkGate0Integrity(vcvsDoc, vcvsSwappedDoc, vcvsRes);
    expect(g0VcvsSwap.ok).toBe(false);
    expect(g0VcvsSwap.terminalEquivalent).toBe(true);
    expect(g0VcvsSwap.logicalTerminalEquivalent).toBe(true);
    expect(g0VcvsSwap.electricalDefinitionEquivalent).toBe(false);

    const { mosBulkDefaults: _dropBulk, ...bulkRemoved } = document;
    const g0Bulk = checkGate0Integrity(document, bulkRemoved, resolver);
    expect(g0Bulk.ok).toBe(false);
    expect(g0Bulk.electricalDefinitionEquivalent).toBe(false);

    const coupledDoc = circuit(
      { L1: "inductor", L2: "inductor" },
      { a1: ["L1.1", "L2.1"], a2: ["L1.2", "L2.2"] },
    );
    coupledDoc.inductorCouplings = [
      {
        id: "k1",
        name: "K1",
        members: [
          { instanceId: "L1", dotPin: "1" },
          { instanceId: "L2", dotPin: "1" },
        ],
        k: "0.95",
      },
    ];
    const { inductorCouplings: _dropK, ...kRemoved } = coupledDoc;
    expect(
      checkGate0Integrity(coupledDoc, kRemoved, makeSynResolver(coupledDoc))
        .electricalDefinitionEquivalent,
    ).toBe(false);

    // 4. Changing name-claim powerDomain or injecting a new global name-claim fails Gate 0
    const powerFlipped: SchematicDocument = {
      ...document,
      connectivityEvidence: document.connectivityEvidence.map((ev) =>
        ev.kind === "name-claim" && ev.powerDomain === "ground"
          ? { ...ev, powerDomain: "vdd" as const }
          : ev,
      ),
    };
    expect(
      checkGate0Integrity(document, powerFlipped, resolver)
        .electricalDefinitionEquivalent,
    ).toBe(false);

    const injectedGlobalClaim: SchematicDocument = {
      ...document,
      connectivityEvidence: [
        ...document.connectivityEvidence,
        {
          id: "fake-global-claim",
          kind: "name-claim",
          netId: document.nets[2]!.id,
          name: "EXT_GLOBAL_SIG",
          scope: "global",
          owner: {
            kind: "global-declaration",
            sourceNetId: document.nets[2]!.id,
          },
        },
      ],
    };
    expect(
      checkGate0Integrity(document, injectedGlobalClaim, resolver)
        .electricalDefinitionEquivalent,
    ).toBe(false);
  });
});
