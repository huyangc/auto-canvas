import { createEmptyProject, createRoutePath } from "@icm/model";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { expect, it, vi } from "vitest";
import { draftingGroups } from "../src/drafting-groups.js";
import { followDraftingGroups } from "../src/follow-drafting-groups.js";
import { placement } from "../src/geometry.js";
import * as drafting from "../src/drafting-groups.js";
import * as refinement from "../src/refine.js";
import * as derived from "@icm/derived";
import { reusePlanning } from "../src/planning-reuse.js";
import { readabilityRegressed } from "../src/readability.js";
import { clearCaptions } from "../src/v2/topology-captions.js";
import { checkedDrawing, tightGaps } from "../src/drawing-guards.js";
import { compareLabelReadings } from "../src/drawing-labels.js";
import { clearDraftingEdges } from "../src/clear-drafting-edges.js";
import * as audit from "../src/routing-audit.js";
import * as roles from "../src/net-roles.js";
import * as deviceRoles from "../src/v2/energy-device-roles.js";
import { polishMarkerPositionsV2 } from "../src/v2/marker-polish.js";
import { followDraftingLabels } from "../src/follow-drafting-labels.js";
import * as ownership from "../src/label-ownership.js";
import { followNetLabels } from "../src/net-label-seat.js";
import { repairObjectNetLabelOwnershipV2 } from "../src/v2/label-repair.js";
import { preserveDraftingInterfaces } from "../src/drafting-interface.js";
import * as transactions from "../src/transaction.js";
import { compileCircuitV2 } from "../src/v2/motif-compiler.js";
import { connect, makePart, type Part } from "../src/v2/topology-graph.js";
import { constraints } from "../src/v2/topology-constraints.js";
import { preserveNotes } from "../src/v2/topology-notes.js";
import { circuit } from "./document-fixture.js";

const resolver = createProjectSymbolResolver(
  createEmptyProject("guards", "Guards"),
  builtInSymbols,
);

function framed(offset: number, gap: number) {
  const doc = circuit(
    { a: "port", b: "port" },
    { upper: ["a.P"], lower: ["b.P"] },
  );
  doc.netlist = {
    name: "frame",
    formalParameters: [],
    terminals: ["upper", "lower"].map((netId, i) => ({
      id: "pin-" + netId,
      name: netId,
      netId,
      direction: "passive" as const,
      interfaceInstanceIds: [i ? "b" : "a"],
    })),
  };
  const center = { x: offset + gap, y: 0 };
  doc.drafting = {
    objects: [
      {
        id: "frame",
        kind: "rectangle",
        locked: false,
        zIndex: 0,
        anchor: { kind: "free", position: center },
        center,
        width: 80,
        height: 80,
        rotation: 0,
        lineStyle: "solid",
      },
    ],
  };
  for (const [i, instance] of doc.instances.entries()) {
    const y = i ? 20 : -20;
    const netId = i ? "lower" : "upper";
    instance.placement = placement(offset - 150, y);
    const junctionId = "end-" + netId;
    doc.junctions.push({
      id: junctionId,
      netId,
      position: { x: offset - 40, y },
      role: "route-anchor",
    });
    doc.routes.push(
      createRoutePath({
        id: "stub-" + netId,
        netId,
        start: { kind: "terminal", instanceId: instance.id, pinName: "P" },
        end: { kind: "junction", junctionId },
        bends: [],
        modes: ["manual"],
      }),
    );
  }
  return doc;
}

it("matches open wire ends to the source frame after any local caption translation", () => {
  const source = framed(0, 0);
  const prior = framed(100, 0);
  const notes = preserveNotes(prior, resolver, source);
  expect(notes.readable(framed(130, 0))).toBe(true);
  expect(notes.readable(framed(100, 10))).toBe(false);
  // Even if the working drawing was already separated, the source is authoritative.
  const detached = framed(100, 10);
  expect(preserveNotes(detached, resolver, source).readable(detached)).toBe(
    false,
  );
});

it.each([1, 2])(
  "stops a failed joint seat without starting a new preview after replay %i",
  (limit) => {
    const doc = framed(0, 0);
    const groups = draftingGroups(doc, resolver);
    expect(groups[0]?.owner).toBeDefined();
    const base = { edits: [], diagnostics: [], groups: [] };
    const trial = {
      ...base,
      edits: [
        {
          kind: "move_instance" as const,
          instanceId: "missing",
          position: { x: 0, y: 10 },
        },
      ],
    };
    const preview = vi.spyOn(transactions, "preview");
    try {
      const result = followDraftingGroups(
        doc,
        resolver,
        base,
        trial,
        groups,
        undefined,
        () => preview.mock.calls.length >= limit,
      );
      expect(result).toBe(base);
      expect(preview).toHaveBeenCalledTimes(limit);
    } finally {
      preview.mockRestore();
    }
  },
);

it("protects the same centred T when its stem reaches another junction on that net", () => {
  const doc = circuit(
    { a: "resistor", b: "resistor", c: "resistor", d: "resistor" },
    { bus: ["a.1", "b.1", "c.1", "d.1"] },
  );
  const compiled = compileCircuitV2(doc, resolver, { engine: "v2" });
  if ("error" in compiled) throw Error(compiled.error.message);
  const ir = compiled;
  function layout(upper: number, lower: number, shift: number) {
    const top = { x: shift, y: 0 },
      bottom = { x: shift, y: 200 };
    const parts = new Map<string, Part>();
    const lines = [[top, bottom]];
    for (const [id, node, dx] of [
      ["a", top, -100],
      ["b", top, upper],
      ["c", bottom, -100],
      ["d", bottom, lower],
    ] as const) {
      const instance = ir.instances.get(id);
      if (!instance) throw Error("Missing resistor");
      const pin = makePart(instance, placement(0, 0))?.pins.get("1");
      if (!pin) throw Error("Missing pin");
      const end = { x: node.x + dx, y: node.y };
      const part = makePart(instance, placement(end.x - pin.x, end.y - pin.y));
      if (!part) throw Error("Missing placed resistor");
      parts.set(id, part);
      lines.push([node, end]);
    }
    const graph = connect(ir, parts, [
      {
        netId: "bus",
        polylines: lines,
        junctions: [top, bottom],
        octilinear: [],
      },
    ]);
    if (!graph) throw Error("Missing two-tap tree");
    return graph;
  }
  const before = layout(100, 130, 0);
  const guards = constraints(
    ir,
    before,
    {
      tag: "tee",
      placements: new Map([...before.parts].map(([id, p]) => [id, p.at])),
      addedMarkers: [],
      reservedLabelBoxes: [],
      proxyEnergy: 0,
    },
    resolver,
  );
  expect(guards.leads(layout(100, 130, 70))).toBe(true);
  expect(guards.leads(layout(100, 100, 0))).toBe(true);
  expect(guards.leads(layout(130, 100, 0))).toBe(false);
});

function ownedFrame() {
  const doc = circuit({ gain: "resistor" }, {});
  const [gain] = doc.instances;
  if (!gain) throw Error("Missing device");
  gain.placement = placement(0, 0);
  const center = { x: 40, y: 0 };
  doc.drafting = {
    objects: [
      {
        id: "frame",
        kind: "rectangle",
        locked: false,
        zIndex: 0,
        anchor: { kind: "free", position: center },
        center,
        width: 40,
        height: 40,
        rotation: 0,
        lineStyle: "solid",
      },
    ],
  };
  return doc;
}

it("does not start the replay partition if the source partition uses the reserve", () => {
  const doc = ownedFrame();
  const groups = draftingGroups(doc, resolver);
  const base = { edits: [], diagnostics: [], groups: [] };
  const partition = vi.spyOn(transactions, "terminalPartition");
  try {
    const result = followDraftingGroups(
      doc,
      resolver,
      base,
      structuredClone(base),
      groups,
      undefined,
      () => partition.mock.calls.length > 0,
    );
    expect(result).toBe(base);
    expect(partition).toHaveBeenCalledTimes(1);
    expect(partition.mock.calls[0]?.[0]).toBe(doc);
  } finally {
    partition.mockRestore();
  }
});

it.each([0, 1])(
  "stops after the fallback comparison and %i ownership checks",
  (limit) => {
    const doc = ownedFrame();
    const groups = draftingGroups(doc, resolver);
    expect(groups[0]?.owner).toBeDefined();
    const base = { edits: [], diagnostics: [], groups: [] };
    const count = vi.spyOn(drafting, "draftingGroups");
    const comparison = vi
      .spyOn(refinement, "compareRuns")
      .mockImplementation(() => {
        // Exclude drafting reads that precede the ownership tie-break.
        count.mockClear();
        return 1;
      });
    try {
      const result = followDraftingGroups(
        doc,
        resolver,
        base,
        structuredClone(base),
        groups,
        undefined,
        () =>
          comparison.mock.calls.length >= 2 && count.mock.calls.length >= limit,
      );
      expect(result).toBe(base);
      expect(comparison).toHaveBeenCalledTimes(2);
      expect(count).toHaveBeenCalledTimes(limit);
    } finally {
      count.mockRestore();
      comparison.mockRestore();
    }
  },
);

it("stops between the frame replay and the R161 interface check", () => {
  const doc = framed(0, 0);
  const candidate = {
    edits: [{ kind: "remove_route_geometry" as const, routeId: "stub-upper" }],
    groups: [],
    diagnostics: [],
  };
  expect(
    preserveDraftingInterfaces(doc, resolver, candidate).diagnostics[0]?.code,
  ).toBe("AUTO_LAYOUT_DRAFTING_INTERFACE_UNSUPPORTED");
  const replay = vi.spyOn(transactions, "preview");
  try {
    const result = preserveDraftingInterfaces(
      doc,
      resolver,
      candidate,
      () => replay.mock.calls.length > 0,
    );
    expect(replay).toHaveBeenCalledTimes(1);
    expect(result).toBe(candidate);
  } finally {
    replay.mockRestore();
  }
});

it("stops before reading trial label ownership when the source read uses the reserve", () => {
  const doc = ownedFrame();
  const base = { edits: [], groups: [], diagnostics: [] };
  const owners = vi.spyOn(ownership, "createLabelOwnership");
  try {
    expect(
      repairObjectNetLabelOwnershipV2(
        doc,
        doc,
        resolver,
        base,
        new Set(),
        () => owners.mock.calls.length > 0,
      ),
    ).toBe(base);
    expect(owners).toHaveBeenCalledTimes(1);
  } finally {
    owners.mockRestore();
  }
});

it.each([0, 1])(
  "stops net-label repair after the source read and %i topology projections",
  (limit) => {
    const doc = framed(0, 0);
    const label = {
      id: "name",
      kind: "net-label" as const,
      netId: "upper",
      binding: { kind: "net-name" as const, netId: "upper" },
      anchor: { kind: "free" as const, position: { x: -100, y: -28 } },
      alignment: "start" as const,
      rotation: 0 as const,
      locked: false,
    };
    doc.annotations.push(label);
    doc.connectivityEvidence.push({
      id: "claim",
      kind: "name-claim",
      name: "OUT",
      netId: "upper",
      scope: "local",
      owner: { kind: "net-label", annotationId: label.id },
    });
    const candidate = {
      edits: [
        {
          kind: "upsert_schematic_annotation" as const,
          annotation: {
            ...label,
            anchor: { ...label.anchor, position: { x: -100, y: 180 } },
          },
        },
      ],
      groups: [],
      diagnostics: [],
    };
    const tx = transactions.preview(doc, resolver, candidate.edits);
    if (!tx.ok) throw Error(JSON.stringify(tx.diagnostics));
    expect(
      ownership.labelOwnership(tx.document, resolver).length,
    ).toBeGreaterThan(0);
    const before = structuredClone(candidate);
    const read = ownership.createLabelOwnership;
    const projection = vi.spyOn(derived, "deriveElectricalTopologyProjection");
    let ready = false;
    const owners = vi
      .spyOn(ownership, "createLabelOwnership")
      .mockImplementation((...args) => {
        const value = read(...args);
        if (args[0] === doc) {
          projection.mockClear();
          ready = true;
        }
        return value;
      });
    try {
      const result = followNetLabels(
        doc,
        resolver,
        candidate,
        {},
        () => ready && projection.mock.calls.length >= limit,
      );
      expect(ready).toBe(true);
      expect(result).toEqual(before);
      expect(projection).toHaveBeenCalledTimes(limit);
    } finally {
      owners.mockRestore();
      projection.mockRestore();
    }
  },
);

it("stops after classifying nets before computing the marker rail layout", () => {
  const doc = ownedFrame();
  const classify = vi.spyOn(roles, "classifyNets");
  const rails = vi.spyOn(deviceRoles, "deriveEffectiveRails");
  try {
    const result = polishMarkerPositionsV2(
      doc,
      doc,
      doc,
      resolver,
      [],
      [],
      new Set(),
      undefined,
      () => classify.mock.calls.length > 0,
    );
    expect(result.document).toBe(doc);
    expect(result.edits).toEqual([]);
    expect(classify).toHaveBeenCalledTimes(1);
    expect(rails).not.toHaveBeenCalled();
  } finally {
    rails.mockRestore();
    classify.mockRestore();
  }
});

it("stops before the second contact query when locating free drafting text", () => {
  const doc = ownedFrame();
  doc.drafting = {
    objects: [
      {
        id: "text",
        kind: "text",
        zIndex: 0,
        locked: false,
        rotation: 0,
        alignment: "middle",
        typographyToken: "label",
        content: { runs: [{ kind: "text", value: "A" }] },
        anchor: { kind: "free", position: { x: 24, y: 0 } },
      },
    ],
  };
  const candidate = {
    edits: [
      {
        kind: "move_instance" as const,
        instanceId: "gain",
        position: { x: 100, y: 0 },
      },
    ],
    diagnostics: [],
    groups: [],
  };
  const contacts = vi.spyOn(derived, "deriveDocumentContactEvidence");
  try {
    const result = followDraftingLabels(
      doc,
      resolver,
      candidate,
      undefined,
      () => contacts.mock.calls.length > 0,
    );
    expect(result).toBe(candidate);
    expect(contacts).toHaveBeenCalledTimes(1);
  } finally {
    contacts.mockRestore();
  }
});

it("does not start a drafting audit after grouping uses the reserve", () => {
  const doc = ownedFrame();
  const groups = vi.spyOn(drafting, "draftingGroups");
  const routing = vi.spyOn(audit, "auditRouting");
  try {
    const notes = preserveNotes(
      doc,
      resolver,
      doc,
      () => groups.mock.calls.length > 0,
    );
    expect(notes.readable(doc)).toBe(false);
    expect(groups).toHaveBeenCalledTimes(1);
    expect(routing).not.toHaveBeenCalled();
  } finally {
    routing.mockRestore();
    groups.mockRestore();
  }
});

it.each(["visual", "clearance"] as const)(
  "does not scan a second drawing if the first %s scan exhausts the reserve",
  (phase) => {
    const before = ownedFrame();
    const after = structuredClone(before);
    const visual = vi.spyOn(derived, "diagnoseVisualQuality");
    const clearance = vi.spyOn(derived, "diagnoseLabelClearance");
    try {
      const stop = () =>
        (phase === "visual" ? visual : clearance).mock.calls.length > 0;
      expect(
        checkedDrawing(before, after, before, resolver, stop, "v2-reroute"),
      ).toBeUndefined();
      expect(visual).toHaveBeenCalledTimes(1);
      expect(clearance).toHaveBeenCalledTimes(phase === "visual" ? 0 : 1);
      expect(readabilityRegressed(before, after, resolver)).toBe(false);
      expect(clearance).toHaveBeenCalledTimes(2);
    } finally {
      visual.mockRestore();
      clearance.mockRestore();
    }
  },
);

function namedDevice() {
  const doc = ownedFrame();
  doc.annotations.push({
    id: "name",
    kind: "instance-label",
    rotation: 0,
    alignment: "middle",
    locked: false,
    anchor: {
      kind: "object",
      objectId: "gain",
      localOffset: { x: -24, y: 0 },
      fallbackPosition: { x: -24, y: 0 },
    },
    content: { runs: [{ kind: "text", value: "R1" }] },
  });
  return doc;
}

it("does not cache incomplete label readings as a successful match", () => {
  const before = namedDevice(),
    after = structuredClone(before);
  const context = vi.spyOn(derived, "createLabelClearanceContext");
  try {
    reusePlanning(() => {
      const stop = () => context.mock.calls.length > 0;
      expect(
        compareLabelReadings(before, after, resolver, stop),
      ).toBeUndefined();
      expect(context).toHaveBeenCalledTimes(1);
      expect(compareLabelReadings(before, after, resolver)).toBe("same");
      expect(context).toHaveBeenCalledTimes(3);
      expect(compareLabelReadings(before, after, resolver)).toBe("same");
      expect(context).toHaveBeenCalledTimes(3);
    });
  } finally {
    context.mockRestore();
  }
});

it("interrupts caption repair before creating a second label context", () => {
  const before = namedDevice(),
    after = structuredClone(before);
  const result = { edits: [], diagnostics: [], groups: [] };
  const context = vi.spyOn(derived, "createLabelClearanceContext");
  try {
    const stop = () => context.mock.calls.length > 0;
    expect(
      clearCaptions(before, before, { result, final: after }, resolver, stop),
    ).toBeUndefined();
    expect(context).toHaveBeenCalledTimes(1);
  } finally {
    context.mockRestore();
  }
});

it("stops R184 before grouping captions if the clearance query consumes the reserve", () => {
  const doc = ownedFrame();
  doc.drafting = {
    objects: [
      {
        id: "text",
        kind: "text",
        zIndex: 0,
        locked: false,
        rotation: 0,
        alignment: "middle",
        typographyToken: "label",
        content: { runs: [{ kind: "text", value: "A" }] },
        anchor: { kind: "free", position: { x: 24, y: 0 } },
      },
    ],
  };
  const result = {
    edits: [
      {
        kind: "move_instance" as const,
        instanceId: "gain",
        position: { x: 100, y: 0 },
      },
    ],
    diagnostics: [],
    groups: [],
  };
  const replay = transactions.preview(doc, resolver, result.edits);
  if (!replay.ok) throw Error("Drawing did not replay");
  const drawing = { result, final: replay.document };
  const context = vi.spyOn(derived, "createLabelClearanceContext");
  const groups = vi.spyOn(drafting, "draftingGroups");
  try {
    const stop = () => context.mock.calls.length > 0;
    expect(clearDraftingEdges(doc, resolver, drawing, stop, doc, 0)).toBe(
      drawing,
    );
    expect(context).toHaveBeenCalledTimes(1);
    expect(groups).not.toHaveBeenCalled();
  } finally {
    context.mockRestore();
    groups.mockRestore();
  }
});

it("retains only complete clearance scans in the planning cache", () => {
  const doc = ownedFrame();
  reusePlanning(() => {
    expect(tightGaps(doc, resolver, () => true)).toBeUndefined();
    expect(tightGaps(doc, resolver, () => false)).toBeInstanceOf(Map);
  });
});
