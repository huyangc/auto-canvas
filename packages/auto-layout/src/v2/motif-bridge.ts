import { orderColumnVertical } from "./placer-column-order.js";
import { compareIds } from "../recognize.js";
import { placementEscapeBoundsV2 } from "./placer-scoring.js";
import type { CompiledCircuitIR, StageNodeV2 } from "./types.js";

type BridgeContext = Pick<
  CompiledCircuitIR,
  "instances" | "logicalRoles" | "effectiveRails"
>;

export interface ClosedBridgeV2 {
  stage: StageNodeV2;
  poses: ReadonlyMap<string, number>;
}

/** Find disjoint K2,2 device graphs with two opposite driven junctions. */
export function closedBridgesV2(ir: BridgeContext): ClosedBridgeV2[] {
  const { byNet, pinNet } = ir.logicalRoles;
  const driven = new Set(ir.effectiveRails.keys());
  const owners = new Map<string, Set<string>>();
  const edges = new Map<string, Map<string, string[]>>();
  for (const inst of ir.instances.values()) {
    const pins = [...(inst.poses[0]?.pinOffsets ?? [])].filter(
      ([, p]) => p.visible,
    );
    const nets = pins.map(([name]) => pinNet(inst.id, name));
    for (const net of nets) {
      if (!net) continue;
      const connected = owners.get(net) ?? new Set();
      connected.add(inst.id);
      owners.set(net, connected);
      if (byNet.get(net) === "input" || inst.deviceClass === "voltage-source")
        driven.add(net);
    }
    const [a, b] = nets;
    if (
      inst.fixed ||
      nets.length !== 2 ||
      !a ||
      !b ||
      a === b ||
      !(
        inst.kind === "diode" ||
        inst.deviceClass === "resistor" ||
        inst.deviceClass === "switch"
      )
    )
      continue;
    for (const [from, to] of [
      [a, b],
      [b, a],
    ] as const) {
      const neighbors = edges.get(from) ?? new Map<string, string[]>();
      const devices = neighbors.get(to) ?? [];
      devices.push(inst.id);
      neighbors.set(to, devices);
      edges.set(from, neighbors);
    }
  }

  const used = new Set<string>();
  const bridges: ClosedBridgeV2[] = [];
  const role = (net: string) => ir.effectiveRails.get(net) ?? byNet.get(net);
  const loadOrder = (net: string) =>
    role(net) === "supply" ? -1 : role(net) === "ground" ? 1 : 0;
  const drives = [...driven]
    .filter((net) => edges.has(net) && byNet.get(net) !== "output")
    .sort(
      (a, b) =>
        Number(byNet.get(b) === "input") - Number(byNet.get(a) === "input") ||
        compareIds(a, b),
    );
  for (const [i, left] of drives.entries()) {
    const leftArm = edges.get(left)!;
    for (const right of drives.slice(i + 1)) {
      const rightArm = edges.get(right)!;
      const loads = [...leftArm.keys()]
        .filter(
          (net) =>
            leftArm.get(net)?.length === 1 &&
            rightArm.get(net)?.length === 1 &&
            (byNet.get(net) === "output" || owners.get(net)!.size > 2),
        )
        .sort((a, b) => loadOrder(a) - loadOrder(b) || compareIds(a, b));
      for (const [j, upper] of loads.entries()) {
        for (const lower of loads.slice(j + 1)) {
          const columns = [leftArm, rightArm].map((arm) => [
            arm.get(upper)![0]!,
            arm.get(lower)![0]!,
          ]);
          const memberIds = columns.flat();
          if (
            new Set(memberIds).size !== 4 ||
            memberIds.some((id) => used.has(id))
          )
            continue;
          const poses = new Map<string, number>();
          for (const members of columns) {
            for (const [row, id] of members.entries()) {
              const load = row === 0 ? upper : lower;
              const direction = row === 0 ? -1 : 1;
              const index = ir.instances
                .get(id)!
                .poses.findIndex((pose) =>
                  [...pose.pinOffsets]
                    .filter(([, p]) => p.visible)
                    .every(
                      ([name, p]) =>
                        p.outward.y ===
                        (pinNet(id, name) === load ? direction : -direction),
                    ),
                );
              if (index >= 0) poses.set(id, index);
            }
          }
          if (poses.size !== 4) continue;
          const id = `closed-bridge:${JSON.stringify(memberIds)}`;
          bridges.push({
            stage: {
              id,
              role: "passive",
              rank: 0,
              columns: columns.map((members, index) => ({
                id: `${id}:${index}`,
                members,
                role: "signal",
              })),
              symmetry: {
                id,
                pairs: [
                  [columns[0]![0]!, columns[1]![0]!],
                  [columns[0]![1]!, columns[1]![1]!],
                ],
                axis: [],
                defaultLeftPoseMirror: "none",
              },
              memberIds,
            },
            poses,
          });
          for (const member of memberIds) used.add(member);
        }
      }
    }
  }
  return bridges;
}

/** Shared origin and row pitch keep both columns aligned even with mixed symbols. */
export function bridgeRowOriginsV2(
  ir: CompiledCircuitIR,
  bridge: ClosedBridgeV2,
) {
  const rows = bridge.stage.symmetry!.pairs.map((pair) =>
    pair.map((id) => {
      const pose = ir.instances.get(id)!.poses[bridge.poses.get(id)!]!;
      return placementEscapeBoundsV2(pose, { x: 0, y: 0 });
    }),
  );
  const [upper, lower] = rows;
  const upperOrigin =
    -Math.floor(Math.min(...upper!.map((b) => b.y)) / ir.grid) * ir.grid;
  const pitch =
    Math.ceil(
      (Math.max(...upper!.map((b) => b.y + b.height)) -
        Math.min(...lower!.map((b) => b.y))) /
        ir.grid,
    ) * ir.grid;
  return [upperOrigin, upperOrigin + pitch + 3 * ir.grid];
}

const bridgeNetsByStage = new WeakMap<StageNodeV2, string[]>();

export function crossHalfBridgeNetsV2(
  ir: CompiledCircuitIR,
  stage: StageNodeV2,
): string[] {
  if (!stage.symmetry) return [];
  const cached = bridgeNetsByStage.get(stage);
  if (cached) return cached;
  const rows = new Map(
    stage.columns
      .filter((c) => c.members.length > 1)
      .flatMap((c) =>
        orderColumnVertical(ir, c.members).map((id, row) => [id, row] as const),
      ),
  );
  if (!rows.size) {
    bridgeNetsByStage.set(stage, []);
    return [];
  }
  const left = new Set(stage.symmetry.pairs.map(([l]) => l));
  const right = new Set(stage.symmetry.pairs.map(([, r]) => r));
  const bridges: string[] = [];
  for (const net of ir.nets.values()) {
    if (net.isRail || ir.stacks.some((stack) => stack.net === net.netId))
      continue;
    const owners = net.terminals
      .map((t) => t.instanceId)
      .filter((id) => rows.has(id));
    if (
      owners.some(
        (l) =>
          left.has(l) &&
          owners.some((r) => right.has(r) && rows.get(l) !== rows.get(r)),
      )
    )
      bridges.push(net.netId);
  }
  bridgeNetsByStage.set(stage, bridges);
  return bridges;
}
