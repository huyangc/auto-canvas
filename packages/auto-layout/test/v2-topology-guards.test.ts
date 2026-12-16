import { createEmptyProject, createRoutePath, routeEnd } from "@icm/model";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { expect, it, vi } from "vitest";
import { draftingGroups } from "../src/drafting-groups.js";
import { followDraftingGroups } from "../src/follow-drafting-groups.js";
import * as geometry from "../src/geometry.js";
import * as engine from "@icm/edit-engine";
import { routeVisibleBulkConnections } from "../src/route.js";
import * as aligned from "../src/aligned-moves.js";
import {
  anchorsFollow,
  applyChannelMove,
  channelGeometry,
  closeChannels,
} from "../src/channel-compaction.js";
import { packBranchesV2 } from "../src/v2/branch-packing.js";
import { shortenLeads } from "../src/leading-edge.js";
import { placement } from "../src/geometry.js";
import * as drafting from "../src/drafting-groups.js";
import { emptyChoices } from "../src/layout-choices.js";
import * as scoring from "../src/routed-search-score.js";
import * as refinement from "../src/refine.js";
import {
  createLabelClearanceContext,
  deriveElectricalTopologyProjection,
} from "@icm/derived";
import * as derived from "@icm/derived";
import { reusePlanning } from "../src/planning-reuse.js";
import { readabilityRegressed } from "../src/readability.js";
import * as labelGeometry from "../src/drawing-labels.js";
import { clearCaptions } from "../src/v2/topology-captions.js";
import { checkedDrawing, tightGaps } from "../src/drawing-guards.js";
import {
  captionLines,
  captionGuides,
  compareLabelReadings,
} from "../src/drawing-labels.js";
import { clearDraftingEdges } from "../src/clear-drafting-edges.js";
import * as audit from "../src/routing-audit.js";
import * as roles from "../src/net-roles.js";
import * as deviceRoles from "../src/v2/energy-device-roles.js";
import { polishMarkerPositionsV2 } from "../src/v2/marker-polish.js";
import { followDraftingLabels } from "../src/follow-drafting-labels.js";
import { createLabelOwnership } from "../src/label-ownership.js";
import * as ownership from "../src/label-ownership.js";
import { alignCaptionLines } from "../src/caption-lines.js";
import { clearStruckLabels } from "../src/clear-struck-labels.js";
import { separateLabels } from "../src/separate-labels.js";
import { seatLabels } from "../src/seat-labels.js";
import { drawnSeatWriter, followNetLabels } from "../src/net-label-seat.js";
import { repairObjectNetLabelOwnershipV2 } from "../src/v2/label-repair.js";
import {
  detachedDraftingInterfaces,
  preserveDraftingInterfaces,
} from "../src/drafting-interface.js";
import * as netLabels from "../src/net-label-seat.js";
import * as transactions from "../src/transaction.js";
import { compileCircuitV2 } from "../src/v2/motif-compiler.js";
import {
  comparable,
  connect,
  makePart,
  type Part,
} from "../src/v2/topology-graph.js";
import { constraints } from "../src/v2/topology-constraints.js";
import { preserveNotes } from "../src/v2/topology-notes.js";
import { checkGate0Integrity, planAutoLayout } from "../src/index.js";
import { measureWireIntegrityV2 } from "../src/v2/energy-symbol-ink.js";
import { checkTrialGate0V2 } from "../src/v2/energy.js";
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
  const { doc } = displacedNetLabel();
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

function displacedNetLabel() {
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
  return { doc, candidate };
}

it.each([0, 1])(
  "stops net-label repair after the source read and %i topology projections",
  (limit) => {
    const { doc, candidate } = displacedNetLabel();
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

function freeDraftingText(x = 24) {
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
        anchor: { kind: "free", position: { x, y: 0 } },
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
  return { doc, candidate };
}

it("stops before the second contact query when locating free drafting text", () => {
  const { doc, candidate } = freeDraftingText();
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

it.each([1, 2, 3, 4, 5])(
  "interrupts the drafting comparison after scan %i and retries incomplete counts",
  (limit) => {
    const a = {
      final: ownedFrame(),
      result: { edits: [], diagnostics: [], groups: [] },
      choices: emptyChoices(),
    };
    const b = structuredClone(a);
    const pins = vi.spyOn(audit, "floatingPins");
    const missing = vi.spyOn(audit, "missingConnections");
    const score = vi.fn(() => 0);
    try {
      reusePlanning(() => {
        const scans = () =>
          pins.mock.calls.length +
          missing.mock.calls.length +
          score.mock.calls.length;
        const comparison = refinement.compareRuns(
          a,
          b,
          resolver,
          score,
          () => scans() >= limit,
        );
        expect(scans()).toBe(limit);
        expect(comparison).toBeUndefined();
        // Completed counts survive a retry, a lone pin read does not.
        expect(refinement.compareRuns(a, b, resolver, score)).toBe(0);
        expect(pins).toHaveBeenCalledTimes(limit === 1 || limit === 3 ? 3 : 2);
        expect(missing).toHaveBeenCalledTimes(2);
      });
    } finally {
      missing.mockRestore();
      pins.mockRestore();
    }
  },
);

it("does not score the reference after the drafting candidate uses the reserve", () => {
  const doc = ownedFrame();
  const groups = draftingGroups(doc, resolver);
  const base = { edits: [], diagnostics: [], groups: [] };
  const score = vi.spyOn(scoring, "calibratedScore");
  try {
    const result = followDraftingGroups(
      doc,
      resolver,
      base,
      structuredClone(base),
      groups,
      undefined,
      () => score.mock.calls.length > 0,
    );
    expect(result).toBe(base);
    expect(score).toHaveBeenCalledTimes(1);
  } finally {
    score.mockRestore();
  }
});

it.each(["groups", "bounds", "pins"] as const)(
  "stops before the next channel query when reading %s uses the reserve",
  (step) => {
    const doc = namedDevice();
    const rigid = vi.spyOn(aligned, "rigidDevices");
    const bodies = vi.spyOn(derived, "visibleInstanceBounds");
    const pins = vi.spyOn(geometry, "pinPoints");
    const ctx = vi.spyOn(derived, "createLabelClearanceContext");
    try {
      const stop = () =>
        ({ groups: rigid, bounds: bodies, pins })[step].mock.calls.length > 0;
      const result = { edits: [], groups: [], diagnostics: [] };
      const observed = channelGeometry({ final: doc, result }, resolver, stop);
      expect(ctx).not.toHaveBeenCalled();
      expect(rigid).toHaveBeenCalledTimes(1);
      expect(bodies).toHaveBeenCalledTimes(step === "groups" ? 0 : 1);
      expect(pins).toHaveBeenCalledTimes(step === "pins" ? 1 : 0);
      expect(observed).toBeUndefined();
    } finally {
      ctx.mockRestore();
      pins.mockRestore();
      bodies.mockRestore();
      rigid.mockRestore();
    }
  },
);

it("checks the reserve between old and new routing geometry for a route anchor", () => {
  const before = framed(0, 0);
  const wire = before.routes[0],
    leg = wire?.legs[0];
  const name = namedDevice().annotations[0];
  if (!name || !wire || !leg) throw Error("Missing route or annotation");
  before.annotations.push({
    ...name,
    anchor: {
      kind: "route",
      routeId: wire.id,
      legId: leg.id,
      t: 0.5,
      normalOffset: 0,
      direction: "forward",
      orientation: "horizontal",
      fallbackPosition: { x: -80, y: -20 },
    },
  });
  const after = structuredClone(before);
  expect(anchorsFollow(before, after, resolver)).toBe(true);
  const routes = vi.spyOn(derived, "resolveDocumentRoutingGeometry");
  try {
    const valid = anchorsFollow(
      before,
      after,
      resolver,
      () => routes.mock.calls.length > 0,
    );
    expect(routes).toHaveBeenCalledTimes(1);
    expect(valid).toBe(false);
  } finally {
    routes.mockRestore();
  }
});

it("does not start a packed replay when preparing notes uses the reserve", () => {
  const doc = ownedFrame();
  const result = { edits: [], groups: [], diagnostics: [] };
  const drawing = { final: doc, result };
  const tx = vi.spyOn(transactions, "replayEdits");
  try {
    const compact = applyChannelMove(
      doc,
      resolver,
      drawing,
      () => true,
      doc,
      { move: (p) => p, paths: new Map(), labels: undefined },
      undefined,
      { edits: [], matches: () => true },
    );
    expect(tx).not.toHaveBeenCalled();
    expect(compact).toBe(drawing);
  } finally {
    tx.mockRestore();
  }
});

it("stops lead shortening before auditing a drawing when the bounds use the reserve", () => {
  const doc = framed(0, 0);
  delete doc.drafting;
  const wire = doc.routes[0];
  if (!wire) throw Error("Missing wire");
  const result = {
    edits: [{ kind: "set_route_path" as const, route: wire }],
    groups: [],
    diagnostics: [],
  };
  const drawing = { final: doc, result };
  const bounds = vi.spyOn(geometry, "enclosingBox");
  const check = vi.spyOn(audit, "auditWithPairs");
  try {
    const next = shortenLeads(
      doc,
      resolver,
      drawing,
      () => bounds.mock.calls.length > 0,
      doc,
      0,
      "R185",
    );
    expect(bounds).toHaveBeenCalledTimes(1);
    expect(check).not.toHaveBeenCalled();
    expect(next).toBe(drawing);
  } finally {
    check.mockRestore();
    bounds.mockRestore();
  }
});

function bodyPair() {
  const doc = circuit(
    { left: "nmos", right: "nmos", gnd: "ground" },
    {
      leftSource: ["left.S", "left.B"],
      rightSource: ["right.S", "right.B"],
      ground: ["gnd.0"],
    },
  );
  doc.mosBulkDefaults = { nmosNetId: "ground" };
  for (const [i, instance] of doc.instances.entries()) {
    instance.placement = placement(240 * i, 0);
    if (instance.symbolId === "nmos")
      instance.symbolVariantId = "textbook-3terminal";
  }
  return doc;
}

it("retains both restored body wires without a trial deadline", () => {
  const doc = bodyPair();
  const leads = routeVisibleBulkConnections(
    doc,
    doc,
    resolver,
    new Set(["left", "right"]),
  );
  expect(leads.routed.map((r) => r.pin.instanceId)).toEqual(["left", "right"]);
  expect(leads.unrouted).toEqual([]);
  expect(leads.edits.length).toBeGreaterThan(0);
});

it.each(["membership", "route", "preview", "audit"] as const)(
  "halts body lead recovery after the first %s read",
  (step) => {
    const doc = bodyPair();
    const snapshot = structuredClone(doc);
    const membership = vi.spyOn(derived, "deriveElectricalTopologyProjection");
    const route = vi.spyOn(engine, "planWireBatch");
    const preview = vi.spyOn(transactions, "preview");
    const check = vi.spyOn(audit, "auditWithPairs");
    try {
      const stop = () =>
        ({ membership, route, preview, audit: check })[step].mock.calls.length >
        0;
      const leads = routeVisibleBulkConnections(
        doc,
        doc,
        resolver,
        new Set(["left", "right"]),
        stop,
      );
      expect(stop()).toBe(true);
      expect(route).toHaveBeenCalledTimes(step === "membership" ? 0 : 1);
      expect(preview).toHaveBeenCalledTimes(
        step === "preview" || step === "audit" ? 1 : 0,
      );
      expect(check).toHaveBeenCalledTimes(step === "audit" ? 1 : 0);
      expect(leads).toBeUndefined();
      expect(doc).toEqual(snapshot);
    } finally {
      check.mockRestore();
      preview.mockRestore();
      route.mockRestore();
      membership.mockRestore();
    }
  },
);

it.each([1, 2])(
  "stops ordering conflicts when clearance read %i consumes the reserve",
  (limit) => {
    const doc = circuit({ a: "resistor", b: "resistor", c: "resistor" }, {});
    for (const [i, part] of doc.instances.entries()) {
      part.placement = placement(i * 100, 0);
      doc.annotations.push({
        id: "label-" + part.id,
        kind: "instance-label",
        rotation: 0,
        alignment: "middle",
        locked: false,
        anchor: {
          kind: "object",
          objectId: part.id,
          localOffset: { x: 20, y: 0 },
          fallbackPosition: { x: 20 + i * 100, y: 0 },
        },
        content: { runs: [{ kind: "text", value: part.id }] },
      });
    }
    const original = structuredClone(doc);
    const scene = createLabelClearanceContext(doc, resolver);
    const clearance = vi.spyOn(scene, "findingsAt");
    const context = vi
      .spyOn(derived, "createLabelClearanceContext")
      .mockReturnValue(scene);
    try {
      const stop = () => clearance.mock.calls.length >= limit;
      expect(
        seatLabels(doc, resolver, new Set(["a", "b", "c"]), undefined, stop),
      ).toEqual([]);
      expect(clearance).toHaveBeenCalledTimes(limit);
      expect(doc).toEqual(original);
    } finally {
      context.mockRestore();
      clearance.mockRestore();
    }
  },
);

it.each([1, 2, 3])(
  "stops inside a rigid drafting group after clearance query %i",
  (limit) => {
    const doc = ownedFrame();
    const frame = doc.drafting?.objects[0];
    if (frame?.kind !== "rectangle") throw Error("Missing frame");
    const center = { x: frame.center.x + 40, y: frame.center.y };
    doc.drafting!.objects.push({
      ...frame,
      id: "adjacent",
      center,
      anchor: { kind: "free", position: center },
    });
    const groups = draftingGroups(doc, resolver);
    expect(groups).toHaveLength(1);
    expect(groups[0]?.objects).toHaveLength(2);
    const ctx = createLabelClearanceContext(
      { ...doc, drafting: { objects: [] } },
      resolver,
    );
    const hits = vi.spyOn(ctx, "conflictsAt");
    const dots = vi.spyOn(ctx, "dotsAt");
    const context = vi
      .spyOn(derived, "createLabelClearanceContext")
      .mockReturnValue(ctx);
    const base = { edits: [], diagnostics: [], groups: [] };
    const candidate = structuredClone(base);
    const original = structuredClone(doc);
    const finish = vi.fn(() => candidate);
    try {
      const stop = () =>
        hits.mock.calls.length + dots.mock.calls.length >= limit;
      expect(
        followDraftingGroups(
          doc,
          resolver,
          base,
          candidate,
          groups,
          finish,
          stop,
        ),
      ).toBe(base);
      expect(hits).toHaveBeenCalledTimes(Math.ceil(limit / 2));
      expect(dots).toHaveBeenCalledTimes(Math.floor(limit / 2));
      expect(context).toHaveBeenCalledTimes(1);
      expect(finish).not.toHaveBeenCalled();
      expect(candidate).toEqual(base);
      expect(doc).toEqual(original);
    } finally {
      context.mockRestore();
      hits.mockRestore();
      dots.mockRestore();
    }
  },
);

it.each(["findings", "ink"] as const)(
  "stops a caption comparison after the %s read and recomputes on retry",
  (stage) => {
    const doc = namedDevice(),
      next = structuredClone(doc);
    const ctx = createLabelClearanceContext(doc, resolver);
    const findings = vi.spyOn(ctx, "findingsAt");
    const ink = vi.spyOn(ctx, "wireInkAt");
    const line = vi.spyOn(ctx, "drawnCrossings");
    const context = vi
      .spyOn(derived, "createLabelClearanceContext")
      .mockReturnValueOnce(ctx);
    try {
      reusePlanning(() => {
        const stop = () =>
          (stage === "ink" ? ink : findings).mock.calls.length > 0;
        expect(compareLabelReadings(doc, next, resolver, stop)).toBeUndefined();
        expect(findings).toHaveBeenCalledTimes(1);
        expect(ink).toHaveBeenCalledTimes(stage === "ink" ? 1 : 0);
        expect(line).not.toHaveBeenCalled();
        expect(compareLabelReadings(doc, next, resolver)).toBe("same");
        expect(context).toHaveBeenCalledTimes(3);
      });
    } finally {
      context.mockRestore();
      findings.mockRestore();
      ink.mockRestore();
      line.mockRestore();
    }
  },
);

it("stops marker validation between annotations in one drawing", () => {
  const doc = namedDevice();
  doc.instances.push({
    id: "marker",
    symbolId: "ground",
    placement: placement(200, 200),
  });
  const name = doc.annotations[0];
  if (!name) throw Error("Missing label");
  doc.annotations.push({
    ...name,
    id: "other",
    anchor: {
      kind: "object",
      objectId: "gain",
      localOffset: { x: -24, y: 40 },
      fallbackPosition: { x: -24, y: 40 },
    },
  });
  const probe = {
    markerId: "marker",
    anchor: { kind: "instance" as const, id: "gain" },
    offset: { x: 300, y: 200 },
  };
  const ctx = createLabelClearanceContext(doc, resolver);
  expect(ctx.visible).toHaveLength(2);
  const struck = vi.spyOn(ctx, "struckAt");
  const context = vi
    .spyOn(derived, "createLabelClearanceContext")
    .mockReturnValue(ctx);
  try {
    const result = polishMarkerPositionsV2(
      doc,
      doc,
      doc,
      resolver,
      [],
      [probe],
      new Set(),
      undefined,
      () => struck.mock.calls.length > 0,
    );
    expect(struck).toHaveBeenCalledTimes(1);
    expect(result.edits).toEqual([]);
    expect(result.document).toBe(doc);
  } finally {
    context.mockRestore();
    struck.mockRestore();
  }
});

it.each(["separation", "struck labels", "caption lines"] as const)(
  "discards %s without querying more labels after the first collision read",
  (pass) => {
    const doc = circuit({ a: "resistor", b: "resistor" }, {});
    for (const [i, instance] of doc.instances.entries()) {
      const y = i * 200;
      instance.placement = placement(0, y);
      doc.annotations.push({
        id: "name-" + instance.id,
        kind: "instance-label",
        rotation: 0,
        alignment: "middle",
        locked: false,
        anchor: {
          kind: "object",
          objectId: instance.id,
          localOffset: { x: -40, y: 0 },
          fallbackPosition: { x: -40, y },
        },
        content: { runs: [{ kind: "text", value: "R" + i }] },
      });
    }
    const result = {
      edits: [
        {
          kind: "move_instance" as const,
          instanceId: "b",
          position: { x: 0, y: 210 },
        },
      ],
      diagnostics: [],
      groups: [],
    };
    const replay = transactions.preview(doc, resolver, result.edits);
    if (!replay.ok) throw Error("Labels did not replay");
    const drawing = { result, final: replay.document };
    const original = structuredClone(result);
    const ctx = createLabelClearanceContext(drawing.final, resolver);
    const first = vi.spyOn(ctx, "overlapsAt");
    const findings = vi.spyOn(ctx, "findingsAt");
    const struck = vi.spyOn(ctx, "struckAt");
    const ink = vi.spyOn(ctx, "wireInkAt");
    const crossing = vi.spyOn(ctx, "drawnCrossings");
    const context = vi
      .spyOn(derived, "createLabelClearanceContext")
      .mockReturnValue(ctx);
    try {
      const stop = () =>
        first.mock.calls.length + findings.mock.calls.length > 0;
      if (pass === "separation") {
        expect(
          separateLabels(doc, resolver, result, {}, true, true, stop),
        ).toBe(result);
      } else {
        const run =
          pass === "struck labels" ? clearStruckLabels : alignCaptionLines;
        expect(run(doc, resolver, drawing, stop, doc, 0)).toBe(drawing);
      }
      expect(first.mock.calls.length + findings.mock.calls.length).toBe(1);
      expect(struck).not.toHaveBeenCalled();
      expect(ink).not.toHaveBeenCalled();
      expect(crossing).not.toHaveBeenCalled();
      expect(result).toEqual(original);
    } finally {
      context.mockRestore();
      first.mockRestore();
      findings.mockRestore();
      struck.mockRestore();
      ink.mockRestore();
      crossing.mockRestore();
    }
  },
);

it.each(["measure", "strike"] as const)(
  "stops before trying power label offsets when the %s check used the reserve",
  (phase) => {
    const doc = ownedFrame();
    doc.nets.push({
      id: "supply",
      terminals: [{ instanceId: "gain", pinName: "1" }],
    });
    doc.annotations.push({
      id: "power",
      kind: "power-label",
      netId: "supply",
      locked: false,
      alignment: "middle",
      rotation: 0,
      anchor: { kind: "free", position: { x: 0, y: 0 } },
      content: { runs: [{ kind: "text", value: "VDD" }] },
    });
    const ctx = createLabelClearanceContext(doc, resolver);
    const label = ctx.visible[0];
    if (!label) throw Error("Missing power label");
    expect(ctx.struckAt(ctx.measure(label).inkBounds, label.id)).toContain(
      "gain",
    );
    const measured = vi.spyOn(ctx, "measure");
    const strikes = vi.spyOn(ctx, "struckAt");
    const clear = vi.spyOn(ctx, "clearAt");
    const context = vi
      .spyOn(derived, "createLabelClearanceContext")
      .mockReturnValue(ctx);
    const base = { edits: [], groups: [], diagnostics: [] };
    try {
      const stop = () =>
        (phase === "measure" ? measured : strikes).mock.calls.length > 0;
      expect(
        repairObjectNetLabelOwnershipV2(
          doc,
          doc,
          resolver,
          base,
          new Set(["supply"]),
          stop,
        ),
      ).toBe(base);
      expect(measured).toHaveBeenCalledTimes(1);
      expect(strikes).toHaveBeenCalledTimes(phase === "strike" ? 1 : 0);
      expect(clear).not.toHaveBeenCalled();
      expect(base.edits).toEqual([]);
    } finally {
      context.mockRestore();
      strikes.mockRestore();
      measured.mockRestore();
      clear.mockRestore();
    }
  },
);

it.each(["port", "port-filled"])(
  "checks the reserve after a clear %s label before scanning its net",
  (symbolId) => {
    const doc = framed(0, 0);
    const port = doc.instances[0];
    if (!port) throw Error("Missing port");
    port.symbolId = symbolId;
    doc.annotations.push({
      id: "name",
      kind: "net-label",
      netId: "upper",
      rotation: 0,
      locked: false,
      alignment: "middle",
      anchor: {
        kind: "object",
        objectId: port.id,
        localOffset: { x: 0, y: -60 },
        fallbackPosition: { x: -150, y: -80 },
      },
      content: { runs: [{ kind: "text", value: "input" }] },
    });
    const ctx = createLabelClearanceContext(doc, resolver);
    const label = ctx.visible[0];
    if (!label) throw Error("Missing net label");
    expect(ctx.clearAt(label)).toBe(true);
    const reader = createLabelOwnership(doc, resolver, ctx);
    const clear = vi.spyOn(ctx, "clearAt");
    const scan = vi.spyOn(reader, "flagAt");
    const context = vi
      .spyOn(derived, "createLabelClearanceContext")
      .mockReturnValue(ctx);
    const owners = vi
      .spyOn(ownership, "createLabelOwnership")
      .mockReturnValue(reader);
    const base = { edits: [], groups: [], diagnostics: [] };
    try {
      const stop = () => clear.mock.calls.length > 0;
      expect(
        repairObjectNetLabelOwnershipV2(
          doc,
          doc,
          resolver,
          base,
          new Set(),
          stop,
        ),
      ).toBe(base);
      expect(clear).toHaveBeenCalledTimes(1);
      expect(scan).not.toHaveBeenCalled();
      expect(base.edits).toEqual([]);
      repairObjectNetLabelOwnershipV2(doc, doc, resolver, base, new Set());
      expect(scan).toHaveBeenCalled();
    } finally {
      owners.mockRestore();
      context.mockRestore();
      clear.mockRestore();
      scan.mockRestore();
    }
  },
);

it.each(["ink", "dots"] as const)(
  "checks time after processing %s before the next drafting scan",
  (stage) => {
    const doc = framed(0, 0);
    const route = doc.routes[0];
    if (!route) throw Error("Missing wire");
    const ctx = createLabelClearanceContext(doc, resolver);
    let expired = false;
    // Expire when the caller reads a contact, after the query returned.
    const ink = vi.spyOn(ctx, "wireInkContactsAt").mockImplementation((box) => [
      {
        id: route.id,
        get bounds() {
          if (stage === "ink") expired = true;
          return box;
        },
      },
    ]);
    const dots = vi.spyOn(ctx, "dotContactsAt").mockImplementation((box) => ({
      ids: [route.id],
      points: [
        {
          netId: route.netId,
          endpoint: undefined,
          get point() {
            if (stage === "dots") expired = true;
            return { x: box.x, y: box.y };
          },
        },
      ],
    }));
    const conflicts = vi.spyOn(ctx, "conflictsAt");
    const context = vi
      .spyOn(derived, "createLabelClearanceContext")
      .mockReturnValueOnce(ctx);
    try {
      const original = structuredClone(doc);
      const check = preserveNotes(doc, resolver, doc, () => expired);
      expect(expired).toBe(true);
      expect(ink).toHaveBeenCalledTimes(1);
      expect(dots).toHaveBeenCalledTimes(stage === "ink" ? 0 : 1);
      expect(conflicts).not.toHaveBeenCalled();
      expect(check.readable(doc)).toBe(false);
      expect(doc).toEqual(original);
      expect(preserveNotes(doc, resolver).readable(doc)).toBe(true);
    } finally {
      context.mockRestore();
      conflicts.mockRestore();
      dots.mockRestore();
      ink.mockRestore();
    }
  },
);

it.each(["source", "trial"] as const)(
  "does not scan the logical net after the %s pin search runs out of time",
  (stage) => {
    const { doc, candidate } = displacedNetLabel();
    const prior = structuredClone(candidate);
    const read = ownership.createLabelOwnership;
    const calls: string[] = [];
    const owners = vi
      .spyOn(ownership, "createLabelOwnership")
      .mockImplementation((...args) => {
        const value = read(...args);
        if ((args[0] === doc) !== (stage === "source")) return value;
        return {
          ...value,
          ownPins: (id, box, logical) => {
            calls.push(logical ? "logical" : "base");
            // A named piece can have no visible pin of its own.
            return logical ? value.ownPins(id, box, true) : [];
          },
          nearestOwnKind: (id, box) => {
            calls.push("nearest");
            return value.nearestOwnKind(id, box);
          },
        };
      });
    try {
      const stop = () => calls.length > 0;
      expect(followNetLabels(doc, resolver, candidate, {}, stop)).toBe(
        candidate,
      );
      expect(calls).toEqual(["base"]);
      expect(candidate).toEqual(prior);
      calls.length = 0;
      followNetLabels(doc, resolver, structuredClone(candidate), {});
      expect(calls.slice(0, 2)).toEqual(["base", "logical"]);
    } finally {
      owners.mockRestore();
    }
  },
);

it("stops a free label repair between the pin and conductor scans", () => {
  const { doc, candidate } = displacedNetLabel();
  const next = transactions.preview(doc, resolver, candidate.edits);
  if (!next.ok) throw Error("Missing trial");
  const drawing = { final: next.document, result: candidate };
  const read = ownership.createLabelOwnership;
  let expired = false;
  let laterScans = 0;
  const owners = vi
    .spyOn(ownership, "createLabelOwnership")
    .mockImplementation((...args) => {
      const actual = read(...args);
      if (args[0] !== drawing.final) return actual;
      return {
        ...actual,
        ownPins: () => {
          expired = true;
          return [];
        },
        context: {
          ...actual.context,
          get routing() {
            if (expired) laterScans++;
            return actual.context.routing;
          },
        },
      };
    });
  try {
    expect(
      clearStruckLabels(doc, resolver, drawing, () => expired, doc, 0),
    ).toBe(drawing);
    expect(expired).toBe(true);
    expect(laterScans).toBe(0);
  } finally {
    owners.mockRestore();
  }
});

it("reports wire ink on a valid one-instance sheet without adding edits", () => {
  const doc = framed(0, -60);
  doc.instances.pop();
  doc.routes.pop();
  doc.junctions.pop();
  doc.nets.pop();
  delete doc.netlist;
  const original = structuredClone(doc);
  expect(checkGate0Integrity(doc, doc, resolver).reasons).toEqual([]);
  const { draftingProblems } = audit.auditRouting(doc, resolver);
  expect(draftingProblems).toEqual([
    "Route stub-upper intersects drafting frame",
  ]);
  const result = planAutoLayout(doc, resolver, { engine: "v2" });
  expect(result.edits).toEqual([]);
  expect(result.groups).toEqual([]);
  expect(doc).toEqual(original);
  expect(result.diagnostics).toEqual([
    {
      code: "AUTO_LAYOUT_DRAFTING_OVERLAP",
      rule: "R10",
      severity: "warning",
      message: draftingProblems[0],
    },
  ]);
  expect(planAutoLayout(circuit({}, {}), resolver, { engine: "v2" })).toEqual({
    edits: [],
    groups: [],
    diagnostics: [],
  });
});

it.each([false, true])(
  "discards a single stop pulse anywhere in Gate 0 and retries (changed definition=%s)",
  (changed) => {
    const source = framed(0, 0);
    const after = structuredClone(source);
    const part = after.instances[0];
    if (!part) throw Error("Missing port");
    if (changed) part.reference = "Other";
    const expected = checkGate0Integrity(source, after, resolver);
    expect(expected.electricalDefinitionEquivalent).toBe(!changed);
    const read = (stop: () => boolean) =>
      checkTrialGate0V2(source, after, resolver, stop);
    let checks = 0;
    expect(
      read(() => {
        checks++;
        return false;
      }),
    ).toEqual(expected);
    expect(checks).toBeGreaterThan(0);
    reusePlanning(() => {
      for (let at = 1; at <= checks; at++) {
        let calls = 0;
        expect(read(() => ++calls === at)).toBeUndefined();
        expect(calls).toBe(at);
      }
      expect(read(() => false)).toEqual(expected);
    });
  },
);

function channelLabels() {
  const doc = framed(0, 0);
  delete doc.drafting;
  const template = namedDevice().annotations[0];
  const route = doc.routes[0];
  if (!route || !template) throw Error("Missing channel fixture");
  doc.annotations = doc.instances.map(({ id }, i) => ({
    ...template,
    id: "name-" + id,
    anchor: {
      kind: "object",
      objectId: id,
      localOffset: { x: -30, y: 0 },
      fallbackPosition: { x: -180, y: i ? 20 : -20 },
    },
  }));
  const result = {
    edits: [{ kind: "set_route_path" as const, route }],
    groups: [],
    diagnostics: [],
  };
  return { final: doc, result };
}

it.each(["source", "replay"] as const)(
  "stops channel verification after the first %s label measurement",
  (phase) => {
    const drawing = channelLabels();
    const doc = drawing.final;
    const after = structuredClone(doc);
    const geometry = channelGeometry(drawing, resolver, () => false);
    if (!geometry?.labels) throw Error("Missing labels");
    const before = geometry.labels;
    const trial = createLabelClearanceContext(after, resolver);
    expect(before.visible).toHaveLength(2);
    expect(trial.visible).toHaveLength(2);
    const first = vi.spyOn(before, "measure");
    const second = vi.spyOn(trial, "measure");
    const replay = vi.spyOn(transactions, "replayEdits");
    const ctx = vi
      .spyOn(derived, "createLabelClearanceContext")
      .mockReturnValue(trial);
    const next = vi.spyOn(audit, "auditWithPairs");
    try {
      const stop = () =>
        (phase === "source" ? first : second).mock.calls.length > 0;
      const result = applyChannelMove(doc, resolver, drawing, stop, doc, {
        move: (p) => p,
        paths: geometry.paths,
        labels: before,
      });
      expect(result).toBe(drawing);
      expect(replay).toHaveBeenCalledTimes(1);
      expect(first).toHaveBeenCalledTimes(1);
      expect(second).toHaveBeenCalledTimes(phase === "source" ? 0 : 1);
      expect(next).not.toHaveBeenCalled();
    } finally {
      next.mockRestore();
      ctx.mockRestore();
      replay.mockRestore();
      second.mockRestore();
      first.mockRestore();
    }
  },
);

it.each(["channels", "branches"] as const)(
  "stops measuring label spans while packing %s",
  (mode) => {
    const drawing = channelLabels();
    const doc = drawing.final;
    const ir = compileCircuitV2(doc, resolver, {});
    if ("error" in ir) throw Error(ir.error.message);
    const ctx = createLabelClearanceContext(doc, resolver);
    const first = vi.spyOn(ctx, "measure");
    const read = vi
      .spyOn(derived, "createLabelClearanceContext")
      .mockReturnValue(ctx);
    const replay = vi.spyOn(transactions, "replayEdits");
    try {
      const stop = () => first.mock.calls.length > 0;
      const result =
        mode === "channels"
          ? closeChannels(doc, resolver, drawing, stop, doc)
          : packBranchesV2(ir, drawing, resolver, {}, stop);
      expect(result).toBe(drawing);
      expect(first).toHaveBeenCalledTimes(1);
      expect(read).toHaveBeenCalledTimes(1);
      expect(replay).not.toHaveBeenCalled();
    } finally {
      replay.mockRestore();
      read.mockRestore();
      first.mockRestore();
    }
  },
);

it("stops packing between source and replay anchor resolution", () => {
  const doc = channelLabels().final;
  const after = structuredClone(doc);
  const read = vi.spyOn(derived, "resolveVisualAnchor");
  try {
    expect(
      anchorsFollow(doc, after, resolver, () => read.mock.calls.length > 0),
    ).toBe(false);
    expect(read).toHaveBeenCalledOnce();
    expect(read.mock.calls[0]?.[0]).toBe(doc);
    read.mockClear();
    expect(anchorsFollow(doc, after, resolver)).toBe(true);
    expect(read).toHaveBeenCalledTimes(4);
  } finally {
    read.mockRestore();
  }
});

it("rejects an oversized body replay before routing and electrical audits", () => {
  const doc = bodyPair();
  const real = transactions.preview;
  const preview = vi
    .spyOn(transactions, "preview")
    .mockImplementation((...args) => {
      const response = real(...args);
      if (!response.ok) return response;
      const enlarged = structuredClone(response.document);
      const wire = enlarged.routes[0]!;
      while (enlarged.routes.length <= 256) {
        enlarged.routes.push({ ...wire, id: "lead-" + enlarged.routes.length });
      }
      return { ...response, document: enlarged };
    });
  const inspect = vi.spyOn(audit, "auditWithPairs");
  const project = vi.spyOn(derived, "deriveElectricalTopologyProjection");
  try {
    const leads = routeVisibleBulkConnections(
      doc,
      doc,
      resolver,
      new Set(["left", "right"]),
      () => false,
      comparable,
    );
    expect(preview).toHaveBeenCalled();
    expect(inspect.mock.calls.some(([drawing]) => !comparable(drawing))).toBe(
      false,
    );
    expect(project.mock.calls.some(([drawing]) => !comparable(drawing))).toBe(
      false,
    );
    expect(leads).toBeUndefined();
  } finally {
    preview.mockRestore();
    inspect.mockRestore();
    project.mockRestore();
  }
});

it("stops a drafting owner search before projecting the remaining segments", () => {
  const doc = framed(0, 0);
  const group = {
    bounds: { x: -100, y: -25, width: 30, height: 10 },
    objects: [],
  };
  const projection = vi.spyOn(derived, "projectPointToRouteSegment");
  try {
    let cancel = false;
    const stop = () => cancel && projection.mock.calls.length > 0;
    const ownerOf = drafting.draftingOwnerReader(doc, resolver, stop);
    if (!ownerOf) throw Error("Missing owner reader");
    projection.mockClear();
    cancel = true;
    expect(ownerOf(group)).toBeUndefined();
    expect(projection).toHaveBeenCalledOnce();
    cancel = false;
    expect(ownerOf(group)).toMatchObject({ kind: "route", id: "stub-upper" });
    expect(ownerOf(group)).toEqual(
      drafting.draftingOwnerReader(doc, resolver)?.(group),
    );
  } finally {
    projection.mockRestore();
  }
});

it("discards the partial drafting displacement after a projection", () => {
  const doc = framed(0, 0);
  const group = {
    bounds: { x: -100, y: -25, width: 30, height: 10 },
    objects: [],
  };
  const owner = drafting.draftingOwnerReader(doc, resolver)?.(group);
  if (owner?.kind !== "route") throw Error("Missing wire owner");
  const named = { ...group, owner };
  const projection = vi.spyOn(derived, "projectPointToRouteSegment");
  try {
    const stop = () => projection.mock.calls.length > 0;
    expect(
      drafting.draftingDisplacements(doc, doc, resolver, [named], stop),
    ).toBeUndefined();
    expect(projection).toHaveBeenCalledOnce();
    expect(
      drafting.draftingDisplacements(doc, doc, resolver, [named])?.get(named),
    ).toEqual({ x: 0, y: 0 });
  } finally {
    projection.mockRestore();
  }
});

it.each(["same leg", "moved leg", "renumbered leg"] as const)(
  "interrupts a drawn seat search after resolving one centerline (%s)",
  (mode) => {
    const { doc: final } = displacedNetLabel();
    const wire = final.routes[0],
      other = final.routes[1],
      label = final.annotations[0];
    const leg = wire?.legs[0];
    if (!wire || !leg || !label || !other) throw Error("Missing seat fixture");
    const seat = {
      ...label,
      anchor: {
        kind: "route" as const,
        routeId: wire.id,
        legId: leg.id,
        t: 0.5,
        normalOffset: 0,
        direction: "forward" as const,
        orientation: "horizontal" as const,
        fallbackPosition: { x: -80, y: -20 },
      },
    };
    const source = structuredClone(final);
    if (mode !== "same leg") {
      // The drawn leg runs along a different row. The next route is
      // the one holding the seat before normalization.
      const [left, right] = ["left", "right"].map((id, i) => {
        source.junctions.push({
          id,
          netId: wire.netId,
          position: { x: -140 + 100 * i, y: -60 },
          role: "route-anchor",
        });
        return { kind: "junction" as const, junctionId: id };
      });
      if (!left || !right) throw Error("Missing junctions");
      const first = createRoutePath({
        id: wire.id,
        netId: wire.netId,
        start: left,
        end: right,
        bends: [],
        modes: ["manual"],
      });
      if (mode === "renumbered leg")
        first.legs = first.legs.map((l) => ({ ...l, id: "earlier-" + l.id }));
      source.routes = [
        first,
        createRoutePath({
          id: "target",
          netId: wire.netId,
          start: wire.start,
          end: { kind: "junction", junctionId: "end-upper" },
          bends: [],
          modes: ["manual"],
        }),
        other,
      ];
    }
    const context = createLabelClearanceContext(final, resolver);
    const read = vi.spyOn(derived, "resolveRouteGeometry");
    try {
      let cancel = true;
      const stop = () => cancel && read.mock.calls.length > 0;
      const write = drawnSeatWriter(source, resolver, [], final, context, stop);
      expect(write(seat)).toBeUndefined();
      expect(read).toHaveBeenCalledOnce();
      cancel = false;
      const retry = write(seat);
      expect(retry?.anchor).toMatchObject({
        routeId: mode === "same leg" ? wire.id : "target",
        t: 0.5,
      });
      expect(retry).toEqual(
        drawnSeatWriter(source, resolver, [], final, context)(seat),
      );
    } finally {
      read.mockRestore();
    }
  },
);

it.each([1, 3])(
  "stops caption grouping after %i measurements without sharing partial guides",
  (limit) => {
    const doc = namedDevice();
    const a = doc.annotations[0];
    if (!a) throw Error("Missing caption");
    doc.annotations.push({ ...a, id: "second" });
    const ctx = createLabelClearanceContext(doc, resolver);
    const measured = vi.spyOn(ctx, "measure");
    try {
      const stop = () => measured.mock.calls.length >= limit;
      expect(captionGuides(doc, ctx, stop)).toBeUndefined();
      expect(measured).toHaveBeenCalledTimes(limit);
      measured.mockClear();
      expect(captionLines(doc, ctx, stop)).toBeUndefined();
      expect(measured).toHaveBeenCalledTimes(limit);
      const retry = captionLines(doc, ctx, () => false);
      expect(retry?.lines.map((line) => line.axis)).toEqual(["x", "y"]);
      expect(retry).toEqual(captionLines(doc, ctx));
      expect(captionGuides(doc, ctx, () => false)).toBeTypeOf("function");
    } finally {
      measured.mockRestore();
    }
  },
);

it("interrupts a moved caption audit before committing edits and retries without a full audit", () => {
  // Within half a text height of the visible edge of the resistor.
  const { doc, candidate } = freeDraftingText(10);
  const before = structuredClone(candidate);
  const read = vi.spyOn(audit, "auditDrafting");
  const full = vi.spyOn(audit, "auditRouting");
  try {
    const stop = () => read.mock.calls.length > 0;
    const interrupted = followDraftingLabels(
      doc,
      resolver,
      candidate,
      undefined,
      stop,
    );
    expect(read).toHaveBeenCalledOnce();
    expect(read.mock.calls[0]?.[3]).toBe(stop);
    expect(interrupted).toEqual(before);
    expect(candidate).toEqual(before);
    const retry = followDraftingLabels(
      doc,
      resolver,
      candidate,
      undefined,
      () => false,
    );
    expect(retry.edits.length).toBeGreaterThan(before.edits.length);
    expect(full).not.toHaveBeenCalled();
    const placed = transactions.preview(doc, resolver, retry.edits);
    if (!placed.ok) throw Error("Failed caption retry");
    expect(retry.diagnostics.map((d) => d.message)).toEqual(
      audit.auditRouting(placed.document, resolver).draftingProblems,
    );
  } finally {
    read.mockRestore();
    full.mockRestore();
  }
});

it.each([1, 5])(
  "interrupts frame endpoint collection after read %i and retries from scratch",
  (limit) => {
    const source = framed(0, 0);
    const after = framed(100, 10);
    const read = vi.spyOn(derived, "resolveEndpointPoint");
    const frame = vi.spyOn(derived, "resolveDraftingObjectGeometry");
    try {
      const stop = () => read.mock.calls.length >= limit;
      expect(
        detachedDraftingInterfaces(source, after, resolver, stop),
      ).toBeUndefined();
      expect(read).toHaveBeenCalledTimes(limit);
      expect(frame).not.toHaveBeenCalled();
      expect(detachedDraftingInterfaces(source, after, resolver)).toEqual([
        "frame",
      ]);
      expect(
        detachedDraftingInterfaces(
          source,
          framed(100, 0),
          resolver,
          () => false,
        ),
      ).toEqual([]);
    } finally {
      read.mockRestore();
      frame.mockRestore();
    }
  },
);

it("counts frame contacts per endpoint, excluding a junction with two incident wires", () => {
  const source = framed(0, 0);
  const first = source.routes[0];
  if (!first) throw Error("Missing frame wire");
  const after = framed(0, 10);
  expect(detachedDraftingInterfaces(source, after, resolver)).toEqual([
    "frame",
  ]);
  source.junctions.push({
    id: "extension",
    netId: first.netId,
    position: { x: -40, y: -70 },
    role: "route-anchor",
  });
  source.routes.push(
    createRoutePath({
      id: "second",
      netId: first.netId,
      start: { kind: "junction", junctionId: "end-upper" },
      end: { kind: "junction", junctionId: "extension" },
      bends: [],
      modes: ["manual"],
    }),
  );
  expect(detachedDraftingInterfaces(source, after, resolver)).toEqual([]);
});

it.each(["binding", "terminals"] as const)(
  "honours the reserve after looking up a label's %s, then recomputes",
  (phase) => {
    const { doc } = displacedNetLabel();
    const after = structuredClone(doc);
    const ctx = createLabelClearanceContext(doc, resolver);
    const context = vi
      .spyOn(derived, "createLabelClearanceContext")
      .mockReturnValueOnce(ctx);
    const measure = vi.spyOn(ctx, "measure");
    const binding = vi.spyOn(netLabels, "pieceOf");
    const terminals = vi.spyOn(netLabels, "terminalsOf");
    try {
      reusePlanning(() => {
        const stop = () =>
          (phase === "binding" ? binding : terminals).mock.calls.length > 0;
        expect(
          compareLabelReadings(doc, after, resolver, stop),
        ).toBeUndefined();
        expect(binding).toHaveBeenCalledOnce();
        expect(terminals).toHaveBeenCalledTimes(phase === "binding" ? 0 : 1);
        expect(measure).not.toHaveBeenCalled();
        expect(compareLabelReadings(doc, after, resolver)).toBe("same");
        expect(binding).toHaveBeenCalledTimes(3);
        expect(compareLabelReadings(doc, after, resolver)).toBe("same");
        expect(binding).toHaveBeenCalledTimes(3);
      });
    } finally {
      measure.mockRestore();
      context.mockRestore();
      binding.mockRestore();
      terminals.mockRestore();
    }
  },
);

it("indexes frame junctions once and abandons an incomplete index", () => {
  const source = framed(0, 0);
  const after = framed(100, 10);
  let reads = 0;
  // Reverse the list so that a linear search reads past the first item.
  source.junctions = [...source.junctions].reverse().map((junction) => ({
    ...junction,
    get id() {
      reads++;
      return junction.id;
    },
  }));
  expect(
    detachedDraftingInterfaces(source, after, resolver, () => reads > 0),
  ).toBeUndefined();
  expect(reads).toBe(1);
  reads = 0;
  expect(detachedDraftingInterfaces(source, after, resolver)).toEqual([
    "frame",
  ]);
  expect(reads).toBe(source.junctions.length);
});

it.each([0, 1, 3, 7, 8])(
  "stops drafting tree indexing at physical lookup %i and retries the entire index",
  (limit) => {
    const doc = framed(0, 0);
    const topology = deriveElectricalTopologyProjection(doc, resolver);
    const components = new Map(topology.endpointToPhysicalComponent);
    const lookup = vi.spyOn(components, "get");
    const projection = vi
      .spyOn(derived, "deriveElectricalTopologyProjection")
      .mockReturnValueOnce({
        ...topology,
        endpointToPhysicalComponent: components,
      });
    const bounds = vi.spyOn(derived, "visibleInstanceBounds");
    try {
      reusePlanning(() => {
        // Two pins, four route endpoints and two junctions.
        const stop = () =>
          projection.mock.calls.length > 0 && lookup.mock.calls.length >= limit;
        const interrupted = preserveNotes(doc, resolver, doc, stop);
        expect(interrupted.readable(doc)).toBe(false);
        expect(lookup).toHaveBeenCalledTimes(limit);
        expect(bounds).not.toHaveBeenCalled();
        expect(preserveNotes(doc, resolver).readable(doc)).toBe(true);
        expect(projection).toHaveBeenCalledTimes(2);
        expect(preserveNotes(doc, resolver).readable(doc)).toBe(true);
        expect(projection).toHaveBeenCalledTimes(2);
      });
    } finally {
      projection.mockRestore();
      lookup.mockRestore();
      bounds.mockRestore();
    }
  },
);

it.each(["topology", "line", "strike"] as const)(
  "stops the %s caption pass between the margin and the sightline",
  (pass) => {
    const drawing = channelLabels();
    const doc = drawing.final;
    if (pass === "strike") doc.annotations = doc.annotations.slice(0, 1);
    const original = structuredClone(drawing);
    const compare = vi
      .spyOn(labelGeometry, "compareLabelReadings")
      .mockReturnValue("worse");
    const margin = vi
      .spyOn(labelGeometry, "captionMargin")
      .mockReturnValue(Infinity);
    const sightline = vi.spyOn(labelGeometry, "separated");
    // The strike pass first ranks ambiguous names, then tries a new seat.
    if (pass === "strike") margin.mockReturnValueOnce(-1);
    try {
      const limit = pass === "strike" ? 2 : 1;
      const stop = () => margin.mock.calls.length >= limit;
      if (pass === "topology") {
        expect(
          clearCaptions(doc, doc, drawing, resolver, stop),
        ).toBeUndefined();
      } else {
        const run = pass === "line" ? alignCaptionLines : clearStruckLabels;
        expect(run(doc, resolver, drawing, stop, doc, 0)).toBe(drawing);
      }
      expect(margin).toHaveBeenCalledTimes(limit);
      expect(sightline).toHaveBeenCalledTimes(limit - 1);
      expect(drawing).toEqual(original);
    } finally {
      compare.mockRestore();
      margin.mockRestore();
      sightline.mockRestore();
    }
  },
);

it.each([1, 2])(
  "passes the trial reserve into drafting group audit %i",
  (limit) => {
    const doc = ownedFrame();
    const groups = draftingGroups(doc, resolver);
    const base = { edits: [], diagnostics: [], groups: [] };
    const full = vi.spyOn(audit, "auditWithPairs");
    const score = vi.spyOn(scoring, "calibratedScore");
    try {
      const stop = () => full.mock.calls.length >= limit;
      expect(
        followDraftingGroups(
          doc,
          resolver,
          base,
          structuredClone(base),
          groups,
          undefined,
          stop,
        ),
      ).toBe(base);
      expect(full).toHaveBeenCalledTimes(limit);
      expect(full.mock.calls.at(-1)?.[3]).toBe(stop);
      expect(full.mock.results.at(-1)?.value).toBeUndefined();
      expect(score).not.toHaveBeenCalled();
    } finally {
      full.mockRestore();
      score.mockRestore();
    }
  },
);

function valueGroup(withName: boolean) {
  const doc = namedDevice();
  const name = doc.annotations[0];
  if (!name || name.anchor.kind !== "object") throw Error("No name");
  const anchor = name.anchor;
  doc.annotations = Array.from({ length: 8 }, (_, index) => ({
    ...name,
    id: "v" + index,
    kind: "instance-value" as const,
    anchor: {
      ...anchor,
      localOffset: { x: -40, y: index * 20 },
      fallbackPosition: { x: -40, y: index * 20 },
    },
  }));
  if (withName) doc.annotations.unshift(name);
  return doc;
}

it("measures each value once per group score and stops within a row of pairs", () => {
  const doc = valueGroup(false);
  const original = structuredClone(doc);
  const placed = new Set(["gain"]);
  const ctx = createLabelClearanceContext(doc, resolver);
  const actual = ctx.measure;
  const check = ctx.findingsAt;
  let completed = 0;
  const findings = vi.spyOn(ctx, "findingsAt").mockImplementation((...args) => {
    const result = check(...args);
    // A clearance query reads x too. Start counting only after the last one.
    completed++;
    return result;
  });
  let reads = 0;
  const measure = vi.spyOn(ctx, "measure").mockImplementation((...args) => {
    const value = actual(...args);
    return {
      ...value,
      inkBounds: {
        ...value.inkBounds,
        get x() {
          if (completed === doc.annotations.length) reads++;
          return value.inkBounds.x;
        },
      },
    };
  });
  const context = vi
    .spyOn(derived, "createLabelClearanceContext")
    .mockReturnValue(ctx);
  try {
    const stop = () => reads > 0;
    expect(seatLabels(doc, resolver, placed, undefined, stop)).toEqual([]);
    expect(reads).toBeGreaterThan(0);
    expect(reads).toBeLessThanOrEqual(4);
    expect(measure).toHaveBeenCalledTimes(doc.annotations.length);
    findings.mockClear();
    measure.mockClear();
    expect(seatLabels(doc, resolver, placed)).toEqual([]);
    expect(findings.mock.calls.length).toBeGreaterThan(doc.annotations.length);
    expect(measure).toHaveBeenCalledTimes(findings.mock.calls.length);
    expect(doc).toEqual(original);
  } finally {
    context.mockRestore();
    measure.mockRestore();
    findings.mockRestore();
  }
});

it.each([1, 2])(
  "stops reading a rigid label group after position %i",
  (limit) => {
    const doc = valueGroup(true);
    const ctx = createLabelClearanceContext(doc, resolver);
    const measure = vi.spyOn(ctx, "measure");
    const context = vi
      .spyOn(derived, "createLabelClearanceContext")
      .mockReturnValueOnce(ctx);
    try {
      const stop = () => measure.mock.calls.length >= limit;
      expect(
        seatLabels(doc, resolver, new Set(["gain"]), undefined, stop),
      ).toEqual([]);
      expect(measure).toHaveBeenCalledTimes(limit);
    } finally {
      context.mockRestore();
      measure.mockRestore();
    }
  },
);

it.each([
  ["source", "routing"],
  ["source", "visibility"],
  ["source", "pin"],
  ["source", "label"],
  ["trial", "routing"],
  ["trial", "visibility"],
  ["trial", "pin"],
  ["trial", "label"],
] as const)(
  "interrupts Gate 0 in its %s ownership scan at the first %s",
  (which, phase) => {
    const { doc } = displacedNetLabel();
    doc.annotations.push({
      id: "power",
      kind: "power-label",
      netId: "lower",
      locked: false,
      alignment: "start",
      rotation: 0,
      anchor: { kind: "free", position: { x: 140, y: 180 } },
      content: { runs: [{ kind: "text", value: "VDD" }] },
    });
    const after = structuredClone(doc);
    const target = which === "source" ? doc : after;
    const full = checkGate0Integrity(doc, after, resolver);
    const ctx = createLabelClearanceContext(target, resolver);
    expect(ctx.visible.length).toBeGreaterThan(1);
    const measure = vi.spyOn(derived, "resolveAnnotationPresentation");
    const visible = vi.spyOn(derived, "isSchematicAnnotationVisible");
    const routing = vi.spyOn(derived, "resolveDocumentRoutingGeometry");
    const pin = vi.spyOn(derived, "resolveEndpointPoint");
    const context = vi.spyOn(derived, "createLabelClearanceContext");
    const real = ownership.labelOwnership;
    let armed = false;
    const scan = vi
      .spyOn(ownership, "labelOwnership")
      .mockImplementation((...args) => {
        if (args[0] === target) {
          context.mockClear();
          pin.mockClear();
          measure.mockClear();
          visible.mockClear();
          routing.mockClear();
          armed = true;
        }
        return real(...args);
      });
    try {
      const watch = { routing, pin, visibility: visible, label: measure }[
        phase
      ];
      const stop = () => armed && watch.mock.calls.length > 0;
      expect(checkTrialGate0V2(doc, after, resolver, stop)).toBeUndefined();
      expect(watch).toHaveBeenCalledOnce();
      expect(scan).toHaveBeenCalledTimes(which === "source" ? 1 : 2);
      expect(measure).toHaveBeenCalledTimes(phase === "label" ? 1 : 0);
      expect(context).not.toHaveBeenCalled();
      if (phase === "routing") expect(pin).not.toHaveBeenCalled();
      expect(checkTrialGate0V2(doc, after, resolver, () => false)).toEqual(
        full,
      );
      expect(checkGate0Integrity(doc, after, resolver)).toEqual(full);
    } finally {
      scan.mockRestore();
      context.mockRestore();
      visible.mockRestore();
      routing.mockRestore();
      pin.mockRestore();
      measure.mockRestore();
    }
  },
);

it("reads only visible electrical labels without building a clearance index", () => {
  const { doc } = displacedNetLabel();
  const label = doc.annotations[0];
  const name = namedDevice().annotations[0];
  if (!label || !name || name.anchor.kind !== "object")
    throw Error("Missing labels");
  doc.annotations.push(
    { ...label, id: "hidden", visible: false },
    { ...name, id: "reference", anchor: { ...name.anchor, objectId: "a" } },
  );
  const reader = createLabelOwnership(doc, resolver);
  const expected = reader.context.visible.flatMap((a) => {
    const flag = reader.flagAt(a);
    return flag ? [flag] : [];
  });
  expect(reader.context.visible).toHaveLength(2);
  const context = vi.spyOn(derived, "createLabelClearanceContext");
  const measure = vi.spyOn(derived, "resolveAnnotationPresentation");
  try {
    expect(ownership.labelOwnership(doc, resolver)).toEqual(expected);
    expect(context).not.toHaveBeenCalled();
    expect(measure).toHaveBeenCalledOnce();
    expect(measure.mock.calls[0]?.[2].id).toBe(label.id);
    expect(ownership.labelOwnership(doc, resolver, () => false)).toEqual(
      expected,
    );
    expect(measure).toHaveBeenCalledTimes(2);
  } finally {
    measure.mockRestore();
    context.mockRestore();
  }
});

function captionBesideWire(x: number, y: number) {
  const { doc, candidate } = freeDraftingText(10);
  const wire = circuit(
    { left: "port", right: "port" },
    {
      signal: ["left.P", "right.P"],
    },
  );
  const [left, right] = wire.instances;
  if (!left || !right) throw Error("Missing wire ends");
  left.placement = placement(-130, y);
  right.placement = placement(220, y + 60);
  doc.instances.push(left, right);
  doc.netlist = {
    name: "wire",
    formalParameters: [],
    terminals: [
      {
        id: "signal-pin",
        name: "signal",
        netId: "signal",
        direction: "passive",
        interfaceInstanceIds: [left.id, right.id],
      },
    ],
  };
  doc.nets.push(...wire.nets);
  doc.routes.push(
    createRoutePath({
      id: "nearby",
      netId: "signal",
      start: { kind: "terminal", instanceId: "left", pinName: "P" },
      end: { kind: "terminal", instanceId: "right", pinName: "P" },
      bends: [
        { x, y },
        { x, y: y + 60 },
      ],
      modes: ["manual", "manual", "manual"],
    }),
  );
  expect(transactions.preview(doc, resolver, candidate.edits).ok).toBe(true);
  return { doc, candidate };
}

it.each([1, 2])(
  "interrupts free caption ownership after %i projections on one source route",
  (limit) => {
    const { doc, candidate } = captionBesideWire(50, -180);
    const before = structuredClone(candidate);
    const projection = vi.spyOn(derived, "projectPointToRouteSegment");
    try {
      const stop = () => projection.mock.calls.length >= limit;
      const result = followDraftingLabels(
        doc,
        resolver,
        candidate,
        undefined,
        stop,
      );
      expect(projection).toHaveBeenCalledTimes(limit);
      expect(result).toEqual(before);
      expect(candidate).toEqual(before);
      projection.mockClear();
      const retry = followDraftingLabels(
        doc,
        resolver,
        candidate,
        undefined,
        () => false,
      );
      expect(projection).toHaveBeenCalledTimes(3);
      expect(retry.edits.length).toBeGreaterThan(before.edits.length);
      expect(retry).toEqual(
        followDraftingLabels(doc, resolver, structuredClone(before)),
      );
    } finally {
      projection.mockRestore();
    }
  },
);

it.each([
  { x: 50, y: 0, hit: 1 },
  { x: -50, y: -60, hit: 3 },
])(
  "keeps a free caption on wire segment $hit without scanning past it",
  ({ x, y, hit }) => {
    const { doc, candidate } = captionBesideWire(x, y);
    const before = structuredClone(candidate);
    const projection = vi.spyOn(derived, "projectPointToRouteSegment");
    try {
      const result = followDraftingLabels(
        doc,
        resolver,
        candidate,
        undefined,
        () => false,
      );
      expect(result).toEqual(before);
      expect(projection).toHaveBeenCalledTimes(hit);
      expect(
        followDraftingLabels(doc, resolver, structuredClone(before)),
      ).toEqual(before);
    } finally {
      projection.mockRestore();
    }
  },
);

it.each(["source", "trial"])(
  "stops object-label repair at the first %s pin and retries from scratch",
  (side) => {
    const { doc, candidate } = displacedNetLabel();
    const full = repairObjectNetLabelOwnershipV2(
      doc,
      doc,
      resolver,
      candidate,
      new Set(),
    );
    const pristine = structuredClone(candidate);
    const context = vi.spyOn(derived, "createLabelClearanceContext");
    const pins = vi.spyOn(derived, "resolveEndpointPoint");
    const target = () =>
      pins.mock.calls.filter(
        ([input]) => (input === doc) === (side === "source"),
      );
    try {
      expect(
        repairObjectNetLabelOwnershipV2(
          doc,
          doc,
          resolver,
          candidate,
          new Set(),
          () => target().length > 0,
        ),
      ).toBe(candidate);
      expect(target()).toHaveLength(1);
      expect(context).toHaveBeenCalledTimes(side === "source" ? 0 : 1);
      expect(candidate).toEqual(pristine);
      expect(
        repairObjectNetLabelOwnershipV2(
          doc,
          doc,
          resolver,
          candidate,
          new Set(),
          () => false,
        ),
      ).toEqual(full);
    } finally {
      pins.mockRestore();
      context.mockRestore();
    }
  },
);

it("skips ownership and clearance when the replay has no annotations", () => {
  const doc = ownedFrame();
  const base = { edits: [], groups: [], diagnostics: [] };
  const reader = vi.spyOn(ownership, "createLabelOwnership");
  const context = vi.spyOn(derived, "createLabelClearanceContext");
  try {
    expect(
      repairObjectNetLabelOwnershipV2(doc, doc, resolver, base, new Set()),
    ).toBe(base);
    expect(reader).not.toHaveBeenCalled();
    expect(context).not.toHaveBeenCalled();
  } finally {
    context.mockRestore();
    reader.mockRestore();
  }
});

it.each([false, true])(
  "interrupts Gate 0 inside a wire pair with the longer route first=%s",
  (longFirst) => {
    const doc = framed(0, 0);
    const [top, bottom] = doc.routes;
    if (!top || !bottom) throw Error("Missing test wires");
    // Only the middle leg overlaps the other net. An early stop must
    // not return a clean verdict or a partial count.
    const long = createRoutePath({
      id: bottom.id,
      netId: bottom.netId,
      start: bottom.start,
      end: routeEnd(bottom),
      bends: [
        { x: -130, y: 20 },
        { x: -130, y: -20 },
        { x: -90, y: -20 },
        { x: -90, y: 20 },
      ],
      modes: Array(5).fill("manual"),
    });
    doc.routes = longFirst ? [long, top] : [top, long];
    const read = (stop?: () => boolean) =>
      measureWireIntegrityV2(doc, resolver, [], stop);
    const full = read();
    expect(full).toEqual({ wireThroughSymbol: 0, unsafeProblems: 1 });
    const compare = vi.spyOn(derived, "intersectSegments");
    try {
      for (const limit of [1, 3]) {
        compare.mockClear();
        expect(read(() => compare.mock.calls.length >= limit)).toBeUndefined();
        expect(compare).toHaveBeenCalledTimes(limit);
        compare.mockClear();
        expect(read(() => false)).toEqual(full);
        expect(compare).toHaveBeenCalledTimes(5);
      }
      expect(read()).toEqual(full);
    } finally {
      compare.mockRestore();
    }
  },
);

it("stops the full routing audit within one pair of long wires and retries", () => {
  const doc = circuit({}, { upper: [], lower: [] });
  // The envelopes overlap, but most pairs of segments are far apart.
  // Skipping a pair in the bounding-box prefilter still costs work.
  const count = 33;
  for (const netId of ["upper", "lower"]) {
    const start = netId + "-start";
    const end = netId + "-end";
    const points = Array.from({ length: count + 1 }, (_, i) => ({
      x: Math.ceil(i / 2) * 20,
      y: Math.floor(i / 2) * 20,
    }));
    const from = points.shift();
    const to = points.pop();
    if (!from || !to) throw Error("Missing route endpoints");
    doc.junctions.push(
      { id: start, netId, position: from, role: "route-anchor" },
      { id: end, netId, position: to, role: "route-anchor" },
    );
    doc.routes.push(
      createRoutePath({
        id: netId + "-wire",
        netId,
        start: { kind: "junction", junctionId: start },
        end: { kind: "junction", junctionId: end },
        bends: points,
        modes: Array(count).fill("manual"),
      }),
    );
  }
  const expected = audit.auditWithPairs(doc, resolver);
  expect(
    expected?.unsafeProblems.filter((p) => p.endsWith("overlap")),
  ).toHaveLength(count);
  reusePlanning(() => {
    let probes = 0;
    const limit = Math.floor((count * count) / 2);
    expect(
      audit.auditWithPairs(doc, resolver, undefined, () => ++probes === limit),
    ).toBeUndefined();
    expect(probes).toBe(limit);
    probes = 0;
    expect(
      audit.auditWithPairs(doc, resolver, undefined, () => {
        probes++;
        return false;
      }),
    ).toEqual(expected);
    expect(probes).toBeGreaterThanOrEqual(count * count);
    expect(audit.auditWithPairs(doc, resolver)).toEqual(expected);
  });
});
