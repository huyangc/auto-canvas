import { alignCascadeRowsV2, findGainStagesV2 } from "./cascade-rows.js";
import { searchPlacementsV2 } from "./placer-search.js";
import { isParallelPassiveModuleV2 } from "./motif-passives.js";
import {
  columnGapV2,
  compactBandVerticalY,
  constrainDetachedBridgeSeatV2,
  interBandGapV2,
  placedNetPinPointsV2,
} from "./dc-spine-compaction.js";
import { isTrueRailV2 } from "./placement-rails.js";
import type { DerivedRect, Point } from "@icm/model";
import {
  canClusterRailMarkersV2,
  placeLocalRailMarkersV2,
} from "./local-rail-markers.js";
import { compareIds } from "../recognize.js";
import type { AutoLayoutOptions, Placement } from "../types.js";
import {
  placementLabelBoundsV2,
  poseOf,
  rectAt,
  rectsOverlap,
  scorePlacementProxyV2,
  snapToGrid,
} from "./placer-scoring.js";
import { layoutSharedStageAxisV2 } from "./placer-symmetric-stage.js";
import {
  alignCrossColumnMirrorsInBand,
  buildColumnBox,
  estimateCorridorTracksX,
  getPose,
  layoutSymmetricStageColumns,
  netMinForwardRank,
  type PlacedCol,
  type TopologyState,
} from "./placer-stages.js";
import { placePerimeterPortsV2 } from "./port-perimeter.js";
import type {
  CompiledCircuitIR,
  PassiveModuleV2,
  PlacementCandidateV2,
  PoseOptionV2,
} from "./types.js";

/** Split at stage boundaries, or between independent columns of a short stage. */
function placementBands(ir: CompiledCircuitIR, state: TopologyState) {
  const ordered =
    state.stageSections?.map(({ stageIndex, columns, auxiliary }) => {
      const stage = ir.stages[stageIndex]!;
      if (columns.length === stage.columns.length) return { stage, columns };
      const section = {
        ...stage,
        memberIds: columns.flatMap((i) => stage.columns[i]!.members),
      };
      // Only the central section owns the pair constraints. Keep the
      // compiled stage and all its column indices intact for other starts.
      if (auxiliary) delete section.symmetry;
      return { stage: section, columns };
    }) ??
    state.stageOrder.map((idx) => {
      const stage = ir.stages[idx]!;
      const order = state.colOrders[idx]!;
      return {
        stage,
        columns: state.stageMirror[idx] ? [...order].reverse() : order,
      };
    });
  if (state.bandCount === 1) return [ordered];
  const split = state.bandSplitStageIndex;
  if (
    split !== undefined &&
    Number.isInteger(split) &&
    split > 0 &&
    split < ordered.length
  ) {
    return [ordered.slice(0, split), ordered.slice(split)];
  }
  if (ir.sharedStageAxes.size) return [ordered];

  if (ordered.length >= 4) {
    const middle = Math.ceil(ordered.length / 2);
    return [ordered.slice(0, middle), ordered.slice(middle)];
  }

  const count = ordered.reduce((sum, { columns }) => sum + columns.length, 0);
  let best: { index: number; offset: number; imbalance: number } | undefined;
  let before = 0;
  for (const [index, { stage, columns }] of ordered.entries()) {
    for (let offset = 1; offset <= columns.length; offset++) {
      const left = before + offset;
      if (left === count || (offset < columns.length && stage.symmetry))
        continue;
      const imbalance = Math.abs(count - 2 * left);
      if (!best || imbalance < best.imbalance)
        best = { index, offset, imbalance };
    }
    before += columns.length;
  }
  if (!best) return [ordered];

  const { index, offset } = best;
  const { stage, columns } = ordered[index]!;
  const first = ordered.slice(0, index);
  const second = ordered.slice(index + 1);
  if (offset === columns.length) {
    first.push(ordered[index]!);
  } else {
    const section = (part: readonly number[]) => ({
      stage: {
        ...stage,
        memberIds: part.flatMap((i) => stage.columns[i]!.members),
      },
      columns: part,
    });
    first.push(section(columns.slice(0, offset)));
    second.unshift(section(columns.slice(offset)));
  }
  return [first, second];
}

type DraftingObstacle = { id: string; bounds: DerivedRect };

export function draftingClearanceConflictV2(
  ir: CompiledCircuitIR,
  placements: ReadonlyMap<string, Placement>,
  obstacles: readonly DraftingObstacle[],
): string | undefined {
  if (!obstacles.length) return;
  for (const [id, placement] of placements) {
    const instance = ir.instances.get(id);
    if (!instance || instance.fixed) continue;
    const pose = poseOf(instance, placement);
    if (!pose) continue;
    const body = rectAt(pose.hitBounds, placement.position);
    const conflict = obstacles.find(({ bounds }) =>
      rectsOverlap(body, bounds, ir.grid),
    );
    if (conflict)
      return `R10: instance ${id} overlaps locked drafting object ${conflict.id}`;
  }
}

export function realizeCoordinatesV2(
  ir: CompiledCircuitIR,
  state: TopologyState,
  gainStages: ReturnType<typeof findGainStagesV2>,
  lockedDrafting: readonly DraftingObstacle[],
  spacing: boolean | "columns" | "functional" = false,
  seedPlacements?: ReadonlyMap<string, Placement>,
): PlacementCandidateV2 {
  const grid = ir.grid;
  const tight = spacing !== false;
  const placements = new Map<string, Placement>();
  const reservedLabelBoxes: DerivedRect[] = [];
  const placedDeviceBounds: { id: string; box: DerivedRect }[] = [];
  const placedPinPts: { netId: string | undefined; pt: Point }[] = [];
  const usedPinKeys = new Set<string>();

  const recordDevice = (id: string, pos: Point, pose: PoseOptionV2) => {
    placements.set(id, {
      position: pos,
      rotation: pose.rotation,
      mirror: pose.mirror,
    });
    const inst = ir.instances.get(id)!;
    const hb = rectAt(pose.hitBounds, pos);
    placedDeviceBounds.push({ id, box: hb });
    const label = placementLabelBoundsV2(inst, pose, pos);
    if (label) reservedLabelBoxes.push(label);
    for (const [pinName, p] of pose.pinOffsets) {
      if (!p.visible) continue;
      const pt = { x: pos.x + p.contact.x, y: pos.y + p.contact.y };
      usedPinKeys.add(`${pt.x},${pt.y}`);
      placedPinPts.push({ netId: ir.roles.pinNet(id, pinName), pt });
    }
  };

  for (const inst of ir.instances.values()) {
    if (inst.fixed) {
      const orig = ir.cleaned.instances.find(
        (i) => i.id === inst.id,
      )?.placement;
      if (orig) placements.set(inst.id, orig);
    }
  }
  if (seedPlacements) {
    for (const [id, at] of seedPlacements) {
      const inst = ir.instances.get(id);
      const pose = inst ? poseOf(inst, at) : undefined;
      if (pose) recordDevice(id, at.position, pose);
      else placements.set(id, at);
    }
  }

  const isSeatClear = (pose: PoseOptionV2, pt: Point, pad = grid): boolean => {
    const hb = rectAt(pose.hitBounds, pt);
    if (
      placedDeviceBounds.some((d) => rectsOverlap(hb, d.box, pad)) ||
      lockedDrafting.some(({ bounds }) => rectsOverlap(hb, bounds, grid))
    ) {
      return false;
    }
    for (const pin of pose.pinOffsets.values()) {
      if (!pin.visible) continue;
      if (usedPinKeys.has(`${pt.x + pin.contact.x},${pt.y + pin.contact.y}`)) {
        return false;
      }
    }
    return true;
  };

  const findClearSeat = (
    pose: PoseOptionV2,
    prefX: number,
    prefY: number,
    preferDirX: 1 | -1 | 0 = 1,
    pad = grid,
  ): Point => {
    const px = snapToGrid(prefX, grid);
    const py = snapToGrid(prefY, grid);
    if (isSeatClear(pose, { x: px, y: py }, pad)) return { x: px, y: py };
    for (let radius = 1; radius <= 18; radius++) {
      const dxOrder: number[] = [0];
      for (let d = 1; d <= radius; d++) {
        if (preferDirX < 0) dxOrder.push(-d, d);
        else dxOrder.push(d, -d);
      }
      for (const dx of dxOrder) {
        for (const dy of [0, radius, -radius]) {
          if (dx === 0 && dy === 0) continue;
          if (Math.abs(dx) !== radius && Math.abs(dy) !== radius) continue;
          const pt = { x: px + dx * grid, y: py + dy * grid };
          if (isSeatClear(pose, pt, pad)) return pt;
        }
      }
      for (let dy = 1; dy <= radius - 1; dy++) {
        for (const yOff of [dy, -dy]) {
          const dxs = preferDirX < 0 ? [-radius, radius] : [radius, -radius];
          for (const dx of dxs) {
            const pt = { x: px + dx * grid, y: py + yOff * grid };
            if (isSeatClear(pose, pt, pad)) return pt;
          }
        }
      }
    }
    return { x: px, y: py };
  };

  const bands = placementBands(ir, state);

  // A folded chain needs the full routing channel between its two rows,
  // even when the devices within each row use compact spacing.
  const bandGap = bands[1]
    ? interBandGapV2(ir, bands[0]!, bands[1]) -
      (spacing === true || spacing === "functional" ? 4 * grid : 0)
    : 8 * grid;
  let bandTopY = 0;
  let lastAxisX: number | undefined;

  for (const band of bands) {
    let cursorX = 0;
    let prevBandColIds = new Set<string>();
    const sharedAxes = new Map<string, { x: number; bottom: number }>();
    const bandAllCols: PlacedCol[] = [];
    const bandSymPairs: (readonly [string, string])[] = [];

    for (const { stage, columns: orderedCols } of band) {
      const colBoxes = orderedCols.map((cIdx) =>
        buildColumnBox(
          ir,
          state,
          stage.columns[cIdx]!,
          cIdx,
          placements,
          tight,
        ),
      );
      if (stage.symmetry && stage.symmetry.pairs.length > 0) {
        const stageRight = layoutSymmetricStageColumns(
          ir,
          stage,
          state,
          colBoxes,
          cursorX,
          tight,
        );
        bandSymPairs.push(...stage.symmetry.pairs);
        const [l, r] = stage.symmetry.pairs[0]!;
        const lc = colBoxes.find((c) => c.ids.includes(l))!;
        const rc = colBoxes.find((c) => c.ids.includes(r))!;
        const lx = lc.originX + lc.localPos.get(l)!.x;
        const rx = rc.originX + rc.localPos.get(r)!.x;
        const axis = snapToGrid((lx + rx) / 2, grid);
        lastAxisX = layoutSharedStageAxisV2(
          ir,
          stage,
          colBoxes,
          axis,
          sharedAxes,
        );
        cursorX = Math.max(cursorX, stageRight + lastAxisX - axis);
      } else {
        for (let i = 0; i < colBoxes.length; i++) {
          const cb = colBoxes[i]!;
          const tracks = estimateCorridorTracksX(
            ir,
            i === 0 ? prevBandColIds : new Set(colBoxes[i - 1]!.ids),
            new Set(cb.ids),
          );
          const gap = columnGapV2(ir, cb, tracks, tight);
          cb.originX = snapToGrid(
            (i === 0 && cursorX === 0 ? 0 : cursorX + gap) - cb.minX,
            grid,
          );
          cursorX = cb.originX + cb.maxX;
        }
      }
      bandAllCols.push(...colBoxes);
      prevBandColIds = new Set(stage.memberIds);
    }

    alignCrossColumnMirrorsInBand(ir, state, bandAllCols, bandSymPairs);
    compactBandVerticalY(ir, state, bandAllCols, bandSymPairs, bandTopY);

    if (spacing === "functional" && bandTopY > 0) {
      const dx = alignRows(ir, state, bandAllCols, placements);
      // No symmetric pair in this band means the saved axis belongs
      // to a previous band. Rail markers still need that original axis.
      if (bandSymPairs.length && lastAxisX !== undefined) lastAxisX += dx;
    }
    // Emit band columns while shifting paired columns identically if clearing earlier bands
    let bandMaxBottom = bandTopY + 80;
    const emittedCols = new Set<PlacedCol>();
    const colOfDev = new Map<string, PlacedCol>();
    for (const cb of bandAllCols) {
      for (const id of cb.ids) colOfDev.set(id, cb);
    }

    const emitCol = (cb: PlacedCol, extraDy = 0, symmetric = false) => {
      if (emittedCols.has(cb)) return;
      emittedCols.add(cb);
      for (const id of cb.ids) {
        const inst = ir.instances.get(id)!;
        if (inst.fixed && placements.has(id)) continue;
        const lp = cb.localPos.get(id)!;
        const pose = getPose(ir, state, id);
        let pos = {
          x: cb.originX + lp.x,
          y: snapToGrid(bandTopY + cb.shiftY + extraDy + lp.y, grid),
        };
        if (!symmetric && !isSeatClear(pose, pos, grid)) {
          pos = findClearSeat(pose, pos.x, pos.y);
        }
        recordDevice(id, pos, pose);
        const hb = rectAt(pose.hitBounds, pos);
        bandMaxBottom = Math.max(bandMaxBottom, hb.y + hb.height);
      }
    };

    const columnIsClear = (cb: PlacedCol, dy: number) =>
      cb.ids.every((id) => {
        if (ir.instances.get(id)!.fixed) return true;
        const lp = cb.localPos.get(id)!;
        return isSeatClear(getPose(ir, state, id), {
          x: cb.originX + lp.x,
          y: snapToGrid(bandTopY + cb.shiftY + dy + lp.y, grid),
        });
      });

    for (const [l, r] of bandSymPairs) {
      const lc = colOfDev.get(l);
      const rc = colOfDev.get(r);
      if (!lc || !rc || emittedCols.has(lc) || emittedCols.has(rc)) continue;
      let dy = 0;
      while (!columnIsClear(lc, dy) || !columnIsClear(rc, dy)) dy += 2 * grid;
      emitCol(lc, dy, true);
      emitCol(rc, dy, true);
    }

    for (const cb of bandAllCols) {
      if (emittedCols.has(cb)) continue;
      let dy = 0;
      if (cb.parallelPassives) {
        while (!columnIsClear(cb, dy)) dy += grid;
      }
      emitCol(cb, dy, cb.parallelPassives);
    }
    bandTopY = snapToGrid(bandMaxBottom + bandGap, grid);
  }

  const netPinPts = (
    net: string | undefined,
    excludeMinor = false,
    outputsOnly = false,
  ) =>
    placedNetPinPointsV2(ir, state, placements, net, excludeMinor, outputsOnly);

  // Helper: place remaining forward bridges, attachment shunts, sources, feedback in order
  const placePassiveModule = (mod: PassiveModuleV2) => {
    const railA = isTrueRailV2(ir, mod.netA);
    const railB = isTrueRailV2(ir, mod.netB);
    const rA = netMinForwardRank(ir, mod.netA);
    const rB = netMinForwardRank(ir, mod.netB);
    const upNet = rA <= rB ? mod.netA : mod.netB;
    const downNet = rA <= rB ? mod.netB : mod.netA;
    const upPts = netPinPts(upNet, true);
    const downPts = netPinPts(downNet, true);
    const allPts = [...upPts, ...downPts];
    const minY = placedDeviceBounds.length
      ? Math.min(...placedDeviceBounds.map((b) => b.box.y))
      : 0;
    const maxY = placedDeviceBounds.length
      ? Math.max(...placedDeviceBounds.map((b) => b.box.y + b.box.height))
      : 0;
    const above = state.feedbackAbove.get(mod.id) ?? true;
    const stepX = 6 * grid;

    const horizontalPose = (id: string) => {
      const inst = ir.instances.get(id)!;
      return (
        inst.poses.find((p) => {
          const vis = [...p.pinOffsets.entries()].filter(([, v]) => v.visible);
          if (vis.length !== 2) return false;
          const [n0, o0] = vis[0]!;
          const [, o1] = vis[1]!;
          if (Math.abs(o0.contact.y - o1.contact.y) >= 1) return false;
          return ir.logicalRoles.pinNet(id, n0) === upNet
            ? o0.contact.x < o1.contact.x
            : o1.contact.x < o0.contact.x;
        }) ?? getPose(ir, state, id)
      );
    };
    if (isParallelPassiveModuleV2(ir, mod)) {
      const direction = above ? -1 : 1;
      const x = snapToGrid(
        allPts.length
          ? (Math.min(...allPts.map((p) => p.x)) +
              Math.max(...allPts.map((p) => p.x))) /
              2
          : 0,
        grid,
      );
      let edge = snapToGrid(above ? minY - 4 * grid : maxY + 4 * grid, grid);
      let previousY: number | undefined;
      for (const id of mod.memberIds) {
        const pose = horizontalPose(id);
        const box = pose.hitBounds;
        const nearEdge = above ? box.y + box.height : box.y;
        let y =
          (above ? Math.floor : Math.ceil)((edge - nearEdge) / grid) * grid;
        if (previousY !== undefined)
          y = above
            ? Math.min(y, previousY - 4 * grid)
            : Math.max(y, previousY + 4 * grid);
        while (!isSeatClear(pose, { x, y })) y += direction * grid;
        recordDevice(id, { x, y }, pose);
        edge = y + (above ? box.y : box.y + box.height) + direction * 2 * grid;
        previousY = y;
      }
      return;
    }

    mod.memberIds.forEach((id, mIdx) => {
      const inst = ir.instances.get(id);
      if (!inst || (inst.fixed && placements.has(id))) return;
      let pose = getPose(ir, state, id);
      if (mod.kind === "two-port-bridge" || (!railA && !railB)) {
        // Pick horizontal pose with upstream pin on left
        pose = horizontalPose(id);
        const vis = [...pose.pinOffsets.values()].filter((v) => v.visible);
        const leftOffX = vis.length
          ? Math.min(...vis.map((v) => v.contact.x))
          : -20;
        const rightOffX = vis.length
          ? Math.max(...vis.map((v) => v.contact.x))
          : 20;
        const pinOffY = vis[0]?.contact.y ?? 0;

        if (mod.isFeedback) {
          const spanPts = allPts.length ? allPts : [{ x: 0, y: 0 }];
          const midX =
            (Math.min(...spanPts.map((p) => p.x)) +
              Math.max(...spanPts.map((p) => p.x))) /
            2;
          const targetY = above ? minY - 5 * grid : maxY + 5 * grid;
          const preferred = constrainDetachedBridgeSeatV2(ir, id, placements, {
            x: midX - ((mod.memberIds.length - 1) * stepX) / 2 + mIdx * stepX,
            y: targetY - pinOffY,
          });
          const seat = findClearSeat(pose, preferred.x, preferred.y);
          recordDevice(id, seat, pose);
        } else if (!upPts.length && downPts.length) {
          const targetRightX = Math.min(...downPts.map((p) => p.x)) - 4 * grid;
          const targetY = downPts.reduce((s, p) => s + p.y, 0) / downPts.length;
          const seat = findClearSeat(
            pose,
            targetRightX -
              rightOffX -
              (mod.memberIds.length - 1 - mIdx) * stepX,
            targetY - pinOffY,
            -1,
          );
          recordDevice(id, seat, pose);
        } else if (upPts.length && !downPts.length) {
          const targetLeftX = Math.max(...upPts.map((p) => p.x)) + 4 * grid;
          const targetY = upPts.reduce((s, p) => s + p.y, 0) / upPts.length;
          const seat = findClearSeat(
            pose,
            targetLeftX - leftOffX + mIdx * stepX,
            targetY - pinOffY,
            1,
          );
          recordDevice(id, seat, pose);
        } else {
          const avgX = allPts.length
            ? allPts.reduce((s, p) => s + p.x, 0) / allPts.length
            : 0;
          const avgY = allPts.length
            ? allPts.reduce((s, p) => s + p.y, 0) / allPts.length
            : 0;
          const seat = findClearSeat(
            pose,
            avgX - ((mod.memberIds.length - 1) * stepX) / 2 + mIdx * stepX,
            avgY - pinOffY,
          );
          recordDevice(id, seat, pose);
        }
      } else {
        // Rail attachment: ground shunt sits BELOW host signal spine, supply pull-up ABOVE
        const isGround = railA === "ground" || railB === "ground";
        const hostNet = railA ? mod.netB : mod.netA;
        const drivers = netPinPts(hostNet, true, true);
        const hostPts = drivers.length ? drivers : netPinPts(hostNet, true);
        const hosts = hostNet ? ir.nets.get(hostNet)?.terminals : undefined;
        const spansStages =
          isGround &&
          hostPts.some((p) => p.x !== hostPts[0]!.x) &&
          ir.stages.filter((stage) =>
            hosts?.some((t) => stage.memberIds.includes(t.instanceId)),
          ).length > 1;
        pose =
          inst.poses.find((p) => {
            const vis = [...p.pinOffsets.entries()].filter(
              ([, v]) => v.visible,
            );
            if (vis.length !== 2) return false;
            const [n0, o0] = vis[0]!;
            const [, o1] = vis[1]!;
            if (Math.abs(o0.contact.x - o1.contact.x) >= 1) return false;
            const net0Rail = isTrueRailV2(ir, ir.logicalRoles.pinNet(id, n0));
            return isGround
              ? net0Rail === "ground"
                ? o0.contact.y > o1.contact.y
                : o1.contact.y > o0.contact.y
              : net0Rail === "supply"
                ? o0.contact.y < o1.contact.y
                : o1.contact.y < o0.contact.y;
          }) ?? pose;
        const vis = [...pose.pinOffsets.entries()].filter(([, v]) => v.visible);
        const sigOff = vis.find(
          ([n]) => !isTrueRailV2(ir, ir.logicalRoles.pinNet(id, n)),
        )?.[1];
        // Keep cross-stage ground shunts inside the signal span.
        const hx =
          (hostPts.length
            ? spansStages
              ? hostPts.reduce((s, p) => s + p.x, 0) / hostPts.length
              : Math.max(...hostPts.map((p) => p.x)) + 2 * grid
            : 0) +
          mIdx * 4 * grid;
        const hy = hostPts.length
          ? hostPts.reduce((s, p) => s + p.y, 0) / hostPts.length
          : 0;
        const targetPinY = isGround ? hy + 2 * grid : hy - 2 * grid;
        const seat = findClearSeat(
          pose,
          hx - (sigOff?.contact.x ?? 0),
          targetPinY - (sigOff?.contact.y ?? 0),
        );
        recordDevice(id, seat, pose);
      }
    });
  };

  for (const mod of ir.bridgeModules) placePassiveModule(mod);

  // Remaining unplaced non-marker, non-port devices placed in forwardRank order
  const remainingDevs = [...ir.instances.values()]
    .filter(
      (inst) =>
        !placements.has(inst.id) &&
        inst.kind !== "port" &&
        inst.kind !== "ground" &&
        inst.kind !== "vdd" &&
        !ir.feedbackModules.some((m) => m.memberIds.includes(inst.id)),
    )
    .sort(
      (a, b) =>
        (ir.forwardRanks.get(a.id) ?? 999) -
          (ir.forwardRanks.get(b.id) ?? 999) || compareIds(a.id, b.id),
    );

  for (const inst of remainingDevs) {
    const pose = getPose(ir, state, inst.id);
    const myRank = ir.forwardRanks.get(inst.id);
    const upPts: Point[] = [];
    const downPts: Point[] = [];
    const anyPts: Point[] = [];

    for (const [pinName, off] of pose.pinOffsets) {
      if (!off.visible) continue;
      const nid = ir.logicalRoles.pinNet(inst.id, pinName);
      if (!nid || ir.effectiveRails.has(nid)) continue;
      const net = ir.nets.get(nid);
      if (!net) continue;
      for (const t of net.terminals) {
        if (t.instanceId === inst.id || !placements.has(t.instanceId)) continue;
        const nInst = ir.instances.get(t.instanceId);
        if (!nInst || nInst.kind === "port") continue;
        const np = placements.get(t.instanceId)!;
        const nOff = getPose(ir, state, t.instanceId).pinOffsets.get(t.pinName);
        if (!nOff) continue;
        const pt = {
          x: np.position.x + nOff.contact.x,
          y: np.position.y + nOff.contact.y,
        };
        anyPts.push(pt);
        const nr = ir.forwardRanks.get(t.instanceId);
        if (myRank !== undefined && nr !== undefined) {
          if (nr < myRank) upPts.push(pt);
          else if (nr > myRank) downPts.push(pt);
        }
      }
    }

    const visPins = [...pose.pinOffsets.entries()].filter(([, v]) => v.visible);
    const leftPin = [...visPins].sort(
      (a, b) => a[1].contact.x - b[1].contact.x,
    )[0]?.[1];
    const sigPin =
      visPins.find(
        ([n]) => !isTrueRailV2(ir, ir.logicalRoles.pinNet(inst.id, n)),
      )?.[1] ?? visPins[0]?.[1];
    const touchesGround = visPins.some(
      ([n]) =>
        isTrueRailV2(ir, ir.logicalRoles.pinNet(inst.id, n)) === "ground",
    );
    const touchesSupply = visPins.some(
      ([n]) =>
        isTrueRailV2(ir, ir.logicalRoles.pinNet(inst.id, n)) === "supply",
    );

    let tx = placedDeviceBounds.length
      ? Math.max(...placedDeviceBounds.map((b) => b.box.x + b.box.width)) +
        5 * grid
      : 0;
    let ty = 0;
    let dirBias: 1 | -1 = 1;

    if (inst.kind === "source" && downPts.length > 0 && !upPts.length) {
      const plusOff = pose.pinOffsets.get("+") ?? sigPin;
      const refX = Math.min(...downPts.map((p) => p.x)) - 6 * grid;
      const refY = downPts.reduce((s, p) => s + p.y, 0) / downPts.length;
      tx = refX - (plusOff?.contact.x ?? 0);
      ty = refY - (plusOff?.contact.y ?? 0);
      dirBias = -1;
    } else if (upPts.length > 0) {
      const refX = Math.max(...upPts.map((p) => p.x));
      const refY = upPts.reduce((s, p) => s + p.y, 0) / upPts.length;
      if (touchesGround && sigPin) {
        tx = refX + 3 * grid - sigPin.contact.x;
        ty = refY + 2 * grid - sigPin.contact.y;
      } else if (touchesSupply && sigPin) {
        tx = refX + 3 * grid - sigPin.contact.x;
        ty = refY - 2 * grid - sigPin.contact.y;
      } else if (leftPin) {
        tx = refX + 4 * grid - leftPin.contact.x;
        ty = refY - leftPin.contact.y;
      }
    } else if (downPts.length > 0) {
      const rightPin = [...visPins].sort(
        (a, b) => b[1].contact.x - a[1].contact.x,
      )[0]?.[1];
      const refX = Math.min(...downPts.map((p) => p.x)) - 5 * grid;
      const refY = downPts.reduce((s, p) => s + p.y, 0) / downPts.length;
      tx = refX - (rightPin?.contact.x ?? 0);
      ty = refY - (rightPin?.contact.y ?? 0);
      dirBias = -1;
    } else if (anyPts.length > 0 && leftPin) {
      const refX = Math.max(...anyPts.map((p) => p.x));
      const refY = anyPts.reduce((s, p) => s + p.y, 0) / anyPts.length;
      tx = refX + 4 * grid - leftPin.contact.x;
      ty = refY - leftPin.contact.y;
    }

    const seat = findClearSeat(pose, tx, ty, dirBias);
    recordDevice(inst.id, seat, pose);
  }

  for (const mod of ir.feedbackModules) placePassiveModule(mod);
  for (const mod of ir.attachmentModules) placePassiveModule(mod);

  const alignedStageRowIds = alignCascadeRowsV2(
    ir,
    placements,
    gainStages,
    bands.map((band) => new Set(band.flatMap(({ stage }) => stage.memberIds))),
  );
  if (alignedStageRowIds.size) {
    placedDeviceBounds.length = 0;
    reservedLabelBoxes.length = 0;
    placedPinPts.length = 0;
    usedPinKeys.clear();
    for (const [id, placement] of placements) {
      const inst = ir.instances.get(id);
      const pose = inst && poseOf(inst, placement);
      if (pose) recordDevice(id, placement.position, pose);
    }
  }

  // Power markers: collinear stub for singleton rails, centered top/bottom trunk anchor for multi-pin rails
  const devEnv = placedDeviceBounds.length
    ? {
        minX: Math.min(...placedDeviceBounds.map((b) => b.box.x)),
        maxX: Math.max(...placedDeviceBounds.map((b) => b.box.x + b.box.width)),
        minY: Math.min(...placedDeviceBounds.map((b) => b.box.y)),
        maxY: Math.max(
          ...placedDeviceBounds.map((b) => b.box.y + b.box.height),
        ),
      }
    : { minX: 0, maxX: 0, minY: 0, maxY: 0 };

  const upperSignalY = Math.min(
    Infinity,
    ...[...placements].flatMap(([id, placement]) =>
      ir.instances.get(id)?.polarity === "p" ? [placement.position.y] : [],
    ),
  );
  for (const inst of [...ir.instances.values()].sort((a, b) =>
    compareIds(a.id, b.id),
  )) {
    if (
      (inst.kind !== "ground" && inst.kind !== "vdd") ||
      (inst.fixed && placements.has(inst.id))
    ) {
      continue;
    }
    const isGround = inst.kind === "ground";
    const baseNetEntry = [...ir.nets.values()].find((n) =>
      n.terminals.some((t) => t.instanceId === inst.id),
    );
    if (baseNetEntry && canClusterRailMarkersV2(ir, baseNetEntry)) continue;
    const netId =
      baseNetEntry?.netId ?? ir.roles.pinNet(inst.id, isGround ? "0" : "P");
    const pose = getPose(ir, state, inst.id);
    const mPin = pose.pinOffsets.get(isGround ? "0" : "P")?.contact ?? {
      x: 0,
      y: 0,
    };
    const pts = netPinPts(netId, true);
    const markersOnNet = [...ir.instances.values()]
      .filter((m) => {
        if (m.kind !== inst.kind) return false;
        const mNet = [...ir.nets.values()].find((n) =>
          n.terminals.some((t) => t.instanceId === m.id),
        );
        return (
          (mNet?.netId ?? ir.roles.pinNet(m.id, isGround ? "0" : "P")) === netId
        );
      })
      .sort((a, b) => compareIds(a.id, b.id));
    let tx: number;
    let ty: number;
    const host =
      pts.length === 1
        ? pts[0]
        : markersOnNet.length > 1 && markersOnNet.length === pts.length
          ? pts.sort((a, b) => a.x - b.x || a.y - b.y)[
              Math.max(
                0,
                markersOnNet.findIndex((m) => m.id === inst.id),
              )
            ]
          : undefined;
    if (host) {
      tx = host.x - mPin.x;
      ty = host.y + (isGround ? 2 * grid : -2 * grid) - mPin.y;
    } else if (pts.length >= 2) {
      const sortedX = [...pts].map((p) => p.x).sort((a, b) => a - b);
      const medX = sortedX[Math.floor(sortedX.length / 2)]!;
      const anchorX =
        lastAxisX !== undefined &&
        lastAxisX >= sortedX[0]! &&
        lastAxisX <= sortedX.at(-1)!
          ? lastAxisX
          : medX;
      tx = anchorX - mPin.x;
      ty =
        (isGround
          ? Math.max(devEnv.maxY, Math.max(...pts.map((p) => p.y))) + 3 * grid
          : Math.min(devEnv.minY, Math.min(...pts.map((p) => p.y))) -
            3 * grid) - mPin.y;
    } else {
      tx = devEnv.minX - mPin.x;
      ty =
        (isGround ? devEnv.maxY + 3 * grid : devEnv.minY - 3 * grid) - mPin.y;
    }
    ty = isGround
      ? Math.max(ty, devEnv.minY)
      : Math.min(ty, upperSignalY - 2 * grid);
    const seat = findClearSeat(pose, tx, ty, 1, 2);
    recordDevice(inst.id, seat, pose);
  }

  placePerimeterPortsV2(
    ir,
    state,
    placements,
    devEnv,
    [...placements].flatMap(([id, placement]) => {
      const inst = ir.instances.get(id);
      const pose =
        inst?.fixed &&
        inst.kind !== "port" &&
        inst.kind !== "ground" &&
        inst.kind !== "vdd" &&
        poseOf(inst, placement);
      return pose
        ? [{ id, box: rectAt(pose.hitBounds, placement.position) }]
        : [];
    }),
    placedDeviceBounds,
    reservedLabelBoxes,
    placedPinPts,
    recordDevice,
    isSeatClear,
    findClearSeat,
  );

  const localRailClusters = placeLocalRailMarkersV2(
    ir,
    placements,
    (id) => getPose(ir, state, id),
    recordDevice,
    isSeatClear,
    findClearSeat,
    { supplyMaxY: upperSignalY - 2 * grid, groundMinY: devEnv.minY },
  );

  // Re-anchor envelope to sourceAnchor when no instances are fixed (R10)
  const hasFixed = [...ir.instances.values()].some((i) => i.fixed);
  if (!hasFixed && placements.size > 0 && placedDeviceBounds.length > 0) {
    const curMinX = Math.min(...placedDeviceBounds.map((b) => b.box.x));
    const curMinY = Math.min(...placedDeviceBounds.map((b) => b.box.y));
    const dx = snapToGrid(ir.sourceAnchor.x - curMinX, grid);
    const dy = snapToGrid(ir.sourceAnchor.y - curMinY, grid);
    if (
      (dx !== 0 || dy !== 0) &&
      !placedDeviceBounds.some(({ box }) =>
        lockedDrafting.some(({ bounds }) =>
          rectsOverlap({ ...box, x: box.x + dx, y: box.y + dy }, bounds, grid),
        ),
      )
    ) {
      for (const [id, p] of placements) {
        placements.set(id, {
          ...p,
          position: { x: p.position.x + dx, y: p.position.y + dy },
        });
      }
      for (const r of reservedLabelBoxes) {
        r.x += dx;
        r.y += dy;
      }
    }
  }

  const proxyEnergy = scorePlacementProxyV2(ir, placements, localRailClusters);
  return {
    placements,
    localRailClusters,
    alignedStageRowIds,
    ...(bands.length > 1 && {
      bandByInstance: new Map(
        bands.flatMap((band, i) =>
          band.flatMap(({ stage }) =>
            stage.memberIds.map((id) => [id, i] as const),
          ),
        ),
      ),
    }),
    addedMarkers: [],
    reservedLabelBoxes,
    proxyEnergy,
    tag: `b${bands.length}`,
  };
}

export function generatePlacementCandidatesV2(
  ir: CompiledCircuitIR,
  options: AutoLayoutOptions,
  alignRepeatedStages = true,
  lockedDrafting: readonly DraftingObstacle[] = [],
): PlacementCandidateV2[] {
  const gainStages = alignRepeatedStages ? findGainStagesV2(ir) : [];
  return searchPlacementsV2(
    ir,
    options,
    (state, spacing, axes) =>
      realizeCoordinatesV2(
        axes ? { ...ir, sharedStageAxes: axes } : ir,
        state,
        gainStages,
        lockedDrafting,
        spacing,
      ),
    ({ placements }) =>
      !draftingClearanceConflictV2(ir, placements, lockedDrafting),
  );
}

// The median minimizes total horizontal offset across shared signal nets.
// Translate the whole row to retain its local symmetry and spacings.
function alignRows(
  ir: CompiledCircuitIR,
  state: TopologyState,
  cols: PlacedCol[],
  placements: ReadonlyMap<string, Placement>,
) {
  const xs = new Map<string, number>();
  for (const col of cols)
    for (const id of col.ids) xs.set(id, col.originX + col.localPos.get(id)!.x);
  // Named fragments share one logical signal, including when each
  // physical fragment is confined to a different row.
  const signals = new Map<string, { top: number[]; bottom: number[] }>();
  for (const net of ir.nets.values()) {
    if (net.isRail || isTrueRailV2(ir, net.logicalNetId)) continue;
    const pair = signals.get(net.logicalNetId) ?? {
      top: [] as number[],
      bottom: [] as number[],
    };
    signals.set(net.logicalNetId, pair);
    const { top, bottom } = pair;
    for (const { instanceId: id, pinName } of net.terminals) {
      if (!xs.has(id) && !placements.has(id)) continue;
      const pin = getPose(ir, state, id).pinOffsets.get(pinName);
      if (!pin?.visible) continue;
      const x = xs.get(id),
        at = placements.get(id);
      if (x !== undefined) bottom.push(x + pin.contact.x);
      else if (at) top.push(at.position.x + pin.contact.x);
    }
  }
  const offsets: number[] = [];
  for (const { top, bottom } of signals.values()) {
    if (top.length && bottom.length) {
      const center = (values: number[]) =>
        (values.reduce((a, b) => Math.min(a, b)) +
          values.reduce((a, b) => Math.max(a, b))) /
        2;
      offsets.push(center(top) - center(bottom));
    }
  }
  if (!offsets.length) return 0;
  offsets.sort((a, b) => a - b);
  const dx = snapToGrid(offsets[Math.floor(offsets.length / 2)]!, ir.grid);
  for (const col of cols) col.originX += dx;
  return dx;
}
