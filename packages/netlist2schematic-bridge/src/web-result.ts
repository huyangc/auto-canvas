import { isDeepStrictEqual } from "node:util";
import { auditRouting, type AutoLayoutResult } from "@icm/auto-layout";
import { assessImportReference, resolveEndpointConnection } from "@icm/derived";
import {
  executeTransaction,
  MAX_SCHEMATIC_EDITS_PER_TRANSACTION,
  type SchematicEdit,
} from "@icm/edit-engine";
import {
  CURRENT_MODEL_SCHEMA_VERSION,
  type CircuitProject,
  type SchematicDocument,
} from "@icm/model";
import { checkElectrical } from "./electrical-check.js";
import { parseProject, serializeProject } from "@icm/project-protocol";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { verifyDrawingFollow } from "./drawing-follow.js";
import { sourceProject, type applyNativePlan } from "./apply.js";
import { draftMembership, type NativePlanCandidates } from "./native-plan.js";
import { sha256 } from "./python-json.js";
import { verifyVisibleRouting } from "./visible-routing.js";
import { verifyVisibleSupplies } from "./visible-supplies.js";
import type { WirePlan } from "./run.js";
import type { Profile } from "./profile.js";

// Check the saved selection independently of the adapter report. The editor
// may split wires at junctions and add port leads; verifyVisibleRouting then
// checks that the actual drawing covers every interval in this reference.
export function verifyWebWinner(
  winner: WirePlan,
  selected: WirePlan["selected_candidate"],
  names: Profile["net_names"],
  plan: NativePlanCandidates,
  document: SchematicDocument,
  floatingNodes: readonly string[] = [],
) {
  if (
    winner.result_kind !== "complete" ||
    winner.source_hash !== plan.source.sha256 ||
    winner.selected_candidate !== selected ||
    plan.resultKind !== "complete"
  )
    throw new Error("WEB_ENGINE_WINNER_MISMATCH");
  const placed = new Map(document.instances.map((i) => [i.id, i.placement]));
  for (const part of winner.components) {
    const pose = placed.get(part.instance_id);
    if (
      !pose ||
      pose.rotation !== part.rotation ||
      pose.mirror !== part.mirror ||
      pose.position.x !== part.position.x ||
      pose.position.y !== part.position.y
    )
      throw new Error("WEB_ENGINE_PLACEMENT_MISMATCH: " + part.instance_id);
  }
  const byName = new Map(
    Object.entries(names).map(([id, alias]) => [alias, id]),
  );
  for (const [alias, segments] of Object.entries(winner.routes)) {
    const id = byName.get(alias);
    // No native wire exists for an intentionally open contact. The name
    // alone is never evidence: an authored net can also start with "floating_".
    if (id === undefined && floatingNodes.includes(alias)) continue;
    if (
      !id ||
      !isDeepStrictEqual(plan.signalGeometry[id]?.coreSegments, segments)
    )
      throw new Error("WEB_ENGINE_ROUTE_MISMATCH: " + alias);
  }
}

function equivalent(a: CircuitProject, b: CircuitProject) {
  return checkElectrical(a, b).equal;
}

/** Verify the exact transaction the editor will apply to its posted Document. */
export function browserResult({
  bytes,
  project,
  documentId,
  plan,
  validation,
  expected,
  allowDraft = false,
  presentation,
}: {
  bytes: Uint8Array;
  project: CircuitProject;
  documentId: string;
  plan: NativePlanCandidates;
  validation: ReturnType<typeof applyNativePlan>["report"];
  expected: CircuitProject;
  allowDraft?: boolean;
  presentation?:
    { document: SchematicDocument; edits: SchematicEdit[] } | undefined;
}) {
  if (
    "usedJunctionGridFallback" in validation &&
    validation.usedJunctionGridFallback &&
    plan.junctionGridFallback
  )
    plan = plan.junctionGridFallback;
  const original = project.documents.find((d) => d.id === documentId);
  const nativeInput = presentation?.document ?? original;
  const draft = plan.resultKind === "editable_draft";
  if (
    draft &&
    (!allowDraft ||
      validation.status !== "editable_draft" ||
      validation.complete !== false ||
      validation.geometryValid !== true)
  )
    throw new Error("EDITABLE_DRAFT_POLICY_REQUIRED");
  if (
    plan.protocolVersion !== 1 ||
    plan.source.sha256 !== sha256(bytes) ||
    plan.projectId !== project.id ||
    !original ||
    !nativeInput ||
    plan.documentId !== documentId ||
    plan.expectedRevision !== nativeInput.revision ||
    (presentation && nativeInput.revision !== original.revision + 1) ||
    plan.nativeModelVersion !== CURRENT_MODEL_SCHEMA_VERSION ||
    (!draft && validation.status !== "valid") ||
    validation.sourceSha256 !== plan.source.sha256 ||
    validation.documentId !== documentId
  )
    throw new Error("STALE_OR_UNVERIFIED_WEB_PLAN");
  try {
    sourceProject(
      bytes,
      presentation
        ? {
            ...project,
            documents: project.documents.map((d) =>
              d === original ? presentation.document : d,
            ),
          }
        : project,
    );
  } catch (cause) {
    throw new Error("STALE_OR_UNVERIFIED_WEB_PLAN", { cause });
  }
  const edits = [
    ...(presentation?.edits ?? []),
    ...plan.edits,
    ...(draft
      ? draftMembership(nativeInput, plan.edits, plan.powerMarkers).joins
      : []),
    ...validation.nativeMarkerSeats.transactions.flatMap((t) => t.edits),
  ];
  if (edits.length > MAX_SCHEMATIC_EDITS_PER_TRANSACTION)
    throw new Error("Combined native transaction exceeds 1024 edits");
  const resolver = createProjectSymbolResolver(project, builtInSymbols);
  const committed = executeTransaction(
    original,
    {
      transactionId: plan.transactionId,
      documentId,
      expectedRevision: original.revision,
      actor: { kind: "agent", id: "netlist2schematic-web" },
      edits,
    },
    {
      symbolResolver: resolver,
      externalSubcircuitDefinitions: project.externalSubcircuitDefinitions,
    },
  );
  if (!committed.ok)
    throw new Error(
      "ATOMIC_BROWSER_TRANSACTION_FAILED: " +
        JSON.stringify(committed.diagnostics),
    );
  const document = committed.document;
  const next = {
    ...project,
    documents: project.documents.map((d) =>
      d.id === documentId ? document : d,
    ),
  };
  if (
    !equivalent(project, next) ||
    !equivalent(
      { ...project, topDocumentId: documentId },
      { ...next, topDocumentId: documentId },
    )
  )
    throw new Error("WEB_ELECTRICAL_EQUIVALENCE_FAILED");
  const expectedDocument = expected.documents.find((d) => d.id === documentId);
  if (expectedDocument?.instances.length !== document.instances.length)
    throw new Error("WEB_INSTANCE_SET_CHANGED");
  for (const instance of expectedDocument.instances) {
    const actual = document.instances.find((i) => i.id === instance.id);
    if (!isDeepStrictEqual(actual, instance))
      throw new Error("WEB_ATOMIC_INSTANCE_MISMATCH: " + instance.id);
  }
  for (const pin of plan.expectedPins) {
    const geometry = resolveEndpointConnection(
      document,
      resolver,
      pin.endpoint,
    );
    const seat = validation.nativeMarkerSeats.actions.find(
      (a) =>
        a.instanceId === pin.endpoint.instanceId &&
        a.pinName === pin.endpoint.pinName,
    );
    const target = seat?.expectedPin ?? pin.position;
    if (
      !geometry ||
      geometry.contactPoint.x !== target.x ||
      geometry.contactPoint.y !== target.y
    )
      throw new Error("WEB_PIN_MISMATCH");
  }
  const audit = auditRouting(document, resolver);
  if (
    audit.unsafeProblems.length ||
    (["wireLength", "crossings", "bends"] as const).some(
      (k) => audit[k] !== validation.nativeAudit[k],
    )
  )
    throw new Error("WEB_ATOMIC_ROUTE_AUDIT_FAILED: " + JSON.stringify(audit));
  const visibleSignals = verifyVisibleRouting(document, resolver, plan, {
    allowIncomplete: draft,
  });
  const visibleSupplies = verifyVisibleSupplies(
    document,
    resolver,
    plan,
    nativeInput,
    next,
  );
  const roundtrip = parseProject(serializeProject(next));
  if (!equivalent(project, roundtrip)) throw new Error("WEB_ROUNDTRIP_FAILED");
  const saved = roundtrip.documents.find((d) => d.id === documentId)!;
  const warnings = validation.drawingWarnings ?? [];
  verifyDrawingFollow(nativeInput, saved, resolver, plan, warnings);
  if (
    !isDeepStrictEqual(saved.drafting, expectedDocument.drafting) ||
    !isDeepStrictEqual(saved.annotations, expectedDocument.annotations)
  )
    throw new Error("WEB_ATOMIC_DRAWING_MISMATCH");
  const diagnostics: AutoLayoutResult["diagnostics"] = warnings.map((w) => ({
    severity: "warning",
    code: "AUTO_LAYOUT_DRAWING_FOLLOW",
    rule: "drawing-placement",
    message: `${w.message} (${w.objectId})`,
  }));
  if (draft) {
    if (!visibleSignals.nets)
      throw new Error("WEB_DRAFT_WITHOUT_SIGNAL_GEOMETRY");
    diagnostics.push({
      severity: "warning",
      code: "NETLIST2SCHEMATIC_EDITABLE_DRAFT",
      rule: "manual-routing",
      message: `Routing is incomplete. Editable draft applied: ${visibleSignals.nets.filter((n) => n.connected).length}/${visibleSignals.nets.length} signal nets connected; ${visibleSignals.remainingConnections} joins remain. Follow the flightlines to finish wiring. This is not a fully routed result.`,
    });
  }
  return {
    documentId,
    resultKind: draft ? ("editable_draft" as const) : ("complete" as const),
    result: { edits, groups: [], diagnostics } satisfies AutoLayoutResult,
    validation: {
      complete: !draft,
      geometryValid: true,
      electricalEquivalent: true,
      atomicTransaction: true,
      nativeAudit: audit,
      visibleSignals,
      visibleSupplies,
      pendingRoutingGuides: assessImportReference(document, resolver).guides
        .length,
      expectedRevision: original.revision,
      engine: "Netlist2Schematic",
    },
  };
}
