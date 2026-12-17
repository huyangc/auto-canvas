import {
  transformPoint,
  type Point,
  type Rotation,
  type SymbolDefinition,
} from "@icm/model";
import type { Segment } from "./native-geometry.js";
import type { WirePlan } from "./run.js";

export type InkLine = { a: Point; b: Point; scale: number };

// A routed supply ends at the contact, not at the tip of its artwork. A
// VSS contact that used the short ground symbol in the engine can acquire
// a longer downward cap in the editor. Compare the actual rounded strokes
// with the conductors, without changing a terminal, a wire or a net label.
type InkBox = Pick<InkLine, "a" | "b">;

function separated({ a, b }: InkBox, [[x, y], [u, v]]: Segment, gap: number) {
  const dx = Math.max(
    0,
    Math.min(a.x, b.x) - Math.max(x, u),
    Math.min(x, u) - Math.max(a.x, b.x),
  );
  const dy = Math.max(
    0,
    Math.min(a.y, b.y) - Math.max(y, v),
    Math.min(y, v) - Math.max(a.y, b.y),
  );
  return dx * dx + dy * dy >= gap * gap;
}

export type SupplyObstacle =
  | { center: Point; radius: number }
  | InkBox
  | {
      accepts: (suffix: Segment[]) => boolean;
    };

// Direct library caps are not routed segments. Keep the stem and filled
// bar separate so the empty corners beside a stem remain available.
export function librarySupplyInk(
  symbol: SymbolDefinition,
  origin: Point,
  rotation: Rotation,
): SupplyObstacle[] {
  const world = (p: Point) =>
    transformPoint(p, origin, { rotation, mirror: "none" });
  const ink: SupplyObstacle[] = [];
  for (const shape of symbol.primitives) {
    if (shape.kind === "line") {
      ink.push({ a: world(shape.from), b: world(shape.to) });
    } else if (shape.kind === "polygon" && shape.points.length) {
      const pts = shape.points.map(world);
      const xs = pts.map((p) => p.x),
        ys = pts.map((p) => p.y);
      ink.push({
        a: { x: Math.min(...xs), y: Math.min(...ys) },
        b: { x: Math.max(...xs), y: Math.max(...ys) },
      });
    } else if (shape.kind === "circle") {
      ink.push({ center: world(shape.center), radius: shape.radius });
    }
  }
  return ink;
}

// Only test the actual added suffix. Its earlier points may have been
// trimmed when the extension first met an existing branch of the same net.
export function clearsPowerPorts(ink: SupplyObstacle[], suffix: Segment[]) {
  if (!suffix.length) return true;
  return ink.every((part) => {
    if ("accepts" in part) return part.accepts(suffix);
    const bounds = "center" in part ? { a: part.center, b: part.center } : part;
    const gap = "radius" in part ? part.radius + 2 : 2;
    return suffix.every((segment) => separated(bounds, segment, gap));
  });
}

// Editable artwork can shrink, so a fixed rectangle would discard useful
// seats. Refit only when a proposed lead enters the full stroke envelope.
export function glyphGuard(
  landing: Point,
  original: InkLine[],
  existing: () => Segment[],
): SupplyObstacle {
  const points = [landing, ...original.flatMap(({ a, b }) => [a, b])];
  const xs = points.map((p) => p.x),
    ys = points.map((p) => p.y);
  const box = {
    a: { x: Math.min(...xs), y: Math.min(...ys) },
    b: { x: Math.max(...xs), y: Math.max(...ys) },
  };
  return {
    accepts(suffix) {
      if (suffix.every((s) => separated(box, s, 6))) return true;
      // Match draw(), including the leads of ports already seated. A failed
      // fit returns the original symbol, which can intersect the new lead.
      const wires = [...existing(), ...suffix];
      const fitted = fitSupplyInk(landing, original, wires);
      return fitted.every((l) => wires.every((w) => separated(l, w, 3)));
    },
  };
}

// A declared port carries an open circle in addition to the editable supply
// strokes. Keep its owner on the same base net, preferring an existing landing
// with room for the whole port. Never invent a conductor or move the contact.
export function clearFormalSeat(
  taps: WirePlan["power"],
  wires: Segment[],
  reach: number,
) {
  function clear(item: WirePlan["power"][number]) {
    const [x, y] = item.anchor;
    const below = item.segments.some(
      ([[u, v], [s, t]]) =>
        u === x && s === x && ((v === y && t < y) || (t === y && v < y)),
    );
    const exposed = { a: { x, y }, b: { x, y: y + reach }, scale: 1 };
    return below && wires.every((w) => separated(exposed, w, 4));
  }
  const first = taps[0];
  if (!first || first.symbol !== "ground" || clear(first)) return;
  return taps.find(
    (t) => t.net === first.net && t.symbol === first.symbol && clear(t),
  );
}

export function fitSupplyInk(
  landing: Point,
  ink: InkLine[],
  wires: Segment[],
): InkLine[] {
  const [stem, ...bars] = ink;
  if (
    !stem ||
    ![1, 3].includes(bars.length) ||
    stem.a.x !== landing.x ||
    stem.a.y !== landing.y ||
    stem.b.x !== landing.x ||
    stem.b.y <= landing.y ||
    !bars.every(({ a, b }) => a.y === b.y && a.y > landing.y && a.x !== b.x)
  )
    return ink;
  // Keep the ordinary library geometry if it is already clear, including
  // every tap on an independently verified common rail.
  const clear = (lines: InkLine[], gap: number) =>
    wires.every((w) => lines.every((l) => separated(l, w, gap)));
  if (clear(ink, 6)) return ink;
  const cap = bars.length === 1;
  const byHeight = [...bars].sort((a, b) => a.a.y - b.a.y);
  for (const compact of [false, true]) {
    const levels = cap
      ? compact
        ? [4]
        : [10]
      : compact
        ? [1, 4, 7]
        : [4, 8, 12];
    const top = landing.y + levels[0]!;
    if (top > stem.b.y) continue;
    const fit = [
      { ...stem, b: { x: landing.x, y: top } },
      ...bars.map((bar) => {
        const y = landing.y + levels[byHeight.indexOf(bar)]!;
        const pt = ({ x }: Point) => ({
          x: landing.x + Math.round((x - landing.x) * (compact ? 0.6 : 1)),
          y,
        });
        return { ...bar, a: pt(bar.a), b: pt(bar.b) };
      }),
    ];
    // Even the last resort leaves daylight between the cap and a wire.
    if (
      fit.every(({ a, b }) => a.x !== b.x || a.y !== b.y) &&
      clear(fit, compact && !cap ? 3 : 6)
    )
      return fit;
  }
  return ink;
}
