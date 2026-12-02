import {
  resolveClosedSymbolPath,
  symbolArtworkCurves,
  type DerivedPoint,
} from "@icm/model";

export function resolvePathFillEvidence(data: string) {
  const result = resolveClosedSymbolPath(data);
  if (!result.ok) return result;
  const { bounds, contains } = result.geometry;
  const curves = symbolArtworkCurves(data);
  const outlineEvidence = () => ({
    points: curves.flatMap((c) => (c.linear ? [] : [c.from, c.at(0.5), c.to])),
    segments: curves
      .filter((c) => c.linear)
      .map(({ from, to }) => ({ from, to })),
  });
  function segmentWitness(from: DerivedPoint, to: DerivedPoint) {
    const dx = to.x - from.x,
      dy = to.y - from.y,
      length = Math.hypot(dx, dy);
    if (!length || !Number.isFinite(length)) return;
    const cos = dx / length,
      sin = dy / length;
    // A power-of-two scale keeps sums of rotated extreme cubic controls finite.
    const scale = cos === 1 && sin === 0 ? 1 : 0.25;
    const row = from.y * scale * cos - from.x * scale * sin;
    const x0 = from.x * scale * cos + from.y * scale * sin;
    const cuts = [0, 1];
    // Rotate the contour into the segment frame. Between consecutive y extrema
    // each curve crosses this row at most once, including either end of a flat edge.
    for (const curve of cos === 1 && sin === 0
      ? curves
      : symbolArtworkCurves(data, cos * scale, sin * scale)) {
      const knots = [0, ...curve.yExtrema.toSorted((a, b) => a - b), 1];
      const at = (t: number) =>
        t === 0 ? curve.from : t === 1 ? curve.to : curve.at(t);
      const cut = (x: number) => {
        const t = (x - x0) / (length * scale);
        if (t > 0 && t < 1) cuts.push(t);
      };
      for (let i = 1; i < knots.length; i++) {
        let lo = knots[i - 1]!,
          hi = knots[i]!;
        const a = at(lo),
          b = at(hi);
        if (a.y === row) cut(a.x);
        if (b.y === row) cut(b.x);
        if (row <= Math.min(a.y, b.y) || row >= Math.max(a.y, b.y)) continue;
        for (let step = 0; step < 54; step++) {
          const mid = (lo + hi) / 2;
          const below = at(mid).y < row;
          if (below === a.y < b.y) lo = mid;
          else hi = mid;
        }
        cut(at((lo + hi) / 2).x);
      }
    }
    cuts.sort((a, b) => a - b);
    for (let i = 1; i < cuts.length; i++) {
      if (cuts[i]! - cuts[i - 1]! <= Number.EPSILON * 16) continue;
      const t = (cuts[i]! + cuts[i - 1]!) / 2;
      const point = {
        x: (1 - t) * from.x + t * to.x,
        y: (1 - t) * from.y + t * to.y,
      };
      if (contains(point)) return point;
    }
    return undefined;
  }
  return {
    ok: true as const,
    geometry: { bounds, contains, segmentWitness, outlineEvidence },
  };
}
