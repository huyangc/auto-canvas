import {
  createEmptyDocument,
  createRoutePath,
  semanticTextDocument,
} from "@icm/model";
import {
  endpointKey,
  isVisibleEndpoint,
  resolveDocumentLogicalNets,
  resolveEndpointPoint,
  resolveTerminalContactPoint,
} from "@icm/derived";
import { builtInSymbols, InMemorySymbolResolver } from "@icm/symbols";
import { describe, expect, it } from "vitest";
import { executeTransaction, type SchematicEdit } from "./transaction.js";
import { planRoutingDeletion } from "./routing-deletion-planner.js";
import { gateRoutingOperationPlan } from "./routing-operation-plan.js";
import { retargetOwnerEvidenceAfterSplit } from "./transaction-connectivity.js";

const resolver = new InMemorySymbolResolver(builtInSymbols);

describe("power label ownership across a physical cut", () => {
  it.each([
    { reverse: false, styled: false },
    { reverse: false, styled: true },
    { reverse: true, styled: false },
    { reverse: true, styled: true },
  ])(
    "deletes a transistor-to-supply wire without losing its label (reverse: $reverse, styled: $styled)",
    ({ reverse, styled }) => {
      const document = createEmptyDocument("main", "Main");
      document.instances.push(
        {
          id: "M1",
          symbolId: "nmos",
          symbolVariantId: "textbook-3terminal",
          placement: {
            position: { x: -130, y: 10 },
            rotation: 0,
            mirror: "none",
          },
        },
        {
          id: "VDD1",
          symbolId: "vdd-port",
          placement: {
            position: { x: -120, y: -40 },
            rotation: 0,
            mirror: "none",
          },
        },
      );
      const transistor = { instanceId: "M1", pinName: "D" };
      const supply = { instanceId: "VDD1", pinName: "P" };
      document.nets.push({ id: "supply", terminals: [transistor, supply] });
      document.routes.push(
        createRoutePath({
          id: "short",
          netId: "supply",
          start: { kind: "terminal", ...(reverse ? supply : transistor) },
          end: { kind: "terminal", ...(reverse ? transistor : supply) },
          bends: [],
          modes: ["manual"],
        }),
      );
      document.connectivityEvidence.push({
        id: "supply-name",
        kind: "name-claim",
        netId: "supply",
        name: "V_IN",
        scope: "global",
        powerDomain: "vdd",
        // The symbol owns the name; its text is a separate bound annotation.
        owner: { kind: "power-marker", objectId: "VDD1" },
      });
      const label = {
        id: "power-label-vdd1",
        kind: "power-label" as const,
        netId: "supply",
        binding: { kind: "net-name" as const, netId: "supply" },
        ...(styled
          ? { formatOverride: semanticTextDocument("V_IN", "net-label") }
          : {}),
        anchor: {
          kind: "object" as const,
          objectId: "VDD1",
          localOffset: { x: 20, y: 10 },
          fallbackPosition: { x: -100, y: -30 },
        },
        alignment: "start" as const,
        rotation: 0 as const,
        locked: false,
      };
      document.annotations.push(label);
      const original = structuredClone(document);
      const plan = planRoutingDeletion(
        document,
        resolver,
        { instanceIds: [], routeIds: ["short"], junctionIds: [] },
        1,
      );
      const result = gateRoutingOperationPlan(document, plan, {
        symbolResolver: resolver,
      });
      expect(result.ok, JSON.stringify(result)).toBe(true);
      if (!result.ok) return;
      const after = result.evaluated.finalDocument;
      const supplyNet = after.nets.find((net) =>
        net.terminals.some((terminal) => terminal.instanceId === "VDD1"),
      )!;
      const drainNet = after.nets.find((net) =>
        net.terminals.some((terminal) => terminal.instanceId === "M1"),
      )!;
      expect(after.routes).toEqual([]);
      expect(after.instances).toEqual(document.instances);
      expect(supplyNet.id === "supply").toBe(reverse);
      expect(supplyNet.id).not.toBe(drainNet.id);
      expect(after.annotations).toEqual([
        {
          ...label,
          netId: supplyNet.id,
          binding: { kind: "net-name", netId: supplyNet.id },
        },
      ]);
      const logical = resolveDocumentLogicalNets(after).byBaseNetId;
      expect(logical.get(supplyNet.id)?.name).toBe("V_IN");
      expect(logical.get(drainNet.id)?.name).toBeUndefined();
      expect(document).toEqual(original);
    },
  );

  it.each([false, true])(
    "keeps the rail, label and formal terminal together (rail retains old Net: %s)",
    (reverse) => {
      let document = createEmptyDocument("main", "Main");
      const apply = (edits: SchematicEdit[]) => {
        const result = executeTransaction(
          document,
          {
            transactionId: `edit-${document.revision}`,
            documentId: document.id,
            expectedRevision: document.revision,
            actor: { kind: "human", id: "test" },
            edits,
          },
          { symbolResolver: resolver },
        );
        expect(result.ok, JSON.stringify(result)).toBe(true);
        if (!result.ok) throw new Error(result.error.message);
        document = result.document;
      };
      apply([
        {
          kind: "add_power_rail",
          netId: "supply",
          routeId: "rail",
          startJunctionId: "rail-start",
          endJunctionId: "rail-end",
          labelId: "label",
          netName: "VDD",
          scope: "local",
          powerDomain: "vdd",
          start: { x: 0, y: 0 },
          end: { x: 100, y: 0 },
        },
      ]);
      const a = { kind: "junction" as const, junctionId: "signal-a" };
      const b = { kind: "junction" as const, junctionId: "rail-start" };
      apply([
        {
          kind: "add_junction",
          netId: "supply",
          junctionId: "signal-a",
          position: { x: 0, y: 100 },
        },
        {
          kind: "add_junction",
          netId: "supply",
          junctionId: "signal-b",
          position: { x: 100, y: 100 },
        },
        {
          kind: "set_route_path",
          route: createRoutePath({
            id: "signal",
            netId: "supply",
            start: a,
            end: { kind: "junction", junctionId: "signal-b" },
            bends: [],
            modes: ["manual"],
          }),
        },
        {
          kind: "set_route_path",
          route: createRoutePath({
            id: "short",
            netId: "supply",
            start: reverse ? b : a,
            end: reverse ? a : b,
            bends: [],
            modes: ["manual"],
          }),
        },
      ]);
      apply([{ kind: "cut_connection", routeId: "short" }]);
      const railNet = document.routes.find((r) => r.id === "rail")!.netId;
      const signalNet = document.routes.find((r) => r.id === "signal")!.netId;
      expect(railNet).not.toBe(signalNet);
      expect(railNet === "supply").toBe(reverse);
      expect(document.annotations.find((a) => a.id === "label")?.netId).toBe(
        railNet,
      );
      expect(document.netlist?.terminals[0]?.netId).toBe(railNet);
      expect(
        document.connectivityEvidence.find(
          (e) => e.kind === "name-claim" && e.name === "VDD",
        )?.netId,
      ).toBe(railNet);
      expect(
        document.annotations.find((a) => a.id === "label")?.binding?.kind,
      ).toBe("cell-terminal-name");
    },
  );
});

describe("a label on a part with several pins", () => {
  it("stays on the Net where its part has a pin, not the part's first Net", () => {
    // The process ties R1's body B, a property pin, to ground through a
    // hidden label on R1. Pin 1's Net sorts first by id; a label that
    // followed the part's first Net put ground on pin 1.
    const document = createEmptyDocument("main", "Main");
    document.instances.push({
      id: "R1",
      reference: "R1",
      symbolId: "resistor",
      placement: { position: { x: 0, y: 0 }, rotation: 0, mirror: "none" },
      netlist: { parameters: { value: "1k" } },
    });
    document.nets.push(
      { id: "a-signal", terminals: [{ instanceId: "R1", pinName: "1" }] },
      { id: "substrate", terminals: [{ instanceId: "R1", pinName: "B" }] },
    );
    document.annotations.push({
      id: "substrate-label",
      kind: "net-label",
      netId: "substrate",
      binding: { kind: "net-name", netId: "substrate" },
      visible: false,
      anchor: {
        kind: "object",
        objectId: "R1",
        localOffset: { x: 0, y: 0 },
        fallbackPosition: { x: 0, y: 0 },
      },
      alignment: "start",
      rotation: 0,
      locked: false,
    });
    document.connectivityEvidence.push({
      id: "substrate-name",
      kind: "name-claim",
      netId: "substrate",
      name: "0",
      scope: "global",
      powerDomain: "ground",
      owner: { kind: "net-label", annotationId: "substrate-label" },
    });
    const changed = new Set<string>();
    for (const net of document.nets)
      retargetOwnerEvidenceAfterSplit(document, net.id, changed);
    expect(document.annotations[0]!.netId).toBe("substrate");
    expect(document.annotations[0]!.binding).toEqual({
      kind: "net-name",
      netId: "substrate",
    });
    expect(document.connectivityEvidence[0]!.netId).toBe("substrate");
    expect(changed).toEqual(new Set());
  });

  it.each([
    { host: "M1", y: -30, expected: "D" },
    { host: "M1", y: 30, expected: "S" },
    { host: "M1", y: 0, expected: "tie" },
    { host: "R2", y: 0, expected: "unrelated" },
  ])(
    "retargets a cut rail label on $host at offset $y to $expected",
    ({ host, y, expected }) => {
      const doc = createEmptyDocument("main", "Main");
      for (const [id, symbolId, x] of [
        ["R1", "resistor", 0],
        ["M1", "nmos", 100],
        ["R2", "resistor", 200],
      ] as const)
        doc.instances.push({
          id,
          symbolId,
          placement: { position: { x, y: 100 }, rotation: 0, mirror: "none" },
        });
      const root = { instanceId: "R1", pinName: "1" };
      const drain = { instanceId: "M1", pinName: "D" };
      const source = { instanceId: "M1", pinName: "S" };
      doc.nets.push(
        { id: "rail", terminals: [root, drain, source] },
        {
          id: "a-unrelated",
          terminals: [
            { instanceId: "M1", pinName: "G" },
            { instanceId: "R2", pinName: "2" },
          ],
        },
        { id: "z-other", terminals: [{ instanceId: "R2", pinName: "1" }] },
      );
      for (const pin of [drain, source])
        doc.routes.push(
          createRoutePath({
            id: pin.pinName,
            netId: "rail",
            start: { kind: "terminal", ...root },
            end: { kind: "terminal", ...pin },
            bends: [],
            modes: ["auto"],
          }),
        );
      doc.annotations.push({
        id: "label",
        kind: "net-label",
        netId: "rail",
        binding: { kind: "net-name", netId: "rail" },
        anchor: {
          kind: "object",
          objectId: host,
          localOffset: { x: 10, y },
          fallbackPosition: { x: 0, y: 0 },
        },
        alignment: "start",
        rotation: 0,
        locked: false,
      });
      doc.connectivityEvidence.push({
        id: "claim",
        kind: "name-claim",
        netId: "rail",
        name: "BIAS",
        scope: "local",
        owner: { kind: "net-label", annotationId: "label" },
      });
      const result = executeTransaction(
        doc,
        {
          transactionId: "split",
          documentId: doc.id,
          expectedRevision: doc.revision,
          actor: { kind: "human", id: "test" },
          edits: [
            { kind: "cut_connection", routeId: "D" },
            { kind: "cut_connection", routeId: "S" },
          ],
        },
        { symbolResolver: resolver },
      );
      if (!result.ok) throw new Error(result.error.message);
      const after = result.document;
      const netOfPin = (pinName: string) =>
        after.nets.find((n) =>
          n.terminals.some(
            (t) => t.instanceId === "M1" && t.pinName === pinName,
          ),
        )!.id;
      const fragments = [netOfPin("D"), netOfPin("S")];
      expect(new Set(["rail", ...fragments]).size).toBe(3);
      const target =
        expected === "unrelated"
          ? "a-unrelated"
          : expected === "tie"
            ? fragments.sort()[0]
            : netOfPin(expected);
      expect(after.annotations[0]).toMatchObject({
        netId: target,
        binding: { kind: "net-name", netId: target },
      });
      expect(after.connectivityEvidence[0]).toMatchObject({
        id: "claim",
        netId: target,
        scope: "local",
      });
    },
  );
});

describe("a split label choosing between its part's former pins", () => {
  function splitHost(
    symbolId: string,
    rotation: 0 | 45,
    pins: { pinName: string; netId: string }[],
    localOffset: { x: number; y: number },
    position = { x: 0, y: 0 },
    grid = 10,
  ) {
    const document = createEmptyDocument("main", "Main");
    document.presentation.grid = grid;
    document.instances.push({
      id: "U1",
      symbolId,
      placement: { position, rotation, mirror: "none" },
    });
    for (const { pinName, netId } of pins)
      document.nets.push({
        id: netId,
        terminals: [{ instanceId: "U1", pinName }],
      });
    document.annotations.push({
      id: "label",
      kind: "net-label",
      netId: "rail",
      binding: { kind: "net-name", netId: "rail" },
      anchor: {
        kind: "object",
        objectId: "U1",
        localOffset,
        fallbackPosition: localOffset,
      },
      alignment: "start",
      rotation: 0,
      locked: false,
    });
    document.connectivityEvidence.push({
      id: "claim",
      kind: "name-claim",
      netId: "rail",
      name: "BIAS",
      scope: "local",
      owner: { kind: "net-label", annotationId: "label" },
    });
    const terminals = pins.map(({ pinName }) => ({
      instanceId: "U1",
      pinName,
    }));
    const byEndpoint = new Map(
      pins.map(({ pinName, netId }) => [
        endpointKey({ kind: "terminal", instanceId: "U1", pinName }),
        netId,
      ]),
    );
    const visible = new Set(
      terminals
        .map((t) => ({ kind: "terminal" as const, ...t }))
        .filter((endpoint) => isVisibleEndpoint(document, resolver, endpoint))
        .map(endpointKey),
    );
    retargetOwnerEvidenceAfterSplit(document, "rail", new Set(), {
      terminals,
      byEndpoint,
      visible,
      resolver,
    });
    return document;
  }

  it("prefers a visible contact over a nearer hidden supply pin", () => {
    // The default `signal-pins` variant hides VSS. The label sits on its
    // coordinates, but only A is drawn.
    const document = splitHost(
      "and-gate",
      0,
      [
        { pinName: "A", netId: "z-visible" },
        { pinName: "VSS", netId: "a-hidden" },
      ],
      { x: -10, y: 20 },
    );
    expect(document.annotations[0]).toMatchObject({
      netId: "z-visible",
      binding: { kind: "net-name", netId: "z-visible" },
    });
    expect(document.connectivityEvidence[0]!.netId).toBe("z-visible");
  });

  it.each([
    ["a-first", "b-second"],
    ["b-second", "a-first"],
  ])(
    "breaks a rounding tie on a 45 degree part by Net ID (%s, %s)",
    (first, second) => {
      const document = splitHost(
        "resistor",
        45,
        [
          { pinName: "1", netId: first },
          { pinName: "2", netId: second },
        ],
        { x: 0, y: 0 },
        // At (10, 10) pin 1 resolves 20.000000000000004 away and pin 2 20.
        { x: 10, y: 10 },
      );
      expect(document.annotations[0]!.netId).toBe("a-first");
      expect(document.connectivityEvidence[0]!.netId).toBe("a-first");
    },
  );

  it("ranks a drawn contact that has no grid landing", () => {
    // On a 20-unit grid a resistor at x = 5 has no legal landing for either
    // pin, but both are drawn. The label sits on pin 2's contact.
    const probe = createEmptyDocument("main", "Main");
    probe.presentation.grid = 20;
    probe.instances.push({
      id: "U1",
      symbolId: "resistor",
      placement: { position: { x: 5, y: 0 }, rotation: 0, mirror: "none" },
    });
    const pin2 = { kind: "terminal", instanceId: "U1", pinName: "2" } as const;
    expect(resolveEndpointPoint(probe, resolver, pin2)).toBeNull();
    const contact = resolveTerminalContactPoint(probe, resolver, pin2)!;
    const document = splitHost(
      "resistor",
      0,
      [
        { pinName: "1", netId: "a-first" },
        { pinName: "2", netId: "b-second" },
      ],
      { x: contact.x - 5, y: contact.y },
      { x: 5, y: 0 },
      20,
    );
    expect(document.annotations[0]!.netId).toBe("b-second");
    expect(document.connectivityEvidence[0]!.netId).toBe("b-second");
  });

  it("ranks contacts by their visibility before the partition", () => {
    // The textbook NMOS hides B, which the bulk default ties to ground. The
    // label sits on B's contact at (-4, 0), but only D is drawn.
    const document = createEmptyDocument("main", "Main");
    document.instances.push({
      id: "M1",
      symbolId: "nmos",
      placement: { position: { x: 0, y: 0 }, rotation: 0, mirror: "none" },
      mosBulkBinding: { origin: "cell-default", netId: "gnd" },
    });
    const drain = { instanceId: "M1", pinName: "D" };
    const body = { instanceId: "M1", pinName: "B" };
    document.nets.push({ id: "gnd", terminals: [drain, body] });
    document.mosBulkDefaults = { nmosNetId: "gnd" };
    document.annotations.push({
      id: "label",
      kind: "net-label",
      netId: "gnd",
      binding: { kind: "net-name", netId: "gnd" },
      anchor: {
        kind: "object",
        objectId: "M1",
        localOffset: { x: -4, y: 0 },
        fallbackPosition: { x: -4, y: 0 },
      },
      alignment: "start",
      rotation: 0,
      locked: false,
    });
    document.connectivityEvidence.push({
      id: "claim",
      kind: "name-claim",
      netId: "gnd",
      name: "0",
      scope: "global",
      powerDomain: "ground",
      owner: { kind: "net-label", annotationId: "label" },
    });
    const terminals = [drain, body];
    const visible = new Set(
      terminals
        .map((t) => ({ kind: "terminal" as const, ...t }))
        .filter((endpoint) => isVisibleEndpoint(document, resolver, endpoint))
        .map(endpointKey),
    );
    // Mid-partition: each pin has its fragment, but the bulk default and
    // binding still name the original Net, so B reads as drawn.
    document.nets = [
      { id: "gnd", terminals: [] },
      { id: "z-drain", terminals: [drain] },
      { id: "a-body", terminals: [body] },
    ];
    expect(
      isVisibleEndpoint(document, resolver, { kind: "terminal", ...body }),
    ).toBe(true);
    retargetOwnerEvidenceAfterSplit(document, "gnd", new Set(), {
      terminals,
      byEndpoint: new Map([
        [endpointKey({ kind: "terminal", ...drain }), "z-drain"],
        [endpointKey({ kind: "terminal", ...body }), "a-body"],
      ]),
      visible,
      resolver,
    });
    expect(document.annotations[0]).toMatchObject({
      netId: "z-drain",
      binding: { kind: "net-name", netId: "z-drain" },
    });
    expect(document.connectivityEvidence[0]!.netId).toBe("z-drain");
  });
});
