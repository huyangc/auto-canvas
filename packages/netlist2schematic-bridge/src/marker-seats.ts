import { auditRouting } from "@icm/auto-layout";
import {
  resolveEndpointConnection,
  resolveEndpointPoint,
  type EndpointConnection,
} from "@icm/derived";
import {
  executeTransaction,
  type EditTransaction,
  type EditTransactionResult,
  type RejectedTransaction,
} from "@icm/edit-engine";
import {
  transformPoint,
  routeEndpoints,
  type CircuitProject,
  type Point,
  type RouteBranch,
  type RouteEndpoint,
  type SchematicDocument,
} from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import type { NativePlan } from "./native-plan.js";
import { meetings, on, same, pairs, type Terminal } from "./native-geometry.js";

const endpointKey = (e: RouteEndpoint) =>
  e.kind === "terminal"
    ? e.instanceId + "/" + e.pinName
    : "junction/" + e.junctionId;
function lastEndpoint(route: RouteBranch) {
  const last = route.legs.at(-1)?.to;
  if (last?.kind !== "endpoint") throw new Error("Route has no final endpoint");
  return last.endpoint;
}
function separated(a: Point, b: Point, c: Point, d: Point) {
  if (meetings(a, b, c, d).length) return false;
  for (const axis of ["x", "y"] as const) {
    const other = axis === "x" ? "y" : "x";
    if (
      a[axis] === b[axis] &&
      c[axis] === d[axis] &&
      Math.abs(a[axis] - c[axis]) < 10 &&
      Math.min(Math.max(a[other], b[other]), Math.max(c[other], d[other])) >=
        Math.max(Math.min(a[other], b[other]), Math.min(c[other], d[other]))
    )
      return false;
  }
  return true;
}
function cleanPath(raw: Point[]) {
  const path: Point[] = [];
  for (const p of raw) {
    let last = path.at(-1);
    if (last && same(last, p)) continue;
    for (let before = path.at(-2); before && last; before = path.at(-2)) {
      if (!(
        (before.x === last.x && last.x === p.x) ||
        (before.y === last.y && last.y === p.y)
      ))
        break;
      path.pop();
      last = path.at(-1);
    }
    if (!last || !same(last, p)) path.push(p);
  }
  return path;
}
export interface Action {
  instanceId: string;
  pinName: string;
  previous: Point | null;
  position: Point;
  expectedPin: Point | null;
  reason: string;
  removed: string[];
}

export type ReplaySeats = (
  edits: EditTransaction["edits"],
) => EditTransactionResult;

export function rejectedTransaction(result: RejectedTransaction) {
  return new Error(
    "NATIVE_TRANSACTION_REJECTED: " +
      JSON.stringify({
        error: result.error,
        diagnostics: result.diagnostics,
      }),
  );
}

export function markerSeats(
  document: SchematicDocument,
  plan: Pick<NativePlan, "pinEscapes" | "powerMarkers" | "transactionId">,
  resolver: SymbolResolver,
  externalSubcircuitDefinitions: CircuitProject["externalSubcircuitDefinitions"],
  atomic?: { edits: EditTransaction["edits"]; replay: ReplaySeats },
) {
  let current = document,
    audit = auditRouting(current, resolver),
    attempts = 0;
  const transactions: EditTransaction[] = [],
    actions: Action[] = [];
  const deadline = performance.now() + 5000;
  const exhausted = () => attempts >= 64 || performance.now() >= deadline;
  function viewBox(instance: SchematicDocument["instances"][number]) {
    const symbol = resolver.resolve(
      instance.symbolId,
      instance.symbolVariantId,
    );
    if (!symbol) throw new Error("Unresolved symbol " + instance.symbolId);
    return symbol.definition.viewBox;
  }
  function escape(
    doc: SchematicDocument,
    endpoint: RouteEndpoint,
    geometry: Pick<EndpointConnection, "gridLanding" | "outward">,
  ) {
    const fixed = plan.pinEscapes?.find(
      (p) => endpointKey(p.endpoint) === endpointKey(endpoint),
    );
    if (fixed) return fixed.position;
    const p = geometry.gridLanding,
      d = geometry.outward;
    if (!d || endpoint.kind !== "terminal") return p;
    const instance = doc.instances.find((i) => i.id === endpoint.instanceId);
    if (!instance?.placement) throw new Error("Missing marker seat placement");
    const placement = instance.placement;
    const box = viewBox(instance);
    const points = [box.x, box.x + box.width].flatMap((x) =>
      [box.y, box.y + box.height].map((y) =>
        transformPoint({ x, y }, placement.position, placement),
      ),
    );
    const xs = points.map((p) => p.x),
      ys = points.map((p) => p.y);
    const distance = Math.max(
      12,
      4 +
        (d.x > 0
          ? Math.max(...xs) - p.x
          : d.x < 0
            ? p.x - Math.min(...xs)
            : d.y > 0
              ? Math.max(...ys) - p.y
              : p.y - Math.min(...ys)),
    );
    return { x: p.x + d.x * distance, y: p.y + d.y * distance };
  }
  for (const marker of plan.powerMarkers ?? []) {
    if (!audit.unsafeProblems.length || exhausted()) break;
    const end: Terminal = {
      kind: "terminal",
      instanceId: marker.instanceId,
      pinName: marker.pinName,
    };
    const instance = current.instances.find((i) => i.id === marker.instanceId);
    const incident = current.routes.filter((r) =>
      [r.start, lastEndpoint(r)].some(
        (e) => endpointKey(e) === endpointKey(end),
      ),
    );
    if (
      !audit.unsafeProblems.some(
        (p) =>
          p.includes(marker.instanceId) ||
          incident.some((r) => p.includes(r.id)),
      )
    )
      continue;
    const [drawn] = incident;
    if (!instance?.placement || incident.length !== 1 || !drawn) continue;
    // Normalization can split the planned lead at a bend and replace its
    // remote endpoint with a junction that exists only after commit.
    const leads = atomic?.edits.flatMap((e) =>
      e.kind === "set_route_path" &&
      routeEndpoints(e.route).some((p) => endpointKey(p) === endpointKey(end))
        ? [e.route]
        : [],
    ) ?? [drawn];
    const [route] = leads;
    if (leads.length !== 1 || !route) continue;
    const placement = instance.placement;
    const other =
      endpointKey(route.start) === endpointKey(end)
        ? lastEndpoint(route)
        : route.start;
    const plannedJunction =
      other.kind === "junction"
        ? atomic?.edits.find(
            (e) =>
              e.kind === "add_junction" && e.junctionId === other.junctionId,
          )
        : undefined;
    const box = viewBox(instance);
    const span = Math.max(
      24,
      Math.ceil((Math.max(box.width, box.height) + 8) / 2) * 2,
    );
    const offsets = [
      ...[2, 4].flatMap((s) => [
        [0, -s],
        [-s, 0],
        [s, 0],
        [0, s],
      ]),
      [-span, 0],
      [span, 0],
      [0, span],
      [0, -span],
      [-span, span],
      [span, span],
      [-span, -span],
      [span, -span],
      // A small nudge may leave a crossing on the cap stem while a whole
      // symbol move would overshoot the pin. Try intermediate rail seats.
      ...(marker.style === "positive-cap" || marker.style === "negative-cap"
        ? [8, 12, 16].flatMap((step) => [
            [0, step],
            [0, -step],
          ])
        : []),
    ] as [number, number][];
    function endpointPoint(endpoint: RouteEndpoint) {
      const point = resolveEndpointPoint(current, resolver, endpoint);
      if (!point) throw new Error("Unresolved marker seat routing endpoint");
      return point;
    }
    const foreign = current.routes
      .filter((r) => r.netId !== drawn.netId)
      .flatMap((r) =>
        pairs([
          endpointPoint(r.start),
          ...r.legs.map((l) =>
            l.to.kind === "bend" ? l.to.position : endpointPoint(l.to.endpoint),
          ),
        ]),
      );
    seats: for (const [dx, dy] of offsets) {
      if (exhausted()) break;
      const previous = instance.placement.position,
        position = { x: previous.x + dx, y: previous.y + dy };
      const moved = {
        ...current,
        instances: current.instances.map((i) =>
          i.id === instance.id
            ? { ...i, placement: { ...placement, position } }
            : i,
        ),
      };
      const a =
          resolveEndpointConnection(moved, resolver, other) ??
          (plannedJunction?.kind === "add_junction"
            ? { gridLanding: plannedJunction.position, outward: null }
            : null),
        b = resolveEndpointConnection(moved, resolver, end);
      if (!a || !b) continue;
      const ae = escape(moved, other, a),
        be = escape(moved, end, b);
      for (const middle of [
        [{ x: be.x, y: ae.y }],
        [{ x: ae.x, y: be.y }],
        [
          { x: ae.x - span, y: ae.y },
          { x: ae.x - span, y: be.y },
        ],
        [
          { x: ae.x + span, y: ae.y },
          { x: ae.x + span, y: be.y },
        ],
      ]) {
        if (exhausted()) break seats;
        const path = cleanPath([
          a.gridLanding,
          ae,
          ...middle,
          be,
          b.gridLanding,
        ]);
        const segments = pairs(path),
          first = segments[0],
          last = segments.at(-1);
        if (!first || !last || !on(ae, ...first) || !on(be, ...last)) continue;
        if (
          segments.some(([a, b]) =>
            foreign.some(([c, d]) => !separated(a, b, c, d)),
          )
        )
          continue;
        const legs: RouteBranch["legs"] = path.slice(1).map((p, i) => ({
          id: `${route.id}-seat-leg-${i}`,
          mode: "manual",
          to:
            i === path.length - 2
              ? { kind: "endpoint", endpoint: end }
              : {
                  kind: "bend",
                  bendId: `${route.id}-seat-bend-${i}`,
                  position: p,
                },
        }));
        const transaction: EditTransaction = {
          transactionId: `${plan.transactionId}-marker-${attempts++}`,
          documentId: current.id,
          expectedRevision: current.revision,
          actor: { kind: "agent", id: "native-marker-adapter" },
          edits: [
            { kind: "move_instance", instanceId: instance.id, position },
            { kind: "set_route_path", route: { ...route, start: other, legs } },
          ],
        };
        const trial = atomic
          ? atomic.replay([
              ...transactions.flatMap((t) => t.edits),
              ...transaction.edits,
            ])
          : executeTransaction(current, transaction, {
              symbolResolver: resolver,
              externalSubcircuitDefinitions,
            });
        if (!trial.ok) continue;
        const next = auditRouting(trial.document, resolver);
        if (
          next.unsafeProblems.length >= audit.unsafeProblems.length ||
          next.unsafeProblems.some((p) => !audit.unsafeProblems.includes(p))
        )
          continue;
        actions.push({
          instanceId: instance.id,
          pinName: marker.pinName,
          previous,
          position,
          expectedPin: resolveEndpointPoint(trial.document, resolver, end),
          reason: "native-marker-footprint",
          removed: audit.unsafeProblems.filter(
            (p) => !next.unsafeProblems.includes(p),
          ),
        });
        transactions.push(transaction);
        current = trial.document;
        audit = next;
        break seats;
      }
    }
  }
  return { document: current, audit, transactions, actions, attempts };
}
