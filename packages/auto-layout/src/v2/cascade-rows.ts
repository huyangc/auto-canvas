import type { Point } from "@icm/model";
import type { Placement } from "../types.js";
import { isTrueRailV2 } from "./placement-rails.js";
import { poseOf, rectAt, rectsOverlap, snapToGrid } from "./placer-scoring.js";
import type { CompiledCircuitIR } from "./types.js";

type RailLoad = { id: string; signature: string; rail: "supply" | "ground" };
type GainStage = {
  id: string;
  input: string;
  output: string;
  loads: RailLoad[];
  signature: string;
};

export function findGainStagesV2(ir: CompiledCircuitIR): GainStage[] {
  const { pinNet } = ir.logicalRoles;
  const mirrored = new Set(
    ir.stages.flatMap((stage) => stage.symmetry?.pairs.flat() ?? []),
  );
  const loadsByNet = new Map<string, RailLoad[]>();
  const devices = [...ir.instances.values()];
  const drivers = new Map<string, number>();
  for (const device of devices) {
    if (device.channel) {
      const drain = pinNet(device.id, device.channel.drain);
      if (drain) drivers.set(drain, (drivers.get(drain) ?? 0) + 1);
    }
    if (
      (device.kind !== "passive" && device.deviceClass !== "current-source") ||
      mirrored.has(device.id)
    )
      continue;
    const pins = [...(device.poses[0]?.pinOffsets ?? [])].filter(
      ([, pin]) => pin.visible,
    );
    const [first, second] = pins;
    if (pins.length !== 2 || !first || !second) continue;
    const a = pinNet(device.id, first[0]);
    const b = pinNet(device.id, second[0]);
    if (!a || !b || a === b) continue;
    for (const [signal, other] of [
      [a, b],
      [b, a],
    ] as const) {
      const rail = isTrueRailV2(ir, other);
      if (!rail || isTrueRailV2(ir, signal)) continue;
      const loads = loadsByNet.get(signal) ?? [];
      loads.push({
        id: device.id,
        signature: rail + ":" + device.symbolId,
        rail,
      });
      loadsByNet.set(signal, loads);
    }
  }
  for (const loads of loadsByNet.values())
    loads.sort((a, b) => a.signature.localeCompare(b.signature));

  return devices.flatMap((amp) => {
    if (!amp.channel || mirrored.has(amp.id) || ir.passSwitches.ids.has(amp.id))
      return [];
    const input = pinNet(amp.id, amp.channel.gate);
    const output = pinNet(amp.id, amp.channel.drain);
    const source = pinNet(amp.id, amp.channel.source);
    if (
      !input ||
      !output ||
      !source ||
      input === output ||
      source === output ||
      isTrueRailV2(ir, input) ||
      isTrueRailV2(ir, output)
    )
      return [];
    const loads = loadsByNet.get(output) ?? [];
    const sourceRail = isTrueRailV2(ir, source);
    // A shared drain is not a single-transistor stage output.
    if ((!loads.length && !sourceRail) || drivers.get(output) !== 1) return [];
    return [
      {
        id: amp.id,
        input,
        output,
        loads,
        signature: JSON.stringify([
          amp.symbolId,
          sourceRail,
          loads.map(({ signature }) => signature),
        ]),
      },
    ];
  });
}

function connectedGainStages(
  stages: readonly GainStage[],
  band: ReadonlySet<string>,
) {
  const groups: GainStage[][] = [];
  const pending = new Set(stages.filter(({ id }) => band.has(id)));
  for (const seed of pending) {
    pending.delete(seed);
    const group = [seed];
    for (const stage of group) {
      for (const peer of pending) {
        if (
          stage.signature !== peer.signature ||
          (stage.output !== peer.input && peer.output !== stage.input)
        )
          continue;
        group.push(peer);
        pending.delete(peer);
      }
    }
    if (group.length > 1) groups.push(group);
  }
  return groups;
}

/** Level matching stage rows together so a blocked load leaves its stage intact. */
export function alignCascadeRowsV2(
  ir: CompiledCircuitIR,
  placements: Map<string, Placement>,
  stages: readonly GainStage[],
  bands: readonly ReadonlySet<string>[],
): ReadonlySet<string> {
  const aligned = new Set<string>();
  const boxesAt = (moves: ReadonlyMap<string, Point>) =>
    [...placements].flatMap(([id, placement]) => {
      const device = ir.instances.get(id);
      const pose = device && poseOf(device, placement);
      return pose
        ? [
            {
              id,
              box: rectAt(pose.hitBounds, moves.get(id) ?? placement.position),
            },
          ]
        : [];
    });
  for (const group of bands.flatMap((band) =>
    connectedGainStages(stages, band),
  )) {
    const first = group[0];
    if (!first) continue;
    const rows = [
      { ids: group.map(({ id }) => id), rail: undefined },
      ...first.loads.map(({ rail }, index) => ({
        ids: group.flatMap(({ loads }) => loads[index]?.id ?? []),
        rail,
      })),
    ].map(({ ids, rail }) => ({
      rail,
      seats: ids.flatMap((id) => {
        const placement = placements.get(id);
        return placement ? [{ id, placement }] : [];
      }),
    }));
    const main = rows[0];
    if (!main || rows.some(({ seats }) => seats.length !== group.length))
      continue;
    const ids = rows.flatMap(({ seats }) => seats.map(({ id }) => id));
    if (new Set(ids).size !== ids.length) continue;

    // When an adjacent stage blocks a load, open clearance on the rail side
    // while keeping each row level and the gain-device row at its anchor.
    rows: for (const clearance of [
      0,
      ir.grid,
      2 * ir.grid,
      3 * ir.grid,
      4 * ir.grid,
    ]) {
      for (const [index, anchor] of main.seats.entries()) {
        const moves = new Map<string, Point>();
        const mainY = snapToGrid(anchor.placement.position.y, ir.grid);
        for (const { seats, rail } of rows) {
          const reference = seats[index];
          if (!reference) continue;
          const target = snapToGrid(reference.placement.position.y, ir.grid);
          const y =
            rail === "supply"
              ? Math.min(target, mainY - ir.grid) - clearance
              : rail === "ground"
                ? Math.max(target, mainY + ir.grid) + clearance
                : mainY;
          for (const {
            id,
            placement: { position },
          } of seats) {
            if (y !== position.y) moves.set(id, { x: position.x, y });
          }
        }
        if ([...moves.keys()].some((id) => ir.instances.get(id)?.fixed))
          continue;
        const boxes = boxesAt(moves);
        if (
          boxes.some(
            ({ id, box }) =>
              moves.has(id) &&
              boxes.some(
                (other) =>
                  id !== other.id && rectsOverlap(box, other.box, ir.grid),
              ),
          )
        )
          continue;
        for (const { seats } of rows) {
          for (const { id, placement } of seats) {
            const position = moves.get(id);
            if (position) placements.set(id, { ...placement, position });
          }
        }
        for (const id of ids) aligned.add(id);
        break rows;
      }
    }
  }
  return aligned;
}
