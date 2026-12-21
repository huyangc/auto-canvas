import { preservesDrawingReflections } from "./drawing-ports.js";
import { visibleInstanceBounds } from "@icm/derived";
import { compareLabelReadings } from "./drawing-labels.js";
import {
  snapshotRead,
  plannedGeometry,
  planningMemo,
} from "./planning-reuse.js";
import { preservesReadableRcBranches } from "./series-rc-layout.js";
import { retainsRcBends, seriesRcReading } from "./series-rc-reading.js";
import {
  equalJsonValue,
  routeEndpoints,
  type Point,
  type Rect,
  type SchematicDocument,
} from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import { classifyNets } from "./net-roles.js";
import { parallelWireClearance } from "./parallel-wire-clearance.js";
import { railCrossingMetrics } from "./readability-rail-crossings.js";
import { readabilityRegressed } from "./readability.js";
import { routedGuards } from "./routed-search-score.js";
import { terminalPartition } from "./transaction.js";
import {
  checkTrialGate0V2,
  compareEnergyV2,
  routingEnergyV2,
  computeEnergyV2,
} from "./v2/energy.js";

// The winner of one pass is the incumbent for the next. Reuse only
// within the current public plan, keyed by both snapshot and resolver.
export function drawingEnergy(
  doc: SchematicDocument,
  resolver: SymbolResolver,
) {
  return planningMemo(doc, resolver, "drawingEnergy", () =>
    routingEnergyV2(doc, resolver),
  );
}

export function functionalEnergy(
  doc: SchematicDocument,
  resolver: SymbolResolver,
) {
  return planningMemo(doc, resolver, "functionalEnergy", () =>
    computeEnergyV2(doc, resolver),
  );
}

function softVisualSubCrossingKey(key: string) {
  return (
    key === "outOfCorridorGrids" ||
    key === "crowdedJunctions" ||
    key === "offCenterPassives" ||
    key === "tightSymbolWires" ||
    key === "fourWayJunctions"
  );
}

function relativeMeasure(key: string) {
  return (
    key === "normalizedDetour" ||
    key === "aspectRatio" ||
    key === "voidRatio" ||
    key === "forwardFlowOpportunities" ||
    key === "crossCoupledExemptCrossings"
  );
}

// A previously verified drawing can have a longer return but leave
// the crossing clear of a junction. Only undo compaction if both
// full scores agree and every absolute defect is at least as good.
export function preferOriginalDrawing(
  before: ReturnType<typeof functionalEnergy>,
  after: ReturnType<typeof functionalEnergy>,
) {
  if (before.total >= after.total || compareEnergyV2(before, after) >= 0)
    return false;
  const a = before.details,
    b = after.details;
  for (const key of Object.keys(a) as (keyof typeof a)[]) {
    if (!relativeMeasure(key) && key !== "wireLength" && a[key] > b[key])
      return false;
  }
  return true;
}

// A centred T can have fewer corners if its stem is pushed onto one
// arm. Preserve the reflection of both paths about the stem even when
// the devices are not part of a recognized transistor pair.
function centredJunctions(doc: SchematicDocument, resolver: SymbolResolver) {
  return planningMemo(doc, resolver, "centredJunctions", () => {
    const incident = new Map<
      string,
      Array<{ id: string; line: readonly Point[] }>
    >();
    for (const wire of doc.routes) {
      for (const [i, e] of routeEndpoints(wire).entries()) {
        if (e.kind !== "junction") continue;
        const line = plannedGeometry(doc, resolver, wire)?.centerline;
        if (!line) continue;
        const arms = incident.get(e.junctionId) ?? [];
        arms.push({ id: wire.id, line: i ? [...line].reverse() : line });
        incident.set(e.junctionId, arms);
      }
    }
    const found = new Set<string>();
    for (const [id, arms] of incident) {
      if (arms.length !== 3) continue;
      for (const stem of arms) {
        const [tap, next] = stem.line;
        if (!tap || !next) continue;
        const axis = tap.x === next.x ? "x" : "y",
          other = axis === "x" ? "y" : "x";
        if (tap[other] === next[other] || tap[axis] !== next[axis]) continue;
        const [left, right] = arms
          .filter((arm) => arm !== stem)
          .map((a) => a.line);
        if (
          !left ||
          !right ||
          left.length !== right.length ||
          left[1]?.[other] !== tap[other] ||
          left[1][axis] === tap[axis]
        )
          continue;
        if (
          left.every((p, i) => {
            const q = right[i];
            return (
              q &&
              p[other] === q[other] &&
              p[axis] - tap[axis] === tap[axis] - q[axis]
            );
          })
        )
          found.add(JSON.stringify([id, axis, stem.id]));
      }
    }
    return found;
  });
}

// R10 rejects overlaps. Also keep a reader's margin around a symbol:
// shortening a return path can leave it almost touching a pin without
// actually crossing the body. A one-grid pitch includes the ink on
// both sides. Keep three quarters of that pitch clear between bounds.
export function tightGaps(
  doc: SchematicDocument,
  resolver: SymbolResolver,
  stopped: () => boolean,
) {
  return planningMemo(
    doc,
    resolver,
    "drawingTightGaps",
    () => {
      const limit = doc.presentation.grid * 0.75;
      const boxes = visibleInstanceBounds(doc, resolver);
      const gaps = new Map<string, number>();
      function gap(a: Rect, b: Rect) {
        return Math.max(
          0,
          a.x - b.x - b.width,
          b.x - a.x - a.width,
          a.y - b.y - b.height,
          b.y - a.y - a.height,
        );
      }
      for (const [i, body] of boxes.entries()) {
        if (stopped()) return;
        for (let j = 0; j < i; j++) {
          const other = boxes[j];
          if (!other) continue;
          const d = gap(body.bounds, other.bounds);
          if (d < limit) gaps.set(JSON.stringify([body.id, other.id]), d);
        }
      }
      const boxById = new Map(boxes.map((b) => [b.id, b.bounds]));
      const juncById = new Map(doc.junctions.map((j) => [j.id, j.position]));
      const subGridLandingGap = new Map<string, Map<string, number>>();
      for (const wire of doc.routes) {
        const [a, b] = routeEndpoints(wire);
        const term =
          a.kind === "terminal" && b.kind === "junction"
            ? { instanceId: a.instanceId, junctionId: b.junctionId }
            : b.kind === "terminal" && a.kind === "junction"
              ? { instanceId: b.instanceId, junctionId: a.junctionId }
              : undefined;
        if (!term) continue;
        const ownerBox = boxById.get(term.instanceId);
        const jPos = juncById.get(term.junctionId);
        if (!ownerBox || !jPos) continue;
        const geom = plannedGeometry(doc, resolver, wire);
        if (!geom || geom.segments.length !== 1) continue;
        const seg = geom.segments[0];
        if (!seg) continue;
        const len =
          Math.abs(seg.to.x - seg.from.x) + Math.abs(seg.to.y - seg.from.y);
        const jGap = gap(
          { x: jPos.x, y: jPos.y, width: 0, height: 0 },
          ownerBox,
        );
        if (len <= doc.presentation.grid && jGap < limit) {
          let byJunc = subGridLandingGap.get(term.instanceId);
          if (!byJunc) {
            byJunc = new Map();
            subGridLandingGap.set(term.instanceId, byJunc);
          }
          byJunc.set(
            term.junctionId,
            Math.min(byJunc.get(term.junctionId) ?? Infinity, jGap),
          );
        }
      }
      for (const wire of doc.routes) {
        if (stopped()) return;
        const [a, b] = routeEndpoints(wire);
        const legs = plannedGeometry(doc, resolver, wire)?.segments.map(
          ({ from, to }) => ({
            from,
            nx: from.y - to.y,
            ny: to.x - from.x,
            x: Math.min(from.x, to.x),
            y: Math.min(from.y, to.y),
            width: Math.abs(from.x - to.x),
            height: Math.abs(from.y - to.y),
          }),
        );
        if (!legs) return;
        for (const { id, bounds } of boxes) {
          if (
            (a.kind === "terminal" && a.instanceId === id) ||
            (b.kind === "terminal" && b.instanceId === id)
          )
            continue;
          const aLanding =
            a.kind === "junction"
              ? subGridLandingGap.get(id)?.get(a.junctionId)
              : undefined;
          const bLanding =
            b.kind === "junction"
              ? subGridLandingGap.get(id)?.get(b.junctionId)
              : undefined;
          const ownLanding =
            aLanding !== undefined && bLanding !== undefined
              ? Math.min(aLanding, bLanding)
              : (aLanding ?? bLanding);
          let d = limit;
          for (const leg of legs) {
            const axes = gap(leg, bounds);
            if (axes >= d) continue;
            const { nx, ny, from } = leg;
            if (!nx || !ny) {
              d = axes;
              continue;
            }
            // Expand the box equally on both axes until it touches the
            // segment. For a diagonal the segment normal is the third
            // separating axis. A unit expansion adds |nx|+|ny| there.
            const origin = nx * (bounds.x - from.x) + ny * (bounds.y - from.y);
            const x = nx * bounds.width,
              y = ny * bounds.height;
            const lo = origin + Math.min(0, x) + Math.min(0, y);
            const hi = origin + Math.max(0, x) + Math.max(0, y);
            const normal = Math.max(lo, -hi) / (Math.abs(nx) + Math.abs(ny));
            d = Math.min(d, Math.max(axes, normal));
          }
          if (d < limit && (ownLanding === undefined || d + 1e-7 < ownLanding))
            gaps.set(JSON.stringify(["wire", id, wire.id]), d);
        }
      }
      return gaps;
    },
    (value) => value !== undefined,
  );
}

// Run on the normalized source replay. A cheaper score must not conceal
// lost contacts, new unsafe geometry or a less legible rail or label.
export function checkedDrawing(
  final: SchematicDocument,
  after: SchematicDocument,
  gateSource: SchematicDocument,
  resolver: SymbolResolver,
  stopped: () => boolean,
  pass:
    "R181" | "R182" | "R183" | "R184" | "R184-drafting" | "R186" | "v2-reroute",
  functional?: {
    regrouped: number;
    regroupedNets?: ReadonlySet<string>;
    extraWire: number;
    extraCorners?: number;
  },
) {
  const energyOf = functional ? functionalEnergy : drawingEnergy;
  if (
    stopped() ||
    readabilityRegressed(final, after, resolver, stopped) !== false
  )
    return;
  const rails = (d: SchematicDocument) =>
    snapshotRead(d, resolver, "rail-violations", () => {
      const { rails } = classifyNets(d, resolver);
      if (stopped()) return;
      return railCrossingMetrics(d, resolver, rails).violations;
    });
  if (stopped()) return;
  const railCount = rails(after);
  if (railCount === undefined || stopped()) return;
  const priorRails = rails(final);
  if (priorRails === undefined || railCount > priorRails) return;
  if (stopped()) return;
  const clearance = parallelWireClearance(after, resolver);
  if (
    stopped() ||
    clearance.shortfallGrid2 >
      parallelWireClearance(final, resolver).shortfallGrid2
  )
    return;
  if (stopped()) return;
  const guards = routedGuards(final, resolver);
  if (
    stopped() ||
    Object.entries(routedGuards(after, resolver)).some(
      ([k, v]) => v > (guards[k] ?? 0),
    )
  )
    return;
  if (stopped()) return;
  if (pass === "R182" || pass === "R183" || pass === "v2-reroute") {
    const gaps = tightGaps(after, resolver, stopped);
    if (!gaps || stopped()) return;
    if (gaps.size) {
      const prior = tightGaps(final, resolver, stopped);
      if (!prior || stopped()) return;
      if (pass === "v2-reroute") {
        // A new wire tree can replace every segment id. Compare the shortest
        // clearances first, and never introduce an additional tight gap.
        const sorted = (values: Map<string, number>) =>
          [...values.values()].sort((a, b) => a - b);
        const old = sorted(prior);
        if (sorted(gaps).some((d, i) => d + 1e-7 < (old[i] ?? Infinity)))
          return;
      } else
        for (const [pair, d] of gaps)
          if (d + 1e-7 < (prior.get(pair) ?? Infinity)) return;
    }
    if (stopped()) return;
    const centred = centredJunctions(final, resolver);
    if (centred.size) {
      if (stopped()) return;
      const next = centredJunctions(after, resolver);
      if (pass === "v2-reroute") {
        if (functional?.regroupedNets) {
          const finalNetByJunc = new Map(
            final.junctions.map((j) => [j.id, j.netId]),
          );
          const afterNetByJunc = new Map(
            after.junctions.map((j) => [j.id, j.netId]),
          );
          const countProtected = (
            entries: ReadonlySet<string>,
            netByJunc: ReadonlyMap<string, string>,
          ) => {
            let count = 0;
            for (const entry of entries) {
              const parsed = JSON.parse(entry) as [string, string, string];
              const netId = netByJunc.get(parsed[0]);
              if (netId && !functional.regroupedNets?.has(netId)) count++;
            }
            return count;
          };
          if (
            countProtected(next, afterNetByJunc) <
            countProtected(centred, finalNetByJunc)
          )
            return;
        }
        if (next.size + (functional?.regrouped ?? 0) < centred.size) return;
      } else for (const key of centred) if (!next.has(key)) return;
    }
    if (
      stopped() ||
      !preservesDrawingReflections(final, after, resolver, stopped) ||
      stopped() ||
      !preservesReadableRcBranches(
        final,
        after,
        resolver,
        undefined,
        stopped,
      ) ||
      stopped()
    )
      return;
    const priorRc = seriesRcReading(final, resolver);
    if (stopped() || !retainsRcBends(priorRc, seriesRcReading(after, resolver)))
      return;
  }
  if (stopped()) return;
  const labels =
    pass === "R181"
      ? "same"
      : compareLabelReadings(final, after, resolver, stopped);
  if (!labels || labels === "worse") return;
  if (stopped()) return;
  // Reject already losing trials before the two full electrical checks.
  // Caption passes can win on exact ties. Keep those on their usual path.
  if (
    pass === "R181" ||
    pass === "R182" ||
    pass === "R183" ||
    pass === "v2-reroute"
  ) {
    const prior = energyOf(final, resolver);
    if (
      stopped() ||
      energyOf(after, resolver).total >= prior.total ||
      stopped()
    )
      return;
  }
  const partition = terminalPartition(final, resolver);
  if (stopped() || partition !== terminalPartition(after, resolver)) return;
  if (stopped() || !checkTrialGate0V2(final, after, resolver, stopped)?.ok)
    return;
  if (stopped() || !checkTrialGate0V2(gateSource, after, resolver, stopped)?.ok)
    return;
  if (stopped()) return;
  const energy = energyOf(final, resolver);
  if (stopped()) return;
  const next = energyOf(after, resolver);
  // Free drafting captions have their own stroke and grouping checks.
  // Require exact energy equality, including each diagnostic quantity.
  if (pass === "R184-drafting")
    return !stopped() && equalJsonValue(next, energy) ? next : undefined;
  if (pass === "R186") {
    return !stopped() && labels === "clearer" && equalJsonValue(next, energy)
      ? next
      : undefined;
  }
  const a = energy.details,
    b = next.details;
  // The public score does not include conductor edges, a wire
  // separating a caption from its owner, or a misread name. On an
  // exact tie require proof that one of these defects was repaired.
  if (pass === "R184" && !stopped() && equalJsonValue(next, energy)) {
    if (labels === "clearer") return next;
    const prior = checkTrialGate0V2(gateSource, final, resolver, stopped);
    return prior && !stopped() && prior.introducedLabelOwnership > 0
      ? next
      : undefined;
  }
  const allowedCorners =
    functional?.extraCorners && b.crossings <= a.crossings
      ? a.visibleCorners + functional.extraCorners
      : a.visibleCorners;
  if (
    stopped() ||
    compareEnergyV2(next, energy) >= 0 ||
    next.total >= energy.total ||
    b.crossings > a.crossings ||
    b.visibleCorners > allowedCorners ||
    b.railCrossings > a.railCrossings
  )
    return;
  if (pass === "R181") return next;

  // Length can decrease more slowly than the bounding span. Keep the
  // overall energy test for these ratios, but guard each absolute defect.
  for (const key of Object.keys(a) as (keyof typeof a)[]) {
    if (
      !(
        functional &&
        key === "wireLength" &&
        b.wireLength <= a.wireLength + functional.extraWire
      ) &&
      !(
        functional &&
        key === "bends" &&
        b.sidewaysDepartures < a.sidewaysDepartures
      ) &&
      !(
        functional?.extraCorners &&
        b.crossings <= a.crossings &&
        (key === "bends" ||
          key === "sidewaysDepartures" ||
          key === "visibleCorners") &&
        b.visibleCorners <= allowedCorners
      ) &&
      !(
        functional &&
        (b.crossings < a.crossings ||
          (Boolean(functional.extraCorners) && b.crossings <= a.crossings)) &&
        softVisualSubCrossingKey(key)
      ) &&
      !relativeMeasure(key) &&
      b[key] > a[key]
    )
      return;
  }
  if (
    pass === "R182" &&
    b.crossings === a.crossings &&
    b.visibleCorners === a.visibleCorners &&
    b.wireLength > a.wireLength - 2 * final.presentation.grid &&
    b.collinearAbutments >= a.collinearAbutments
  )
    return;
  if (pass === "R184" && b.labelClearance === a.labelClearance) return;
  if (pass === "R183" && b.wireLength === a.wireLength) return;
  const placedXs = after.instances.flatMap((inst) =>
    inst.placement ? [inst.placement.position.x] : [],
  );
  const placedYs = after.instances.flatMap((inst) =>
    inst.placement ? [inst.placement.position.y] : [],
  );
  const xSpan =
    placedXs.length > 0 ? Math.max(...placedXs) - Math.min(...placedXs) : 0;
  const ySpan =
    placedYs.length > 0 ? Math.max(...placedYs) - Math.min(...placedYs) : 0;
  const grid = Math.max(1, final.presentation.grid);
  const singleRowSmall =
    functional !== undefined && final.instances.length < 6 && ySpan <= 4 * grid;
  const singleColSmall =
    functional !== undefined && final.instances.length < 6 && xSpan <= 6 * grid;
  const maxAllowedAr = Math.max(
    functional ? 3.0 : 1.9,
    a.aspectRatio,
    1 / a.aspectRatio,
  );
  if (
    (!singleRowSmall && b.aspectRatio > maxAllowedAr) ||
    (!singleColSmall && 1 / b.aspectRatio > maxAllowedAr)
  )
    return;
  return next;
}
