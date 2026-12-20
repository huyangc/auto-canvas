import { intersectSegments } from "@icm/derived";
import type { Point, RouteBranch } from "@icm/model";
import { crossesInterior } from "../routing-audit.js";
import type { plannedGeometry } from "../planning-reuse.js";
import { simplifyPolyline } from "./router-grid.js";

export type Path = readonly Point[];
export type Run = {
  wire: RouteBranch;
  shape: NonNullable<ReturnType<typeof plannedGeometry>>;
  a: string;
  b: string;
  crossings: number;
};
export type Segment = { wire: RouteBranch; from: Point; to: Point };
export type Patch = {
  run: Run;
  path: Path;
  turns: number;
  saved: number;
  cost: number;
  railCost?: number;
  crowdedCost?: number;
  parCost?: number;
};
export type Bundle = {
  patches: Patch[];
  drop: number;
  turns: number;
  saved: number;
  crowdedDrop?: number;
  parOk?: number;
  fixed?: boolean;
};

export type CombineGuard = {
  beforeRail: number;
  beforeCrowded: number;
  beforePar: number;
  evalMutual: (
    patch: Patch,
    prior: Segment[],
  ) => {
    sig: number;
    rail: number;
    crowded: number;
    par: number;
  } | null;
};

export function bySavings(a: Bundle, b: Bundle) {
  return (
    (b.parOk ?? 1) - (a.parOk ?? 1) ||
    b.drop - a.drop ||
    (b.crowdedDrop ?? 0) - (a.crowdedDrop ?? 0) ||
    b.turns - a.turns ||
    b.saved - a.saved ||
    Number(!!b.fixed) - Number(!!a.fixed)
  );
}

// Try tracks near each pin and on the original grid channels. Keep
// the order stable so the beam and the edit replay are deterministic.
export function corridorPaths(
  start: Point,
  end: Point,
  line: Path,
  grid: number,
  extended = false,
) {
  const paths: Path[] = [];
  const p0 = line[0],
    p1 = line[1],
    pn1 = line.at(-1),
    pn2 = line.at(-2);
  for (const axis of ["x", "y"] as const) {
    const other = axis === "x" ? "y" : "x";
    if (!extended && start[other] === end[other]) continue;
    const a = start[axis],
      b = end[axis];
    const tracks = new Set([
      a + grid,
      a - grid,
      b + grid,
      b - grid,
      Math.round((a + b) / (2 * grid)) * grid,
      ...(extended
        ? [a + 2 * grid, a - 2 * grid, b + 2 * grid, b - 2 * grid]
        : []),
    ]);
    for (const p of line.slice(1, -1)) tracks.add(p[axis]);
    if (start[other] !== end[other]) {
      for (const t of tracks)
        if (t !== a && t !== b)
          paths.push([
            start,
            { ...start, [axis]: t },
            { ...end, [axis]: t },
            end,
          ]);
    }
    if (extended && line.length >= 4 && p0 && p1 && pn1 && pn2) {
      const stepStart =
        p0[axis] === p1[axis] && p0[other] !== p1[other]
          ? start[other] + Math.sign(p1[other] - p0[other]) * grid
          : start[other];
      const stepEnd =
        pn1[axis] === pn2[axis] && pn1[other] !== pn2[other]
          ? end[other] + Math.sign(pn2[other] - pn1[other]) * grid
          : end[other];
      if (
        (stepStart !== start[other] || stepEnd !== end[other]) &&
        stepStart !== stepEnd
      ) {
        const sOut = { ...start, [other]: stepStart };
        const eOut = { ...end, [other]: stepEnd };
        for (const t of tracks) {
          paths.push(
            simplifyPolyline([
              start,
              sOut,
              { ...sOut, [axis]: t },
              { ...eOut, [axis]: t },
              eOut,
              end,
            ]),
          );
        }
      }
    }
  }
  return paths;
}

// Translate a short prefix rigidly. The last bend slides on the
// unaffected part of the route, so both exit directions can survive.
export function slidingSplices(old: Path, move: (p: Point) => Point) {
  const paths: Point[][] = [];
  if (old.length < 4) return paths;
  const shifted = old.slice(0, 3).map(move);
  for (let i = 1; i < Math.min(4, old.length - 1); i++) {
    const next = old[i + 1],
      prior = old[i],
      prev = shifted[i - 1];
    if (!next || !prior || !prev) break;
    const at =
      prior.x === next.x ? { x: next.x, y: prev.y } : { x: prev.x, y: next.y };
    paths.push(
      simplifyPolyline([...shifted.slice(0, i), at, ...old.slice(i + 1)]),
    );
  }
  return paths;
}

export function projectedCrossings(
  line: Path,
  wire: RouteBranch,
  segments: Segment[],
  mode: "count" | "single" | "joint" = "count",
) {
  let count = 0;
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1],
      b = line[i];
    if (!a || !b) continue;
    const left = Math.min(a.x, b.x),
      right = Math.max(a.x, b.x),
      top = Math.min(a.y, b.y),
      bottom = Math.max(a.y, b.y);
    for (const { wire: other, from, to } of segments) {
      if (
        right < Math.min(from.x, to.x) ||
        left > Math.max(from.x, to.x) ||
        bottom < Math.min(from.y, to.y) ||
        top > Math.max(from.y, to.y)
      )
        continue;
      // Editable paths are orthogonal, but a stationary manual wire can
      // be diagonal. Its bounding box alone cannot establish contact.
      if (mode === "joint" && from.x !== to.x && from.y !== to.y) {
        if (!intersectSegments(a, b, from, to)) continue;
        // A diagonal cannot overlap an orthogonal lead over a positive
        // length. Let the contact audit decide shared endpoints.
        if (wire.netId === other.netId && !crossesInterior(a, b, from, to))
          continue;
      }
      if (wire.netId === other.netId) {
        // Leave endpoint validation to the contact audit. Avoid occupying
        // beam slots with overlapping conductors or unjoined intersections.
        if (
          mode === "joint" &&
          (crossesInterior(a, b, from, to) ||
            Math.min(right, Math.max(from.x, to.x)) >
              Math.max(left, Math.min(from.x, to.x)) ||
            Math.min(bottom, Math.max(from.y, to.y)) >
              Math.max(top, Math.min(from.y, to.y)))
        )
          return Infinity;
        continue;
      }
      if (crossesInterior(a, b, from, to)) count++;
      else if (mode !== "count") return Infinity;
    }
  }
  return count;
}

export function originalCrossings(runs: Run[], fixed: Segment[]) {
  const prior: Segment[] = [];
  let count = 0;
  for (const { wire, shape } of runs) {
    count +=
      projectedCrossings(shape.centerline, wire, fixed) +
      projectedCrossings(shape.centerline, wire, prior);
    for (const { from, to } of shape.segments) prior.push({ wire, from, to });
  }
  return count;
}

// Cost against stationary wires is known for each option. Charge mutual
// crossings once, as the second wire joins the partial bundle. A detour
// on one lead can be paid for by a shortcut on another.
export function combinePaths(
  choices: Patch[][],
  before: number,
  mode: "single" | "joint",
  stopped: () => boolean,
  guard?: CombineGuard,
) {
  type State = Bundle & {
    segments: Segment[];
    rail: number;
    crowded: number;
    par: number;
  };
  let states: State[] = [
    {
      drop: before,
      turns: 0,
      saved: 0,
      segments: [],
      patches: [],
      rail: 0,
      crowded: 0,
      par: 0,
      ...(guard
        ? { crowdedDrop: guard.beforeCrowded, parOk: 1, fixed: true }
        : {}),
    },
  ];
  // Place rigid leads first. They are obstacles for every combination.
  choices.sort((a, b) => a.length - b.length);
  // A lead may temporarily consume extra wire or turns. Bound the best
  // possible compensation from later leads before truncating the beam.
  const limits = choices.map((options) => ({
    turns: Math.max(...options.map((p) => p.turns)),
    saved: Math.max(...options.map((p) => p.saved)),
  }));
  let turnsLeft = limits.reduce((sum, l) => sum + l.turns, 0);
  let lengthLeft = limits.reduce((sum, l) => sum + l.saved, 0);
  for (const [i, options] of choices.entries()) {
    const limit = limits[i];
    if (!limit || !options.length) return [];
    turnsLeft -= limit.turns;
    lengthLeft -= limit.saved;
    if (stopped()) return;
    const next: State[] = [];
    for (const state of states) {
      if (mode === "joint" && stopped()) return;
      for (const patch of options) {
        const turns = state.turns + patch.turns,
          saved = state.saved + patch.saved;
        if (turns + turnsLeft < 0 || saved + lengthLeft < 0) continue;
        const {
          path,
          run: { wire },
        } = patch;
        let drop: number;
        let rail = state.rail;
        let crowded = state.crowded;
        let par = state.par;
        if (guard) {
          const mut = guard.evalMutual(patch, state.segments);
          if (!mut) continue;
          rail += (patch.railCost ?? 0) + mut.rail;
          if (rail > guard.beforeRail) continue;
          const totalCross = patch.cost + mut.sig + mut.rail;
          drop = state.drop - totalCross;
          crowded += (patch.crowdedCost ?? 0) + mut.crowded;
          par += (patch.parCost ?? 0) + mut.par;
        } else {
          drop =
            state.drop -
            patch.cost -
            projectedCrossings(path, wire, state.segments, mode);
        }
        if (drop < 0 || (!drop && turns + turnsLeft === 0)) continue;
        const segments = state.segments.slice();
        for (let k = 1; k < path.length; k++) {
          const from = path[k - 1],
            to = path[k];
          if (from && to) segments.push({ from, to, wire });
        }
        next.push({
          patches: [...state.patches, patch],
          drop,
          turns,
          saved,
          segments,
          rail,
          crowded,
          par,
          ...(guard
            ? {
                crowdedDrop: guard.beforeCrowded - crowded,
                parOk: Number(par <= guard.beforePar),
                fixed: true,
              }
            : {}),
        });
      }
    }
    if (!next.length) return [];
    states = next.sort((a, b) => bySavings(a, b) || a.par - b.par).slice(0, 12);
  }
  return states
    .filter((s) => s.saved >= 0 && s.turns >= 0 && (s.drop || s.turns))
    .slice(0, 3);
}
