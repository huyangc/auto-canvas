import { resolveEndpointConnection, visibleInstanceBounds } from "@icm/derived";
import type { Instance, SchematicDocument } from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import { directedPins, rightFacingBlocks } from "../directed-blocks.js";
import { functionalEnergy } from "../drawing-guards.js";
import { isMos } from "../net-roles.js";
import { devicePins } from "../placement-connectivity.js";
import { compareIds, recognizeStructures } from "../recognize.js";
import type { AutoLayoutOptions, Placement } from "../types.js";
import {
  channelPinsV2,
  deriveEffectiveRails,
  deriveLogicalNetRolesV2,
  polarityV2,
} from "./energy-device-roles.js";
import { deviceClassV2, isSignalPortV2 } from "./energy-net-conventions.js";
import type { EmitOutcomeV2 } from "./label-and-emit.js";
import { placementLabelBoundsV2, poseOf } from "./placer-scoring.js";
import { bestRoutedDrawingV2 } from "./route-span.js";
import type { Drawing } from "./topology-captions.js";
import type {
  CompiledCircuitIR,
  CompiledInstanceV2,
  PlacementCandidateV2,
  PoseOptionV2,
  RoutedLayoutV2,
} from "./types.js";

const snapToGrid = (value: number, grid: number): number =>
  Math.round(value / grid) * grid;

function candidateFromDocument(
  ir: CompiledCircuitIR,
  doc: SchematicDocument,
  overrides: ReadonlyMap<string, Placement>,
  tag: string,
): PlacementCandidateV2 | undefined {
  const grid = Math.max(1, doc.presentation.grid);
  const placements = new Map<string, Placement>();
  const reservedLabelBoxes: PlacementCandidateV2["reservedLabelBoxes"] = [];
  const usedPositions = new Set<string>();

  for (const inst of doc.instances) {
    const base = overrides.get(inst.id) ?? inst.placement;
    if (!base) continue;
    const irInst = ir.instances.get(inst.id);
    let rotation = base.rotation;
    let mirror = base.mirror;
    if (
      irInst &&
      !irInst.fixed &&
      ir.nonPolarPassiveIds.has(inst.id) &&
      !irInst.poses.some((x) => x.rotation === rotation && x.mirror === mirror)
    ) {
      rotation = rotation === 180 ? 0 : rotation === 270 ? 90 : rotation;
      mirror = "none";
    }
    if (
      irInst &&
      !irInst.fixed &&
      irInst.kind === "port" &&
      !irInst.poses.some((x) => x.rotation === rotation && x.mirror === mirror)
    ) {
      const wantOutX =
        rotation === 0
          ? mirror === "horizontal"
            ? -1
            : 1
          : rotation === 180
            ? mirror === "horizontal"
              ? 1
              : -1
            : 0;
      const wantOutY = rotation === 90 ? 1 : rotation === 270 ? -1 : 0;
      const matchedPortPose = irInst.poses.find((p) => {
        const out = p.pinOffsets.get("P")?.outward;
        return out && out.x === wantOutX && out.y === wantOutY;
      });
      if (matchedPortPose) {
        rotation = matchedPortPose.rotation;
        mirror = matchedPortPose.mirror;
      }
    }
    if (
      irInst &&
      !irInst.poses.some((x) => x.rotation === rotation && x.mirror === mirror)
    ) {
      return undefined;
    }
    const snapped: Placement = {
      position: {
        x: snapToGrid(base.position.x, grid),
        y: snapToGrid(base.position.y, grid),
      },
      rotation,
      mirror,
    };
    const posKey = `${snapped.position.x},${snapped.position.y}`;
    if (usedPositions.has(posKey)) return undefined;
    usedPositions.add(posKey);
    placements.set(inst.id, snapped);
    const pose = irInst ? poseOf(irInst, snapped) : undefined;
    if (irInst && pose) {
      const label = placementLabelBoundsV2(irInst, pose, snapped.position);
      if (label) reservedLabelBoxes.push(label);
    }
  }
  return {
    placements,
    reservedLabelBoxes,
    addedMarkers: [],
    proxyEnergy: 0,
    tag,
  };
}

function isTwoPinPassive(symbolId: string): boolean {
  return (
    symbolId === "resistor" ||
    symbolId === "capacitor" ||
    symbolId === "inductor" ||
    symbolId === "inductor-compact"
  );
}

/**
 * Select a legal pose from `irInst.poses` for a two-pin device (`resistor`,
 * `capacitor`, `inductor`, `diode`, etc.) along `axis`, placing `firstPinName`
 * on `firstSide` (`-1` = left/top, `+1` = right/bottom) so incident leads never
 * wrap back across the component body.
 */
function pickTwoPinPose(
  irInst: CompiledInstanceV2 | undefined,
  axis: "horizontal" | "vertical",
  firstPinName: string | undefined,
  firstSide: -1 | 1,
):
  | {
      pose: PoseOptionV2;
      rotation: Placement["rotation"];
      mirror: Placement["mirror"];
    }
  | undefined {
  const poses = irInst?.poses ?? [];
  if (firstPinName) {
    const exact = poses.filter((p) => {
      const pin = p.pinOffsets.get(firstPinName);
      if (!pin) return false;
      return axis === "horizontal"
        ? pin.contact.y === 0 && Math.sign(pin.contact.x) === firstSide
        : pin.contact.x === 0 && Math.sign(pin.contact.y) === firstSide;
    });
    const chosen = exact.find((p) => p.mirror === "none") ?? exact[0];
    if (chosen) {
      return {
        pose: chosen,
        rotation: chosen.rotation,
        mirror: chosen.mirror,
      };
    }
  }
  const fallback = poses.filter((p) => {
    const visible = [...p.pinOffsets.values()].filter((v) => v.visible);
    if (visible.length !== 2) return false;
    const a = visible[0];
    const b = visible[1];
    if (!a || !b) return false;
    return axis === "horizontal"
      ? a.contact.y === b.contact.y && a.contact.x !== b.contact.x
      : a.contact.x === b.contact.x && a.contact.y !== b.contact.y;
  });
  const chosen = fallback.find((p) => p.mirror === "none") ?? fallback[0];
  return chosen
    ? { pose: chosen, rotation: chosen.rotation, mirror: chosen.mirror }
    : undefined;
}

/**
 * Generate bounded, general structural-clarity placement alternatives for a
 * settled V2 drawing when diagnostic structural defects remain:
 * 1. Align horizontally offset upper/lower symmetric cascode & mirror-load axes (`brokenStacks > 0`).
 * 2. Row-align parallel two-pin passive banks (`R || L || C` sharing both nets).
 * 3. Extract wedged cross-coupled varactors/loads into an upper tier or outer flanks while carrying drain loads.
 * 4. Straighten staggered single-branch vertical DC current stacks (`brokenStacks > 0` or `misalignedLoads > 0`).
 * 5. Order multi-stage complementary transistor inverter cascades & unfold stacked directed-block cascades.
 * 6. Center off-center horizontal feedback / Miller bridge passives over their active host.
 * 7. Symmetrize differential active-RC input/feedback passive pairs across the amplifier horizontal axis.
 * 8. Align kinked series resistor voltage-divider ladders and stack tap-driven blocks into a uniform column.
 * 9. Lower elevated ground markers and extract buried rail sources / interior signal ports.
 * 10. Channel-preserving `MOS` + `BJT` control reflection (individual + batch) and per-row crossed column swaps.
 */
function structuralClarityCandidatesV2(
  ir: CompiledCircuitIR,
  doc: SchematicDocument,
  resolver: SymbolResolver,
): PlacementCandidateV2[] {
  const grid = Math.max(1, doc.presentation.grid);
  const energy = functionalEnergy(doc, resolver);
  const d = energy.details;
  const candidates: PlacementCandidateV2[] = [];
  const seen = new Set<string>();
  const MAX_CANDIDATES =
    doc.instances.length <= 24 ? 14 : doc.instances.length <= 36 ? 4 : 2;

  const pushCandidate = (
    overrides: Map<string, Placement>,
    tag: string,
  ): void => {
    if (!overrides.size || candidates.length >= MAX_CANDIDATES) return;
    const cand = candidateFromDocument(ir, doc, overrides, tag);
    if (!cand) return;
    const key = JSON.stringify(
      [...cand.placements.entries()]
        .sort(([a], [b]) => compareIds(a, b))
        .map(([id, p]) => [
          id,
          p.position.x,
          p.position.y,
          p.rotation,
          p.mirror,
        ]),
    );
    if (seen.has(key)) return;
    seen.add(key);
    candidates.push(cand);
  };

  const byId = new Map(doc.instances.map((i) => [i.id, i]));
  const { logicalRoles } = deriveLogicalNetRolesV2(doc, resolver);
  const effectiveRails = deriveEffectiveRails(doc, resolver, logicalRoles);
  const structures = recognizeStructures(
    { ...doc, layoutGroups: [] },
    logicalRoles,
  );
  const lockedIds = new Set<string>(
    [...doc.layoutGroups, ...doc.constraints]
      .filter((g) => g.locked)
      .flatMap((g) => g.objectIds),
  );
  const isMovable = (id: string): boolean =>
    !lockedIds.has(id) && !(ir.instances.get(id)?.fixed ?? false);

  const channelOffsetX = (id: string): number => {
    const inst = byId.get(id);
    if (!inst?.placement) return 0;
    for (const pinName of ["D", "S", "C", "E", "1"]) {
      const conn = resolveEndpointConnection(doc, resolver, {
        kind: "terminal",
        instanceId: id,
        pinName,
      });
      if (conn) return conn.contactPoint.x - inst.placement.position.x;
    }
    return 0;
  };

  const twoPinNets = (
    inst: Instance,
  ):
    | {
        pinA: string;
        netA: string;
        pinB: string;
        netB: string;
      }
    | undefined => {
    const pins = devicePins(inst, resolver);
    if (pins.length !== 2) return undefined;
    const p0 = pins[0];
    const p1 = pins[1];
    if (!p0 || !p1) return undefined;
    const n0 = logicalRoles.pinNet(inst.id, p0.name);
    const n1 = logicalRoles.pinNet(inst.id, p1.name);
    if (!n0 || !n1 || n0 === n1) return undefined;
    return { pinA: p0.name, netA: n0, pinB: p1.name, netB: n1 };
  };

  // 1. Align horizontally offset symmetric pairs connected across upper & lower rows (`brokenStacks > 0`)
  if (d.brokenStacks > 0) {
    interface SymRowGroup {
      ids: [string, string];
      y: number;
      centerX: number;
      halfPitch: number;
    }
    const symRows: SymRowGroup[] = [];
    for (const s of structures) {
      if (s.members.length < 2) continue;
      const aId = s.members[0];
      const bId = s.members[1];
      if (!aId || !bId) continue;
      const a = byId.get(aId)?.placement;
      const b = byId.get(bId)?.placement;
      if (!a || !b || a.position.y !== b.position.y) continue;
      const leftId = a.position.x <= b.position.x ? aId : bId;
      const rightId = leftId === aId ? bId : aId;
      const leftPos = byId.get(leftId)?.placement?.position;
      const rightPos = byId.get(rightId)?.placement?.position;
      if (!leftPos || !rightPos) continue;
      const leftChanX = leftPos.x + channelOffsetX(leftId);
      const rightChanX = rightPos.x + channelOffsetX(rightId);
      if (leftChanX >= rightChanX) continue;
      symRows.push({
        ids: [leftId, rightId],
        y: a.position.y,
        centerX: (leftChanX + rightChanX) / 2,
        halfPitch: (rightChanX - leftChanX) / 2,
      });
    }

    const deviceNets = (id: string): Set<string> => {
      const set = new Set<string>();
      for (const net of doc.nets) {
        if (effectiveRails.has(net.id)) continue;
        if (net.terminals.some((t) => t.instanceId === id)) set.add(net.id);
      }
      return set;
    };

    const clustersByAxis = new Map<number, SymRowGroup[]>();
    for (const sr of symRows) {
      const list = clustersByAxis.get(sr.centerX) ?? [];
      list.push(sr);
      clustersByAxis.set(sr.centerX, list);
    }
    const axisList = [...clustersByAxis.entries()].sort(
      ([, a], [, b]) =>
        Math.min(...a.map((g) => g.y)) - Math.min(...b.map((g) => g.y)),
    );

    for (let i = 0; i < axisList.length; i++) {
      for (let j = i + 1; j < axisList.length; j++) {
        const upper = axisList[i];
        const lower = axisList[j];
        if (!upper || !lower) continue;
        const [upperAxis, upperGroups] = upper;
        const [lowerAxis, lowerGroups] = lower;
        if (Math.abs(upperAxis - lowerAxis) < grid) continue;

        const upperNets = new Set<string>();
        for (const g of upperGroups) {
          for (const id of g.ids) {
            for (const n of deviceNets(id)) upperNets.add(n);
          }
        }
        const connected = lowerGroups.some((g) =>
          g.ids.some((id) => [...deviceNets(id)].some((n) => upperNets.has(n))),
        );
        if (!connected) continue;

        const targetHalfPitch = Math.max(
          4 * grid,
          lowerGroups[0]?.halfPitch ?? upperGroups[0]?.halfPitch ?? 4 * grid,
        );
        const leftTargetChanX = lowerAxis - targetHalfPitch;
        const rightTargetChanX = lowerAxis + targetHalfPitch;
        const shiftUpper = new Map<string, Placement>();
        const dx = snapToGrid(lowerAxis - upperAxis, grid);
        for (const g of [...upperGroups, ...lowerGroups]) {
          const [lId, rId] = g.ids;
          const lp = byId.get(lId)?.placement;
          const rp = byId.get(rId)?.placement;
          if (!lp || !rp) continue;
          const nextLeftX = snapToGrid(
            leftTargetChanX - channelOffsetX(lId),
            grid,
          );
          const nextRightX = snapToGrid(
            rightTargetChanX - channelOffsetX(rId),
            grid,
          );
          if (nextRightX - nextLeftX < 6 * grid) continue;
          shiftUpper.set(lId, {
            ...lp,
            position: {
              x: nextLeftX,
              y: lp.position.y,
            },
          });
          shiftUpper.set(rId, {
            ...rp,
            position: {
              x: nextRightX,
              y: rp.position.y,
            },
          });
        }
        for (const inst of doc.instances) {
          if (
            inst.symbolId === "vdd-port" &&
            inst.placement &&
            Math.abs(inst.placement.position.x - upperAxis) <= 6 * grid
          ) {
            shiftUpper.set(inst.id, {
              ...inst.placement,
              position: {
                x: inst.placement.position.x + dx,
                y: inst.placement.position.y,
              },
            });
          }
          if (
            isSignalPortV2(inst) &&
            inst.placement &&
            Math.abs(inst.placement.position.x - lowerAxis) <= targetHalfPitch
          ) {
            shiftUpper.set(inst.id, {
              ...inst.placement,
              position: {
                x: snapToGrid(lowerAxis - targetHalfPitch - 6 * grid, grid),
                y: inst.placement.position.y,
              },
              rotation: 0,
              mirror: "none",
            });
          }
        }
        pushCandidate(shiftUpper, "align-sym-stack-axis");
      }
    }
  }

  // 2. Parallel two-pin passive bank row alignment (`L || R || C` across identical `{netA, netB}`)
  const passiveBanks = new Map<string, string[]>();
  for (const inst of doc.instances) {
    if (
      !inst.placement ||
      !isMovable(inst.id) ||
      !isTwoPinPassive(inst.symbolId)
    )
      continue;
    const n1 = logicalRoles.pinNet(inst.id, "1");
    const n2 = logicalRoles.pinNet(inst.id, "2");
    if (!n1 || !n2 || n1 === n2) continue;
    const pairKey = [n1, n2].sort(compareIds).join("|");
    const list = passiveBanks.get(pairKey) ?? [];
    list.push(inst.id);
    passiveBanks.set(pairKey, list);
  }

  for (const ids of passiveBanks.values()) {
    if (ids.length < 2 || ids.length > 5) continue;
    const placed = ids.flatMap((id) => {
      const inst = byId.get(id);
      return inst?.placement ? [{ id, inst, placement: inst.placement }] : [];
    });
    if (placed.length !== ids.length) continue;
    const ys = placed.map((p) => p.placement.position.y);
    const rots = placed.map((p) => p.placement.rotation);
    if (new Set(ys).size === 1 && new Set(rots).size === 1) continue;

    const sortedByX = [...placed].sort(
      (a, b) =>
        a.placement.position.x - b.placement.position.x ||
        compareIds(a.id, b.id),
    );
    const targetY = snapToGrid(Math.min(...ys), grid);
    const meanX =
      sortedByX.reduce((acc, p) => acc + p.placement.position.x, 0) /
      sortedByX.length;

    const firstId = sortedByX[0]?.id;
    const n1 = firstId ? logicalRoles.pinNet(firstId, "1") : undefined;
    const n2 = firstId ? logicalRoles.pinNet(firstId, "2") : undefined;
    const hasRail =
      (n1 !== undefined && effectiveRails.has(n1)) ||
      (n2 !== undefined && effectiveRails.has(n2));
    const upperNet =
      n1 !== undefined && effectiveRails.get(n1) === "supply"
        ? n1
        : n2 !== undefined && effectiveRails.get(n2) === "supply"
          ? n2
          : n1 !== undefined && effectiveRails.get(n1) === "ground"
            ? n2
            : n2 !== undefined && effectiveRails.get(n2) === "ground"
              ? n1
              : n1;
    const useVertical =
      hasRail || sortedByX.some((p) => p.placement.rotation % 180 === 0);

    for (const pitch of [5 * grid, 4 * grid, 6 * grid]) {
      const startX = snapToGrid(
        meanX - ((sortedByX.length - 1) * pitch) / 2,
        grid,
      );
      const overrides = new Map<string, Placement>();
      sortedByX.forEach((item, idx) => {
        const itemN1 = logicalRoles.pinNet(item.id, "1");
        const topPin = itemN1 === upperNet ? "1" : "2";
        const picked = pickTwoPinPose(
          ir.instances.get(item.id),
          useVertical ? "vertical" : "horizontal",
          topPin,
          -1,
        );
        overrides.set(item.id, {
          position: { x: startX + idx * pitch, y: targetY },
          rotation: picked?.rotation ?? (useVertical ? 0 : 90),
          mirror: picked?.mirror ?? "none",
        });
      });

      const bankMinX = startX - 3 * grid;
      const bankMaxX = startX + (sortedByX.length - 1) * pitch + 3 * grid;
      const bankIds = new Set(ids);
      const needPushDown = doc.instances.some(
        (inst) =>
          !bankIds.has(inst.id) &&
          inst.symbolId !== "vdd-port" &&
          inst.placement &&
          inst.placement.position.x >= bankMinX &&
          inst.placement.position.x <= bankMaxX &&
          inst.placement.position.y >= targetY - 2 * grid &&
          inst.placement.position.y < targetY + 8 * grid,
      );
      if (needPushDown) {
        for (const inst of doc.instances) {
          if (
            !bankIds.has(inst.id) &&
            inst.symbolId !== "vdd-port" &&
            inst.placement &&
            inst.placement.position.y >= targetY
          ) {
            overrides.set(inst.id, {
              ...inst.placement,
              position: {
                x: inst.placement.position.x,
                y: inst.placement.position.y + 6 * grid,
              },
            });
          }
        }
      }
      pushCandidate(overrides, "align-parallel-passive-bank");
    }
  }

  // 3. Cross-coupled pair varactor/load extraction carrying top drain loads onto moved channel columns
  for (const s of structures) {
    if (s.members.length !== 2) continue;
    const mA = s.members[0];
    const mB = s.members[1];
    if (!mA || !mB || !isMovable(mA) || !isMovable(mB)) continue;
    const gA = logicalRoles.pinNet(mA, "G");
    const dA = logicalRoles.pinNet(mA, "D");
    const gB = logicalRoles.pinNet(mB, "G");
    const dB = logicalRoles.pinNet(mB, "D");
    if (!gA || !dA || !gB || !dB || dA === dB || gA !== dB || gB !== dA)
      continue;
    const pA = byId.get(mA)?.placement;
    const pB = byId.get(mB)?.placement;
    if (!pA || !pB || pA.position.y !== pB.position.y) continue;
    const leftMos = pA.position.x <= pB.position.x ? mA : mB;
    const rightMos = leftMos === mA ? mB : mA;
    const leftPos = byId.get(leftMos)?.placement?.position;
    const rightPos = byId.get(rightMos)?.placement?.position;
    if (!leftPos || !rightPos) continue;
    const dLeft = logicalRoles.pinNet(leftMos, "D");
    const dRight = logicalRoles.pinNet(rightMos, "D");
    if (!dLeft || !dRight || dLeft === dRight) continue;

    const wedgedLeft = doc.instances.find((inst) => {
      if (
        !inst.placement ||
        !isMovable(inst.id) ||
        inst.id === leftMos ||
        inst.id === rightMos
      )
        return false;
      const x = inst.placement.position.x;
      if (x <= leftPos.x || x >= rightPos.x) return false;
      const info = twoPinNets(inst);
      if (!info) return false;
      return (
        (info.netA === dLeft || info.netB === dLeft) &&
        !effectiveRails.has(info.netA) &&
        !effectiveRails.has(info.netB)
      );
    });
    const wedgedRight = doc.instances.find((inst) => {
      if (
        !inst.placement ||
        !isMovable(inst.id) ||
        inst.id === leftMos ||
        inst.id === rightMos ||
        inst.id === wedgedLeft?.id
      )
        return false;
      const x = inst.placement.position.x;
      if (x <= leftPos.x || x >= rightPos.x) return false;
      const info = twoPinNets(inst);
      if (!info) return false;
      return (
        (info.netA === dRight || info.netB === dRight) &&
        !effectiveRails.has(info.netA) &&
        !effectiveRails.has(info.netB)
      );
    });

    if (wedgedLeft?.placement && wedgedRight?.placement) {
      const infoL = twoPinNets(wedgedLeft);
      const infoR = twoPinNets(wedgedRight);
      if (!infoL || !infoR) continue;
      const drainPinL = infoL.netA === dLeft ? infoL.pinA : infoL.pinB;
      const drainPinR = infoR.netA === dRight ? infoR.pinA : infoR.pinB;
      const otherNetL = infoL.netA === dLeft ? infoL.netB : infoL.netA;
      const otherNetR = infoR.netA === dRight ? infoR.netB : infoR.netA;

      // Locate top 2-pin drain loads (e.g. tank inductors L1/L2) sitting above M1/M2
      const loadLeft = doc.instances.find((inst) => {
        if (
          !inst.placement ||
          !isMovable(inst.id) ||
          inst.id === wedgedLeft.id ||
          inst.id === wedgedRight.id ||
          !isTwoPinPassive(inst.symbolId) ||
          inst.placement.position.y >= leftPos.y
        )
          return false;
        const info = twoPinNets(inst);
        return Boolean(info && (info.netA === dLeft || info.netB === dLeft));
      });
      const loadRight = doc.instances.find((inst) => {
        if (
          !inst.placement ||
          !isMovable(inst.id) ||
          inst.id === wedgedLeft.id ||
          inst.id === wedgedRight.id ||
          inst.id === loadLeft?.id ||
          !isTwoPinPassive(inst.symbolId) ||
          inst.placement.position.y >= rightPos.y
        )
          return false;
        const info = twoPinNets(inst);
        return Boolean(info && (info.netA === dRight || info.netB === dRight));
      });

      const leftChanOrig = leftPos.x + channelOffsetX(leftMos);
      const rightChanOrig = rightPos.x + channelOffsetX(rightMos);
      const center = snapToGrid((leftChanOrig + rightChanOrig) / 2, grid);
      const halfChan = 7 * grid;
      const nextLeftChan = center - halfChan;
      const nextRightChan = center + halfChan;
      const lp = byId.get(leftMos)?.placement;
      const rp = byId.get(rightMos)?.placement;
      if (!lp || !rp) continue;

      // Candidate 3A: Dedicated upper horizontal varactor tier between top tank loads and M1/M2
      const tierOverrides = new Map<string, Placement>();
      tierOverrides.set(leftMos, {
        ...lp,
        position: {
          x: snapToGrid(nextLeftChan - channelOffsetX(leftMos), grid),
          y: leftPos.y,
        },
      });
      tierOverrides.set(rightMos, {
        ...rp,
        position: {
          x: snapToGrid(nextRightChan - channelOffsetX(rightMos), grid),
          y: rightPos.y,
        },
      });
      const varactorY = snapToGrid(leftPos.y - 6 * grid, grid);
      const loadTargetY = snapToGrid(
        Math.min(
          loadLeft?.placement?.position.y ?? leftPos.y - 13 * grid,
          loadRight?.placement?.position.y ?? rightPos.y - 13 * grid,
          leftPos.y - 13 * grid,
        ),
        grid,
      );
      if (loadLeft?.placement) {
        tierOverrides.set(loadLeft.id, {
          ...loadLeft.placement,
          position: { x: nextLeftChan, y: loadTargetY },
        });
      }
      if (loadRight?.placement) {
        tierOverrides.set(loadRight.id, {
          ...loadRight.placement,
          position: { x: nextRightChan, y: loadTargetY },
        });
      }
      const horizL = pickTwoPinPose(
        ir.instances.get(wedgedLeft.id),
        "horizontal",
        drainPinL,
        -1,
      );
      const horizR = pickTwoPinPose(
        ir.instances.get(wedgedRight.id),
        "horizontal",
        drainPinR,
        1,
      );
      if (horizL && horizR) {
        tierOverrides.set(wedgedLeft.id, {
          position: { x: center - 4 * grid, y: varactorY },
          rotation: horizL.rotation,
          mirror: horizL.mirror,
        });
        tierOverrides.set(wedgedRight.id, {
          position: { x: center + 4 * grid, y: varactorY },
          rotation: horizR.rotation,
          mirror: horizR.mirror,
        });
        if (otherNetL === otherNetR) {
          for (const inst of doc.instances) {
            if (
              inst.placement &&
              isMovable(inst.id) &&
              isSignalPortV2(inst) &&
              logicalRoles.pinNet(inst.id, "P") === otherNetL
            ) {
              tierOverrides.set(inst.id, {
                position: { x: nextRightChan + 5 * grid, y: varactorY },
                rotation: 0,
                mirror: "horizontal",
              });
            }
          }
        }
        pushCandidate(tierOverrides, "tier-cross-coupled-varactors");
      }

      // Candidate 3B: Outer vertical flanking outside [nextLeftChan, nextRightChan] carrying drain loads
      const flankOverrides = new Map<string, Placement>(tierOverrides);
      const vertL = pickTwoPinPose(
        ir.instances.get(wedgedLeft.id),
        "vertical",
        drainPinL,
        -1,
      );
      const vertR = pickTwoPinPose(
        ir.instances.get(wedgedRight.id),
        "vertical",
        drainPinR,
        -1,
      );
      if (vertL && vertR) {
        flankOverrides.set(wedgedLeft.id, {
          position: { x: nextLeftChan - 5 * grid, y: leftPos.y - 3 * grid },
          rotation: vertL.rotation,
          mirror: vertL.mirror,
        });
        flankOverrides.set(wedgedRight.id, {
          position: { x: nextRightChan + 5 * grid, y: rightPos.y - 3 * grid },
          rotation: vertR.rotation,
          mirror: vertR.mirror,
        });
        pushCandidate(flankOverrides, "flank-cross-coupled-varactors");
      }
    }
  }

  // 4. Single-branch vertical DC current column alignment (`VDD -> MOS -> MOS/R -> GND` with `brokenStacks > 0`)
  if (d.brokenStacks > 0 || d.misalignedLoads > 0) {
    const channelOrPassive = doc.instances.filter(
      (i) => i.placement && (isMos(i.symbolId) || isTwoPinPassive(i.symbolId)),
    );
    if (channelOrPassive.length >= 2 && channelOrPassive.length <= 6) {
      const supplyConnected = channelOrPassive.filter((i) =>
        doc.nets.some(
          (n) =>
            effectiveRails.get(n.id) === "supply" &&
            n.terminals.some(
              (t) =>
                t.instanceId === i.id && t.pinName !== "G" && t.pinName !== "B",
            ),
        ),
      );
      if (supplyConnected.length === 1 && supplyConnected[0]?.placement) {
        const chain: string[] = [supplyConnected[0].id];
        const visited = new Set<string>(chain);
        while (chain.length < 5) {
          const curr = chain.at(-1);
          if (!curr) break;
          const nextDevice = channelOrPassive.find((cand) => {
            if (visited.has(cand.id)) return false;
            return doc.nets.some(
              (n) =>
                !effectiveRails.has(n.id) &&
                n.terminals.some(
                  (t) =>
                    t.instanceId === curr &&
                    t.pinName !== "G" &&
                    t.pinName !== "B",
                ) &&
                n.terminals.some(
                  (t) =>
                    t.instanceId === cand.id &&
                    t.pinName !== "G" &&
                    t.pinName !== "B",
                ),
            );
          });
          if (!nextDevice) break;
          visited.add(nextDevice.id);
          chain.push(nextDevice.id);
        }
        if (chain.length >= 2) {
          const chanXs = chain.flatMap((id) => {
            const p = byId.get(id)?.placement;
            return p ? [p.position.x + channelOffsetX(id)] : [];
          });
          if (new Set(chanXs).size > 1) {
            const colChanX = snapToGrid(chanXs[0] ?? 240, grid);
            const topStartY = snapToGrid(
              Math.min(
                ...chain.map(
                  (id) => byId.get(id)?.placement?.position.y ?? 120,
                ),
              ),
              grid,
            );
            const overrides = new Map<string, Placement>();
            chain.forEach((id, idx) => {
              const p = byId.get(id)?.placement;
              const inst = byId.get(id);
              if (!p || !inst) return;
              const dxChan = isTwoPinPassive(inst.symbolId)
                ? 0
                : channelOffsetX(id);
              overrides.set(id, {
                position: {
                  x: snapToGrid(colChanX - dxChan, grid),
                  y: topStartY + idx * 9 * grid,
                },
                rotation: isTwoPinPassive(inst.symbolId) ? 0 : p.rotation,
                mirror: p.mirror,
              });
            });
            for (const inst of doc.instances) {
              if (!inst.placement || visited.has(inst.id)) continue;
              if (inst.symbolId === "vdd-port") {
                overrides.set(inst.id, {
                  ...inst.placement,
                  position: { x: colChanX, y: topStartY - 7 * grid },
                });
              } else if (inst.symbolId === "ground") {
                overrides.set(inst.id, {
                  ...inst.placement,
                  position: {
                    x: colChanX,
                    y: topStartY + chain.length * 9 * grid,
                  },
                });
              } else if (
                Math.abs(inst.placement.position.x - colChanX) <
                7 * grid
              ) {
                overrides.set(inst.id, {
                  ...inst.placement,
                  position: {
                    x: colChanX - 10 * grid,
                    y: topStartY + 4 * grid,
                  },
                });
              }
            }
            pushCandidate(overrides, "align-vertical-dc-column");
          }
        }
      }
    }
  }

  // 5A. Multi-stage complementary transistor (`PMOS`/`NMOS` or `PNP`/`NPN`) inverter cascade ordering & row leveling
  {
    interface InverterStage {
      pId: string;
      nId: string;
      inNet: string;
      outNet: string;
    }
    const pullUps: { id: string; inNet: string; outNet: string }[] = [];
    const pullDowns: { id: string; inNet: string; outNet: string }[] = [];
    for (const inst of doc.instances) {
      if (!inst.placement || !isMovable(inst.id)) continue;
      const ch = channelPinsV2(inst, resolver);
      const pol = polarityV2(inst, resolver);
      if (!ch || !pol) continue;
      const gNet = logicalRoles.pinNet(inst.id, ch.gate);
      const dNet = logicalRoles.pinNet(inst.id, ch.drain);
      const sNet = logicalRoles.pinNet(inst.id, ch.source);
      if (
        !gNet ||
        !dNet ||
        !sNet ||
        gNet === dNet ||
        effectiveRails.has(gNet) ||
        effectiveRails.has(dNet)
      )
        continue;
      if (pol === "p" && effectiveRails.get(sNet) === "supply") {
        pullUps.push({ id: inst.id, inNet: gNet, outNet: dNet });
      } else if (pol === "n" && effectiveRails.get(sNet) === "ground") {
        pullDowns.push({ id: inst.id, inNet: gNet, outNet: dNet });
      }
    }

    const stages: InverterStage[] = [];
    const usedN = new Set<string>();
    for (const pu of pullUps) {
      const matches = pullDowns.filter(
        (pd) =>
          !usedN.has(pd.id) && pd.inNet === pu.inNet && pd.outNet === pu.outNet,
      );
      if (matches.length === 1 && matches[0]) {
        usedN.add(matches[0].id);
        stages.push({
          pId: pu.id,
          nId: matches[0].id,
          inNet: pu.inNet,
          outNet: pu.outNet,
        });
      }
    }

    if (stages.length >= 2) {
      const byInNet = new Map<string, InverterStage[]>();
      const outNets = new Set<string>();
      for (const st of stages) {
        const list = byInNet.get(st.inNet) ?? [];
        list.push(st);
        byInNet.set(st.inNet, list);
        outNets.add(st.outNet);
      }
      const heads = stages.filter((st) => !outNets.has(st.inNet));
      for (const head of heads) {
        const chain: InverterStage[] = [head];
        const seenStages = new Set<string>([head.pId]);
        while (true) {
          const last = chain.at(-1);
          if (!last) break;
          const nexts = (byInNet.get(last.outNet) ?? []).filter(
            (cand) => !seenStages.has(cand.pId),
          );
          if (nexts.length !== 1 || !nexts[0]) break;
          seenStages.add(nexts[0].pId);
          chain.push(nexts[0]);
        }
        if (chain.length < 2) continue;

        const pXs = chain.map(
          (st) => byId.get(st.pId)?.placement?.position.x ?? 0,
        );
        const nXs = chain.map(
          (st) => byId.get(st.nId)?.placement?.position.x ?? 0,
        );
        const pYs = chain.map(
          (st) => byId.get(st.pId)?.placement?.position.y ?? 0,
        );
        const nYs = chain.map(
          (st) => byId.get(st.nId)?.placement?.position.y ?? 0,
        );
        const strictlyIncreasing = pXs.every(
          (x, idx) => idx === 0 || x > (pXs[idx - 1] ?? 0) + 4 * grid,
        );
        const alignedPairs = pXs.every((x, idx) => x === nXs[idx]);
        const uniformRows = new Set(pYs).size === 1 && new Set(nYs).size === 1;
        if (
          strictlyIncreasing &&
          alignedPairs &&
          uniformRows &&
          d.splitOutputColumns === 0 &&
          d.elevatedGroundMarkers === 0
        ) {
          continue;
        }

        const startX = snapToGrid(Math.min(...pXs, ...nXs) + 3 * grid, grid);
        const rowPY = snapToGrid(Math.min(...pYs), grid);
        const rowNY = rowPY + 8 * grid;
        const midY = rowPY + 4 * grid;
        const baseStagePitch = 9 * grid;

        const chainNetSet = new Set<string>();
        for (const st of chain) {
          chainNetSet.add(st.inNet);
          chainNetSet.add(st.outNet);
        }
        // Widen only the first stage bay bridged by a bottom feedback passive so
        // the centered feedback passive clears adjacent stage ground markers by > 4*grid horizontally.
        let wideBayIdx = -1;
        for (const inst of doc.instances) {
          if (
            !inst.placement ||
            !isMovable(inst.id) ||
            !isTwoPinPassive(inst.symbolId)
          )
            continue;
          const info = twoPinNets(inst);
          if (
            !info ||
            !chainNetSet.has(info.netA) ||
            !chainNetSet.has(info.netB)
          )
            continue;
          const idxIn = chain.findIndex(
            (st) => st.inNet === info.netA || st.inNet === info.netB,
          );
          if (idxIn >= 0 && idxIn < chain.length - 1) {
            wideBayIdx = idxIn;
            break;
          }
        }

        const stageXs: number[] = [];
        let curStageX = startX;
        for (let idx = 0; idx < chain.length; idx++) {
          stageXs.push(curStageX);
          curStageX += idx === wideBayIdx ? 14 * grid : baseStagePitch;
        }

        const overrides = new Map<string, Placement>();
        const chainIds = new Set<string>();
        const stageXByInNet = new Map<string, number>();
        const stageXByOutNet = new Map<string, number>();

        chain.forEach((st, idx) => {
          const xk = stageXs[idx] ?? startX + idx * baseStagePitch;
          chainIds.add(st.pId);
          chainIds.add(st.nId);
          stageXByInNet.set(st.inNet, xk);
          stageXByOutNet.set(st.outNet, xk);
          overrides.set(st.pId, {
            position: { x: xk, y: rowPY },
            rotation: 0,
            mirror: "none",
          });
          overrides.set(st.nId, {
            position: { x: xk, y: rowNY },
            rotation: 0,
            mirror: "none",
          });
        });

        // Align ground markers attached to stage pull-downs onto uniform bottom row
        const usedGndXs = new Set<number>();
        chain.forEach((st, idx) => {
          const nInst = byId.get(st.nId);
          const ch = nInst ? channelPinsV2(nInst, resolver) : undefined;
          if (!nInst || !ch) return;
          const baseNet = doc.nets.find((n) =>
            n.terminals.some(
              (t) => t.instanceId === st.nId && t.pinName === ch.source,
            ),
          );
          if (!baseNet) return;
          const stageX = stageXs[idx] ?? startX + idx * baseStagePitch;
          for (const term of baseNet.terminals) {
            const gInst = byId.get(term.instanceId);
            if (
              gInst?.symbolId === "ground" &&
              gInst.placement &&
              isMovable(gInst.id) &&
              !overrides.has(gInst.id)
            ) {
              const irN = ir.instances.get(st.nId);
              const nPose = irN?.poses.find(
                (p) => p.rotation === 0 && p.mirror === "none",
              );
              const srcDx = nPose?.pinOffsets.get(ch.source)?.contact.x ?? grid;
              let gx = snapToGrid(stageX + srcDx, grid);
              while (usedGndXs.has(gx)) gx += 2 * grid;
              usedGndXs.add(gx);
              overrides.set(gInst.id, {
                position: { x: gx, y: rowNY + 5 * grid },
                rotation: 0,
                mirror: "none",
              });
              chainIds.add(gInst.id);
            }
          }
        });

        const firstStage = chain[0];
        const lastStage = chain.at(-1);
        const lastX =
          stageXs.at(-1) ?? startX + (chain.length - 1) * baseStagePitch;

        // Seat series input passive + input port inline on the left of stage 0
        if (firstStage) {
          let placedSeriesInput = false;
          for (const inst of doc.instances) {
            if (
              !inst.placement ||
              !isMovable(inst.id) ||
              chainIds.has(inst.id) ||
              !isTwoPinPassive(inst.symbolId)
            )
              continue;
            const info = twoPinNets(inst);
            if (!info) continue;
            const touchesFirstIn =
              info.netA === firstStage.inNet || info.netB === firstStage.inNet;
            if (!touchesFirstIn) continue;
            const otherNet =
              info.netA === firstStage.inNet ? info.netB : info.netA;
            if (
              stageXByInNet.has(otherNet) ||
              stageXByOutNet.has(otherNet) ||
              effectiveRails.has(otherNet)
            ) {
              continue;
            }
            const extPin =
              info.netA === firstStage.inNet ? info.pinB : info.pinA;
            const picked = pickTwoPinPose(
              ir.instances.get(inst.id),
              "horizontal",
              extPin,
              -1,
            );
            if (!picked) continue;
            overrides.set(inst.id, {
              position: { x: startX - 7 * grid, y: midY },
              rotation: picked.rotation,
              mirror: picked.mirror,
            });
            chainIds.add(inst.id);
            placedSeriesInput = true;
            for (const pInst of doc.instances) {
              if (
                pInst.placement &&
                isMovable(pInst.id) &&
                isSignalPortV2(pInst) &&
                logicalRoles.pinNet(pInst.id, "P") === otherNet
              ) {
                overrides.set(pInst.id, {
                  position: { x: startX - 12 * grid, y: midY },
                  rotation: 0,
                  mirror: "none",
                });
                chainIds.add(pInst.id);
              }
            }
            break;
          }
          if (!placedSeriesInput) {
            for (const pInst of doc.instances) {
              if (
                pInst.placement &&
                isMovable(pInst.id) &&
                isSignalPortV2(pInst) &&
                logicalRoles.pinNet(pInst.id, "P") === firstStage.inNet
              ) {
                overrides.set(pInst.id, {
                  position: { x: startX - 6 * grid, y: midY },
                  rotation: 0,
                  mirror: "none",
                });
                chainIds.add(pInst.id);
              }
            }
          }
        }

        // Seat feedback passive(s) bridging (inNet_a, outNet_b) cleanly below the ground row
        // Allocate distinct vertical tracks when multiple parallel feedback passives exist (e.g. R_fb || C_fb).
        const coreStageOverrides = new Map<string, Placement>(overrides);
        let fbCount = 0;
        const usedFbSeats = new Set<string>();
        for (const inst of doc.instances) {
          if (
            !inst.placement ||
            !isMovable(inst.id) ||
            chainIds.has(inst.id) ||
            !isTwoPinPassive(inst.symbolId)
          )
            continue;
          const info = twoPinNets(inst);
          if (!info) continue;
          const xInA = stageXByInNet.get(info.netA);
          const xOutB = stageXByOutNet.get(info.netB);
          const xInB = stageXByInNet.get(info.netB);
          const xOutA = stageXByOutNet.get(info.netA);
          let leftX: number | undefined;
          let rightX: number | undefined;
          let leftPin: string | undefined;
          if (xInA !== undefined && xOutB !== undefined && xInA <= xOutB) {
            leftX = xInA;
            rightX = xOutB;
            leftPin = info.pinA;
          } else if (
            xInB !== undefined &&
            xOutA !== undefined &&
            xInB <= xOutA
          ) {
            leftX = xInB;
            rightX = xOutA;
            leftPin = info.pinB;
          }
          if (leftX === undefined || rightX === undefined || !leftPin) continue;
          const picked = pickTwoPinPose(
            ir.instances.get(inst.id),
            "horizontal",
            leftPin,
            -1,
          );
          if (!picked) continue;
          const fbX =
            wideBayIdx >= 0 &&
            stageXs[wideBayIdx] !== undefined &&
            stageXs[wideBayIdx] === leftX
              ? (stageXs[wideBayIdx] ?? leftX) + 8 * grid
              : snapToGrid((leftX + rightX) / 2, grid);
          let fbY = rowNY + (8 + 3 * fbCount) * grid;
          while (usedFbSeats.has(`${fbX},${fbY}`)) {
            fbY += 3 * grid;
          }
          usedFbSeats.add(`${fbX},${fbY}`);
          fbCount++;
          overrides.set(inst.id, {
            position: {
              x: fbX,
              y: fbY,
            },
            rotation: picked.rotation,
            mirror: picked.mirror,
          });
          chainIds.add(inst.id);
        }

        // Seat final output port inline on the right of stage m - 1
        if (lastStage) {
          for (const pInst of doc.instances) {
            if (
              pInst.placement &&
              isMovable(pInst.id) &&
              !chainIds.has(pInst.id) &&
              isSignalPortV2(pInst) &&
              logicalRoles.pinNet(pInst.id, "P") === lastStage.outNet
            ) {
              const outPose: Placement = {
                position: { x: lastX + 6 * grid, y: midY },
                rotation: 0,
                mirror: "horizontal",
              };
              overrides.set(pInst.id, outPose);
              coreStageOverrides.set(pInst.id, outPose);
              chainIds.add(pInst.id);
            }
          }
        }

        pushCandidate(overrides, "order-cmos-inverter-cascade");
        if (fbCount >= 2) {
          pushCandidate(
            coreStageOverrides,
            "order-cmos-inverter-cascade-stages",
          );
        }
      }
    }
  }

  // 5B. Unfold same-column stacked acyclic forward cascades of directed blocks (`A.out -> B.in` at `x(B) <= x(A) + 2*grid`)
  const freeBlocks = rightFacingBlocks(doc.instances, resolver, logicalRoles);
  if (freeBlocks.size >= 2) {
    for (const instA of doc.instances) {
      if (!freeBlocks.has(instA.id) || !instA.placement) continue;
      const outNetsA = new Set(
        directedPins(instA, resolver)
          .outputs.map((p) => logicalRoles.pinNet(instA.id, p.name))
          .filter((n): n is string => Boolean(n && !effectiveRails.has(n))),
      );
      if (!outNetsA.size) continue;
      for (const instB of doc.instances) {
        if (
          instB.id === instA.id ||
          !freeBlocks.has(instB.id) ||
          !instB.placement
        )
          continue;
        if (instB.placement.position.x > instA.placement.position.x + 2 * grid)
          continue;
        const drivenByA = directedPins(instB, resolver).inputs.some((p) => {
          const n = logicalRoles.pinNet(instB.id, p.name);
          return Boolean(n && outNetsA.has(n));
        });
        if (!drivenByA) continue;
        const stepX = 8 * grid;
        const targetBX = snapToGrid(instA.placement.position.x + stepX, grid);
        const shiftRight = Math.max(
          stepX,
          snapToGrid(targetBX - instB.placement.position.x, grid),
        );
        const dy = instA.placement.position.y - instB.placement.position.y;
        const overrides = new Map<string, Placement>();
        overrides.set(instB.id, {
          ...instB.placement,
          position: {
            x: targetBX,
            y: instA.placement.position.y,
          },
        });
        for (const other of doc.instances) {
          if (
            other.id === instA.id ||
            other.id === instB.id ||
            !other.placement
          )
            continue;
          if (
            other.placement.position.x >
            instA.placement.position.x + 2 * grid
          ) {
            const alignY =
              Math.abs(
                other.placement.position.y - instB.placement.position.y,
              ) <=
              2 * grid
                ? snapToGrid(other.placement.position.y + dy, grid)
                : other.placement.position.y;
            overrides.set(other.id, {
              ...other.placement,
              position: {
                x: snapToGrid(other.placement.position.x + shiftRight, grid),
                y: alignY,
              },
            });
          }
        }
        pushCandidate(overrides, "unfold-stacked-forward-cascade");
      }
    }
  }

  // 6. Differential active-RC horizontal-axis mirror symmetry (`diffPassiveAsymmetry > 0`)
  if (
    d.diffPassiveAsymmetry > 0 ||
    d.offCenterPassives > 0 ||
    d.displacedBridges > 0
  ) {
    for (const amp of doc.instances) {
      if (!amp.placement || !freeBlocks.has(amp.id)) continue;
      const dPins = directedPins(amp, resolver);
      const diffInputs = dPins.inputs.filter(
        (p) => !p.role.includes("common-mode"),
      );
      if (diffInputs.length !== 2 || dPins.outputs.length < 1) continue;

      const resolvedInputs = diffInputs
        .flatMap((pin) => {
          const net = logicalRoles.pinNet(amp.id, pin.name);
          const conn = resolveEndpointConnection(doc, resolver, {
            kind: "terminal",
            instanceId: amp.id,
            pinName: pin.name,
          });
          return net && !effectiveRails.has(net) && conn
            ? [{ pin: pin.name, net, pt: conn.contactPoint }]
            : [];
        })
        .sort((a, b) => a.pt.y - b.pt.y);
      const inUp = resolvedInputs[0];
      const inLo = resolvedInputs[1];
      if (!inUp || !inLo || inUp.net === inLo.net || inLo.pt.y <= inUp.pt.y) {
        continue;
      }

      const resolvedOutputs = dPins.outputs
        .flatMap((pin) => {
          const net = logicalRoles.pinNet(amp.id, pin.name);
          const conn = resolveEndpointConnection(doc, resolver, {
            kind: "terminal",
            instanceId: amp.id,
            pinName: pin.name,
          });
          return net && !effectiveRails.has(net) && conn
            ? [{ pin: pin.name, net, pt: conn.contactPoint }]
            : [];
        })
        .sort((a, b) => a.pt.y - b.pt.y);
      const outUp = resolvedOutputs[0];
      const outLo = resolvedOutputs[1];

      const ampX = snapToGrid(amp.placement.position.x, grid);
      const axisY = (inUp.pt.y + inLo.pt.y) / 2;
      const overrides = new Map<string, Placement>();
      const matchedIds = new Set<string>();

      if (outUp && outLo && outUp.net !== outLo.net) {
        const outUpConn = resolveEndpointConnection(doc, resolver, {
          kind: "terminal",
          instanceId: amp.id,
          pinName: outUp.pin,
        });
        const fbX = outUpConn
          ? snapToGrid(outUpConn.gridLanding.x - 3 * grid, grid)
          : ampX;
        const fbUp = doc.instances.find((inst) => {
          if (
            !inst.placement ||
            !isMovable(inst.id) ||
            !isTwoPinPassive(inst.symbolId)
          )
            return false;
          const info = twoPinNets(inst);
          return Boolean(
            info &&
            ((info.netA === inUp.net && info.netB === outUp.net) ||
              (info.netB === inUp.net && info.netA === outUp.net)),
          );
        });
        const fbLo = doc.instances.find((inst) => {
          if (
            !inst.placement ||
            !isMovable(inst.id) ||
            inst.id === fbUp?.id ||
            inst.symbolId !== fbUp?.symbolId
          )
            return false;
          const info = twoPinNets(inst);
          return Boolean(
            info &&
            ((info.netA === inLo.net && info.netB === outLo.net) ||
              (info.netB === inLo.net && info.netA === outLo.net)),
          );
        });
        if (fbUp && fbLo) {
          const infoUp = twoPinNets(fbUp);
          const infoLo = twoPinNets(fbLo);
          const pinInUp =
            infoUp?.netA === inUp.net ? infoUp.pinA : infoUp?.pinB;
          const pinInLo =
            infoLo?.netA === inLo.net ? infoLo.pinA : infoLo?.pinB;
          const poseUp = pickTwoPinPose(
            ir.instances.get(fbUp.id),
            "horizontal",
            pinInUp,
            -1,
          );
          const poseLo = pickTwoPinPose(
            ir.instances.get(fbLo.id),
            "horizontal",
            pinInLo,
            -1,
          );
          if (poseUp && poseLo) {
            overrides.set(fbUp.id, {
              position: { x: fbX, y: snapToGrid(axisY - 7 * grid, grid) },
              rotation: poseUp.rotation,
              mirror: poseUp.mirror,
            });
            overrides.set(fbLo.id, {
              position: { x: fbX, y: snapToGrid(axisY + 7 * grid, grid) },
              rotation: poseLo.rotation,
              mirror: poseLo.mirror,
            });
            matchedIds.add(fbUp.id);
            matchedIds.add(fbLo.id);
          }
        }
      }

      const outNetSet = new Set(resolvedOutputs.map((o) => o.net));
      const serUp = doc.instances.find((inst) => {
        if (
          !inst.placement ||
          !isMovable(inst.id) ||
          matchedIds.has(inst.id) ||
          !isTwoPinPassive(inst.symbolId)
        )
          return false;
        const info = twoPinNets(inst);
        if (!info) return false;
        const other =
          info.netA === inUp.net
            ? info.netB
            : info.netB === inUp.net
              ? info.netA
              : undefined;
        return Boolean(
          other &&
          other !== inLo.net &&
          !outNetSet.has(other) &&
          !effectiveRails.has(other),
        );
      });
      const serLo = doc.instances.find((inst) => {
        if (
          !inst.placement ||
          !isMovable(inst.id) ||
          matchedIds.has(inst.id) ||
          inst.id === serUp?.id ||
          inst.symbolId !== serUp?.symbolId
        )
          return false;
        const info = twoPinNets(inst);
        if (!info) return false;
        const other =
          info.netA === inLo.net
            ? info.netB
            : info.netB === inLo.net
              ? info.netA
              : undefined;
        return Boolean(
          other &&
          other !== inUp.net &&
          !outNetSet.has(other) &&
          !effectiveRails.has(other),
        );
      });

      for (const forceSpread of [false, true]) {
        const candOverrides = new Map<string, Placement>(overrides);
        if (serUp && serLo) {
          const infoUp = twoPinNets(serUp);
          const infoLo = twoPinNets(serLo);
          const extNetUp =
            infoUp?.netA === inUp.net ? infoUp.netB : infoUp?.netA;
          const extNetLo =
            infoLo?.netA === inLo.net ? infoLo.netB : infoLo?.netA;
          const extPinUp =
            infoUp?.netA === inUp.net ? infoUp.pinB : infoUp?.pinA;
          const extPinLo =
            infoLo?.netA === inLo.net ? infoLo.pinB : infoLo?.pinA;
          if (extNetUp && extNetLo && extNetUp !== extNetLo) {
            const poseUp = pickTwoPinPose(
              ir.instances.get(serUp.id),
              "horizontal",
              extPinUp,
              -1,
            );
            const poseLo = pickTwoPinPose(
              ir.instances.get(serLo.id),
              "horizontal",
              extPinLo,
              -1,
            );
            if (poseUp && poseLo) {
              const needSpread =
                forceSpread ||
                inLo.pt.y - inUp.pt.y <
                  poseUp.pose.hitBounds.height + 0.75 * grid;
              const ySerUp = snapToGrid(
                needSpread ? inUp.pt.y - grid : inUp.pt.y,
                grid,
              );
              const ySerLo = snapToGrid(
                needSpread ? inLo.pt.y + grid : inLo.pt.y,
                grid,
              );
              const serX = ampX - 9 * grid;
              candOverrides.set(serUp.id, {
                position: { x: serX, y: ySerUp },
                rotation: poseUp.rotation,
                mirror: poseUp.mirror,
              });
              candOverrides.set(serLo.id, {
                position: { x: serX, y: ySerLo },
                rotation: poseLo.rotation,
                mirror: poseLo.mirror,
              });

              for (const pInst of doc.instances) {
                if (
                  !pInst.placement ||
                  !isMovable(pInst.id) ||
                  !isSignalPortV2(pInst)
                )
                  continue;
                const pNet = logicalRoles.pinNet(pInst.id, "P");
                if (pNet === extNetUp) {
                  candOverrides.set(pInst.id, {
                    position: { x: serX - 6 * grid, y: ySerUp },
                    rotation: 0,
                    mirror: "none",
                  });
                } else if (pNet === extNetLo) {
                  candOverrides.set(pInst.id, {
                    position: { x: serX - 6 * grid, y: ySerLo },
                    rotation: 0,
                    mirror: "none",
                  });
                }
              }
            }
          }
        }

        if (
          candOverrides.size > 0 &&
          outUp &&
          outLo &&
          outUp.net !== outLo.net
        ) {
          const yOutUp = snapToGrid(
            forceSpread ? outUp.pt.y - grid : outUp.pt.y,
            grid,
          );
          const yOutLo = snapToGrid(
            forceSpread ? outLo.pt.y + grid : outLo.pt.y,
            grid,
          );
          const outPortX = ampX + (forceSpread ? 8 * grid : 7 * grid);
          for (const pInst of doc.instances) {
            if (
              !pInst.placement ||
              !isMovable(pInst.id) ||
              !isSignalPortV2(pInst)
            )
              continue;
            const pNet = logicalRoles.pinNet(pInst.id, "P");
            if (pNet === outUp.net) {
              candOverrides.set(pInst.id, {
                position: { x: outPortX, y: yOutUp },
                rotation: 0,
                mirror: "horizontal",
              });
            } else if (pNet === outLo.net) {
              candOverrides.set(pInst.id, {
                position: { x: outPortX, y: yOutLo },
                rotation: 0,
                mirror: "horizontal",
              });
            }
          }
        }

        if (candOverrides.size > 0) {
          pushCandidate(
            candOverrides,
            forceSpread
              ? "symmetrize-differential-active-rc-wide"
              : "symmetrize-differential-active-rc",
          );
        }
      }
    }
  }

  // 7. Center off-center horizontal feedback / Miller compensation bridge passives (`offCenterPassives > 0`)
  if (d.offCenterPassives > 0 || d.displacedBridges > 0) {
    const boxesById = new Map(
      visibleInstanceBounds(doc, resolver).map((b) => [b.id, b.bounds]),
    );
    for (const pas of doc.instances) {
      if (
        !pas.placement ||
        !isMovable(pas.id) ||
        !isTwoPinPassive(pas.symbolId)
      )
        continue;
      const info = twoPinNets(pas);
      if (
        !info ||
        effectiveRails.has(info.netA) ||
        effectiveRails.has(info.netB)
      )
        continue;

      for (const host of doc.instances) {
        if (!host.placement || host.id === pas.id) continue;
        const ch = channelPinsV2(host, resolver);
        let inPinName: string | undefined;
        let outPinName: string | undefined;
        if (ch) {
          const gNet = logicalRoles.pinNet(host.id, ch.gate);
          const dNet = logicalRoles.pinNet(host.id, ch.drain);
          if (
            (gNet === info.netA && dNet === info.netB) ||
            (gNet === info.netB && dNet === info.netA)
          ) {
            inPinName = ch.gate;
            outPinName = ch.drain;
          }
        } else {
          const dp = directedPins(host, resolver);
          const hitIn = dp.inputs.find((p) => {
            const n = logicalRoles.pinNet(host.id, p.name);
            return n === info.netA || n === info.netB;
          });
          const hitOut = dp.outputs.find((p) => {
            const n = logicalRoles.pinNet(host.id, p.name);
            return (
              (n === info.netA || n === info.netB) &&
              n !== (hitIn ? logicalRoles.pinNet(host.id, hitIn.name) : "")
            );
          });
          if (hitIn && hitOut) {
            inPinName = hitIn.name;
            outPinName = hitOut.name;
          }
        }
        if (!inPinName || !outPinName) continue;

        const inConn = resolveEndpointConnection(doc, resolver, {
          kind: "terminal",
          instanceId: host.id,
          pinName: inPinName,
        });
        const outConn = resolveEndpointConnection(doc, resolver, {
          kind: "terminal",
          instanceId: host.id,
          pinName: outPinName,
        });
        if (!inConn || !outConn) continue;
        if (Math.abs(outConn.gridLanding.x - inConn.gridLanding.x) < 4 * grid) {
          continue;
        }

        const midX = (inConn.gridLanding.x + outConn.gridLanding.x) / 2;
        const centerX =
          Math.abs(host.placement.position.x - midX) <= grid
            ? snapToGrid(host.placement.position.x, grid)
            : snapToGrid(midX, grid);
        const hBox = boxesById.get(host.id);
        const aboveY = snapToGrid(
          (hBox ? hBox.y : host.placement.position.y - 3 * grid) - 3 * grid,
          grid,
        );
        const belowY = snapToGrid(
          (hBox ? hBox.y + hBox.height : host.placement.position.y + 3 * grid) +
            3 * grid,
          grid,
        );
        const preferAbove =
          pas.placement.position.y <= host.placement.position.y;
        const targetY = preferAbove ? aboveY : belowY;
        if (
          Math.abs(pas.placement.position.x - centerX) < grid &&
          pas.placement.rotation % 180 === 90
        ) {
          continue;
        }

        const inNet = logicalRoles.pinNet(host.id, inPinName);
        const outNet = logicalRoles.pinNet(host.id, outPinName);
        const leftNet =
          inConn.gridLanding.x <= outConn.gridLanding.x ? inNet : outNet;
        const leftPin = info.netA === leftNet ? info.pinA : info.pinB;
        const picked = pickTwoPinPose(
          ir.instances.get(pas.id),
          "horizontal",
          leftPin,
          -1,
        );
        if (!picked) continue;

        const overrides = new Map<string, Placement>();
        overrides.set(pas.id, {
          position: { x: centerX, y: targetY },
          rotation: picked.rotation,
          mirror: picked.mirror,
        });
        pushCandidate(overrides, "center-feedback-bridge-passive");
      }
    }
  }

  // 8. Align kinked series resistor voltage-divider ladders & stack tap-driven blocks (`splitDividers` / `seriesSeparation`)
  {
    const resistors = doc.instances.filter(
      (i) => i.placement && isMovable(i.id) && i.symbolId === "resistor",
    );
    if (resistors.length >= 2) {
      const resByNet = new Map<string, Instance[]>();
      for (const r of resistors) {
        const info = twoPinNets(r);
        if (!info) continue;
        for (const net of [info.netA, info.netB]) {
          if (effectiveRails.has(net)) continue;
          const list = resByNet.get(net) ?? [];
          list.push(r);
          resByNet.set(net, list);
        }
      }

      const visitedRes = new Set<string>();
      for (const seedRes of resistors) {
        if (visitedRes.has(seedRes.id)) continue;
        // Walk only along degree-2 resistor tap nets
        const neighbors = (
          r: Instance,
        ): { next: Instance; tapNet: string }[] => {
          const info = twoPinNets(r);
          if (!info) return [];
          const out: { next: Instance; tapNet: string }[] = [];
          for (const net of [info.netA, info.netB]) {
            const onNet = resByNet.get(net);
            if (onNet?.length === 2) {
              const peer = onNet.find((x) => x.id !== r.id);
              if (peer) out.push({ next: peer, tapNet: net });
            }
          }
          return out;
        };
        if (neighbors(seedRes).length > 1) continue;

        const chain: Instance[] = [seedRes];
        const tapNets: string[] = [];
        visitedRes.add(seedRes.id);
        while (true) {
          const curr = chain.at(-1);
          if (!curr) break;
          const nxt = neighbors(curr).find((n) => !visitedRes.has(n.next.id));
          if (!nxt) break;
          visitedRes.add(nxt.next.id);
          tapNets.push(nxt.tapNet);
          chain.push(nxt.next);
        }
        if (chain.length < 2) continue;

        // Order chain top-to-bottom (ground end last, or increasing current y)
        const firstInfo = twoPinNets(chain[0] ?? seedRes);
        const lastInst = chain.at(-1) ?? seedRes;
        const lastInfo = twoPinNets(lastInst);
        const firstTouchesGround =
          firstInfo &&
          (effectiveRails.get(firstInfo.netA) === "ground" ||
            effectiveRails.get(firstInfo.netB) === "ground");
        const lastTouchesGround =
          lastInfo &&
          (effectiveRails.get(lastInfo.netA) === "ground" ||
            effectiveRails.get(lastInfo.netB) === "ground");
        const firstY = chain[0]?.placement?.position.y ?? 0;
        const lastY = lastInst.placement?.position.y ?? 0;
        if (
          (firstTouchesGround && !lastTouchesGround) ||
          (!lastTouchesGround && firstY > lastY)
        ) {
          chain.reverse();
          tapNets.reverse();
        }

        const xs = chain.map((r) => r.placement?.position.x ?? 0);
        const tapBlocks: { block: Instance; tapIdx: number }[] = [];
        tapNets.forEach((tapNet, tapIdx) => {
          for (const blk of doc.instances) {
            if (
              !blk.placement ||
              !isMovable(blk.id) ||
              !freeBlocks.has(blk.id) ||
              tapBlocks.some((tb) => tb.block.id === blk.id)
            )
              continue;
            const drivenByTap = directedPins(blk, resolver).inputs.some(
              (p) => logicalRoles.pinNet(blk.id, p.name) === tapNet,
            );
            if (drivenByTap) tapBlocks.push({ block: blk, tapIdx });
          }
        });
        const tapBlockXs = tapBlocks.map(
          (tb) => tb.block.placement?.position.x ?? 0,
        );
        if (
          new Set(xs).size <= 1 &&
          (tapBlocks.length < 2 || new Set(tapBlockXs).size <= 1)
        ) {
          continue;
        }

        // Mode x column (tie-broken by median)
        const counts = new Map<number, number>();
        for (const x of xs) counts.set(x, (counts.get(x) ?? 0) + 1);
        const sortedXs = [...xs].sort((a, b) => a - b);
        const medianX = sortedXs[Math.floor(sortedXs.length / 2)] ?? 0;
        let divX = medianX;
        let bestCount = 0;
        for (const [x, cnt] of counts) {
          if (
            cnt > bestCount ||
            (cnt === bestCount &&
              Math.abs(x - medianX) < Math.abs(divX - medianX))
          ) {
            bestCount = cnt;
            divX = x;
          }
        }
        divX = snapToGrid(divX, grid);

        // Candidate 8A: Minimal x-only column alignment preserving existing y elevations
        if (new Set(xs).size > 1) {
          const minOverrides = new Map<string, Placement>();
          const chainIdsMin = new Set(chain.map((r) => r.id));
          for (const r of chain) {
            if (!r.placement || r.placement.position.x === divX) continue;
            minOverrides.set(r.id, {
              ...r.placement,
              position: { x: divX, y: r.placement.position.y },
            });
          }
          const topR = chain[0];
          const botR = chain.at(-1);
          const topInf = topR ? twoPinNets(topR) : undefined;
          const topOutNet =
            topInf && tapNets[0]
              ? topInf.netA === tapNets[0]
                ? topInf.netB
                : topInf.netA
              : undefined;
          if (topOutNet && topR?.placement) {
            for (const inst of doc.instances) {
              if (
                !inst.placement ||
                !isMovable(inst.id) ||
                chainIdsMin.has(inst.id)
              )
                continue;
              if (
                (inst.symbolId === "vdd-port" || isSignalPortV2(inst)) &&
                logicalRoles.pinNet(inst.id, "P") === topOutNet &&
                inst.placement.position.y < topR.placement.position.y &&
                Math.abs(
                  inst.placement.position.x - topR.placement.position.x,
                ) <=
                  2 * grid
              ) {
                minOverrides.set(inst.id, {
                  ...inst.placement,
                  position: { x: divX, y: inst.placement.position.y },
                });
              }
            }
          }
          if (botR?.placement) {
            const botBaseNet = doc.nets.find(
              (n) =>
                n.terminals.some((t) => t.instanceId === botR.id) &&
                n.terminals.some(
                  (t) => byId.get(t.instanceId)?.symbolId === "ground",
                ),
            );
            for (const term of botBaseNet?.terminals ?? []) {
              const gInst = byId.get(term.instanceId);
              if (
                gInst?.symbolId === "ground" &&
                gInst.placement &&
                isMovable(gInst.id) &&
                gInst.placement.position.x !== divX
              ) {
                minOverrides.set(gInst.id, {
                  ...gInst.placement,
                  position: { x: divX, y: gInst.placement.position.y },
                });
              }
            }
          }
          pushCandidate(minOverrides, "align-series-divider-only");
        }

        const startY = snapToGrid(
          Math.min(...chain.map((r) => r.placement?.position.y ?? 160)),
          grid,
        );
        const pitchY = 6 * grid;
        const overrides = new Map<string, Placement>();
        const chainIdSet = new Set(chain.map((r) => r.id));

        chain.forEach((r, idx) => {
          const info = twoPinNets(r);
          const downNet =
            idx < tapNets.length
              ? tapNets[idx]
              : info && effectiveRails.get(info.netA) === "ground"
                ? info.netA
                : info && effectiveRails.get(info.netB) === "ground"
                  ? info.netB
                  : undefined;
          const downPin =
            info && downNet
              ? info.netA === downNet
                ? info.pinA
                : info.pinB
              : undefined;
          const picked = pickTwoPinPose(
            ir.instances.get(r.id),
            "vertical",
            downPin,
            1,
          );
          overrides.set(r.id, {
            position: { x: divX, y: startY + idx * pitchY },
            rotation: picked?.rotation ?? 0,
            mirror: picked?.mirror ?? "none",
          });
        });

        // Align top terminal port / vdd-port and bottom ground marker onto divX
        const topRes = chain[0];
        const botRes = chain.at(-1);
        const topInfo = topRes ? twoPinNets(topRes) : undefined;
        const botInfo = botRes ? twoPinNets(botRes) : undefined;
        const topOuterNet =
          topInfo && tapNets[0]
            ? topInfo.netA === tapNets[0]
              ? topInfo.netB
              : topInfo.netA
            : undefined;
        const botOuterNet =
          botInfo && tapNets.at(-1)
            ? botInfo.netA === tapNets.at(-1)
              ? botInfo.netB
              : botInfo.netA
            : undefined;

        if (topOuterNet) {
          for (const inst of doc.instances) {
            if (
              !inst.placement ||
              !isMovable(inst.id) ||
              chainIdSet.has(inst.id)
            )
              continue;
            if (
              (inst.symbolId === "vdd-port" || isSignalPortV2(inst)) &&
              logicalRoles.pinNet(inst.id, "P") === topOuterNet &&
              inst.placement.position.y < startY
            ) {
              overrides.set(inst.id, {
                ...inst.placement,
                position: { x: divX, y: startY - 4 * grid },
              });
            }
          }
        }
        if (botOuterNet && botRes) {
          const botBaseNet = doc.nets.find(
            (n) =>
              n.terminals.some((t) => t.instanceId === botRes.id) &&
              n.terminals.some(
                (t) => byId.get(t.instanceId)?.symbolId === "ground",
              ),
          );
          for (const term of botBaseNet?.terminals ?? []) {
            const gInst = byId.get(term.instanceId);
            if (
              gInst?.symbolId === "ground" &&
              gInst.placement &&
              isMovable(gInst.id)
            ) {
              overrides.set(gInst.id, {
                position: {
                  x: divX,
                  y: startY + (chain.length - 1) * pitchY + 5 * grid,
                },
                rotation: 0,
                mirror: "none",
              });
            }
          }
        }

        // Stack tap-driven comparators / blocks into one clean vertical column
        if (tapBlocks.length >= 2 && new Set(tapBlockXs).size > 1) {
          const compX = snapToGrid(
            Math.max(divX + 9 * grid, Math.min(...tapBlockXs)),
            grid,
          );
          const tapBlockIds = new Set(tapBlocks.map((tb) => tb.block.id));
          tapBlocks.forEach((tb, idx) => {
            if (!tb.block.placement) return;
            const targetY = snapToGrid(
              startY + 3 * grid + idx * 8 * grid,
              grid,
            );
            overrides.set(tb.block.id, {
              ...tb.block.placement,
              position: { x: compX, y: targetY },
            });
          });
          // Preserve clearance to downstream blocks on the right if needed
          const minDownstreamX = compX + 9 * grid;
          const downstream = doc.instances.filter(
            (inst) =>
              inst.placement &&
              isMovable(inst.id) &&
              !tapBlockIds.has(inst.id) &&
              !chainIdSet.has(inst.id) &&
              inst.placement.position.x > Math.min(...tapBlockXs) + 2 * grid,
          );
          const currMinDownX = Math.min(
            ...downstream.map((i) => i.placement?.position.x ?? Infinity),
          );
          if (Number.isFinite(currMinDownX) && currMinDownX < minDownstreamX) {
            const dxRight = snapToGrid(minDownstreamX - currMinDownX, grid);
            for (const ds of downstream) {
              if (!ds.placement) continue;
              overrides.set(ds.id, {
                ...ds.placement,
                position: {
                  x: ds.placement.position.x + dxRight,
                  y: ds.placement.position.y,
                },
              });
            }
          }
        }

        pushCandidate(overrides, "align-series-divider-column");
      }
    }
  }

  // 9. Lower elevated ground markers and extract buried rail voltage sources / interior ports
  if (
    d.elevatedGroundMarkers > 0 ||
    d.buriedRailSources > 0 ||
    d.interiorSignalPorts > 0
  ) {
    const boxes = visibleInstanceBounds(doc, resolver);
    const coreBoxes = doc.instances.flatMap((inst) => {
      if (
        !inst.placement ||
        inst.symbolId === "ground" ||
        inst.symbolId === "vdd-port" ||
        isSignalPortV2(inst) ||
        deviceClassV2(inst, resolver) === "voltage-source"
      ) {
        return [];
      }
      const found = boxes.find((b) => b.id === inst.id);
      return found ? [found.bounds] : [];
    });
    if (coreBoxes.length > 0) {
      const minCoreX = Math.min(...coreBoxes.map((b) => b.x));
      const maxCoreX = Math.max(...coreBoxes.map((b) => b.x + b.width));
      const maxCoreY = Math.max(...coreBoxes.map((b) => b.y + b.height));
      const overrides = new Map<string, Placement>();

      for (const inst of doc.instances) {
        if (!inst.placement || !isMovable(inst.id)) continue;
        const { x, y } = inst.placement.position;
        if (
          d.elevatedGroundMarkers > 0 &&
          inst.symbolId === "ground" &&
          y < maxCoreY - 2 * grid
        ) {
          overrides.set(inst.id, {
            ...inst.placement,
            position: { x, y: snapToGrid(maxCoreY + 4 * grid, grid) },
          });
        } else if (
          d.buriedRailSources > 0 &&
          deviceClassV2(inst, resolver) === "voltage-source" &&
          x > minCoreX + 2 * grid &&
          x < maxCoreX - 2 * grid
        ) {
          overrides.set(inst.id, {
            ...inst.placement,
            position: { x: snapToGrid(minCoreX - 8 * grid, grid), y },
          });
        } else if (
          d.interiorSignalPorts > 0 &&
          isSignalPortV2(inst) &&
          x > minCoreX + 2 * grid &&
          x < maxCoreX - 2 * grid
        ) {
          const toLeft = x - minCoreX <= maxCoreX - x;
          overrides.set(inst.id, {
            position: {
              x: snapToGrid(
                toLeft ? minCoreX - 6 * grid : maxCoreX + 6 * grid,
                grid,
              ),
              y,
            },
            rotation: 0,
            mirror: toLeft ? "none" : "horizontal",
          });
        }
      }
      pushCandidate(overrides, "extract-perimeter-power-and-ports");
    }
  }

  // 10. Channel-column-preserving MOS/BJT control reflection (individual + batch) & per-row crossed column swaps
  if (d.crossings > 0 || d.reverseControls > 0 || d.standaloneRightGates > 0) {
    const symMemberIds = new Set<string>();
    for (const s of structures) {
      if (s.members.length >= 2) {
        for (const id of s.members) symMemberIds.add(id);
      }
    }

    const batchReflections = new Map<string, Placement>();
    for (const inst of doc.instances) {
      if (!inst.placement || !isMovable(inst.id) || symMemberIds.has(inst.id))
        continue;
      const ch = channelPinsV2(inst, resolver);
      if (!ch) continue;
      const ctrlNet = logicalRoles.pinNet(inst.id, ch.gate);
      if (!ctrlNet || effectiveRails.has(ctrlNet)) continue;
      const gConn = resolveEndpointConnection(doc, resolver, {
        kind: "terminal",
        instanceId: inst.id,
        pinName: ch.gate,
      });
      if (!gConn) continue;
      const dxChan = channelOffsetX(inst.id);
      const chanX = inst.placement.position.x + dxChan;
      const gateSide = Math.sign(gConn.contactPoint.x - chanX);
      if (gateSide === 0) continue;

      const peerXs: number[] = [];
      for (const other of doc.instances) {
        if (!other.placement || other.id === inst.id) continue;
        for (const pin of devicePins(other, resolver)) {
          if (logicalRoles.pinNet(other.id, pin.name) !== ctrlNet) continue;
          const peerConn = resolveEndpointConnection(doc, resolver, {
            kind: "terminal",
            instanceId: other.id,
            pinName: pin.name,
          });
          if (peerConn) peerXs.push(peerConn.contactPoint.x);
        }
      }

      const isDiodeConnected =
        ctrlNet === logicalRoles.pinNet(inst.id, ch.drain);
      const allOpposite =
        peerXs.length > 0 &&
        peerXs.every((px) => Math.sign(px - chanX) === -gateSide);
      const standaloneBackwardsRight =
        gateSide > 0 &&
        !isDiodeConnected &&
        (peerXs.length === 0 || peerXs.some((px) => px < chanX - grid));

      if (allOpposite || standaloneBackwardsRight) {
        const nextPlace: Placement = {
          position: {
            x: snapToGrid(chanX + dxChan, grid),
            y: inst.placement.position.y,
          },
          rotation: inst.placement.rotation,
          mirror: inst.placement.mirror === "none" ? "horizontal" : "none",
        };
        const single = new Map<string, Placement>([[inst.id, nextPlace]]);
        pushCandidate(single, "reflect-reversed-control");
        batchReflections.set(inst.id, nextPlace);
      }
    }
    if (batchReflections.size >= 2) {
      pushCandidate(batchReflections, "reflect-standalone-right-gates-batch");
    }

    // Per-row-band adjacent non-port unlocked passive/transistor column swap when their off-row peers cross
    if (d.crossings > 0 && candidates.length < MAX_CANDIDATES) {
      const swappable = doc.instances.filter(
        (inst) =>
          inst.placement &&
          isMovable(inst.id) &&
          !symMemberIds.has(inst.id) &&
          inst.symbolId !== "ground" &&
          inst.symbolId !== "vdd-port" &&
          !isSignalPortV2(inst) &&
          (isTwoPinPassive(inst.symbolId) ||
            Boolean(channelPinsV2(inst, resolver))),
      );

      // Partition into row bands (|y_a - y_b| <= 2 * grid) before x-sorting so off-row devices do not break adjacency
      const rowBands: Instance[][] = [];
      const byY = [...swappable].sort(
        (a, b) =>
          (a.placement?.position.y ?? 0) - (b.placement?.position.y ?? 0),
      );
      for (const inst of byY) {
        const y = inst.placement?.position.y ?? 0;
        const band = rowBands.find((row) =>
          row.some(
            (member) =>
              Math.abs((member.placement?.position.y ?? 0) - y) <= 2 * grid,
          ),
        );
        if (band) band.push(inst);
        else rowBands.push([inst]);
      }

      for (const band of rowBands) {
        if (band.length < 2 || candidates.length >= MAX_CANDIDATES) continue;
        band.sort(
          (a, b) =>
            (a.placement?.position.x ?? 0) - (b.placement?.position.x ?? 0),
        );
        for (
          let i = 0;
          i + 1 < band.length && candidates.length < MAX_CANDIDATES;
          i++
        ) {
          const a = band[i];
          const b = band[i + 1];
          if (!a?.placement || !b?.placement) continue;
          if (
            b.placement.position.x - a.placement.position.x > 16 * grid ||
            b.placement.position.x <= a.placement.position.x
          )
            continue;
          const peerMeanX = (
            instId: string,
            selfX: number,
          ): number | undefined => {
            const xs: number[] = [];
            for (const pin of devicePins(byId.get(instId) ?? a, resolver)) {
              const lNet = logicalRoles.pinNet(instId, pin.name);
              if (!lNet || effectiveRails.has(lNet)) continue;
              for (const other of doc.instances) {
                if (
                  !other.placement ||
                  other.id === instId ||
                  other.id === a.id ||
                  other.id === b.id
                )
                  continue;
                for (const oPin of devicePins(other, resolver)) {
                  if (logicalRoles.pinNet(other.id, oPin.name) !== lNet)
                    continue;
                  const conn = resolveEndpointConnection(doc, resolver, {
                    kind: "terminal",
                    instanceId: other.id,
                    pinName: oPin.name,
                  });
                  if (conn) xs.push(conn.contactPoint.x);
                }
              }
            }
            return xs.length > 0
              ? xs.reduce((s, v) => s + v, 0) / xs.length
              : selfX;
          };
          const meanA = peerMeanX(a.id, a.placement.position.x);
          const meanB = peerMeanX(b.id, b.placement.position.x);
          if (
            meanA !== undefined &&
            meanB !== undefined &&
            meanA > meanB + grid
          ) {
            const dxA = channelOffsetX(a.id);
            const dxB = channelOffsetX(b.id);
            const chanA = a.placement.position.x + dxA;
            const chanB = b.placement.position.x + dxB;
            const overrides = new Map<string, Placement>();
            overrides.set(a.id, {
              ...a.placement,
              position: {
                x: snapToGrid(chanB - dxA, grid),
                y: a.placement.position.y,
              },
            });
            overrides.set(b.id, {
              ...b.placement,
              position: {
                x: snapToGrid(chanA - dxB, grid),
                y: b.placement.position.y,
              },
            });
            pushCandidate(overrides, "swap-crossed-row-columns");
          }
        }
      }
    }
  }

  return candidates;
}

export function polishStructuralClarityV2(
  ir: CompiledCircuitIR,
  original: Drawing,
  resolver: SymbolResolver,
  options: AutoLayoutOptions,
  emit: (layout: RoutedLayoutV2) => EmitOutcomeV2 | null,
  finish: (outcome: EmitOutcomeV2) => Drawing,
  stopped: () => boolean,
  onWinner?: (drawing: Drawing) => void,
): Drawing {
  if (stopped()) return original;
  const deadline = options.search?.deadline;
  const maxPasses = original.final.instances.length <= 24 ? 2 : 1;
  let current = original;
  for (let pass = 0; pass < maxPasses && !stopped(); pass++) {
    if (
      deadline !== undefined &&
      original.final.instances.length > 24 &&
      Date.now() + 600 >= deadline
    ) {
      break;
    }
    const alternatives = structuralClarityCandidatesV2(
      ir,
      current.final,
      resolver,
    );
    if (!alternatives.length) break;
    const next = bestRoutedDrawingV2(
      ir,
      alternatives,
      current,
      resolver,
      options,
      emit,
      finish,
      stopped,
      onWinner,
      undefined,
      true,
    );
    if (next.final === current.final) break;
    current = next;
  }
  return current;
}
