import { visibleInstanceBounds } from "@icm/derived";
import { MAX_SCHEMATIC_EDITS_PER_TRANSACTION } from "@icm/edit-engine";
import {
  equalJsonValue,
  freezeSnapshot,
  type Point,
  type SchematicDocument,
} from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import {
  canCompact,
  anchorsFollow,
  translatePlan,
  translateRoute,
} from "./channel-compaction.js";
import {
  draftingTranslation,
  withDraftingTranslation,
} from "./drafting-search.js";
import { drawingCandidates, movesClear } from "./drawing-candidates.js";
import { checkedDrawing } from "./drawing-guards.js";
import { preservePortSeats } from "./drawing-ports.js";
import { enclosingBox } from "./geometry.js";
import { emptyChoices } from "./layout-choices.js";
import { calibratedScore } from "./routed-search-score.js";
import { auditWithPairs } from "./routing-audit.js";
import { copyRuleEdits } from "./rule-trace.js";
import {
  ambiguousContact,
  proposedTracks,
  tracksPreserved,
} from "./shared-track.js";
import { replayEdits, type ReplayCheck } from "./transaction.js";
import type { AutoLayoutResult } from "./types.js";

type Drawing = { result: AutoLayoutResult; final: SchematicDocument };

// In the local frame a slide can shorten the lead of the leftmost or
// uppermost device. Compensate with a translation of the whole plan, so
// the device itself can stay put. Never round a fractional change of origin.
function restoreOrigin(
  before: ReturnType<typeof enclosingBox>,
  proposed: SchematicDocument,
  leadingOnly: boolean,
  resolver: SymbolResolver,
) {
  const box = enclosingBox(proposed, resolver);
  const dx = Math.round(before.x - box.x),
    dy = Math.round(before.y - box.y);
  const grid = proposed.presentation.grid;
  if (
    (leadingOnly && !dx && !dy) ||
    dx > 0 ||
    dy > 0 ||
    dx % grid ||
    dy % grid ||
    Math.abs(before.x - box.x - dx) > 1e-7 ||
    Math.abs(before.y - box.y - dy) > 1e-7
  )
    return;
  const move = (p: Point) => ({ x: p.x + dx, y: p.y + dy });
  const expected: SchematicDocument = {
    ...proposed,
    instances: proposed.instances.map((i) => ({
      ...i,
      placement: i.placement && {
        ...i.placement,
        position: move(i.placement.position),
      },
    })),
    junctions: proposed.junctions.map((j) => ({
      ...j,
      position: move(j.position),
    })),
    routes: proposed.routes.map((w) => translateRoute(w, move)),
  };
  return { expected, move };
}

// Keep R182's winner, including the finished caption seats. R185 revisits
// individual slides that need origin compensation. R187 carries short
// leads with the moving group and only compensates if the origin moved.
export function shortenLeads(
  source: SchematicDocument,
  resolver: SymbolResolver,
  drawing: Drawing,
  stopped: () => boolean,
  gateSource: SchematicDocument,
  reserved: number,
  pass: "R185" | "R187",
  acceptReplay?: ReplayCheck,
) {
  const budget = { probes: 32, replays: 6 };
  // A slide can release another short lead. Rebuild from the accepted
  // geometry while sharing the same probe and transaction limits.
  for (
    let attempt = 0;
    attempt < 3 && budget.probes && budget.replays;
    attempt++
  ) {
    const next = shortenOnce(
      source,
      resolver,
      drawing,
      stopped,
      gateSource,
      reserved,
      pass,
      budget,
      acceptReplay,
    );
    if (next === drawing) break;
    drawing = next;
  }
  return drawing;
}

function shortenOnce(
  source: SchematicDocument,
  resolver: SymbolResolver,
  drawing: Drawing,
  stopped: () => boolean,
  gateSource: SchematicDocument,
  reserved: number,
  pass: "R185" | "R187",
  budget: { probes: number; replays: number },
  acceptReplay?: ReplayCheck,
) {
  const { result, final } = drawing;
  const limit = MAX_SCHEMATIC_EDITS_PER_TRANSACTION - reserved;
  if (
    stopped() ||
    result.edits.length >= limit ||
    !canCompact(drawing) ||
    final.annotations.some((a) => a.anchor.kind === "free") ||
    source.layoutGroups.some((g) => g.locked || g.kind === "custom")
  )
    return drawing;
  const origin = enclosingBox(final, resolver);
  if (stopped()) return drawing;
  const leading =
    pass === "R187"
      ? "linked"
      : new Set(
          visibleInstanceBounds(final, resolver)
            .filter((b) => b.bounds.x === origin.x || b.bounds.y === origin.y)
            .map((b) => b.id),
        );
  if (stopped()) return drawing;
  const before = auditWithPairs(final, resolver, undefined, stopped);
  if (!before || stopped() || before.problems.length) return drawing;
  const validPorts = preservePortSeats(resolver, stopped);
  const valid = (trial: ReturnType<typeof auditWithPairs>) =>
    trial !== undefined &&
    !trial.problems.length &&
    trial.bends <= before.bends &&
    trial.crossings <= before.crossings &&
    trial.crossingPairs <= before.crossingPairs &&
    trial.wireLength < before.wireLength;
  for (const { routes, prefix, saved } of drawingCandidates(
    final,
    resolver,
    stopped,
    result.groups,
    before.crossings > 0,
    leading,
  )) {
    if (stopped() || !budget.probes || !budget.replays) break;
    if (
      saved <= 0 ||
      result.edits.length + prefix.length + routes.length > limit
    )
      continue;
    budget.probes--;
    const proposal = proposedTracks(final, prefix, routes);
    if (acceptReplay && !acceptReplay(proposal)) continue;
    const plan = restoreOrigin(origin, proposal, pass === "R185", resolver);
    if (
      !plan ||
      stopped() ||
      // Planning may persist recognized groups. On a grouped input
      // only allow restoration of its exact existing placements.
      (source.layoutGroups.length &&
        !equalJsonValue(plan.expected.instances, source.instances)) ||
      !movesClear(final, plan.expected, resolver, prefix) ||
      stopped() ||
      ambiguousContact(proposal, resolver, routes, stopped) ||
      stopped() ||
      !valid(auditWithPairs(proposal, resolver, undefined, stopped))
    )
      continue;
    if (stopped()) break;
    const edits = translatePlan(
      [
        ...result.edits,
        ...prefix,
        ...routes.map((route) => ({ kind: "set_route_path" as const, route })),
      ],
      plan.move,
    );
    budget.replays--;
    if (stopped()) break;
    const tx = replayEdits(source, resolver, edits);
    if (stopped() || !tx.ok || tx.document === source) continue;
    if (acceptReplay && !acceptReplay(tx.document)) continue;
    const after = freezeSnapshot(tx.document);
    if (
      stopped() ||
      !tracksPreserved(plan.expected, after, resolver, routes) ||
      !anchorsFollow(final, after, resolver, stopped) ||
      stopped()
    )
      continue;
    const bounds = enclosingBox(after, resolver);
    if (
      origin.x !== bounds.x ||
      origin.y !== bounds.y ||
      bounds.width > origin.width ||
      bounds.height > origin.height
    )
      continue;
    const changed = new Set(routes.map((w) => w.id));
    if (
      stopped() ||
      ambiguousContact(
        after,
        resolver,
        after.routes.filter((w) => changed.has(w.id)),
        stopped,
      ) ||
      stopped() ||
      !valid(auditWithPairs(after, resolver, undefined, stopped)) ||
      stopped() ||
      !validPorts(final, after) ||
      !checkedDrawing(final, after, gateSource, resolver, stopped, "R182") ||
      stopped()
    )
      continue;
    const next = withDraftingTranslation(
      { ...result, edits },
      draftingTranslation(result),
    );
    const score = calibratedScore(
      { final: after, result: next, choices: emptyChoices() },
      resolver,
    );
    if (
      stopped() ||
      score >
        calibratedScore({ ...drawing, choices: emptyChoices() }, resolver) ||
      stopped()
    )
      continue;
    copyRuleEdits(result.edits, edits);
    return { result: next, final: after };
  }
  return drawing;
}
