import {
  buildEndpointObjectLookup,
  resolveEndpointConnection,
  resolveRouteGeometry,
} from "@icm/derived";
import { routeEnd, type Point, type SchematicDocument } from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import { channelPins, classifyNets, isMosBulk } from "./net-roles.js";
import { isMarker } from "./placement-connectivity.js";
import { planningMemo } from "./planning-reuse.js";
import { recognizeSubstructures } from "./recognize.js";

interface TaskCount {
  violations: number;
  opportunities: number;
}

export interface ReadingTaskMetrics {
  pairGrouping: TaskCount;
  branchTracing: TaskCount;
}

/** Can the reader recognize the two input transistors together? Can a two-ended
 * conduction branch be followed without turning? Counts refer to the same
 * circuit's opportunities and are observable proxies for these two tasks. */
export function readingTaskMetrics(
  document: SchematicDocument,
  resolver: SymbolResolver,
): ReadingTaskMetrics {
  return planningMemo(document, resolver, "reading-tasks", () =>
    measure(document, resolver),
  );
}

function measure(
  document: SchematicDocument,
  resolver: SymbolResolver,
): ReadingTaskMetrics {
  const result = {
    pairGrouping: { violations: 0, opportunities: 0 },
    branchTracing: { violations: 0, opportunities: 0 },
  };
  const devices = document.instances.filter((i) => !isMarker(i));
  if (!devices.some((i) => channelPins(i.symbolId))) return result;
  const roles = classifyNets(document, resolver);
  const lookup = buildEndpointObjectLookup(document);
  const logical = lookup.logicalNetResolution;
  const logicalId = (base: string) => logical.byBaseNetId.get(base)?.id ?? base;
  const rails = new Map<string, "supply" | "ground">();
  for (const [base, role] of roles.byNet) {
    const rail = roles.rails.get(base) ?? role;
    if (rail === "ground" || rail === "supply")
      rails.set(logicalId(base), rail);
  }
  // Recognition compares gates, drains and sources by electrical identity;
  // an alias of a supply or ground must also remain a rail in that view.
  const { structures } = recognizeSubstructures(document, {
    ...roles,
    rails,
    byNet: new Map([...roles.byNet, ...rails]),
    pinNet: (id, pin) => {
      const base = roles.pinNet(id, pin);
      return base === undefined ? undefined : logicalId(base);
    },
  });
  const terminal = (instanceId: string, pinName: string) =>
    resolveEndpointConnection(
      document,
      resolver,
      { kind: "terminal", instanceId, pinName },
      lookup,
    );
  const pairs = structures.filter((s) => s.kind === "differential-pair");
  for (const pair of pairs) {
    const inputs = pair.members.filter((m) => m.role === "input");
    if (inputs.length !== 2 || inputs.some((m) => m.instanceIds.length !== 1))
      continue;
    const [first, second] = inputs.map((m) =>
      lookup.instancesById.get(m.instanceIds[0]!),
    );
    result.pairGrouping.opportunities++;
    if (!first?.placement || !second?.placement) {
      result.pairGrouping.violations++;
      continue;
    }
    const a = first.placement.position,
      b = second.placement.position;
    const row = unitVector(a, b);
    const gateA = terminal(
      first.id,
      channelPins(first.symbolId)!.gate,
    )?.outward;
    const gateB = terminal(
      second.id,
      channelPins(second.symbolId)!.gate,
    )?.outward;
    // A mirror or turn preserves a pair. Count other device origins strictly
    // between the two along their common gate axis; a tail on the next row
    // and markers are not intervening devices.
    if (
      !row ||
      !gateA ||
      !gateB ||
      !parallel(row, gateA) ||
      !parallel(row, gateB) ||
      devices.some(
        (i) =>
          i.placement &&
          i.id !== first.id &&
          i.id !== second.id &&
          liesBetween(i.placement.position, a, b, row),
      )
    )
      result.pairGrouping.violations++;
  }
  // Named pieces of one Logical Net may contain extra conduction pins, shunt
  // loads, or a power declaration. Classify the whole electrical node.
  const baseNets = new Map(document.nets.map((n) => [n.id, n]));
  const stacks = logical.groups.flatMap((group) => {
    if (rails.has(group.id)) return [];
    const ends: { instanceId: string; pinName: string; base: string }[] = [];
    for (const base of group.baseNetIds) {
      for (const { instanceId, pinName, memberId } of baseNets.get(base)
        ?.terminals ?? []) {
        const part = lookup.instancesById.get(instanceId);
        if (!part || memberId) return [];
        if (isMarker(part)) continue;
        const channel = channelPins(part.symbolId);
        if (!channel) return [];
        if (pinName === channel.gate || isMosBulk(part.symbolId, pinName))
          continue;
        if (pinName !== channel.source && pinName !== channel.drain) return [];
        ends.push({ instanceId, pinName, base });
        if (ends.length > 2) return [];
      }
    }
    const [a, b] = ends;
    return a && b && a.instanceId !== b.instanceId ? [{ a, b }] : [];
  });
  result.branchTracing.opportunities = stacks.length;
  const routesByNet = new Map<string, typeof document.routes>();
  for (const route of document.routes) {
    // A bus centerline or a tap to a particular lane cannot prove a scalar
    // transistor-to-transistor trace even when coordinates happen to match.
    if (route.members || route.start.memberId || routeEnd(route).memberId)
      continue;
    const group = routesByNet.get(route.netId) ?? [];
    group.push(route);
    routesByNet.set(route.netId, group);
  }
  for (const { a, b } of stacks) {
    const start = terminal(a.instanceId, a.pinName)?.contactPoint,
      end = terminal(b.instanceId, b.pinName)?.contactPoint;
    if (
      a.base !== b.base ||
      !start ||
      !end ||
      !straightTrace(
        start,
        end,
        routesByNet.get(a.base) ?? [],
        document,
        resolver,
        lookup,
      )
    )
      result.branchTracing.violations++;
  }
  return result;
}

const EPSILON = 1e-7;
function unitVector(a: Point, b: Point): Point | undefined {
  const x = b.x - a.x,
    y = b.y - a.y,
    length = Math.hypot(x, y);
  return length > EPSILON ? { x: x / length, y: y / length } : undefined;
}
function parallel(direction: Point, offset: Point) {
  return Math.abs(direction.x * offset.y - direction.y * offset.x) < EPSILON;
}
function liesBetween(point: Point, a: Point, b: Point, direction: Point) {
  const offset = { x: point.x - a.x, y: point.y - a.y };
  const distance = offset.x * direction.x + offset.y * direction.y;
  return (
    parallel(direction, offset) &&
    distance > EPSILON &&
    distance < Math.hypot(b.x - a.x, b.y - a.y) - EPSILON
  );
}

export function straightTrace(
  start: Point,
  end: Point,
  routes: SchematicDocument["routes"],
  document: SchematicDocument,
  resolver: SymbolResolver,
  lookup: ReturnType<typeof buildEndpointObjectLookup>,
) {
  // Coincident pin contacts can legitimately have no wire between them.
  const direction = unitVector(start, end);
  if (!direction) return true;
  const straightRoutes: [number, number][] = [];
  const coordinate = (p: Point) =>
    (p.x - start.x) * direction.x + (p.y - start.y) * direction.y;
  const onLine = (p: Point) =>
    parallel(direction, { x: p.x - start.x, y: p.y - start.y });
  for (const route of routes) {
    const geometry = resolveRouteGeometry(
      document,
      resolver,
      route,
      undefined,
      lookup,
    );
    if (!geometry || !geometry.centerline.every(onLine)) continue;
    const positions = geometry.centerline.map(coordinate);
    const first = positions[0]!,
      last = positions.at(-1)!;
    const sign = Math.sign(last - first);
    if (
      sign &&
      positions.every(
        (position, i) => !i || sign * (position - positions[i - 1]!) >= 0,
      )
    )
      straightRoutes.push([Math.min(first, last), Math.max(first, last)]);
  }
  // Only change Routes at their endpoints (including coincident contacts).
  // A parallel leg of a detour can cover the same pixels as the desired
  // wire, but does not let a reader reach the other transistor directly.
  const reached = new Set([0]);
  for (const [from, to] of straightRoutes.sort((a, b) => a[0] - b[0])) {
    if (reached.has(from)) reached.add(to);
  }
  return reached.has(coordinate(end));
}

/** Compare candidate with baseline on the same netlist. A missing task or
 * conflicting outcomes cannot establish a preference. */
export function compareReadingTasks(
  baseline: ReadingTaskMetrics,
  candidate: ReadingTaskMetrics,
) {
  const a = baseline,
    b = candidate;
  if (
    a.pairGrouping.opportunities !== b.pairGrouping.opportunities ||
    a.branchTracing.opportunities !== b.branchTracing.opportunities ||
    !(a.pairGrouping.opportunities + a.branchTracing.opportunities)
  )
    return "insufficient";
  const group = b.pairGrouping.violations - a.pairGrouping.violations;
  const branch = b.branchTracing.violations - a.branchTracing.violations;
  if (group * branch < 0) return "trade-off";
  if (group < 0 || branch < 0) return "better";
  if (group > 0 || branch > 0) return "worse";
  return "equal";
}
