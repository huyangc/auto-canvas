import {
  buildBoundsSpatialIndex,
  buildDocumentSpatialIndex,
  buildEndpointObjectLookup,
  createLabelClearanceContext,
  intersectSegments,
  resolveEndpointConnection,
} from "@icm/derived";
import type { DerivedRect, Point, SchematicDocument } from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import { boxesIntersect } from "./geometry.js";
import type { TerminalRef } from "./pin-contacts.js";
import type { PinGroup } from "./route.js";

type Axis = "x" | "y";
interface Site {
  pin: TerminalRef;
  point: Point;
  outward: Point;
}
interface PinRow {
  first: Site;
  last: Site;
  axis: Axis;
}
function facingRow(a: Site, b: Site): PinRow | undefined {
  const axis =
    a.point.y === b.point.y ? "x" : a.point.x === b.point.x ? "y" : undefined;
  if (
    !axis ||
    a.pin.instanceId === b.pin.instanceId ||
    a.point[axis] === b.point[axis]
  )
    return;
  const [first, last] = a.point[axis] < b.point[axis] ? [a, b] : [b, a];
  if (first.outward[axis] !== 1 || last.outward[axis] !== -1) return;
  return { first, last, axis };
}

interface ChannelSide {
  tap: Site;
  axis: Axis;
  far: number;
  reach: DerivedRect;
}

// The occupied interval includes the device between the outer tap and the
// near end of its local wire. Project its full width past the wire's far end.
function channelSide(tap: Site, local: PinRow): ChannelSide | undefined {
  const { axis } = local;
  const cross = axis === "x" ? "y" : "x";
  if (tap.point[cross] !== local.first.point[cross]) return;
  const direction = tap.outward[axis];
  if (Math.abs(direction) !== 1) return;
  const [near, far] =
    direction < 0
      ? [local.first.point[axis], local.last.point[axis]]
      : [local.last.point[axis], local.first.point[axis]];
  if (direction * (near - tap.point[axis]) >= 0) return;
  const width = Math.abs(far - tap.point[axis]);
  const start = direction < 0 ? far : far - width;
  const reach =
    axis === "x"
      ? { x: start, y: tap.point.y, width, height: 0 }
      : { x: tap.point.x, y: start, width: 0, height: width };
  return { tap, axis, far, reach };
}

function uniqueChannel(sides: ChannelSide[], grid: number): PinRow | undefined {
  let match: PinRow | undefined;
  for (const axis of ["x", "y"] as const) {
    const aligned = sides.filter((s) => s.axis === axis);
    const index = buildBoundsSpatialIndex(
      aligned
        .filter((s) => s.tap.outward[axis] > 0)
        .map((s) => ({ bounds: s.reach, value: s })),
      8 * grid,
    );
    for (const left of aligned) {
      if (left.tap.outward[axis] > 0) continue;
      for (const right of index.queryBounds(left.reach)) {
        // On one row, intersecting projections cover the positive open aisle.
        if (
          right.far <= left.far ||
          left.tap.pin.instanceId === right.tap.pin.instanceId
        )
          continue;
        if (match && (match.first !== left.tap || match.last !== right.tap))
          return;
        match = { axis, first: left.tap, last: right.tap };
      }
    }
  }
  return match;
}

/** Reserve a bypass around two short facing connections before either has wires. */
export function plannedWireChannels(
  doc: SchematicDocument,
  res: SymbolResolver,
  signals: PinGroup[],
) {
  const channels = new Map<string, PinRow>();
  if (signals.filter((g) => g.pins.length === 2).length < 2) return channels;
  const local = new Map<string, PinRow[]>();
  const lookup = buildEndpointObjectLookup(doc);
  function site(pin: TerminalRef): Site | undefined {
    const c = resolveEndpointConnection(
      doc,
      res,
      { kind: "terminal", ...pin },
      lookup,
    );
    if (c?.outward && c.escapePath.length === 0)
      return { pin, point: c.gridLanding, outward: c.outward };
  }
  for (const g of signals) {
    if (g.pins.length !== 2) continue;
    const a = site(g.pins[0]!),
      b = site(g.pins[1]!);
    const row = a && b && facingRow(a, b);
    if (
      !row ||
      row.last.point[row.axis] - row.first.point[row.axis] >
        4 * doc.presentation.grid
    )
      continue;
    for (const pin of g.pins)
      local.set(pin.instanceId, [...(local.get(pin.instanceId) ?? []), row]);
  }
  for (const g of signals) {
    if (g.pins.length < 3) continue;
    const sides: ChannelSide[] = [];
    for (const pin of g.pins) {
      const connections = local.get(pin.instanceId);
      if (!connections) continue;
      const tap = site(pin);
      if (!tap) continue;
      for (const row of connections) {
        const side = channelSide(tap, row);
        if (side) sides.push(side);
      }
    }
    const pair =
      sides.length >= 2 && uniqueChannel(sides, doc.presentation.grid);
    if (pair) channels.set(g.netId, pair);
  }
  return channels;
}

/** Choose a clear track at two or three grid steps and keep the local nets straight. */
export function planChannelBypass(
  doc: SchematicDocument,
  res: SymbolResolver,
  row: PinRow,
) {
  const { first, last, axis } = row;
  const cross = axis === "x" ? "y" : "x";
  const ink = createLabelClearanceContext(doc, res);
  const segments = buildDocumentSpatialIndex(doc, ink.routing).routeSegments;
  for (const offset of [-2, 2, -3, 3]) {
    const waypoints = [first, last].map((s) => ({
      ...s.point,
      [cross]: s.point[cross] + offset * doc.presentation.grid,
    }));
    const path = [first.point, ...waypoints, last.point];
    if (
      path.slice(1).every((q, i) => {
        const p = path[i]!;
        const box = {
          x: Math.min(p.x, q.x),
          y: Math.min(p.y, q.y),
          width: Math.abs(p.x - q.x),
          height: Math.abs(p.y - q.y),
        };
        // A centerline can pass over a symbol without intersecting another
        // wire. Only the intended component may touch its own departure lead.
        const owner =
          i === 0
            ? first.pin.instanceId
            : i === 2
              ? last.pin.instanceId
              : undefined;
        if (
          ink.symbols.some(
            (s) => s.id !== owner && boxesIntersect(box, s.bounds),
          )
        )
          return false;
        // Do not trade a crowded foreground row for a different close parallel
        // span on the destination track. Perpendicular contacts are checked below.
        if (i === 1) {
          const grid = doc.presentation.grid;
          const corridor =
            axis === "x"
              ? { ...box, y: box.y - 2 * grid, height: 4 * grid }
              : { ...box, x: box.x - 2 * grid, width: 4 * grid };
          if (
            segments
              .queryBounds(corridor)
              .some(
                (s) =>
                  s.from[cross] === s.to[cross] &&
                  Math.abs(s.from[cross] - p[cross]) < 2 * grid &&
                  Math.max(s.from[axis], s.to[axis]) > p[axis] &&
                  Math.min(s.from[axis], s.to[axis]) < q[axis],
              )
          )
            return false;
        }
        return (
          !ink.overlapsAt(box, "").length &&
          !segments
            .queryBounds(box)
            .some((s) => intersectSegments(s.from, s.to, p, q))
        );
      })
    )
      return {
        from: { kind: "terminal" as const, ...first.pin },
        to: { kind: "terminal" as const, ...last.pin },
        track: waypoints[0]![cross],
      };
  }
}
