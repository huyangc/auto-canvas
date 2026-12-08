import { describe, expect, it } from "vitest";
import {
  CircuitProjectSchema,
  createEmptyDocument,
  createEmptyProject,
  semanticTextDocument,
} from "@icm/model";
import { createDesignNetlistExport } from "@icm/netlist";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import {
  checkGate0Integrity,
  compareWithHumanReference,
} from "../src/index.js";

function makeSwitchBaseProject() {
  const swProj = createEmptyProject("proj-sw", "SwitchCell");
  const swDoc = swProj.documents[0]!;
  swDoc.netlist = { name: "sw_cell", terminals: [], formalParameters: [] };
  swDoc.instances.push(
    {
      id: "S1",
      symbolId: "ideal-switch",
      reference: "S1",
      placement: {
        position: { x: 100, y: 100 },
        rotation: 0,
        mirror: "none",
      },
    },
    {
      id: "R1",
      symbolId: "resistor",
      reference: "R1",
      netlist: { parameters: { value: "1k" } },
      placement: {
        position: { x: 100, y: 180 },
        rotation: 270,
        mirror: "none",
      },
    },
  );
  swDoc.nets.push(
    {
      id: "n1",
      terminals: [
        { instanceId: "S1", pinName: "1" },
        { instanceId: "R1", pinName: "1" },
      ],
    },
    {
      id: "n2",
      terminals: [
        { instanceId: "S1", pinName: "2" },
        { instanceId: "R1", pinName: "2" },
      ],
    },
  );
  swDoc.routes.push(
    {
      id: "r1",
      netId: "n1",
      start: { kind: "terminal", instanceId: "S1", pinName: "1" },
      legs: [
        {
          id: "l1",
          to: { kind: "bend", bendId: "b1", position: { x: 70, y: 180 } },
          mode: "manual",
        },
        {
          id: "l1b",
          to: {
            kind: "endpoint",
            endpoint: { kind: "terminal", instanceId: "R1", pinName: "1" },
          },
          mode: "manual",
        },
      ],
    },
    {
      id: "r2",
      netId: "n2",
      start: { kind: "terminal", instanceId: "S1", pinName: "2" },
      legs: [
        {
          id: "l2",
          to: { kind: "bend", bendId: "b2", position: { x: 130, y: 180 } },
          mode: "manual",
        },
        {
          id: "l2b",
          to: {
            kind: "endpoint",
            endpoint: { kind: "terminal", instanceId: "R1", pinName: "2" },
          },
          mode: "manual",
        },
      ],
    },
  );
  swDoc.annotations.push({
    id: "lbl-s1",
    kind: "instance-label",
    anchor: {
      kind: "object",
      objectId: "S1",
      localOffset: { x: 0, y: -30 },
      fallbackPosition: { x: 100, y: 70 },
    },
    content: semanticTextDocument("CLK1", "instance-label"),
    sizeScale: 1,
    alignment: "middle",
    rotation: 0,
    locked: false,
  });
  return swProj;
}

function makeCustomSwitchProject() {
  const localSwProj = makeSwitchBaseProject();
  const localSwSym = structuredClone(
    builtInSymbols.find((s) => s.id === "ideal-switch")!,
  );
  localSwSym.id = "custom-ideal-switch";
  localSwSym.name = "Custom Switch";
  localSwProj.componentDefinitions = [
    {
      symbol: localSwSym,
      electrical: {
        id: "custom-ideal-switch",
        symbolId: "custom-ideal-switch",
        deviceClass: "switch",
        referencePrefix: "S",
        pinOrder: ["1", "2"],
        targetPolicy: "none",
        parameters: [
          {
            name: "ron",
            label: "Ron",
            required: false,
            editor: "decimal",
            placeholder: "10",
            help: "On resistance",
            displayRole: "value",
          },
        ],
        dialects: ["spice", "spectre"],
        capabilities: {
          supportsModel: false,
          supportsBulkBinding: false,
          supportsValueAnnotation: true,
        },
      },
    },
  ];
  localSwProj.documents[0]!.instances.find((i) => i.id === "S1")!.symbolId =
    "custom-ideal-switch";
  return localSwProj;
}

describe("v2 Gate 0 implicit phase and net-name-hint invariants", () => {
  it("rejects drawn-switch phase mutations while allowing decorative resistor caption edits", () => {
    const swProj = makeSwitchBaseProject();
    const swDoc = swProj.documents[0]!;
    const swProjClk2 = structuredClone(swProj);
    swProjClk2.documents[0]!.annotations[0]!.content = semanticTextDocument(
      "CLK2",
      "instance-label",
    );
    const swRes = createProjectSymbolResolver(swProj, builtInSymbols);
    expect(CircuitProjectSchema.safeParse(swProj).success).toBe(true);
    expect(CircuitProjectSchema.safeParse(swProjClk2).success).toBe(true);
    expect(checkGate0Integrity(swDoc, swDoc, swRes).ok).toBe(true);
    const g0Sw = checkGate0Integrity(swDoc, swProjClk2.documents[0]!, swRes);
    expect(g0Sw.ok).toBe(false);
    expect(g0Sw.electricalDefinitionEquivalent).toBe(false);
    expect(g0Sw.reasons).toContain("electricalDefinitionChanged=true");

    // Decorative instance-label change on an ordinary resistor stays Gate 0 valid (Round 6 P2)
    const swRLabelA = structuredClone(swProj);
    swRLabelA.documents[0]!.annotations.push({
      id: "lbl-r1",
      kind: "instance-label",
      anchor: {
        kind: "object",
        objectId: "R1",
        localOffset: { x: 20, y: 0 },
        fallbackPosition: { x: 220, y: 140 },
      },
      content: semanticTextDocument("Rleft", "instance-label"),
      sizeScale: 1,
      alignment: "start",
      rotation: 0,
      locked: false,
    });
    const swRLabelB = structuredClone(swRLabelA);
    swRLabelB.documents[0]!.annotations[1]!.content = semanticTextDocument(
      "Rright",
      "instance-label",
    );
    expect(CircuitProjectSchema.safeParse(swRLabelA).success).toBe(true);
    expect(CircuitProjectSchema.safeParse(swRLabelB).success).toBe(true);
    const g0ResLabel = checkGate0Integrity(
      swRLabelA.documents[0]!,
      swRLabelB.documents[0]!,
      swRes,
    );
    expect(g0ResLabel.ok).toBe(true);
    expect(g0ResLabel.electricalDefinitionEquivalent).toBe(true);
  });

  it("handles project-defined switch/resistor displayRole, n1->CLK1 hint, and omitted switch caption (Rounds 8-9)", () => {
    const swProj = makeSwitchBaseProject();
    const swRes = createProjectSymbolResolver(swProj, builtInSymbols);

    // Round 8 P1: custom switch CLK1 -> CLK2 detected under both 3-arg and 4-arg Gate 0
    const localSwProj = makeCustomSwitchProject();
    const localSwClk2 = structuredClone(localSwProj);
    localSwClk2.documents[0]!.annotations[0]!.content = semanticTextDocument(
      "CLK2",
      "instance-label",
    );
    const localSwRes = createProjectSymbolResolver(localSwProj, builtInSymbols);
    expect(CircuitProjectSchema.safeParse(localSwProj).success).toBe(true);
    expect(CircuitProjectSchema.safeParse(localSwClk2).success).toBe(true);
    const swExp1 = createDesignNetlistExport(localSwProj, { format: "spice" });
    const swExp2 = createDesignNetlistExport(localSwClk2, { format: "spice" });
    expect(swExp1.status).toBe("ready");
    expect(swExp2.status).toBe("ready");
    if (swExp1.status === "ready" && swExp2.status === "ready") {
      expect(swExp1.file.text).not.toBe(swExp2.file.text);
    }
    expect(
      checkGate0Integrity(
        localSwProj.documents[0]!,
        localSwProj.documents[0]!,
        localSwRes,
      ).ok,
    ).toBe(true);
    const g0LocalSw = checkGate0Integrity(
      localSwProj.documents[0]!,
      localSwClk2.documents[0]!,
      localSwRes,
    );
    expect(g0LocalSw.ok).toBe(false);
    expect(g0LocalSw.electricalDefinitionEquivalent).toBe(false);
    expect(
      compareWithHumanReference(
        localSwProj.documents[0]!,
        localSwClk2.documents[0]!,
        localSwRes,
      ).outcome,
    ).toBe("worse");

    // Round 8 P2: custom resistor displayRole="none" keeps Rleft -> Rright decorative
    const localResProj = structuredClone(swProj);
    const localResSym = structuredClone(
      builtInSymbols.find((s) => s.id === "resistor")!,
    );
    localResSym.id = "custom-resistor";
    localResSym.name = "Custom Resistor";
    localResProj.componentDefinitions = [
      {
        symbol: localResSym,
        electrical: {
          id: "custom-resistor",
          symbolId: "custom-resistor",
          deviceClass: "resistor",
          referencePrefix: "R",
          pinOrder: ["1", "2"],
          targetPolicy: "builtin",
          parameters: [
            {
              name: "value",
              label: "Value",
              required: true,
              editor: "text",
              placeholder: "1k",
              help: "Resistance",
              displayRole: "none",
            },
          ],
          dialects: ["spice", "spectre"],
          capabilities: {
            supportsModel: true,
            supportsBulkBinding: false,
            supportsValueAnnotation: true,
          },
        },
      },
    ];
    localResProj.documents[0]!.instances.find((i) => i.id === "R1")!.symbolId =
      "custom-resistor";
    localResProj.documents[0]!.annotations.push({
      id: "lbl-custom-r1",
      kind: "instance-label",
      anchor: {
        kind: "object",
        objectId: "R1",
        localOffset: { x: 20, y: 0 },
        fallbackPosition: { x: 220, y: 140 },
      },
      content: semanticTextDocument("Rleft", "instance-label"),
      sizeScale: 1,
      alignment: "start",
      rotation: 0,
      locked: false,
    });
    const localResRight = structuredClone(localResProj);
    localResRight.documents[0]!.annotations[1]!.content = semanticTextDocument(
      "Rright",
      "instance-label",
    );
    const localResResolver = createProjectSymbolResolver(
      localResProj,
      builtInSymbols,
    );
    expect(CircuitProjectSchema.safeParse(localResProj).success).toBe(true);
    expect(CircuitProjectSchema.safeParse(localResRight).success).toBe(true);
    const rExp1 = createDesignNetlistExport(localResProj, { format: "spice" });
    const rExp2 = createDesignNetlistExport(localResRight, { format: "spice" });
    expect(rExp1.status).toBe("ready");
    expect(rExp2.status).toBe("ready");
    if (rExp1.status === "ready" && rExp2.status === "ready") {
      expect(rExp1.file.text).toBe(rExp2.file.text);
    }
    const g0CustomRes = checkGate0Integrity(
      localResProj.documents[0]!,
      localResRight.documents[0]!,
      localResResolver,
    );
    expect(g0CustomRes.ok).toBe(true);
    expect(g0CustomRes.electricalDefinitionEquivalent).toBe(true);
    expect(
      compareWithHumanReference(
        localResProj.documents[0]!,
        localResRight.documents[0]!,
        localResResolver,
      ).outcome,
    ).toBe("tie");

    // Round 9 P1: net-name-hint naming n1 as CLK1 connects switch control to n1
    const swHintProj = structuredClone(localSwProj);
    swHintProj.documents[0]!.connectivityEvidence.push({
      id: "hint-n1-clk1",
      kind: "net-name-hint",
      netId: "n1",
      sourceName: "CLK1",
      origin: "spice-import",
    });
    expect(CircuitProjectSchema.safeParse(swHintProj).success).toBe(true);
    const swHintExp = createDesignNetlistExport(swHintProj, {
      format: "spice",
    });
    expect(swHintExp.status).toBe("ready");
    if (swExp1.status === "ready" && swHintExp.status === "ready") {
      expect(swHintExp.file.text).not.toBe(swExp1.file.text);
    }
    const [dSwBase, dSwHint] = [
      localSwProj.documents[0]!,
      swHintProj.documents[0]!,
    ];
    expect(checkGate0Integrity(dSwBase, dSwHint, localSwRes).ok).toBe(false);
    expect(
      checkGate0Integrity(dSwBase, dSwHint, localSwRes, localSwProj).ok,
    ).toBe(false);
    expect(
      compareWithHumanReference(dSwBase, dSwHint, localSwRes).outcome,
    ).toBe("worse");

    // Round 9 P2: omitting switch caption defaults control to reference `S1`
    const swNoCaption = structuredClone(swProj);
    swNoCaption.documents[0]!.annotations = [];
    const swRefCaption = structuredClone(swProj);
    swRefCaption.documents[0]!.annotations[0]!.content = semanticTextDocument(
      "S1",
      "instance-label",
    );
    expect(CircuitProjectSchema.safeParse(swNoCaption).success).toBe(true);
    expect(CircuitProjectSchema.safeParse(swRefCaption).success).toBe(true);
    const expNoCap = createDesignNetlistExport(swNoCaption, {
      format: "spice",
    });
    const expRefCap = createDesignNetlistExport(swRefCaption, {
      format: "spice",
    });
    expect(expNoCap.status).toBe("ready");
    expect(expRefCap.status).toBe("ready");
    if (expNoCap.status === "ready" && expRefCap.status === "ready") {
      expect(expNoCap.file.text).toBe(expRefCap.file.text);
    }
    const [dNoCap, dRefCap] = [
      swNoCaption.documents[0]!,
      swRefCaption.documents[0]!,
    ];
    expect(checkGate0Integrity(dNoCap, dRefCap, swRes).ok).toBe(true);
    expect(checkGate0Integrity(dNoCap, dRefCap, swRes, swProj).ok).toBe(true);
    expect(compareWithHumanReference(dNoCap, dRefCap, swRes).outcome).toBe(
      "tie",
    );
  });

  it("rejects grounding a switched net via n1->0 hint while keeping non-ground hint changes valid (Round 10 P1 #1)", () => {
    const baseProj = makeCustomSwitchProject();
    const baseDoc = baseProj.documents[0]!;
    baseDoc.instances.push(
      {
        id: "R2",
        symbolId: "resistor",
        reference: "R2",
        netlist: { parameters: { value: "2k" } },
        placement: {
          position: { x: 260, y: 120 },
          rotation: 0,
          mirror: "none",
        },
      },
      {
        id: "R3",
        symbolId: "resistor",
        reference: "R3",
        netlist: { parameters: { value: "3k" } },
        placement: {
          position: { x: 260, y: 220 },
          rotation: 0,
          mirror: "none",
        },
      },
    );
    baseDoc.nets.push(
      {
        id: "n3",
        terminals: [
          { instanceId: "R2", pinName: "2" },
          { instanceId: "R3", pinName: "1" },
        ],
      },
      {
        id: "n4",
        terminals: [
          { instanceId: "R2", pinName: "1" },
          { instanceId: "R3", pinName: "2" },
        ],
      },
    );
    baseDoc.routes.push(
      {
        id: "r3",
        netId: "n3",
        start: { kind: "terminal", instanceId: "R2", pinName: "2" },
        legs: [
          {
            id: "l3",
            to: {
              kind: "endpoint",
              endpoint: { kind: "terminal", instanceId: "R3", pinName: "1" },
            },
            mode: "manual",
          },
        ],
      },
      {
        id: "r4",
        netId: "n4",
        start: { kind: "terminal", instanceId: "R2", pinName: "1" },
        legs: [
          {
            id: "l4a",
            to: { kind: "bend", bendId: "b4a", position: { x: 320, y: 80 } },
            mode: "manual",
          },
          {
            id: "l4b",
            to: { kind: "bend", bendId: "b4b", position: { x: 320, y: 260 } },
            mode: "manual",
          },
          {
            id: "l4c",
            to: {
              kind: "endpoint",
              endpoint: { kind: "terminal", instanceId: "R3", pinName: "2" },
            },
            mode: "manual",
          },
        ],
      },
    );
    baseDoc.connectivityEvidence.push({
      id: "hint-n3-mid",
      kind: "net-name-hint",
      netId: "n3",
      sourceName: "mid_a",
      origin: "spice-import",
    });

    const groundedProj = structuredClone(baseProj);
    groundedProj.documents[0]!.connectivityEvidence.push({
      id: "hint-n1-zero",
      kind: "net-name-hint",
      netId: "n1",
      sourceName: "0",
      origin: "spice-import",
    });

    const cosmeticProj = structuredClone(baseProj);
    cosmeticProj.documents[0]!.connectivityEvidence[0] = {
      id: "hint-n3-mid",
      kind: "net-name-hint",
      netId: "n3",
      sourceName: "mid_b",
      origin: "spice-import",
    };

    const resolver = createProjectSymbolResolver(baseProj, builtInSymbols);
    expect(CircuitProjectSchema.safeParse(baseProj).success).toBe(true);
    expect(CircuitProjectSchema.safeParse(groundedProj).success).toBe(true);
    expect(CircuitProjectSchema.safeParse(cosmeticProj).success).toBe(true);

    const expBase = createDesignNetlistExport(baseProj, { format: "spice" });
    const expGrounded = createDesignNetlistExport(groundedProj, {
      format: "spice",
    });
    expect(expBase.status).toBe("ready");
    expect(expGrounded.status).toBe("ready");
    if (expBase.status === "ready" && expGrounded.status === "ready") {
      expect(expGrounded.file.text).not.toBe(expBase.file.text);
    }

    const [dBase, dGrounded, dCosmetic] = [
      baseProj.documents[0]!,
      groundedProj.documents[0]!,
      cosmeticProj.documents[0]!,
    ];
    expect(checkGate0Integrity(dBase, dGrounded, resolver).ok).toBe(false);
    expect(checkGate0Integrity(dBase, dGrounded, resolver, baseProj).ok).toBe(
      false,
    );
    expect(compareWithHumanReference(dBase, dGrounded, resolver).outcome).toBe(
      "worse",
    );

    expect(checkGate0Integrity(dBase, dCosmetic, resolver).ok).toBe(true);
    expect(checkGate0Integrity(dBase, dCosmetic, resolver, baseProj).ok).toBe(
      true,
    );
    expect(compareWithHumanReference(dBase, dCosmetic, resolver).outcome).toBe(
      "tie",
    );
  });

  it("rejects rewiring a child switch undriven EN phase via parent n1->EN hint (Round 10 P1 #2)", () => {
    const childProj = createEmptyProject("proj-bubble", "top");
    const topDoc = childProj.documents[0]!;
    topDoc.id = "top";
    topDoc.name = "top";
    topDoc.netlist = { name: "top", terminals: [], formalParameters: [] };

    const childDoc = createEmptyDocument("child-sw", "child_sw");
    childDoc.netlist = {
      name: "child_sw",
      terminals: [
        {
          id: "tc-a",
          name: "A",
          direction: "inout",
          netId: "cn1",
          interfaceInstanceIds: ["PA"],
        },
        {
          id: "tc-b",
          name: "B",
          direction: "inout",
          netId: "cn2",
          interfaceInstanceIds: ["PB"],
        },
      ],
      formalParameters: [],
    };
    childDoc.instances.push(
      {
        id: "PA",
        symbolId: "port",
        placement: { position: { x: 40, y: 100 }, rotation: 0, mirror: "none" },
      },
      {
        id: "PB",
        symbolId: "port",
        placement: {
          position: { x: 240, y: 100 },
          rotation: 0,
          mirror: "none",
        },
      },
      {
        id: "SC",
        symbolId: "ideal-switch",
        reference: "S1",
        placement: {
          position: { x: 140, y: 100 },
          rotation: 0,
          mirror: "none",
        },
      },
    );
    childDoc.nets.push(
      {
        id: "cn1",
        terminals: [
          { instanceId: "PA", pinName: "P" },
          { instanceId: "SC", pinName: "1" },
        ],
      },
      {
        id: "cn2",
        terminals: [
          { instanceId: "SC", pinName: "2" },
          { instanceId: "PB", pinName: "P" },
        ],
      },
    );
    childDoc.annotations.push({
      id: "lbl-sc",
      kind: "instance-label",
      anchor: {
        kind: "object",
        objectId: "SC",
        localOffset: { x: 0, y: -30 },
        fallbackPosition: { x: 140, y: 70 },
      },
      content: semanticTextDocument("EN", "instance-label"),
      sizeScale: 1,
      alignment: "middle",
      rotation: 0,
      locked: false,
    });

    const childSym = structuredClone(
      builtInSymbols.find((s) => s.id === "resistor")!,
    );
    childSym.id = "child-sw-sym";
    childSym.name = "ChildSw";
    childSym.pins = [
      { ...childSym.pins[0]!, name: "A" },
      { ...childSym.pins[1]!, name: "B" },
    ];
    childProj.componentDefinitions = [{ symbol: childSym }];

    topDoc.instances.push(
      {
        id: "X1",
        symbolId: "child-sw-sym",
        reference: "X1",
        netlist: {
          binding: { kind: "subcircuit", childDocumentId: childDoc.id },
          parameters: {},
        },
        placement: {
          position: { x: 120, y: 120 },
          rotation: 0,
          mirror: "none",
        },
      },
      {
        id: "R1",
        symbolId: "resistor",
        reference: "R1",
        netlist: { parameters: { value: "1k" } },
        placement: {
          position: { x: 240, y: 120 },
          rotation: 0,
          mirror: "none",
        },
      },
    );
    topDoc.nets.push(
      {
        id: "n1",
        terminals: [
          { instanceId: "X1", pinName: "A" },
          { instanceId: "R1", pinName: "1" },
        ],
      },
      {
        id: "n2",
        terminals: [
          { instanceId: "X1", pinName: "B" },
          { instanceId: "R1", pinName: "2" },
        ],
      },
    );
    topDoc.routes.push(
      {
        id: "tr1",
        netId: "n1",
        start: { kind: "terminal", instanceId: "X1", pinName: "A" },
        legs: [
          {
            id: "tl1a",
            to: { kind: "bend", bendId: "tb1a", position: { x: 180, y: 60 } },
            mode: "manual",
          },
          {
            id: "tl1b",
            to: {
              kind: "endpoint",
              endpoint: { kind: "terminal", instanceId: "R1", pinName: "1" },
            },
            mode: "manual",
          },
        ],
      },
      {
        id: "tr2",
        netId: "n2",
        start: { kind: "terminal", instanceId: "X1", pinName: "B" },
        legs: [
          {
            id: "tl2a",
            to: { kind: "bend", bendId: "tb2a", position: { x: 180, y: 180 } },
            mode: "manual",
          },
          {
            id: "tl2b",
            to: {
              kind: "endpoint",
              endpoint: { kind: "terminal", instanceId: "R1", pinName: "2" },
            },
            mode: "manual",
          },
        ],
      },
    );
    childProj.documents.push(childDoc);
    childProj.topDocumentId = topDoc.id;

    const hintedProj = structuredClone(childProj);
    hintedProj.documents[0]!.connectivityEvidence.push({
      id: "hint-top-en",
      kind: "net-name-hint",
      netId: "n1",
      sourceName: "EN",
      origin: "spice-import",
    });

    const resolver = createProjectSymbolResolver(childProj, builtInSymbols);
    expect(CircuitProjectSchema.safeParse(childProj).success).toBe(true);
    expect(CircuitProjectSchema.safeParse(hintedProj).success).toBe(true);

    const expBase = createDesignNetlistExport(childProj, { format: "spice" });
    const expHinted = createDesignNetlistExport(hintedProj, {
      format: "spice",
    });
    expect(expBase.status).toBe("ready");
    expect(expHinted.status).toBe("ready");
    if (expBase.status === "ready" && expHinted.status === "ready") {
      expect(expBase.file.text).toContain(".subckt top VSS EN");
      expect(expHinted.file.text).not.toContain(".subckt top VSS EN");
      expect(expHinted.file.text).not.toBe(expBase.file.text);
    }

    const [dBase, dHinted] = [
      childProj.documents[0]!,
      hintedProj.documents[0]!,
    ];
    expect(checkGate0Integrity(dBase, dHinted, resolver).ok).toBe(false);
    expect(checkGate0Integrity(dBase, dHinted, resolver, childProj).ok).toBe(
      false,
    );
    expect(compareWithHumanReference(dBase, dHinted, resolver).outcome).toBe(
      "worse",
    );
  });

  it("rejects switch phase short under cadence-bang export profile (Round 10 P1 #3)", () => {
    const bangProj = makeSwitchBaseProject();
    const doc = bangProj.documents[0]!;
    doc.annotations[0]!.content = {
      runs: [{ kind: "text", value: "VDD!__2" }],
    };
    doc.instances.push({
      id: "VDD1",
      symbolId: "vdd-port",
      placement: { position: { x: 260, y: 60 }, rotation: 0, mirror: "none" },
    });
    doc.nets.push({
      id: "n_vdd",
      terminals: [{ instanceId: "VDD1", pinName: "P" }],
    });
    doc.connectivityEvidence.push({
      id: "claim-vdd",
      kind: "name-claim",
      netId: "n_vdd",
      name: "VDD",
      scope: "global",
      powerDomain: "vdd",
      owner: { kind: "power-marker", objectId: "VDD1" },
    });

    const bangMut = structuredClone(bangProj);
    bangMut.documents[0]!.connectivityEvidence.push({
      id: "hint-n1-vddbang",
      kind: "net-name-hint",
      netId: "n1",
      sourceName: "VDD!",
      origin: "spice-import",
    });

    const resolver = createProjectSymbolResolver(bangProj, builtInSymbols);
    expect(CircuitProjectSchema.safeParse(bangProj).success).toBe(true);
    expect(CircuitProjectSchema.safeParse(bangMut).success).toBe(true);

    const expBase = createDesignNetlistExport(bangProj, {
      format: "spectre",
      namingProfile: "cadence-bang",
    });
    const expMut = createDesignNetlistExport(bangMut, {
      format: "spectre",
      namingProfile: "cadence-bang",
    });
    expect(expBase.status).toBe("ready");
    expect(expMut.status).toBe("ready");
    if (expBase.status === "ready" && expMut.status === "ready") {
      expect(expBase.file.text).toContain("VDD!__2");
      expect(expMut.file.text).not.toBe(expBase.file.text);
    }

    const [dBase, dMut] = [bangProj.documents[0]!, bangMut.documents[0]!];
    expect(checkGate0Integrity(dBase, dMut, resolver).ok).toBe(false);
    expect(checkGate0Integrity(dBase, dMut, resolver, bangProj).ok).toBe(false);
    expect(compareWithHumanReference(dBase, dMut, resolver).outcome).toBe(
      "worse",
    );
  });
});
