import {
  contactRequiresJunctionDot,
  deriveElectricalTopologyProjection,
  intersectSegments,
  type visibleInstanceBounds,
} from "@icm/derived";
import type { SchematicEdit } from "@icm/edit-engine";
import {
  routeEndpoints,
  type Point,
  type Rect,
  type RouteBranch,
  type RouteEndpoint,
  type SchematicDocument,
} from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import {
  correctedExits,
  directPaths,
  type editableTracks,
  length,
  simple,
} from "../drawing-candidates.js";
import type { pinPoints } from "../geometry.js";
import { classifyNets } from "../net-roles.js";
import { plannedContacts, plannedGeometry } from "../planning-reuse.js";
import { compareIds } from "../recognize.js";
import { crossesInterior } from "../routing-audit.js";
import { deriveEffectiveRails } from "./energy-device-roles.js";
import {
  combinePaths,
  type Bundle,
  type Patch,
  type Path,
  type Run,
} from "./joint-routing.js";
import { simplifyPolyline } from "./router-grid.js";
import type { CompiledCircuitIR } from "./types.js";

export type FixedProposal = Bundle & { prefix: SchematicEdit[] };

type Bodies = ReturnType<typeof visibleInstanceBounds>;
type Editable = NonNullable<ReturnType<typeof editableTracks>>;
type PinList = ReturnType<typeof pinPoints>;

type IndexedSegment = {
  wire: RouteBranch;
  from: Point;
  to: Point;
  rail: boolean;
  logical: string;
  loX: number;
  hiX: number;
  loY: number;
  hiY: number;
};

type FixedRun = {
  run: Run;
  ends: readonly [RouteEndpoint, RouteEndpoint];
  rail: boolean;
  logical: string;
  oldLen: number;
  slack: number;
};

type CorridorBox = {
  bx0: number;
  bx1: number;
  by0: number;
  by1: number;
};

type EvalStats = {
  sig: number;
  rail: number;
  crowded: number;
  par: number;
};

type RawOption = {
  run: FixedRun;
  path: Path;
  turns: number;
  saved: number;
};

function intrudes(a: Point, b: Point, q: Rect, pad = 0) {
  return (
    Math.min(a.x, b.x) < q.x + q.width + pad &&
    Math.max(a.x, b.x) > q.x - pad &&
    Math.min(a.y, b.y) < q.y + q.height + pad &&
    Math.max(a.y, b.y) > q.y - pad
  );
}

function parallelOverlapUnder2Grid(
  a: Point,
  b: Point,
  from: Point,
  to: Point,
  grid: number,
) {
  const horizA = a.y === b.y && a.x !== b.x;
  const vertA = a.x === b.x && a.y !== b.y;
  const horizB = from.y === to.y && from.x !== to.x;
  const vertB = from.x === to.x && from.y !== to.y;
  if (horizA && horizB) {
    const gap = Math.abs(a.y - from.y);
    if (gap > 0 && gap < 2 * grid) {
      const ov =
        Math.min(Math.max(a.x, b.x), Math.max(from.x, to.x)) -
        Math.max(Math.min(a.x, b.x), Math.min(from.x, to.x));
      if (ov > 0) return ov;
    }
  } else if (vertA && vertB) {
    const gap = Math.abs(a.x - from.x);
    if (gap > 0 && gap < 2 * grid) {
      const ov =
        Math.min(Math.max(a.y, b.y), Math.max(from.y, to.y)) -
        Math.max(Math.min(a.y, b.y), Math.min(from.y, to.y));
      if (ov > 0) return ov;
    }
  }
  return 0;
}

function indexedSegment(
  wire: RouteBranch,
  from: Point,
  to: Point,
  rail: boolean,
  logical: string,
): IndexedSegment {
  return {
    wire,
    from,
    to,
    rail,
    logical,
    loX: Math.min(from.x, to.x),
    hiX: Math.max(from.x, to.x),
    loY: Math.min(from.y, to.y),
    hiY: Math.max(from.y, to.y),
  };
}

export function fixedRoutingCandidates(
  ir: CompiledCircuitIR,
  doc: SchematicDocument,
  resolver: SymbolResolver,
  editable: Editable,
  held: ReadonlySet<string>,
  incident: ReadonlyMap<string, Run[]>,
  boxes: Bodies,
  pins: PinList,
  stopped: () => boolean,
  reserveReplay: () => boolean,
): FixedProposal[] | undefined {
  const changes: FixedProposal[] = [];
  if (!doc.routes.length) return changes;

  const grid = doc.presentation.grid;
  const proj = deriveElectricalTopologyProjection(doc, resolver);
  const logicalOf = (netId: string) =>
    proj.logicalNetByBaseNet.get(netId) ?? netId;
  const liveRails = deriveEffectiveRails(
    doc,
    resolver,
    classifyNets(doc, resolver),
  );
  const isRailWire = (w: RouteBranch) => {
    const l = logicalOf(w.netId);
    return (
      ir.effectiveRails.has(l) ||
      ir.effectiveRails.has(w.netId) ||
      liveRails.has(l) ||
      liveRails.has(w.netId)
    );
  };

  const pinMap = new Map<string, PinList[number]>(
    pins.map((p) => [`${p.instanceId}:${p.pinName}`, p]),
  );
  const sameNetPinKeysByNet = new Map<string, Set<string>>();
  const ptsByBaseNet = new Map<string, Point[]>();
  const ownersByBaseNet = new Map<string, Set<string>>();
  for (const net of doc.nets) {
    const keys = new Set<string>();
    const pts: Point[] = [];
    const owners = new Set<string>();
    for (const t of net.terminals) {
      const k = `${t.instanceId}:${t.pinName}`;
      keys.add(k);
      owners.add(t.instanceId);
      const p = pinMap.get(k);
      if (p) pts.push(p.point);
    }
    sameNetPinKeysByNet.set(net.id, keys);
    if (pts.length >= 2) ptsByBaseNet.set(net.id, pts);
    ownersByBaseNet.set(net.id, owners);
  }

  const feedbackMembers = new Set<string>([
    ...ir.feedbackDevices,
    ...ir.feedbackModules.flatMap((m) => m.memberIds),
  ]);
  const bodyById = new Map(boxes.map((b) => [b.id, b.bounds] as const));
  const netCorridors = new Map<string, CorridorBox>();
  for (const [netId, pts] of ptsByBaseNet) {
    let bx0 = Infinity,
      bx1 = -Infinity,
      by0 = Infinity,
      by1 = -Infinity;
    for (const p of pts) {
      bx0 = Math.min(bx0, p.x);
      bx1 = Math.max(bx1, p.x);
      by0 = Math.min(by0, p.y);
      by1 = Math.max(by1, p.y);
    }
    const padX = (bx1 - bx0 < 2 * grid ? 4 : 2) * grid;
    const padY = (by1 - by0 < 2 * grid ? 5 : 2) * grid;
    const box: CorridorBox = {
      bx0: bx0 - padX,
      bx1: bx1 + padX,
      by0: by0 - padY,
      by1: by1 + padY,
    };
    const owners = ownersByBaseNet.get(netId);
    const touchesFeedback =
      owners !== undefined && [...owners].some((id) => feedbackMembers.has(id));
    if ((owners && owners.size === 1) || touchesFeedback) {
      for (const id of owners ?? []) {
        const bd = bodyById.get(id);
        if (!bd) continue;
        box.bx0 = Math.min(box.bx0, bd.x - 2 * grid);
        box.bx1 = Math.max(box.bx1, bd.x + bd.width + 2 * grid);
        box.by0 = Math.min(box.by0, bd.y - 2 * grid);
        box.by1 = Math.max(box.by1, bd.y + bd.height + 2 * grid);
      }
    }
    netCorridors.set(netId, box);
  }

  const runByWire = new Map<RouteBranch, Run>();
  for (const list of incident.values()) {
    for (const r of list) runByWire.set(r.wire, r);
  }

  const allSegments: IndexedSegment[] = [];
  const runs: FixedRun[] = [];
  const fixedRunByWire = new Map<RouteBranch, FixedRun>();
  const juncRuns = new Map<string, FixedRun[]>();
  const juncById = new Map(doc.junctions.map((j) => [j.id, j] as const));

  for (const wire of doc.routes) {
    const existingRun = runByWire.get(wire);
    const shape = existingRun?.shape ?? plannedGeometry(doc, resolver, wire);
    if (!shape) continue;
    const box = netCorridors.get(wire.netId);
    if (box) {
      for (const p of shape.centerline) {
        box.bx0 = Math.min(box.bx0, p.x);
        box.bx1 = Math.max(box.bx1, p.x);
        box.by0 = Math.min(box.by0, p.y);
        box.by1 = Math.max(box.by1, p.y);
      }
    }
    const rail = isRailWire(wire);
    const logical = logicalOf(wire.netId);
    for (const s of shape.segments) {
      allSegments.push(indexedSegment(wire, s.from, s.to, rail, logical));
    }
    if (existingRun && editable.paths.has(wire)) {
      const ends = routeEndpoints(wire);
      const oldLen = length(shape.centerline);
      const p0 = shape.centerline[0],
        p1 = shape.centerline.at(-1);
      const manhattan =
        p0 && p1 ? Math.abs(p0.x - p1.x) + Math.abs(p0.y - p1.y) : oldLen;
      const fr: FixedRun = {
        run: existingRun,
        ends,
        rail,
        logical,
        oldLen,
        slack: oldLen - manhattan,
      };
      runs.push(fr);
      fixedRunByWire.set(wire, fr);
      for (const e of ends) {
        if (e.kind === "junction") {
          const list = juncRuns.get(e.junctionId) ?? [];
          list.push(fr);
          juncRuns.set(e.junctionId, list);
        }
      }
    }
  }
  if (!runs.length || allSegments.length > 320) return changes;

  const contacts = plannedContacts(doc, resolver);
  const baseDotsByLogical = new Map<
    string,
    { point: Point; junctionIds: readonly string[] }[]
  >();
  for (const c of contacts.contacts) {
    if (!contactRequiresJunctionDot(c)) continue;
    const l = logicalOf(c.netId);
    const list = baseDotsByLogical.get(l) ?? [];
    const junctionIds = c.endpoints.flatMap((e) =>
      e.kind === "junction" ? [e.junctionId] : [],
    );
    list.push({ point: c.point, junctionIds });
    baseDotsByLogical.set(l, list);
  }
  const dotsForLogical = (
    logical: string,
    juncMoves: ReadonlyMap<string, Point> | null,
  ): Point[] => {
    const raw = baseDotsByLogical.get(logical);
    if (!raw) return [];
    if (!juncMoves) return raw.map((d) => d.point);
    return raw.map((d) => {
      for (const id of d.junctionIds) {
        const moved = juncMoves.get(id);
        if (moved) return moved;
      }
      return d.point;
    });
  };

  const pad2 = 2 * grid;
  function evalAgainst(
    path: Path,
    fr: FixedRun,
    segs: readonly IndexedSegment[],
    juncMoves: ReadonlyMap<string, Point> | null,
  ): EvalStats | null {
    let sig = 0,
      rail = 0,
      crowded = 0,
      par = 0;
    const w = fr.run.wire;
    const dotsSelf = dotsForLogical(fr.logical, juncMoves);
    const pFirst = path[0],
      pLast = path.at(-1);
    if (!pFirst || !pLast) return null;
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1],
        b = path[i];
      if (!a || !b) continue;
      const left = Math.min(a.x, b.x),
        right = Math.max(a.x, b.x);
      const top = Math.min(a.y, b.y),
        bottom = Math.max(a.y, b.y);
      for (const seg of segs) {
        if (
          right + pad2 < seg.loX ||
          left - pad2 > seg.hiX ||
          bottom + pad2 < seg.loY ||
          top - pad2 > seg.hiY
        )
          continue;
        const { wire: other, from, to, rail: oRail, logical: oLogical } = seg;
        if (fr.logical !== oLogical) {
          par += parallelOverlapUnder2Grid(a, b, from, to, grid);
        }
        if (
          right < seg.loX ||
          left > seg.hiX ||
          bottom < seg.loY ||
          top > seg.hiY
        )
          continue;
        if (from.x !== to.x && from.y !== to.y) {
          if (!intersectSegments(a, b, from, to)) continue;
          if (w.netId === other.netId && !crossesInterior(a, b, from, to))
            continue;
        }
        if (w.netId === other.netId) {
          if (
            crossesInterior(a, b, from, to) ||
            Math.min(right, seg.hiX) > Math.max(left, seg.loX) ||
            Math.min(bottom, seg.hiY) > Math.max(top, seg.loY)
          )
            return null;
          const hit = intersectSegments(a, b, from, to);
          if (hit) {
            const p = hit.point;
            const isEndSelf =
              (i === 1 && p.x === pFirst.x && p.y === pFirst.y) ||
              (i === path.length - 1 && p.x === pLast.x && p.y === pLast.y);
            const isEndOther =
              (p.x === from.x && p.y === from.y) ||
              (p.x === to.x && p.y === to.y);
            if (!isEndSelf || !isEndOther) return null;
          }
          continue;
        }
        // Distinct Base Nets sharing a Logical Net must never touch or merge.
        if (fr.logical === oLogical) return null;
        if (crossesInterior(a, b, from, to)) {
          if (fr.rail || oRail) rail++;
          else sig++;
          const pt =
            a.x === b.x ? { x: a.x, y: from.y } : { x: from.x, y: a.y };
          const dotsOther = dotsForLogical(oLogical, juncMoves);
          if (
            dotsSelf.some(
              (q) => (q.x - pt.x) ** 2 + (q.y - pt.y) ** 2 <= grid * grid,
            ) ||
            dotsOther.some(
              (q) => (q.x - pt.x) ** 2 + (q.y - pt.y) ** 2 <= grid * grid,
            )
          ) {
            crowded++;
          }
        } else {
          return null;
        }
      }
    }
    return { sig, rail, crowded, par };
  }

  function clearOfBodiesAndPins(path: Path, fr: FixedRun) {
    const { ends, rail, run } = fr;
    const netId = run.wire.netId;
    const end0Id = ends[0].kind === "terminal" ? ends[0].instanceId : "";
    const end1Id = ends[1].kind === "terminal" ? ends[1].instanceId : "";
    const corr = !rail ? netCorridors.get(netId) : undefined;
    const pad = 0.75 * grid - 1e-6;
    const ownNetPins = sameNetPinKeysByNet.get(netId);
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1],
        b = path[i];
      if (!a || !b) continue;
      const left = Math.min(a.x, b.x),
        right = Math.max(a.x, b.x);
      const top = Math.min(a.y, b.y),
        bottom = Math.max(a.y, b.y);
      if (
        corr &&
        (left < corr.bx0 ||
          right > corr.bx1 ||
          top < corr.by0 ||
          bottom > corr.by1)
      ) {
        return false;
      }
      for (const { id, bounds } of boxes) {
        if (id !== end0Id && id !== end1Id) {
          if (intrudes(a, b, bounds, pad)) return false;
        } else {
          const touchesStart = i === 1 && id === end0Id;
          const touchesEnd = i === path.length - 1 && id === end1Id;
          if (!touchesStart && !touchesEnd && intrudes(a, b, bounds, 0))
            return false;
        }
      }
      for (const p of pins) {
        const px = p.point.x,
          py = p.point.y;
        if (px < left || px > right || py < top || py > bottom) continue;
        if (ownNetPins?.has(`${p.instanceId}:${p.pinName}`)) {
          const isStartPin =
            ends[0].kind === "terminal" &&
            ends[0].instanceId === p.instanceId &&
            ends[0].pinName === p.pinName;
          const isEndPin =
            ends[1].kind === "terminal" &&
            ends[1].instanceId === p.instanceId &&
            ends[1].pinName === p.pinName;
          if ((i === 1 && isStartPin) || (i === path.length - 1 && isEndPin))
            continue;
        }
        return false;
      }
    }
    return true;
  }

  function genOptions(
    fr: FixedRun,
    startOverride?: Point,
    endOverride?: Point,
    light = false,
  ): RawOption[] {
    const {
      run: { wire, shape },
      ends,
      oldLen,
    } = fr;
    const line = shape.centerline;
    const first = startOverride ?? line[0];
    const last = endOverride ?? line.at(-1);
    if (!first || !last || (first.x === last.x && first.y === last.y))
      return [];

    const raw: Path[] = [];
    if (!startOverride && !endOverride) raw.push(line);
    raw.push(...directPaths(first, last));

    if (!startOverride && !endOverride) {
      for (let i = 0; i < line.length; i++) {
        const pi = line[i];
        if (!pi) continue;
        for (let j = i + 2; j < line.length; j++) {
          const pj = line[j];
          if (!pj) continue;
          for (const way of directPaths(pi, pj)) {
            raw.push(
              simplifyPolyline([
                ...line.slice(0, i),
                ...way,
                ...line.slice(j + 1),
              ]),
            );
          }
        }
      }
    } else if (line.length >= 3) {
      for (let j = 1; j < Math.min(5, line.length - 1); j++) {
        if (!endOverride) {
          const at = line[j];
          if (at) {
            for (const way of directPaths(first, at)) {
              raw.push(simplifyPolyline([...way, ...line.slice(j + 1)]));
            }
          }
        }
        if (!startOverride) {
          const idx = line.length - 1 - j;
          const at = line[idx];
          if (at) {
            for (const way of directPaths(at, last)) {
              raw.push(simplifyPolyline([...line.slice(0, idx), ...way]));
            }
          }
        }
      }
    }

    const steps = light
      ? [1, -1, 2, -2, 3, -3, 4, -4]
      : [1, -1, 2, -2, 3, -3, 4, -4, 6, -6];
    const addCorridors = (
      p: Point,
      q: Point,
      prefix: readonly Point[],
      suffix: readonly Point[],
    ) => {
      for (const axis of ["x", "y"] as const) {
        const other = axis === "x" ? "y" : "x";
        if (p[other] === q[other]) continue;
        const a = p[axis],
          b = q[axis];
        const tracks = new Set<number>();
        for (const k of steps) {
          tracks.add(a + k * grid);
          tracks.add(b + k * grid);
        }
        tracks.add(Math.round((a + b) / (2 * grid)) * grid);
        for (const pt of line) tracks.add(pt[axis]);
        for (const t of tracks) {
          if (t % grid !== 0) continue;
          const mid: Point[] = [p, { ...p, [axis]: t }, { ...q, [axis]: t }, q];
          raw.push(simplifyPolyline([...prefix, ...mid, ...suffix]));
        }
      }
    };
    addCorridors(first, last, [], []);

    const fromOut =
      !startOverride && ends[0].kind === "terminal"
        ? shape.endpointConnections.from.outward
        : null;
    const toOut =
      !endOverride && ends[1].kind === "terminal"
        ? shape.endpointConnections.to.outward
        : null;
    const anchorClear = (pt: Point, endIdx: 0 | 1) => {
      const ownerId =
        ends[endIdx].kind === "terminal" ? ends[endIdx].instanceId : "";
      const pad = 0.75 * grid - 1e-6;
      return !boxes.some(
        ({ id, bounds }) => id !== ownerId && intrudes(pt, pt, bounds, pad),
      );
    };
    const startSteps: { pt: Point; pre: readonly Point[]; depth: number }[] = [
      { pt: first, pre: [], depth: 0 },
    ];
    const endSteps: { pt: Point; suf: readonly Point[]; depth: number }[] = [
      { pt: last, suf: [], depth: 0 },
    ];
    if (fromOut && (fromOut.x || fromOut.y)) {
      const p1 = {
        x: first.x + fromOut.x * grid,
        y: first.y + fromOut.y * grid,
      };
      startSteps.push({ pt: p1, pre: [first], depth: 1 });
      if (!anchorClear(p1, 0)) {
        startSteps.push({
          pt: {
            x: first.x + fromOut.x * 2 * grid,
            y: first.y + fromOut.y * 2 * grid,
          },
          pre: [first],
          depth: 2,
        });
      }
    }
    if (toOut && (toOut.x || toOut.y)) {
      const p1 = {
        x: last.x + toOut.x * grid,
        y: last.y + toOut.y * grid,
      };
      endSteps.push({ pt: p1, suf: [last], depth: 1 });
      if (!anchorClear(p1, 1)) {
        endSteps.push({
          pt: {
            x: last.x + toOut.x * 2 * grid,
            y: last.y + toOut.y * 2 * grid,
          },
          suf: [last],
          depth: 2,
        });
      }
    }
    for (const sa of startSteps) {
      for (const ea of endSteps) {
        if (!sa.depth && !ea.depth) continue;
        for (const way of directPaths(sa.pt, ea.pt)) {
          raw.push(simplifyPolyline([...sa.pre, ...way, ...ea.suf]));
        }
        addCorridors(sa.pt, ea.pt, sa.pre, ea.suf);
      }
    }

    if (!light && !startOverride && !endOverride && line.length >= 4) {
      for (let i = 0; i < Math.min(3, line.length - 2); i++) {
        const pi = line[i];
        if (!pi) continue;
        for (let j = Math.max(i + 2, line.length - 3); j < line.length; j++) {
          if (i === 0 && j === line.length - 1) continue;
          const pj = line[j];
          if (!pj) continue;
          addCorridors(pi, pj, line.slice(0, i), line.slice(j + 1));
        }
      }
    }

    const seen = new Set<string>();
    const valid: RawOption[] = [];
    // Allow a straight 2-point lead to gain up to 4 bends (a U-corridor
    // with terminal step-outs) when another lead in the bundle pays for it.
    const maxPts = line.length === 2 ? 6 : line.length + 2;
    for (const path of raw) {
      if (path.length < 2 || path.length > maxPts) continue;
      const key = path.map((p) => `${p.x},${p.y}`).join("/");
      if (seen.has(key)) continue;
      seen.add(key);
      if (!simple(path)) continue;
      const corrected = correctedExits(wire, shape, path);
      if (corrected === undefined) continue;
      if (!clearOfBodiesAndPins(path, fr)) continue;
      valid.push({
        run: fr,
        path,
        turns: line.length - path.length + corrected,
        saved: oldLen - length(path),
      });
    }
    return valid;
  }

  const baseOptionsCache = new Map<FixedRun, RawOption[]>();
  const getBaseOptions = (fr: FixedRun) => {
    let opts = baseOptionsCache.get(fr);
    if (!opts) {
      opts = genOptions(fr);
      baseOptionsCache.set(fr, opts);
    }
    return opts;
  };

  function solveBundle(
    bundleRuns: readonly FixedRun[],
    prefix: SchematicEdit[],
    juncMoves: ReadonlyMap<string, Point> | null,
  ): FixedProposal[] | undefined {
    if (reserveReplay()) return [];
    const movingWires = new Set(bundleRuns.map((r) => r.run.wire));
    const fixed = allSegments.filter((s) => !movingWires.has(s.wire));

    let beforeSig = 0,
      beforeRail = 0,
      beforeCrowded = 0,
      beforePar = 0;
    const priorSegs: IndexedSegment[] = [];
    for (const r of bundleRuns) {
      const e1 = evalAgainst(r.run.shape.centerline, r, fixed, null);
      const e2 = evalAgainst(r.run.shape.centerline, r, priorSegs, null);
      if (!e1 || !e2) return [];
      beforeSig += e1.sig + e2.sig;
      beforeRail += e1.rail + e2.rail;
      beforeCrowded += e1.crowded + e2.crowded;
      beforePar += e1.par + e2.par;
      for (const s of r.run.shape.segments) {
        priorSegs.push(
          indexedSegment(r.run.wire, s.from, s.to, r.rail, r.logical),
        );
      }
    }

    // Precompute direct peer paths so bundle detours that actually clear
    // their peers' straight/L channels are not crowded out by shorter tracks
    // that still cross the peer inside the bundle.
    const resolvedEnd = (r: FixedRun, idx: 0 | 1): Point | undefined => {
      const e = r.ends[idx];
      if (juncMoves && e.kind === "junction") {
        const moved = juncMoves.get(e.junctionId);
        if (moved) return moved;
      }
      return r.run.shape.centerline.at(idx === 0 ? 0 : -1);
    };
    const peerDirectPaths = new Map<FixedRun, Path[]>();
    if (bundleRuns.length >= 2) {
      for (const r of bundleRuns) {
        const a = resolvedEnd(r, 0),
          b = resolvedEnd(r, 1);
        if (a && b) peerDirectPaths.set(r, directPaths(a, b));
      }
    }
    const clearsPeers = (r: FixedRun, path: Path) => {
      if (bundleRuns.length < 2) return true;
      for (const peer of bundleRuns) {
        if (peer === r || peer.run.wire.netId === r.run.wire.netId) continue;
        const ways = peerDirectPaths.get(peer);
        if (!ways?.length) continue;
        const hasCompatibleWay = ways.some((way) => {
          for (let i = 1; i < path.length; i++) {
            const p0 = path[i - 1],
              p1 = path[i];
            if (!p0 || !p1) continue;
            for (let j = 1; j < way.length; j++) {
              const q0 = way[j - 1],
                q1 = way[j];
              if (!q0 || !q1) continue;
              if (
                intersectSegments(p0, p1, q0, q1) ||
                (r.logical !== peer.logical &&
                  parallelOverlapUnder2Grid(p0, p1, q0, q1, grid) > 0)
              )
                return false;
            }
          }
          return true;
        });
        if (!hasCompatibleWay) return false;
      }
      return true;
    };

    const maxPerWire = bundleRuns.length <= 2 ? 8 : 6;
    const choices: Patch[][] = [];
    for (const r of bundleRuns) {
      if (reserveReplay()) return [];
      const sOver =
        juncMoves && r.ends[0].kind === "junction"
          ? juncMoves.get(r.ends[0].junctionId)
          : undefined;
      const eOver =
        juncMoves && r.ends[1].kind === "junction"
          ? juncMoves.get(r.ends[1].junctionId)
          : undefined;
      const rawOpts =
        sOver || eOver ? genOptions(r, sOver, eOver, true) : getBaseOptions(r);
      const evaluated: Patch[] = [];
      for (const o of rawOpts) {
        if (reserveReplay()) return [];
        const ev = evalAgainst(o.path, r, fixed, juncMoves);
        if (!ev || ev.rail > beforeRail) continue;
        evaluated.push({
          run: r.run,
          path: o.path,
          turns: o.turns,
          saved: o.saved,
          cost: ev.sig + ev.rail,
          railCost: ev.rail,
          crowdedCost: ev.crowded,
          parCost: ev.par,
        });
      }
      if (!evaluated.length) return [];
      evaluated.sort(
        (a, b) =>
          (a.railCost ?? 0) - (b.railCost ?? 0) ||
          a.cost - b.cost ||
          (a.crowdedCost ?? 0) - (b.crowdedCost ?? 0) ||
          Number((a.parCost ?? 0) > beforePar) -
            Number((b.parCost ?? 0) > beforePar) ||
          (a.parCost ?? 0) - (b.parCost ?? 0) ||
          b.turns - a.turns ||
          b.saved - a.saved,
      );
      if (bundleRuns.length >= 2 && evaluated.length > maxPerWire) {
        const half = maxPerWire >> 1;
        const picked: Patch[] = evaluated.slice(0, half);
        for (const p of evaluated.slice(half)) {
          if (picked.length >= maxPerWire) break;
          if (clearsPeers(r, p.path)) picked.push(p);
        }
        for (const p of evaluated.slice(half)) {
          if (picked.length >= maxPerWire) break;
          if (!picked.includes(p)) picked.push(p);
        }
        choices.push(picked);
      } else {
        choices.push(evaluated.slice(0, maxPerWire));
      }
    }

    const accepted = combinePaths(
      choices,
      beforeSig + beforeRail,
      "joint",
      () => reserveReplay() || stopped(),
      {
        beforeRail,
        beforeCrowded,
        beforePar,
        evalMutual: (patch, prior) => {
          const fr = fixedRunByWire.get(patch.run.wire);
          if (!fr) return null;
          const idxPrior = prior.map((s) => {
            const pfr = fixedRunByWire.get(s.wire);
            return indexedSegment(
              s.wire,
              s.from,
              s.to,
              pfr ? pfr.rail : isRailWire(s.wire),
              pfr ? pfr.logical : logicalOf(s.wire.netId),
            );
          });
          return evalAgainst(patch.path, fr, idxPrior, juncMoves);
        },
      },
    );
    if (!accepted) return reserveReplay() ? [] : undefined;

    const out: FixedProposal[] = [];
    for (const bundle of accepted) {
      const patches = bundle.patches.filter((p) => {
        const fr = fixedRunByWire.get(p.run.wire);
        if (!fr) return true;
        const sMoved =
          juncMoves &&
          fr.ends[0].kind === "junction" &&
          juncMoves.has(fr.ends[0].junctionId);
        const eMoved =
          juncMoves &&
          fr.ends[1].kind === "junction" &&
          juncMoves.has(fr.ends[1].junctionId);
        return sMoved || eMoved || p.path !== p.run.shape.centerline;
      });
      if (!patches.length) continue;
      out.push({ ...bundle, patches, prefix });
    }
    return out;
  }

  // Build crossed adjacency and connected conflict clusters so overlapping
  // fixed-endpoint trials share a cluster prefix reference for retry tiering.
  const crossedAdjacency = new Map<FixedRun, FixedRun[]>();
  const parent = new Map<FixedRun, FixedRun>(runs.map((r) => [r, r]));
  const find = (x: FixedRun): FixedRun => {
    let cur = x;
    while (true) {
      const nxt = parent.get(cur);
      if (!nxt || nxt === cur) break;
      const grand = parent.get(nxt);
      if (grand) parent.set(cur, grand);
      cur = nxt;
    }
    return cur;
  };
  const unite = (a: FixedRun, b: FixedRun) => {
    const ra = find(a),
      rb = find(b);
    if (ra !== rb) parent.set(rb, ra);
  };

  for (const [i, a] of runs.entries()) {
    for (const b of runs.slice(i + 1)) {
      if (a.run.wire.netId === b.run.wire.netId) continue;
      if (
        a.run.shape.segments.some((s) =>
          b.run.shape.segments.some((t) =>
            crossesInterior(s.from, s.to, t.from, t.to),
          ),
        )
      ) {
        const la = crossedAdjacency.get(a) ?? [];
        la.push(b);
        crossedAdjacency.set(a, la);
        const lb = crossedAdjacency.get(b) ?? [];
        lb.push(a);
        crossedAdjacency.set(b, lb);
        unite(a, b);
      }
    }
  }

  const clusterPrefixes = new Map<FixedRun, SchematicEdit[]>();
  const clusterPrefixOf = (members: readonly FixedRun[]) => {
    const head = members[0];
    if (!head) return [];
    for (const member of members.slice(1)) unite(head, member);
    const root = find(head);
    let pref = clusterPrefixes.get(root);
    if (!pref) {
      pref = [];
      clusterPrefixes.set(root, pref);
    }
    return pref;
  };

  const pairKey = (a: FixedRun, b: FixedRun) =>
    compareIds(a.run.wire.id, b.run.wire.id) < 0
      ? `${a.run.wire.id}|${b.run.wire.id}`
      : `${b.run.wire.id}|${a.run.wire.id}`;
  const tripleKey = (a: FixedRun, b: FixedRun, c: FixedRun) =>
    [a.run.wire.id, b.run.wire.id, c.run.wire.id].sort(compareIds).join("|");
  const pairSeen = new Set<string>();
  const tripleSeen = new Set<string>();

  // 1. Crossed pairs (including 2-point straight leads).
  let pairsLeft = 48;
  for (const [i, a] of runs.entries()) {
    for (const b of runs.slice(i + 1)) {
      if (stopped()) return;
      if (!pairsLeft || reserveReplay()) return changes;
      if (!(crossedAdjacency.get(a)?.includes(b) ?? false)) continue;
      if (
        a.run.shape.centerline.length === 2 &&
        b.run.shape.centerline.length === 2 &&
        a.slack === 0 &&
        b.slack === 0
      )
        continue;
      pairSeen.add(pairKey(a, b));
      pairsLeft--;
      const solved = solveBundle([a, b], clusterPrefixOf([a, b]), null);
      if (!solved) return reserveReplay() ? changes : undefined;
      changes.push(...solved);
    }
  }

  // 2. Single-wire fixed-endpoint detours and crossed re-tracks.
  for (const r of runs) {
    if (stopped()) return;
    if (reserveReplay()) return changes;
    const len = r.run.shape.centerline.length;
    if (len < 3 || (!crossedAdjacency.has(r) && len < 4)) continue;
    const solved = solveBundle([r], clusterPrefixOf([r]), null);
    if (!solved) return reserveReplay() ? changes : undefined;
    changes.push(...solved);
  }

  const findBlockers = (
    path: Path,
    excludeNets: ReadonlySet<string>,
    excludeRuns: ReadonlySet<FixedRun>,
  ) => {
    const found = new Set<FixedRun>();
    for (let k = 1; k < path.length; k++) {
      const p = path[k - 1],
        q = path[k];
      if (!p || !q) continue;
      for (const b of runs) {
        if (excludeRuns.has(b) || excludeNets.has(b.run.wire.netId)) continue;
        const hits = b.run.shape.segments.some(
          (s) =>
            intersectSegments(p, q, s.from, s.to) ||
            parallelOverlapUnder2Grid(p, q, s.from, s.to, grid) > 0,
        );
        if (hits) found.add(b);
      }
    }
    return found;
  };

  // 3. Uncrossed blocker pairs & 3-wire adjacent channel contention triples.
  let blockerBudget = 36;
  for (const a of runs) {
    if (stopped()) return;
    if (!blockerBudget || reserveReplay()) return changes;
    const isCrossed = crossedAdjacency.has(a);
    const len = a.run.shape.centerline.length;
    if (len < 3 || (!isCrossed && len < 4)) continue;
    const promising = getBaseOptions(a).filter(
      (o) =>
        o.path !== a.run.shape.centerline &&
        (isCrossed ? o.turns >= 0 : o.turns > 0) &&
        o.saved >= 0,
    );
    for (const o of promising.slice(0, 5)) {
      if (stopped()) return;
      if (!blockerBudget || reserveReplay()) return changes;
      const blockers = findBlockers(
        o.path,
        new Set([a.run.wire.netId]),
        new Set([a]),
      );
      if (blockers.size === 1) {
        const [b] = blockers;
        if (!b) continue;
        const pk = pairKey(a, b);
        if (!pairSeen.has(pk)) {
          pairSeen.add(pk);
          blockerBudget--;
          const solved = solveBundle([a, b], clusterPrefixOf([a, b]), null);
          if (!solved) return reserveReplay() ? changes : undefined;
          changes.push(...solved);
        }
        // Check 3-wire channel cascade a -> b -> c when b itself is blocked by a single wire c.
        if (blockerBudget >= 2) {
          for (const oB of getBaseOptions(b).slice(0, 4)) {
            if (!blockerBudget || oB.path === b.run.shape.centerline) continue;
            const nextBlockers = findBlockers(
              oB.path,
              new Set([a.run.wire.netId, b.run.wire.netId]),
              new Set([a, b]),
            );
            if (nextBlockers.size === 1) {
              const [c] = nextBlockers;
              if (!c) continue;
              const tk = tripleKey(a, b, c);
              if (!tripleSeen.has(tk)) {
                tripleSeen.add(tk);
                blockerBudget -= 2;
                const solved = solveBundle(
                  [a, b, c],
                  clusterPrefixOf([a, b, c]),
                  null,
                );
                if (!solved) return reserveReplay() ? changes : undefined;
                changes.push(...solved);
              }
            }
          }
        }
      } else if (blockers.size === 2 && blockerBudget >= 2) {
        const [b, c] = blockers;
        if (!b || !c) continue;
        const tk = tripleKey(a, b, c);
        if (!tripleSeen.has(tk)) {
          tripleSeen.add(tk);
          blockerBudget -= 2;
          const solved = solveBundle(
            [a, b, c],
            clusterPrefixOf([a, b, c]),
            null,
          );
          if (!solved) return reserveReplay() ? changes : undefined;
          changes.push(...solved);
        }
      }
    }
  }

  // Crossed-chain triples: a crosses b, and b's detour is blocked by a single third wire c.
  let chainBudget = 12;
  for (const [a, list] of crossedAdjacency) {
    if (stopped()) return;
    if (!chainBudget || reserveReplay()) return changes;
    if (a.slack <= 0 && a.run.shape.centerline.length < 3) continue;
    for (const b of list) {
      if (stopped()) return;
      if (!chainBudget || reserveReplay()) return changes;
      for (const oB of getBaseOptions(b).slice(0, 4)) {
        if (!chainBudget || oB.path === b.run.shape.centerline) continue;
        const cSet = findBlockers(
          oB.path,
          new Set([a.run.wire.netId, b.run.wire.netId]),
          new Set([a, b]),
        );
        if (cSet.size === 1) {
          const [c] = cSet;
          if (!c) continue;
          const tk = tripleKey(a, b, c);
          if (
            !tripleSeen.has(tk) &&
            (a.slack + b.slack + c.slack > 0 ||
              a.run.shape.centerline.length +
                b.run.shape.centerline.length +
                c.run.shape.centerline.length >
                7)
          ) {
            tripleSeen.add(tk);
            chainBudget--;
            const solved = solveBundle(
              [a, b, c],
              clusterPrefixOf([a, b, c]),
              null,
            );
            if (!solved) return reserveReplay() ? changes : undefined;
            changes.push(...solved);
          }
        }
      }
    }
  }

  // 4. Movable branch T-junctions [J] alone and paired with crossed or blocking leads.
  const pinSet = new Set(pins.map((p) => `${p.point.x},${p.point.y}`));
  const movableJuncs = doc.junctions.filter(
    (j) =>
      !held.has(j.id) &&
      !editable.blocked.has(j.id) &&
      (juncRuns.get(j.id)?.length ?? 0) >= 2,
  );

  for (const junc of movableJuncs) {
    if (stopped()) return;
    if (reserveReplay()) return changes;
    const arms = juncRuns.get(junc.id) ?? [];
    if (arms.length > 5) continue;
    const oldArmsLen = arms.reduce((s, r) => s + r.oldLen, 0);
    const armFars: Point[] = [];
    let validFars = true;
    for (const arm of arms) {
      const fromJ =
        arm.ends[0].kind === "junction" && arm.ends[0].junctionId === junc.id;
      const far = arm.run.shape.centerline.at(fromJ ? -1 : 0);
      if (!far) {
        validFars = false;
        break;
      }
      armFars.push(far);
    }
    if (!validFars) continue;

    const candPts = new Map<string, Point>();
    const otherJuncSet = new Set(
      doc.junctions
        .filter((j) => j.id !== junc.id)
        .map((j) => `${j.position.x},${j.position.y}`),
    );
    const addPt = (x: number, y: number) => {
      if (x === junc.position.x && y === junc.position.y) return;
      if (x % grid !== 0 || y % grid !== 0) return;
      const k = `${x},${y}`;
      if (candPts.has(k) || pinSet.has(k) || otherJuncSet.has(k)) return;
      if (
        Math.abs(x - junc.position.x) + Math.abs(y - junc.position.y) >
        36 * grid
      )
        return;
      if (boxes.some(({ bounds }) => intrudes({ x, y }, { x, y }, bounds, 0)))
        return;
      candPts.set(k, { x, y });
    };

    const farPts: Point[] = [];
    for (const arm of arms) {
      const fromJ =
        arm.ends[0].kind === "junction" && arm.ends[0].junctionId === junc.id;
      const farEnd = arm.ends[fromJ ? 1 : 0];
      const far = arm.run.shape.centerline.at(fromJ ? -1 : 0);
      const mid = arm.run.shape.centerline.at(fromJ ? 1 : -2);
      const out = fromJ
        ? arm.run.shape.endpointConnections.to.outward
        : arm.run.shape.endpointConnections.from.outward;
      if (far) {
        const anchor =
          farEnd.kind === "terminal" && out && (out.x || out.y)
            ? { x: far.x + out.x * grid, y: far.y + out.y * grid }
            : far;
        farPts.push(anchor);
        addPt(anchor.x, anchor.y);
      }
      for (const p of [far, mid]) {
        if (!p) continue;
        addPt(p.x, junc.position.y);
        addPt(junc.position.x, p.y);
        addPt(p.x, p.y);
      }
    }
    for (const d of [1, -1, 2, -2, 3, -3, 4, -4]) {
      addPt(junc.position.x + d * grid, junc.position.y);
      addPt(junc.position.x, junc.position.y + d * grid);
    }
    if (farPts.length >= 3) {
      const xs = farPts.map((p) => p.x).sort((a, b) => a - b);
      const ys = farPts.map((p) => p.y).sort((a, b) => a - b);
      const mx =
        Math.round((xs[Math.floor(xs.length / 2)] ?? junc.position.x) / grid) *
        grid;
      const my =
        Math.round((ys[Math.floor(ys.length / 2)] ?? junc.position.y) / grid) *
        grid;
      for (const dx of [0, 1, -1, 2, -2]) {
        for (const dy of [0, 1, -1, 2, -2]) {
          addPt(mx + dx * grid, my + dy * grid);
        }
      }
    }
    for (const [i, fi] of farPts.entries()) {
      for (const fj of farPts.slice(i + 1)) {
        addPt(fi.x, fj.y);
        addPt(fj.x, fi.y);
      }
    }

    const crossedForeign: FixedRun[] = [];
    for (const arm of arms) {
      for (const f of crossedAdjacency.get(arm) ?? []) {
        if (!arms.includes(f) && !crossedForeign.includes(f))
          crossedForeign.push(f);
      }
    }

    for (const pos of [...candPts.values()].slice(0, 24)) {
      if (stopped()) return;
      if (reserveReplay()) return changes;
      const minArmsAfter = armFars.reduce(
        (s, f) => s + Math.abs(pos.x - f.x) + Math.abs(pos.y - f.y),
        0,
      );
      const jMap = new Map([[junc.id, pos]]);
      const pref: SchematicEdit[] = [
        { kind: "move_junction", junctionId: junc.id, position: pos },
      ];

      let aloneCount = 0;
      if (minArmsAfter <= oldArmsLen) {
        const alone = solveBundle(arms, pref, jMap);
        if (!alone) return reserveReplay() ? changes : undefined;
        aloneCount = alone.length;
        changes.push(...alone);
      }

      for (const f of crossedForeign.slice(0, 2)) {
        if (minArmsAfter <= oldArmsLen + f.slack) {
          const solved = solveBundle([...arms, f], pref, jMap);
          if (!solved) return reserveReplay() ? changes : undefined;
          changes.push(...solved);
        }
      }

      if (!aloneCount && minArmsAfter < oldArmsLen) {
        const armSet = new Set(arms);
        const netSet = new Set([junc.netId]);
        const blockers = new Set<FixedRun>();
        for (const far of armFars) {
          for (const dp of directPaths(pos, far)) {
            for (const blk of findBlockers(dp, netSet, armSet)) {
              blockers.add(blk);
            }
          }
        }
        if (blockers.size === 1) {
          const [blk] = blockers;
          if (
            blk &&
            !crossedForeign.includes(blk) &&
            minArmsAfter <= oldArmsLen + blk.slack
          ) {
            const solved = solveBundle([...arms, blk], pref, jMap);
            if (!solved) return reserveReplay() ? changes : undefined;
            changes.push(...solved);
          }
        }
      }
    }
  }

  // 5. Connected 2-junction straight bridges [J1, J2].
  const seenBridge = new Set<string>();
  for (const r of runs) {
    if (stopped()) return;
    if (reserveReplay()) return changes;
    if (
      r.run.shape.centerline.length !== 2 ||
      r.ends[0].kind !== "junction" ||
      r.ends[1].kind !== "junction"
    )
      continue;
    const id1 = r.ends[0].junctionId,
      id2 = r.ends[1].junctionId;
    if (
      held.has(id1) ||
      held.has(id2) ||
      editable.blocked.has(id1) ||
      editable.blocked.has(id2)
    )
      continue;
    const bKey = compareIds(id1, id2) < 0 ? `${id1}|${id2}` : `${id2}|${id1}`;
    if (seenBridge.has(bKey)) continue;
    seenBridge.add(bKey);
    const j1 = juncById.get(id1),
      j2 = juncById.get(id2);
    if (!j1 || !j2) continue;
    const bundleArms = [
      ...new Set([...(juncRuns.get(id1) ?? []), ...(juncRuns.get(id2) ?? [])]),
    ];
    if (bundleArms.length > 7) continue;
    const oldBridgeLen = bundleArms.reduce((s, a) => s + a.oldLen, 0);
    const horiz = j1.position.y === j2.position.y;
    const crossedForeign: FixedRun[] = [];
    for (const arm of bundleArms) {
      for (const f of crossedAdjacency.get(arm) ?? []) {
        if (!bundleArms.includes(f) && !crossedForeign.includes(f))
          crossedForeign.push(f);
      }
    }
    const otherJuncs = new Set(
      doc.junctions
        .filter((j) => j.id !== id1 && j.id !== id2)
        .map((j) => `${j.position.x},${j.position.y}`),
    );
    for (const d of [1, -1, 2, -2, 3, -3, 4, -4]) {
      if (stopped()) return;
      if (reserveReplay()) return changes;
      const sh = horiz ? { x: 0, y: d * grid } : { x: d * grid, y: 0 };
      const p1 = { x: j1.position.x + sh.x, y: j1.position.y + sh.y };
      const p2 = { x: j2.position.x + sh.x, y: j2.position.y + sh.y };
      const k1 = `${p1.x},${p1.y}`,
        k2 = `${p2.x},${p2.y}`;
      if (
        pinSet.has(k1) ||
        pinSet.has(k2) ||
        otherJuncs.has(k1) ||
        otherJuncs.has(k2) ||
        boxes.some(
          ({ bounds }) =>
            intrudes(p1, p1, bounds, 0) || intrudes(p2, p2, bounds, 0),
        )
      )
        continue;
      const jMap = new Map<string, Point>([
        [id1, p1],
        [id2, p2],
      ]);
      let minAfter = 0;
      let ok = true;
      for (const arm of bundleArms) {
        const s =
          arm.ends[0].kind === "junction" && jMap.has(arm.ends[0].junctionId)
            ? jMap.get(arm.ends[0].junctionId)
            : arm.run.shape.centerline[0];
        const e =
          arm.ends[1].kind === "junction" && jMap.has(arm.ends[1].junctionId)
            ? jMap.get(arm.ends[1].junctionId)
            : arm.run.shape.centerline.at(-1);
        if (!s || !e) {
          ok = false;
          break;
        }
        minAfter += Math.abs(s.x - e.x) + Math.abs(s.y - e.y);
      }
      if (!ok) continue;
      const pref: SchematicEdit[] = [
        { kind: "move_junction", junctionId: id1, position: p1 },
        { kind: "move_junction", junctionId: id2, position: p2 },
      ];
      if (minAfter <= oldBridgeLen) {
        const solved = solveBundle(bundleArms, pref, jMap);
        if (!solved) return reserveReplay() ? changes : undefined;
        changes.push(...solved);
      }
      for (const f of crossedForeign.slice(0, 2)) {
        if (minAfter <= oldBridgeLen + f.slack) {
          const solved = solveBundle([...bundleArms, f], pref, jMap);
          if (!solved) return reserveReplay() ? changes : undefined;
          changes.push(...solved);
        }
      }
    }
  }

  return changes;
}
