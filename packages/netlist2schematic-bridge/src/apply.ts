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
import { projectElectricalGraph, compareElectricalGraphs } from "@icm/netlist";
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
  const key = (t: { instanceId: string; pinName: string }) =>
    JSON.stringify([t.instanceId, t.pinName]);
  const origin = new Map<string, string>();
  for (const net of source.nets)
    for (const t of net.terminals) origin.set(key(t), net.id);
  const logical = preserveMembership
    ? resolveCommittedDocumentLogicalNets(saved).byBaseNetId
    : undefined;
  const owners = new Map<string, string>();
  for (const net of saved.nets) {
    const group = logical?.get(net.id);
    if (group) for (const pin of net.terminals) owners.set(key(pin), group.id);
    const sources = new Set(
      net.terminals.flatMap((t) => origin.get(key(t)) ?? []),
    );
    if (sources.size > 1)
      throw new Error(`NATIVE_AUTHORED_DIVISION_CHANGED: ${net.id}`);
  }
  if (preserveMembership)
    for (const net of source.nets) {
      const savedIds = new Set(
        net.terminals.map((pin) => owners.get(key(pin))),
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

interface ApplyOptions {
  project: CircuitProject;
  bytes: Uint8Array;
  documentId: string;
  plan: NativePlanCandidates;
  svg: boolean;
  allowDraft?: boolean;
  reservedEdits?: number;
}

export function applyNativePlan(options: ApplyOptions) {
  const { bytes, documentId, allowDraft } = options;
  const project = sourceProject(bytes, options.project);
  const document = project.documents.find((d) => d.id === documentId);
  if (!document) throw new Error(`Unknown Document ${documentId}`);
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
    document,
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
  const beforeGraph = projectElectricalGraph(project);
  const afterGraph = projectElectricalGraph(next);
  if (
    beforeGraph.status !== "ready" ||
    afterGraph.status !== "ready" ||
    compareElectricalGraphs(beforeGraph.graph, afterGraph.graph) !== "equal"
  ) {
    const failure = {
      status: "failed",
      code: "NATIVE_ELECTRICAL_EQUIVALENCE_FAILED",
      documentId,
      message:
        "Native electrical connectivity or exported terminal order changed; the drawing was preserved.",
      details: {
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
  const beforeCell = projectElectricalGraph({
    ...project,
    topDocumentId: documentId,
  });
  const afterCell = projectElectricalGraph({
    ...next,
    topDocumentId: documentId,
  });
  if (
    beforeCell.status !== "ready" ||
    afterCell.status !== "ready" ||
    compareElectricalGraphs(beforeCell.graph, afterCell.graph) !== "equal"
  )
    throw new Error("NATIVE_CELL_ELECTRICAL_EQUIVALENCE_FAILED");
  const serialized = serializeProject(next);
  const roundtrip = parseProject(serialized);
  for (const untouched of project.documents.filter(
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
    if (!mosBulkKind(instance)) continue;
    const binding = saved.instances.find(
      (i) => i.id === instance.id,
    )?.mosBulkBinding;
    if (
      binding?.origin !== instance.mosBulkBinding?.origin ||
      binding?.netId !== instance.mosBulkBinding?.netId
    )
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
  const graph = projectElectricalGraph(roundtrip);
  if (
    graph.status !== "ready" ||
    compareElectricalGraphs(beforeGraph.graph, graph.graph) !== "equal"
  )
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
