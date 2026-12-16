import { auditRouting, classifyNets } from "@icm/auto-layout";
import {
  isVisibleEndpoint,
  mosBulkKind,
  resolveCommittedDocumentLogicalNets,
  resolveEndpointConnection,
  resolveVisualAnchor,
} from "@icm/derived";
import { executeTransaction, type EditTransaction } from "@icm/edit-engine";
import {
  CURRENT_MODEL_SCHEMA_VERSION,
  type CircuitProject,
  type SchematicDocument,
} from "@icm/model";
import { checkElectrical } from "./electrical-check.js";
import { parseProject, serializeProject } from "@icm/project-protocol";
import { renderDocumentSvg } from "@icm/render-svg";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { followDrawing, verifyDrawingFollow } from "./drawing-follow.js";
import { sha256 } from "./python-json.js";
import {
  draftMembership,
  type NativePlan,
  type NativePlanCandidates,
} from "./native-plan.js";
import {
  markerInstanceIds,
  netsRequiringVisibleContact,
} from "./device-nets.js";
import { restoreSeatedSplitLabels } from "./split-label.js";
import { seatLeftoverMarkers } from "./leftover-markers.js";
import { markerSeats, rejectedTransaction } from "./marker-seats.js";
import { verifyVisibleRouting } from "./visible-routing.js";
import { verifyVisibleSupplies } from "./visible-supplies.js";

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, v]) => [key, canonical(v)]),
    );
  return value;
}
/**
 * @internal The hashed bytes are the baseline for planning and apply. A
 * supplied project must be the same project through the codec (the writer
 * may add, reorder or prune definitions on save); it is never used itself.
 */
export function sourceProject(
  bytes: Uint8Array,
  supplied?: CircuitProject,
): CircuitProject {
  const project = parseProject(new TextDecoder().decode(bytes));
  const codec = (p: CircuitProject) =>
    JSON.stringify(canonical(parseProject(serializeProject(p))));
  if (supplied && codec(supplied) !== codec(project))
    throw new Error(
      "STALE_INPUT: source, project, Document or revision changed",
    );
  return project;
}

function terminalKey(t: { instanceId: string; pinName: string }) {
  return JSON.stringify([t.instanceId, t.pinName]);
}

/**
 * @internal Electrical equivalence cannot see changes between same-named
 * conductors. Complete plans allow a source conductor to split. Draft plans
 * preserve its unrouted pin memberships as well.
 */
export function verifyAuthoredDivisions(
  source: SchematicDocument,
  saved: SchematicDocument,
  { preserveMembership = false } = {},
) {
  const origin = new Map<string, string>();
  for (const net of source.nets)
    for (const t of net.terminals) origin.set(terminalKey(t), net.id);
  const logical = preserveMembership
    ? resolveCommittedDocumentLogicalNets(saved).byBaseNetId
    : undefined;
  const owners = new Map<string, string>();
  for (const net of saved.nets) {
    const group = logical?.get(net.id);
    if (group)
      for (const pin of net.terminals) owners.set(terminalKey(pin), group.id);
    const sources = new Set(
      net.terminals.flatMap((t) => origin.get(terminalKey(t)) ?? []),
    );
    if (sources.size > 1)
      throw new Error(`NATIVE_AUTHORED_DIVISION_CHANGED: ${net.id}`);
  }
  if (preserveMembership)
    for (const net of source.nets) {
      const savedIds = new Set(
        net.terminals.map((pin) => owners.get(terminalKey(pin))),
      );
      if (savedIds.has(undefined) || savedIds.size > 1)
        throw new Error(`NATIVE_AUTHORED_DIVISION_CHANGED: ${net.id}`);
    }
}

function verifyMarkerPlacements(
  project: CircuitProject,
  source: SchematicDocument,
  saved: SchematicDocument,
) {
  const unplaced = markerInstanceIds(source);
  for (const instance of saved.instances)
    if (instance.placement) unplaced.delete(instance.id);
  if (!unplaced.size) return;

  const required = netsRequiringVisibleContact(project, source);
  for (const net of source.nets) {
    if (!required.has(net.id)) continue;
    const marker = net.terminals.find((t) => unplaced.has(t.instanceId));
    if (!marker) continue;
    throw new Error(
      `Unplaced connected Cell Pin or power marker ${marker.instanceId} on net ${net.id}`,
    );
  }
}

export type WebTerminalOrder = Pick<
  SchematicDocument,
  "id" | "revision" | "nets"
>;

// On a split, the editor keeps the original ID on the first terminal's
// fragment. Reorder only members from the freshly decoded, hashed source.
// Neither cell interface order nor any membership comes from the web hint.
function restoreWebTerminalOrder(
  doc: SchematicDocument,
  order: WebTerminalOrder,
) {
  const stale = () =>
    new Error("STALE_INPUT: web terminal order does not match the source");
  if (
    doc.id !== order.id ||
    doc.revision !== order.revision ||
    doc.nets.length !== order.nets.length
  )
    throw stale();
  const byId = new Map(order.nets.map((n) => [n.id, n.terminals]));
  if (byId.size !== doc.nets.length) throw stale();
  for (const net of doc.nets) {
    const requested = byId.get(net.id);
    if (!requested || requested.length !== net.terminals.length) throw stale();
    const members = new Map(net.terminals.map((t) => [terminalKey(t), t]));
    net.terminals = requested.map((pin) => {
      const id = terminalKey(pin);
      const original = members.get(id);
      if (!original) throw stale();
      members.delete(id);
      return original;
    });
  }
}

interface ApplyOptions {
  project: CircuitProject;
  bytes: Uint8Array;
  documentId: string;
  plan: NativePlanCandidates;
  svg: boolean;
  allowDraft?: boolean;
  reservedEdits?: number;
  webTerminalOrder?: WebTerminalOrder;
}

export function applyNativePlan(options: ApplyOptions) {
  const { bytes, documentId, allowDraft } = options;
  const project = sourceProject(bytes, options.project);
  const document = project.documents.find((d) => d.id === documentId);
  if (!document) throw new Error(`Unknown Document ${documentId}`);
  if (options.webTerminalOrder !== undefined)
    restoreWebTerminalOrder(document, options.webTerminalOrder);
  const sourceSha256 = sha256(bytes);
  const checkSource = (plan: NativePlan) => {
    if (plan.resultKind === "editable_draft" && !allowDraft)
      throw new Error("EDITABLE_DRAFT_POLICY_REQUIRED");
    if (
      plan.protocolVersion !== 1 ||
      plan.source.sha256 !== sourceSha256 ||
      plan.projectId !== project.id ||
      plan.documentId !== documentId ||
      plan.expectedRevision !== document.revision ||
      (plan.nativeModelVersion !== undefined &&
        plan.nativeModelVersion !== CURRENT_MODEL_SCHEMA_VERSION)
    )
      throw new Error(
        "STALE_INPUT: source, project, Document or revision changed",
      );
  };
  const { junctionGridFallback, ...preferred } = options.plan;
  checkSource(preferred);
  const apply = (plan: NativePlan) =>
    applyOnGrid(
      project,
      document,
      plan,
      sourceSha256,
      options.svg,
      options.reservedEdits ?? 0,
    );
  try {
    return apply(preferred);
  } catch (first) {
    if (
      !junctionGridFallback ||
      junctionGridFallback.resultKind !== preferred.resultKind
    )
      throw first;
    try {
      checkSource(junctionGridFallback);
      const result = apply(junctionGridFallback);
      return {
        ...result,
        report: { ...result.report, usedJunctionGridFallback: true },
      };
    } catch {
      throw first;
    }
  }
}

function applyOnGrid(
  project: CircuitProject,
  document: SchematicDocument,
  plan: NativePlan,
  sourceSha256: string,
  svg: boolean,
  reservedEdits: number,
) {
  const documentId = document.id;
  const resolver = createProjectSymbolResolver(project, builtInSymbols);
  const netRoles = classifyNets(document, resolver).byNet;
  const draft = plan.resultKind === "editable_draft";
  const transaction: EditTransaction = {
    transactionId: plan.transactionId,
    documentId,
    expectedRevision: plan.expectedRevision,
    actor: { kind: "agent", id: "netlist2schematic-adapter" },
    edits: plan.edits,
  };
  if (draft) {
    const { joins } = draftMembership(document, plan.edits, plan.powerMarkers);
    transaction.edits = [...plan.edits, ...joins];
  }
  for (const change of plan.symbolOverrides || []) {
    const instance = document.instances.find((i) => i.id === change.instanceId);
    const declaration = document.netlist?.terminals.find((t) =>
      t.interfaceInstanceIds.includes(change.instanceId),
    );
    const net = document.nets.find((n) =>
      n.terminals.some(
        (t) => t.instanceId === change.instanceId && t.pinName === "P",
      ),
    );
    const group = resolveCommittedDocumentLogicalNets(document).byBaseNetId.get(
      net?.id ?? "",
    );
    const power =
      ["supply", "ground"].includes(netRoles.get(net?.id ?? "") ?? "") ||
      group?.powerDomain === "vdd" ||
      group?.powerDomain === "ground" ||
      /^(?:0|vdd!?|vcc!?|avdd|dvdd|vpwr|vee|vss!?|gnd!?|agnd|dgnd|gnds)$/iu.test(
        group?.name || declaration?.name || "",
      );
    if (
      !instance ||
      !["port", "port-filled"].includes(instance.symbolId) ||
      change.original !== instance.symbolId ||
      change.symbolId !== "vdd-port" ||
      !declaration ||
      !power
    )
      throw new Error("Unsupported power-interface presentation override");
  }
  function replay(seatEdits: EditTransaction["edits"]) {
    return executeTransaction(
      document,
      { ...transaction, edits: [...transaction.edits, ...seatEdits] },
      {
        symbolResolver: resolver,
        externalSubcircuitDefinitions: project.externalSubcircuitDefinitions,
      },
    );
  }
  const result = replay([]);
  if (!result.ok) throw rejectedTransaction(result);
  const engineSeats = markerSeats(
    result.document,
    plan,
    resolver,
    project.externalSubcircuitDefinitions,
    plan.leftoverMarkers?.length
      ? { edits: transaction.edits, replay }
      : undefined,
  );
  const seating = seatLeftoverMarkers(
    engineSeats,
    plan,
    resolver,
    replay,
    transaction.edits.length + reservedEdits,
  );
  const {
    document: seated,
    restoredSplitLabels,
    transactions: labelTransactions,
  } = restoreSeatedSplitLabels(
    document,
    seating,
    plan,
    resolver,
    project.externalSubcircuitDefinitions,
  );
  const seatTransactions = [...seating.transactions, ...labelTransactions];
  const seatEdits = seatTransactions.flatMap((t) => t.edits);
  const verify = (after: SchematicDocument) =>
    verifyNativeDrawing(
      project,
      document,
      resolver,
      plan,
      seating.actions,
      after,
    );
  let verified: ReturnType<typeof verify> | undefined;
  const followed = followDrawing(
    document,
    seated,
    resolver,
    { ...plan, edits: [...transaction.edits, ...seatEdits] },
    reservedEdits,
    (extra) => {
      const trial = replay([...seatEdits, ...extra]);
      if (!trial.ok) throw rejectedTransaction(trial);
      for (const edit of extra) {
        if (
          edit.kind !== "upsert_schematic_annotation" ||
          edit.annotation.anchor.kind === "free"
        )
          continue;
        const seat = trial.document.annotations.find(
          (a) => a.id === edit.annotation.id,
        );
        if (
          !seat ||
          seat.anchor.kind === "free" ||
          !resolveVisualAnchor(trial.document, resolver, seat.anchor).resolved
        )
          throw new Error(
            "NATIVE_ANNOTATION_LOST_ANCHOR: " + edit.annotation.id,
          );
      }
      verified = verify(trial.document);
      return trial.document;
    },
  );
  const {
    saved,
    savedResolver,
    serialized,
    roundtrip,
    visibleSignals,
    visibleSupplies,
    audit,
  } = verified ?? verify(seated);
  verifyDrawingFollow(document, saved, savedResolver, plan, followed.warnings);
  if (followed.edits.length)
    seatTransactions.push({
      ...transaction,
      transactionId: plan.transactionId + "-drawing",
      expectedRevision: seated.revision,
      edits: followed.edits,
    });
  const drawing = svg ? renderDocumentSvg(saved, savedResolver) : undefined;
  const report = {
    status: draft ? ("editable_draft" as const) : ("valid" as const),
    complete: !draft,
    geometryValid: true,
    documentId,
    sourceSha256,
    edits: transaction.edits.length,
    revision: saved.revision,
    electricalEquivalent: true,
    originalInstancesPreserved: true,
    modelParametersPreserved: true,
    unselectedDocumentsPreserved: true,
    exactPinGeometry: true,
    roundtripVerified: true,
    nativeAudit: audit,
    visibleSignals,
    visibleSupplies,
    powerInterfacePresentationChanges: plan.symbolOverrides || [],
    ...(followed.warnings.length && { drawingWarnings: followed.warnings }),
    nativeMarkerSeats: {
      actions: seating.actions,
      attempts: seating.attempts,
      // The editor replays these edits in order as one atomic transaction.
      transactions: seatTransactions,
      ...(restoredSplitLabels.length && { restoredSplitLabels }),
    },
  };
  return {
    project: roundtrip,
    serialized,
    ...(drawing === undefined ? {} : { svg: drawing }),
    report,
  };
}

// The editor retargets a cell default to the lexically first fragment after
// splitting a named supply. Require a new fragment of the original formal
// supply, with its old conductor, terminal and hidden B membership intact.
function sameSplitDefault(
  source: SchematicDocument,
  saved: SchematicDocument,
  instanceId: string,
  kind: "nmos" | "pmos",
  from: string,
  to: string,
) {
  const field = kind === "nmos" ? "nmosNetId" : "pmosNetId";
  if (
    source.mosBulkDefaults?.[field] !== from ||
    saved.mosBulkDefaults?.[field] !== to ||
    source.nets.some((n) => n.id === to)
  )
    return false;
  const before =
    resolveCommittedDocumentLogicalNets(source).byBaseNetId.get(from);
  const after = resolveCommittedDocumentLogicalNets(saved).byBaseNetId.get(to);
  return Boolean(
    before?.name &&
    after &&
    !before.conflicts.length &&
    !after.conflicts.length &&
    before.baseNetIds.length === 1 &&
    after.baseNetIds.includes(from) &&
    before.name === after.name &&
    before.scope === after.scope &&
    before.powerDomain === after.powerDomain &&
    before.formalTerminalIds.length === 1 &&
    after.formalTerminalIds.length === 1 &&
    before.formalTerminalIds[0] === after.formalTerminalIds[0] &&
    saved.netlist?.terminals.some(
      (p) => p.netId === from && p.id === before.formalTerminalIds[0],
    ) &&
    saved.nets
      .find((n) => n.id === to)
      ?.terminals.some((t) => t.instanceId === instanceId && t.pinName === "B"),
  );
}

function verifyNativeDrawing(
  project: CircuitProject,
  document: SchematicDocument,
  resolver: ReturnType<typeof createProjectSymbolResolver>,
  plan: NativePlan,
  actions: ReturnType<typeof seatLeftoverMarkers>["actions"],
  after: SchematicDocument,
) {
  const documentId = document.id;
  const draft = plan.resultKind === "editable_draft";
  for (const instance of document.instances) {
    const copy = after.instances.find((i) => i.id === instance.id);
    const expectedSymbol =
      (plan.symbolOverrides || []).find((c) => c.instanceId === instance.id)
        ?.symbolId || instance.symbolId;
    if (
      !copy ||
      copy.symbolId !== expectedSymbol ||
      copy.reference !== instance.reference ||
      JSON.stringify(copy.importProvenance) !==
        JSON.stringify(instance.importProvenance) ||
      JSON.stringify(copy.netlist) !== JSON.stringify(instance.netlist)
    )
      throw new Error(
        `Native device identity or model changed: ${instance.id}`,
      );
  }
  const next = {
    ...project,
    documents: project.documents.map((d) => (d.id === documentId ? after : d)),
  };
  const comparison = checkElectrical(project, next);
  if (!comparison.equal) {
    const { before: beforeGraph, after: afterGraph } = comparison;
    const failure = {
      status: "failed",
      code: "NATIVE_ELECTRICAL_EQUIVALENCE_FAILED",
      documentId,
      message:
        comparison.status === "different"
          ? "Native electrical connectivity, model parameters or exported terminal order changed; the drawing was preserved."
          : "Electrical equivalence could not be verified. The drawing was preserved.",
      details: {
        method: comparison.method,
        comparison: comparison.status,
        beforeReason:
          beforeGraph.status === "uncheckable" ? beforeGraph.reason : undefined,
        afterReason:
          afterGraph.status === "uncheckable" ? afterGraph.reason : undefined,
        beforeStatus: beforeGraph.status,
        afterStatus: afterGraph.status,
        beforePorts: (beforeGraph.status === "ready"
          ? beforeGraph.graph
          : undefined
        )?.labels.filter((s) => s.startsWith("port:")),
        afterPorts: (afterGraph.status === "ready"
          ? afterGraph.graph
          : undefined
        )?.labels.filter((s) => s.startsWith("port:")),
      },
    };
    throw new Error(failure.code + ": " + failure.message, { cause: failure });
  }
  if (
    project.topDocumentId !== documentId &&
    !checkElectrical(
      { ...project, topDocumentId: documentId },
      { ...next, topDocumentId: documentId },
    ).equal
  )
    throw new Error("NATIVE_CELL_ELECTRICAL_EQUIVALENCE_FAILED");
  const serialized = serializeProject(next);
  const roundtrip = parseProject(serialized);
  // Saving sorts Base Net memberships (not the ordered Cell interface).
  // Compare untouched documents on the same side of that codec boundary.
  const baseline =
    project.documents.length > 1
      ? parseProject(serializeProject(project))
      : project;
  for (const untouched of baseline.documents.filter(
    (d) => d.id !== documentId,
  )) {
    const copy = roundtrip.documents.find((d) => d.id === untouched.id);
    if (
      JSON.stringify(canonical(copy)) !== JSON.stringify(canonical(untouched))
    )
      throw new Error("UNSELECTED_DOCUMENT_CHANGED");
  }
  const saved = roundtrip.documents.find((d) => d.id === documentId);
  if (!saved) throw new Error("NATIVE_ROUNDTRIP_ELECTRICAL_MISMATCH");
  verifyMarkerPlacements(project, document, saved);
  const savedResolver = createProjectSymbolResolver(roundtrip, builtInSymbols);
  for (const instance of document.instances) {
    const kind = mosBulkKind(instance);
    if (!kind) continue;
    const binding = saved.instances.find(
      (i) => i.id === instance.id,
    )?.mosBulkBinding;
    const originalBinding = instance.mosBulkBinding;
    const sameNet =
      binding?.netId === originalBinding?.netId ||
      (!draft &&
        binding?.origin === "cell-default" &&
        originalBinding?.origin === "cell-default" &&
        sameSplitDefault(
          document,
          saved,
          instance.id,
          kind,
          originalBinding.netId,
          binding.netId,
        ));
    if (binding?.origin !== originalBinding?.origin || !sameNet)
      throw new Error(`NATIVE_MOS_BULK_BINDING_CHANGED: ${instance.id}.B`);
    const body = {
      kind: "terminal",
      instanceId: instance.id,
      pinName: "B",
    } as const;
    if (
      isVisibleEndpoint(document, resolver, body) &&
      !isVisibleEndpoint(saved, savedResolver, body)
    )
      throw new Error(`NATIVE_MOS_BODY_HIDDEN: ${instance.id}.B`);
  }
  for (const pin of plan.expectedPins) {
    const actual = resolveEndpointConnection(
      saved,
      savedResolver,
      pin.endpoint,
    );
    const seat = actions.find(
      (a) =>
        a.instanceId === pin.endpoint.instanceId &&
        a.pinName === pin.endpoint.pinName,
    );
    const expected = seat?.expectedPin || pin.position;
    if (
      !actual ||
      Math.abs(actual.contactPoint.x - expected.x) > 1e-7 ||
      Math.abs(actual.contactPoint.y - expected.y) > 1e-7
    )
      throw new Error(
        `NATIVE_PIN_GEOMETRY_MISMATCH: ${JSON.stringify(pin.endpoint)}`,
      );
  }
  if (!checkElectrical(project, roundtrip).equal)
    throw new Error("NATIVE_ROUNDTRIP_ELECTRICAL_MISMATCH");
  const audit = auditRouting(saved, savedResolver);
  if (audit.unsafeProblems.length)
    throw new Error(
      "NATIVE_ROUTE_AUDIT_FAILED: " + JSON.stringify(audit.unsafeProblems),
    );
  verifyAuthoredDivisions(document, saved, { preserveMembership: draft });
  const visibleSignals = verifyVisibleRouting(saved, savedResolver, plan, {
    allowIncomplete: draft,
  });
  // A draft leaves manual routing to do; one with nothing left to route was
  // never verified as a complete layout, so it is refused rather than shown.
  if (
    draft &&
    !(
      "remainingConnections" in visibleSignals &&
      visibleSignals.remainingConnections
    )
  )
    throw new Error("NATIVE_DRAFT_WITHOUT_REMAINING_CONNECTIONS");
  const visibleSupplies = verifyVisibleSupplies(
    saved,
    savedResolver,
    plan,
    document,
    roundtrip,
  );

  return {
    saved,
    savedResolver,
    serialized,
    roundtrip,
    visibleSignals,
    visibleSupplies,
    audit,
  };
}
