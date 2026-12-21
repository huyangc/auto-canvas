import { resolveEndpointConnection, visibleInstanceBounds } from "@icm/derived";
import type { SchematicDocument } from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import { directedPins, rightFacingBlocks } from "../directed-blocks.js";
import { functionalEnergy } from "../drawing-guards.js";
import { isMos } from "../net-roles.js";
import { compareIds, recognizeStructures } from "../recognize.js";
import type { AutoLayoutOptions, Placement } from "../types.js";
import {
  deriveEffectiveRails,
  deriveLogicalNetRolesV2,
} from "./energy-device-roles.js";
import { deviceClassV2, isSignalPortV2 } from "./energy-net-conventions.js";
import type { EmitOutcomeV2 } from "./label-and-emit.js";
import { placementLabelBoundsV2, poseOf } from "./placer-scoring.js";
import { bestRoutedDrawingV2 } from "./route-span.js";
import type { Drawing } from "./topology-captions.js";
import type {
  CompiledCircuitIR,
  PlacementCandidateV2,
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
 * Generate bounded, general structural-clarity placement alternatives for a
 * settled V2 drawing when diagnostic structural defects remain:
 * 1. Align horizontally offset upper/lower symmetric cascode & mirror-load axes (`brokenStacks > 0`).
 * 2. Row-align parallel two-pin passive banks (`R || L || C` sharing both nets).
 * 3. Straighten staggered single-branch vertical DC current stacks (`brokenStacks > 0` or `misalignedLoads > 0`).
 * 4. Flank symmetric drain loads/varactors outside a cross-coupled `"X"` pair core.
 * 5. Unfold same-column stacked direct forward cascades and extract elevated grounds / interior ports.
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

  const pushCandidate = (
    overrides: Map<string, Placement>,
    tag: string,
  ): void => {
    if (!overrides.size || candidates.length >= 8) return;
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

    // Group symmetric rows that already share the same centerX (e.g. stacked cascode tiers)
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

        // Trial 1A: Align upper & lower symmetric clusters onto shared conducting channel columns
        // Ensure at least 4*grid half-pitch between channel columns so inward-facing mirror gates stay >= 2*grid apart.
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
        // Also carry any vdd-port directly hosted above upperAxis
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
          // Evacuate any port sitting on lowerAxis between the upper and lower rows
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
    if (!inst.placement || !isTwoPinPassive(inst.symbolId)) continue;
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
    const pitch = 6 * grid;
    const startX = snapToGrid(
      meanX - ((sortedByX.length - 1) * pitch) / 2,
      grid,
    );

    // Check if the shared top/bottom net is a supply/ground rail to pick vertical orientation (rotation 0)
    const firstId = sortedByX[0]?.id;
    const n1 = firstId ? logicalRoles.pinNet(firstId, "1") : undefined;
    const n2 = firstId ? logicalRoles.pinNet(firstId, "2") : undefined;
    const hasRail =
      (n1 !== undefined && effectiveRails.has(n1)) ||
      (n2 !== undefined && effectiveRails.has(n2));
    const targetRot: 0 | 90 =
      hasRail || sortedByX.some((p) => p.placement.rotation % 180 === 0)
        ? 0
        : 90;

    const overrides = new Map<string, Placement>();
    sortedByX.forEach((item, idx) => {
      overrides.set(item.id, {
        position: { x: startX + idx * pitch, y: targetY },
        rotation: targetRot,
        mirror: "none",
      });
    });

    // If any downstream non-bank device collides vertically within 7 * grid below targetY, push lower tier down cleanly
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

  // 3. Cross-coupled pair outer flanking for symmetric drain two-pin loads/varactors
  for (const s of structures) {
    if (s.members.length !== 2) continue;
    const mA = s.members[0];
    const mB = s.members[1];
    if (!mA || !mB) continue;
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

    // Look for a pair of two-pin non-rail components wedged inside (leftPos.x, rightPos.x) tied to dLeft & dRight
    const wedgedLeft = doc.instances.find((inst) => {
      if (!inst.placement || inst.id === leftMos || inst.id === rightMos)
        return false;
      const x = inst.placement.position.x;
      if (x <= leftPos.x || x >= rightPos.x) return false;
      const nets = doc.nets
        .filter((n) => n.terminals.some((t) => t.instanceId === inst.id))
        .map((n) => n.id);
      return (
        nets.length === 2 &&
        nets.includes(dLeft) &&
        !nets.some((n) => effectiveRails.has(n))
      );
    });
    const wedgedRight = doc.instances.find((inst) => {
      if (
        !inst.placement ||
        inst.id === leftMos ||
        inst.id === rightMos ||
        inst.id === wedgedLeft?.id
      )
        return false;
      const x = inst.placement.position.x;
      if (x <= leftPos.x || x >= rightPos.x) return false;
      const nets = doc.nets
        .filter((n) => n.terminals.some((t) => t.instanceId === inst.id))
        .map((n) => n.id);
      return (
        nets.length === 2 &&
        nets.includes(dRight) &&
        !nets.some((n) => effectiveRails.has(n))
      );
    });

    if (wedgedLeft?.placement && wedgedRight?.placement) {
      const center = snapToGrid((leftPos.x + rightPos.x) / 2, grid);
      const halfMos = 7 * grid;
      const overrides = new Map<string, Placement>();
      const lp = byId.get(leftMos)?.placement;
      const rp = byId.get(rightMos)?.placement;
      if (lp && rp) {
        overrides.set(leftMos, {
          ...lp,
          position: { x: center - halfMos, y: leftPos.y },
        });
        overrides.set(rightMos, {
          ...rp,
          position: { x: center + halfMos, y: rightPos.y },
        });
      }
      overrides.set(wedgedLeft.id, {
        ...wedgedLeft.placement,
        position: { x: center - halfMos - 5 * grid, y: leftPos.y },
        rotation: 90,
        mirror: "none",
      });
      overrides.set(wedgedRight.id, {
        ...wedgedRight.placement,
        position: { x: center + halfMos + 5 * grid, y: rightPos.y },
        rotation: 90,
        mirror: "none",
      });
      pushCandidate(overrides, "flank-cross-coupled-varactors");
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

  // 5. Unfold same-column stacked acyclic forward cascades of directed blocks (`A.out -> B.in` at `x(B) <= x(A) + 2*grid`)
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

  // 6. Lower elevated ground markers and extract buried rail voltage sources / interior ports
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
        if (!inst.placement) continue;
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

  // 7. Channel-column-preserving MOS gate reflection & same-row crossed device swap planarizer
  if (d.crossings > 0 || d.reverseControls > 0) {
    const symMemberIds = new Set<string>();
    for (const s of structures) {
      if (s.members.length >= 2) {
        for (const id of s.members) symMemberIds.add(id);
      }
    }
    const lockedIds = new Set<string>(
      [...doc.layoutGroups, ...doc.constraints]
        .filter((g) => g.locked)
        .flatMap((g) => g.objectIds),
    );
    for (const inst of doc.instances) {
      if (
        !inst.placement ||
        !isMos(inst.symbolId) ||
        symMemberIds.has(inst.id) ||
        lockedIds.has(inst.id) ||
        ir.instances.get(inst.id)?.fixed
      )
        continue;
      const gateNet = logicalRoles.pinNet(inst.id, "G");
      if (!gateNet || effectiveRails.has(gateNet)) continue;
      const gConn = resolveEndpointConnection(doc, resolver, {
        kind: "terminal",
        instanceId: inst.id,
        pinName: "G",
      });
      if (!gConn) continue;
      const dxChan = channelOffsetX(inst.id);
      const chanX = inst.placement.position.x + dxChan;
      const gateSide = Math.sign(gConn.contactPoint.x - chanX);
      if (gateSide === 0) continue;

      const peerXs: number[] = [];
      for (const net of doc.nets) {
        if (net.id !== gateNet) continue;
        for (const term of net.terminals) {
          if (term.instanceId === inst.id) continue;
          const peerConn = resolveEndpointConnection(doc, resolver, {
            kind: "terminal",
            ...term,
          });
          if (peerConn) peerXs.push(peerConn.contactPoint.x);
        }
      }
      if (
        peerXs.length > 0 &&
        peerXs.every((px) => Math.sign(px - chanX) === -gateSide)
      ) {
        const overrides = new Map<string, Placement>();
        overrides.set(inst.id, {
          position: {
            x: snapToGrid(chanX + dxChan, grid),
            y: inst.placement.position.y,
          },
          rotation: inst.placement.rotation,
          mirror: inst.placement.mirror === "none" ? "horizontal" : "none",
        });
        pushCandidate(overrides, "reflect-reversed-mos-gate");
      }
    }

    // Same-row adjacent non-port unlocked passive/transistor column swap when their off-row peers cross
    if (d.crossings > 0 && candidates.length < 8) {
      const swappable = doc.instances
        .filter(
          (inst) =>
            inst.placement &&
            !symMemberIds.has(inst.id) &&
            !lockedIds.has(inst.id) &&
            !ir.instances.get(inst.id)?.fixed &&
            inst.symbolId !== "ground" &&
            inst.symbolId !== "vdd-port" &&
            !isSignalPortV2(inst) &&
            (isTwoPinPassive(inst.symbolId) || isMos(inst.symbolId)),
        )
        .sort(
          (a, b) =>
            (a.placement?.position.x ?? 0) - (b.placement?.position.x ?? 0),
        );
      for (let i = 0; i + 1 < swappable.length && candidates.length < 8; i++) {
        const a = swappable[i];
        const b = swappable[i + 1];
        if (!a?.placement || !b?.placement) continue;
        if (
          Math.abs(a.placement.position.y - b.placement.position.y) >
          2 * grid
        )
          continue;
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
          for (const net of doc.nets) {
            if (effectiveRails.has(net.id)) continue;
            if (!net.terminals.some((t) => t.instanceId === instId)) continue;
            for (const term of net.terminals) {
              if (
                term.instanceId === instId ||
                term.instanceId === a.id ||
                term.instanceId === b.id
              )
                continue;
              const conn = resolveEndpointConnection(doc, resolver, {
                kind: "terminal",
                ...term,
              });
              if (conn) xs.push(conn.contactPoint.x);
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
  const alternatives = structuralClarityCandidatesV2(
    ir,
    original.final,
    resolver,
  );
  if (!alternatives.length) return original;
  return bestRoutedDrawingV2(
    ir,
    alternatives,
    original,
    resolver,
    options,
    emit,
    finish,
    stopped,
    onWinner,
    undefined,
    true,
  );
}
