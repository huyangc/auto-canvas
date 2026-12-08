import { projectPointToSegment } from "@icm/derived";
import type { Point } from "@icm/model";

// Chord deviation in schematic units, well below the standard symbol stroke.
export const PATH_TOLERANCE = 0.05;

function midpoint(a: Point, b: Point): Point {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

function flattenBezier(
  points: Point[],
  append: (point: Point) => void,
  depth = 0,
) {
  const start = points[0]!;
  const end = points.at(-1)!;
  const flat = points
    .slice(1, -1)
    .every(
      (point) =>
        (projectPointToSegment(point, start, end)?.distanceSquared ??
          (point.x - start.x) ** 2 + (point.y - start.y) ** 2) <=
        PATH_TOLERANCE ** 2,
    );
  if (flat || depth === 16) {
    append(end);
    return;
  }
  const left = [start];
  const right = [end];
  let level = points;
  while (level.length > 1) {
    level = level
      .slice(1)
      .map((point, index) => midpoint(level[index]!, point));
    left.push(level[0]!);
    right.push(level.at(-1)!);
  }
  flattenBezier(left, append, depth + 1);
  flattenBezier(right.reverse(), append, depth + 1);
}

/** Convert SVG endpoint-parameterized arcs to their center and angular span. */
function flattenArc(
  start: Point,
  end: Point,
  [rx, ry, rotation, large, sweep]: [number, number, number, number, number],
  append: (point: Point) => void,
) {
  if (start.x === end.x && start.y === end.y) return;
  rx = Math.abs(rx);
  ry = Math.abs(ry);
  if (!rx || !ry) {
    append(end);
    return;
  }
  const radians = (rotation * Math.PI) / 180;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  const dx = (start.x - end.x) / 2;
  const dy = (start.y - end.y) / 2;
  const px = cos * dx + sin * dy;
  const py = -sin * dx + cos * dy;
  const scale = Math.max(1, Math.hypot(px / rx, py / ry));
  rx *= scale;
  ry *= scale;
  const norm = (px / rx) ** 2 + (py / ry) ** 2;
  const sign = large === sweep ? -1 : 1;
  const factor = sign * Math.sqrt(Math.max(0, 1 / norm - 1));
  const cx = factor * rx * (py / ry);
  const cy = -factor * ry * (px / rx);
  const startAngle = Math.atan2((py - cy) / ry, (px - cx) / rx);
  const endAngle = Math.atan2((-py - cy) / ry, (-px - cx) / rx);
  let delta = endAngle - startAngle;
  if (sweep && delta < 0) delta += 2 * Math.PI;
  if (!sweep && delta > 0) delta -= 2 * Math.PI;
  const maxStep = Math.min(
    Math.PI / 2,
    Math.sqrt((8 * PATH_TOLERANCE) / Math.max(rx, ry)),
  );
  const steps = Math.min(4096, Math.ceil(Math.abs(delta) / maxStep));
  const mid = midpoint(start, end);
  for (let i = 1; i < steps; i++) {
    const angle = startAngle + (delta * i) / steps;
    const x = cx + rx * Math.cos(angle);
    const y = cy + ry * Math.sin(angle);
    append({ x: mid.x + cos * x - sin * y, y: mid.y + sin * x + cos * y });
  }
  append(end);
}

const ARITY: Readonly<Record<string, number>> = {
  M: 2,
  L: 2,
  H: 1,
  V: 1,
  C: 6,
  S: 4,
  Q: 4,
  T: 2,
  A: 7,
  Z: 0,
};

export function flattenSvgPathV2(data: string): Point[][] {
  const paths: Point[][] = [];
  const commandToken = /[MLHVCSQTAZ]/iuy;
  const numberToken = /[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/iuy;
  const flagToken = /[01]/uy;
  const spaces = /[\s,]*/uy;
  let index = 0;
  const read = (pattern: RegExp) => {
    spaces.lastIndex = index;
    spaces.exec(data);
    index = spaces.lastIndex;
    pattern.lastIndex = index;
    const token = pattern.exec(data)?.[0];
    if (token !== undefined) index = pattern.lastIndex;
    return token;
  };
  let command: string | undefined;
  let previous = "";
  let control: Point | undefined;
  let current = { x: 0, y: 0 };
  let start = current;
  let path: Point[] | undefined;
  const append = (point: Point) => {
    path?.push(point);
    current = point;
  };

  while (index < data.length) {
    command = read(commandToken) ?? command;
    if (!command || (index === data.length && command.toUpperCase() !== "Z"))
      break;
    const kind = command.toUpperCase();
    if (!path && kind !== "M") break;
    const values: number[] = [];
    for (let i = 0; i < ARITY[kind]!; i++) {
      const value = Number(
        read(kind === "A" && (i === 3 || i === 4) ? flagToken : numberToken),
      );
      if (!Number.isFinite(value)) return paths;
      values.push(value);
    }
    const origin = current;
    const relative = kind !== command;
    const point = (i: number): Point => ({
      x: values[i]! + (relative ? origin.x : 0),
      y: values[i + 1]! + (relative ? origin.y : 0),
    });
    const reflected = (compatible: string) =>
      control && compatible.includes(previous) && previous
        ? { x: 2 * origin.x - control.x, y: 2 * origin.y - control.y }
        : origin;

    switch (kind) {
      case "M":
        start = current = point(0);
        path = [start];
        paths.push(path);
        command = relative ? "l" : "L";
        break;
      case "L":
        append(point(0));
        break;
      case "H":
        append({ x: values[0]! + (relative ? origin.x : 0), y: origin.y });
        break;
      case "V":
        append({ x: origin.x, y: values[0]! + (relative ? origin.y : 0) });
        break;
      case "C":
      case "S": {
        const first = kind === "C" ? point(0) : reflected("CS");
        const offset = kind === "C" ? 2 : 0;
        control = point(offset);
        flattenBezier([origin, first, control, point(offset + 2)], append);
        break;
      }
      case "Q":
      case "T":
        control = kind === "Q" ? point(0) : reflected("QT");
        flattenBezier([origin, control, point(kind === "Q" ? 2 : 0)], append);
        break;
      case "A":
        flattenArc(
          origin,
          point(5),
          [values[0]!, values[1]!, values[2]!, values[3]!, values[4]!],
          append,
        );
        break;
      case "Z":
        append(start);
        command = undefined;
        break;
    }
    previous = kind;
  }
  return paths;
}
