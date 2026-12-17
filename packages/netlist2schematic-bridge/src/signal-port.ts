import type { Point, Rect, Rotation } from "@icm/model";
import { clearsPowerPorts, type PortCircle } from "./supply-ink.js";
import {
  comparePoint,
  distance,
  key,
  meetings,
  on,
  position,
  rotate,
  same,
  translate,
  wireGraph,
  type Line,
  type Segment,
} from "./native-geometry.js";

// A port adds one leaf to the existing tree. Never move a device, cut an
// engine segment or use a second contact to get around an obstruction.
const turns = [0, 90, 270, 180] as const;
function overlaps(a: Rect, b: Rect, margin: number) {
  return (
    a.x <= b.x + b.width + margin &&
    b.x <= a.x + a.width + margin &&
    a.y <= b.y + b.height + margin &&
    b.y <= a.y + a.height + margin
  );
}
function extent([a, b]: Line): Rect {
  return {
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    width: Math.abs(a.x - b.x),
    height: Math.abs(a.y - b.y),
  };
}
function orientedBox(box: Rect, landing: Point, rotation: Rotation) {
  return extent([
    rotate(translate(box, landing, -1), rotation),
    rotate(
      translate({ x: box.x + box.width, y: box.y + box.height }, landing, -1),
      rotation,
    ),
  ]);
}

export function signalPortLeaf({
  source,
  direction,
  lines,
  others,
  bodies,
  host,
  box,
  landing,
  rotation,
  pitch,
  powerCircles = [],
}: {
  source: Point;
  direction: Point;
  lines: Segment[];
  others: Segment[];
  bodies: Rect[];
  host?: Rect | undefined;
  box: Rect;
  landing: Point;
  rotation: Rotation;
  pitch: number;
  powerCircles?: PortCircle[];
}) {
  const asLine = ([a, b]: Segment): Line => [position(a), position(b)];
  const tree = lines.map(asLine);
  const other = others.map(asLine);
  const taps = new Map<string, Point>();
  const add = (point: Point) => taps.set(key(point), point);
  // An isolated pin may not have a wire yet. In a draft do not jump from
  // this pin to a different disconnected component.
  const isolated = !tree.some((line) => on(source, ...line));
  if (isolated) add(source);
  else {
    const graph = wireGraph(tree, [source], "Non-orthogonal port tree");
    const root = graph.get(key(source));
    const reachable = new Set(root ? [root] : []);
    for (const vertex of reachable)
      for (const next of vertex.neighbors) reachable.add(next);
    for (const [a, b] of tree) {
      const start = graph.get(key(a));
      if (!start || !reachable.has(start)) continue;
      add(a);
      add(b);
      const step = Math.max(pitch, Math.ceil(16 / pitch) * pitch);
      const length = distance(a, b);
      for (let i = 1; i <= 8 && i * step <= length - step; i++) {
        for (const offset of [i * step, length - i * step])
          add({
            x: a.x + Math.sign(b.x - a.x) * offset,
            y: a.y + Math.sign(b.y - a.y) * offset,
          });
      }
    }
  }
  const ordered = [...taps.values()].sort(
    (a, b) => distance(a, source) - distance(b, source) || comparePoint(a, b),
  );
  const obstacles = [...tree, ...other].map(extent);
  const foreign = other.map(extent);
  // An unwired terminal may be just inside the padding of its own symbol.
  // Allow only the outward exit through the nearest face. The port body
  // still has to clear that host and every other obstacle.
  const exit =
    host && isolated && overlaps(extent([source, source]), host, 0)
      ? ([
          [host.x + host.width - source.x, direction.x],
          [source.x - host.x, -direction.x],
          [host.y + host.height - source.y, direction.y],
          [source.y - host.y, -direction.y],
        ] as const)
      : undefined;
  const ownExit = exit?.some(
    ([gap, outward]) =>
      outward === 1 &&
      gap <= Math.max(4, pitch) &&
      exit.every(([otherGap]) => gap <= otherGap),
  );
  for (const tap of ordered) {
    for (const turn of turns) {
      if (same(tap, source) && turn !== 0) continue;
      const outward = rotate(direction, turn);
      const angle = ((rotation + turn) % 360) as Rotation;
      const shape = orientedBox(box, landing, angle);
      for (const length of [28, 18, 12]) {
        const span = Math.ceil(length / pitch) * pitch;
        const anchor = translate(tap, {
          x: outward.x * span,
          y: outward.y * span,
        });
        const bounds = { ...shape, ...translate(anchor, shape) };
        const lead = extent([tap, anchor]);
        if (
          bodies.some(
            (b) =>
              overlaps(bounds, b, 2) ||
              (overlaps(lead, b, 0) && !(ownExit && b === host)),
          )
        )
          continue;
        if (obstacles.some((b) => overlaps(bounds, b, 2))) continue;
        if (foreign.some((b) => overlaps(lead, b, 2))) continue;
        if (
          !clearsPowerPorts(powerCircles, [
            [
              [tap.x, tap.y],
              [anchor.x, anchor.y],
            ],
          ])
        )
          continue;
        if (
          tree.some((b) =>
            meetings(tap, anchor, ...b).some((p) => !same(p, tap)),
          )
        )
          continue;
        return { tap, anchor, rotation: angle, direction: outward, bounds };
      }
    }
  }
  throw new Error("No clear signal port lead on the selected engine route");
}
