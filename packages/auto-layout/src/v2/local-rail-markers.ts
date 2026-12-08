import type { Point } from "@icm/model";
import { samePin } from "../pin-contacts.js";
import { compareIds } from "../recognize.js";
import type { Placement } from "../types.js";
import { rectAt, rectsOverlap } from "./placer-scoring.js";
import type {
  CompiledCircuitIR,
  CompiledNetV2,
  PoseOptionV2,
} from "./types.js";

type Terminal = CompiledNetV2["terminals"][number];
type Host = { terminal: Terminal; point: Point };

const distance = (a: Point, b: Point) =>
  Math.abs(a.x - b.x) + Math.abs(a.y - b.y);

export function canClusterRailMarkersV2(
  ir: CompiledCircuitIR,
  net: CompiledNetV2,
): boolean {
  if (net.policy !== "local-markers") return false;
  const markers = net.terminals.filter(
    (t) => ir.instances.get(t.instanceId)?.symbolId === net.markerSymbolId,
  );
  // Every marker needs a physical join. With fewer hosts than markers, use
  // the ordinary rail tree to preserve the authored terminals.
  return markers.length * 2 <= net.terminals.length;
}

export function placeLocalRailMarkersV2(
  ir: CompiledCircuitIR,
  placements: ReadonlyMap<string, Placement>,
  poseOf: (id: string) => PoseOptionV2,
  record: (id: string, point: Point, pose: PoseOptionV2) => void,
  isClear: (pose: PoseOptionV2, point: Point, pad: number) => boolean,
  clearSeat: (
    pose: PoseOptionV2,
    x: number,
    y: number,
    side: 1,
    pad: number,
  ) => Point,
  limits: { supplyMaxY: number; groundMinY: number },
): ReadonlyMap<string, Terminal[][]> {
  const result = new Map<string, Terminal[][]>();
  const grid = ir.grid;
  const nets = [...ir.nets.values()].filter((net) =>
    canClusterRailMarkersV2(ir, net),
  );
  if (!nets.length) return result;
  const axes = new Set(ir.stages.flatMap((s) => s.symmetry?.axis ?? []));
  const peers = new Map(
    ir.stages.flatMap((s) =>
      (s.symmetry?.pairs ?? []).flatMap(
        ([l, r]) =>
          [
            [l, r],
            [r, l],
          ] as const,
      ),
    ),
  );
  const contact = (t: Terminal) =>
    poseOf(t.instanceId).pinOffsets.get(t.pinName)!.contact;

  for (const net of nets) {
    const direction = net.markerSymbolId === "ground" ? 1 : -1;
    const markers: Terminal[] = [];
    const hosts: Host[] = [];
    for (const terminal of [...net.terminals].sort(
      (a, b) =>
        compareIds(a.instanceId, b.instanceId) ||
        compareIds(a.pinName, b.pinName),
    )) {
      if (
        ir.instances.get(terminal.instanceId)?.symbolId === net.markerSymbolId
      ) {
        markers.push(terminal);
        continue;
      }
      const origin = placements.get(terminal.instanceId)!.position;
      const offset = contact(terminal);
      hosts.push({
        terminal,
        point: { x: origin.x + offset.x, y: origin.y + offset.y },
      });
    }

    const remaining = new Set(hosts);
    const clusters: { terms: Terminal[]; point: Point }[] = [];
    const target = ({ point }: Host, marker: Terminal, step = 0): Point => {
      const offset = contact(marker);
      const y = point.y + direction * (2 + step) * grid - offset.y;
      const origin = {
        x: point.x - offset.x,
        y:
          direction > 0
            ? Math.max(y, limits.groundMinY + step * grid)
            : Math.min(y, limits.supplyMaxY - step * grid),
      };
      return {
        x: Math.round(origin.x / grid) * grid,
        y: Math.round(origin.y / grid) * grid,
      };
    };
    const join = (marker: Terminal, host: Host, origin: Point) => {
      const id = marker.instanceId;
      const offset = contact(marker);
      if (!placements.has(id)) record(id, origin, poseOf(id));
      clusters.push({
        terms: [marker, host.terminal],
        point: { x: origin.x + offset.x, y: origin.y + offset.y },
      });
      remaining.delete(host);
    };
    const closest = (point: Point) =>
      [...remaining].reduce((best, host) =>
        distance(host.point, point) < distance(best.point, point) ? host : best,
      );

    const movable = markers.filter((marker) => {
      const origin = placements.get(marker.instanceId)?.position;
      if (!origin) return true;
      const offset = contact(marker);
      join(
        marker,
        closest({ x: origin.x + offset.x, y: origin.y + offset.y }),
        origin,
      );
      return false;
    });
    const seat = (marker: Terminal, host: Host) => {
      const pose = poseOf(marker.instanceId);
      for (let step = 0; step <= 2; step++) {
        const point = target(host, marker, step);
        if (isClear(pose, point, 2)) return point;
      }
      const point = target(host, marker);
      return clearSeat(pose, point.x, point.y, 1, 2);
    };

    // A transform materializes drawn pin contacts as wires. Keep those
    // partners together so replay cannot bridge independent marker trees.
    const contacts =
      ir.frozenPinGroups.find((g) => g.netId === net.netId)?.contacts ?? [];
    for (let index = 0; index < movable.length;) {
      const marker = movable[index]!;
      const pair = contacts.find((pins) =>
        pins.some((pin) => samePin(pin, marker)),
      );
      const host =
        pair &&
        [...remaining].find((h) =>
          pair.some((pin) => samePin(pin, h.terminal)),
        );
      if (host) {
        join(marker, host, seat(marker, host));
        movable.splice(index, 1);
      } else {
        index++;
      }
    }

    for (const host of remaining) {
      if (!movable.length) break;
      if (!axes.has(host.terminal.instanceId)) continue;
      const marker = movable.shift()!;
      join(marker, host, seat(marker, host));
    }

    for (const host of remaining) {
      if (movable.length < 2) break;
      const peerId = peers.get(host.terminal.instanceId);
      const peer = [...remaining].find(
        (h) => h.terminal.instanceId === peerId && h.point.y === host.point.y,
      );
      if (!peer) continue;
      const [a, b] = movable;
      const aPose = poseOf(a!.instanceId);
      const bPose = poseOf(b!.instanceId);
      for (let step = 0; step <= 2; step++) {
        const p = target(host, a!, step);
        const q = target(peer, b!, step);
        if (!isClear(aPose, p, 2) || !isClear(bPose, q, 2)) continue;
        if (
          rectsOverlap(
            rectAt(aPose.hitBounds, p),
            rectAt(bPose.hitBounds, q),
            2,
          )
        )
          continue;
        join(a!, host, p);
        join(b!, peer, q);
        movable.splice(0, 2);
        break;
      }
    }

    for (const marker of movable) {
      const host = remaining.values().next().value!;
      join(marker, host, seat(marker, host));
    }
    for (const host of remaining) {
      const best = clusters.reduce((current, cluster) =>
        distance(cluster.point, host.point) <
        distance(current.point, host.point)
          ? cluster
          : current,
      );
      best.terms.push(host.terminal);
    }
    result.set(
      net.netId,
      clusters.map(({ terms }) => terms),
    );
  }
  return result;
}
