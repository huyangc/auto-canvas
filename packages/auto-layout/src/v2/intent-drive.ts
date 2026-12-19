import type { Point } from "@icm/model";
import type { CompiledCircuitIR } from "./types.js";
import { type Change, at, offset } from "./topology-moves.js";
import {
  type Graph,
  type Pin,
  along,
  add,
  difference,
  from,
  terminals,
} from "./topology-graph.js";
// Recognize by pin roles on a single three-terminal signal tree.
export function driveBranch(graph: Graph, pins: Pin[]) {
  if (pins.length !== 3) return;
  const part = (p: Pin) => graph.parts.get(p.id);
  const role = (p: Pin) => part(p)?.pose.pinOffsets.get(p.name)?.role;
  const driver = pins.find((p) => role(p)?.includes("output"));
  const load = pins.find(
    (p) =>
      part(p)?.instance.channel?.gate === p.name || role(p)?.includes("input"),
  );
  const branch = pins.find((p) => part(p)?.instance.kind === "passive");
  if (
    driver &&
    load &&
    branch &&
    new Set([driver.id, load.id, branch.id]).size === 3
  )
    return { driver, load, branch };
}

// The block output and the next stage's control are the through
// connection. A passive bridge can attach at their centre and reach
// the neighbouring tree on another level.
export function* driveTaps(
  ir: CompiledCircuitIR,
  g: Graph,
  pins: Pin[],
  taps: Point[],
  stop: () => boolean,
) {
  const [tap] = taps;
  if (!tap || pins.length !== 3 || taps.length !== 1) return;
  const drive = driveBranch(g, pins);
  if (!drive) return;
  const { driver, load, branch } = drive;
  const link = g.parts.get(branch.id);
  if (!link || !ir.nonPolarPassiveIds.has(link.instance.id)) return;
  const far = [...link.pins.values()].find((p) => p !== branch);
  if (!far) return;
  const path = g.incident
    .get(link.instance.id)
    ?.find((e) => e.a === far || e.b === far);
  if (!path) return;
  const net = ir.nets.get(path.tree.netId);
  if (!net || net.isRail || ir.effectiveRails.has(net.logicalNetId)) return;
  const target = from(path, link.instance.id).end;
  const { x: dir } = driver.outward;
  if (!dir || dir !== -load.outward.x) return;
  const grid = ir.grid;
  const hosts = [
    target,
    ...terminals(g.trees.get(path.tree) ?? []).filter(
      (p) => p !== target && p !== far,
    ),
  ].slice(0, 5);
  for (const pose of link.instance.poses) {
    if (stop()) return;
    const near = pose.pinOffsets.get(branch.name),
      remote = pose.pinOffsets.get(far.name);
    if (near?.outward.x !== -dir || remote?.outward.x !== dir) continue;
    for (const p of hosts) {
      const vertical = Math.sign(p.y - load.y) || 1;
      for (const shift of [0, 1, 2, -1, -2, 3]) {
        if (stop()) return;
        const level = load.y - vertical * grid * shift;
        for (const y of new Set([p.y, far.y, p.y - grid, p.y + grid]))
          for (const separation of [1, 2, 3, 0]) {
            if (stop()) return;
            const end = { x: p.x - dir * grid * separation, y };
            const position = difference(end, remote.contact);
            const anchor = add(position, near.contact);
            const room = (load.x - anchor.x) * dir;
            if (room < grid || Math.abs(anchor.y - level) < grid) continue;
            const xs = new Set([
              anchor.x - room * dir,
              driver.x,
              anchor.x - 2 * dir * grid,
            ]);
            for (const x of xs) {
              if ((anchor.x - x) * dir < grid) continue;
              const delta = difference({ x, y: level }, driver);
              const change: Change[] = [
                offset(g, driver.id, delta),
                at(branch.id, position, pose),
                { tap, at: { x: anchor.x, y: level } },
              ];
              if (shift)
                change.push(offset(g, load.id, along("y", level - load.y)));
              yield change;
              if (!target.outward && y !== target.y && target.x === p.x)
                yield [...change, { tap: target.id, at: { x: target.x, y } }];
            }
          }
      }
    }
  }
}

function* tapSpine(
  ir: CompiledCircuitIR,
  g: Graph,
  p: Pin,
  q: Pin,
  tap: Point,
  receiver: Pin,
  stop: () => boolean,
) {
  const grid = ir.grid;
  const side = (p: Pin) => {
    const host = g.parts.get(p.id);
    if (!host || host.pins.size !== 2) return;
    const far = [...host.pins.values()].find((t) => t !== p);
    if (!far) return;
    const edge = g.incident.get(p.id)?.find((l) => l.a === far || l.b === far);
    if (!edge) return;
    const n = ir.nets.get(edge.tree.netId);
    if (!n) return;
    const end = from(edge, p.id).end;
    const rail = ir.effectiveRails.get(n.logicalNetId);
    const targets = [
      end,
      ...terminals(g.trees.get(edge.tree) ?? []).filter(
        (s) => s !== end && s !== far,
      ),
    ].slice(0, 5);
    return { p, host, far, targets, end, rail };
  };
  const a = side(p),
    b = side(q);
  if (!a || !b || a.rail === b.rail) return;
  const [up, down] =
    a.rail === "ground" || b.rail === "supply" ? [b, a] : [a, b];
  const place = (arm: typeof up, dir: number) => {
    for (const pose of [arm.host.pose, ...arm.host.instance.poses]) {
      const near = pose.pinOffsets.get(arm.p.name),
        far = pose.pinOffsets.get(arm.far.name);
      if (!near || !far || near.outward.y !== dir || far.outward.y !== -dir)
        continue;
      const h = Math.abs(far.contact.y - near.contact.y);
      return {
        h,
        make: (t: Point, gap: number) =>
          at(
            arm.p.id,
            difference({ x: t.x, y: t.y - dir * gap * grid }, near.contact),
            pose,
          ),
      };
    }
  };
  const upper = place(up, 1),
    lower = place(down, -1);
  if (!upper || !lower) return;
  const xs = new Set([up.p.x, down.p.x, tap.x]);
  for (const side of [up, down])
    if (!side.rail) for (const t of side.targets) xs.add(t.x);
  for (const before of [1, 2])
    for (const after of [1, 2]) {
      const ys = new Set([
        tap.y,
        receiver.y,
        up.p.y + grid * before,
        down.p.y - grid * after,
      ]);
      for (const gap of [1, 2, 3]) {
        if (!up.rail) ys.add(up.end.y + upper.h + grid * (gap + before));
        if (!down.rail) ys.add(down.end.y - lower.h - grid * (gap + after));
      }
      for (const x of xs)
        for (const y of ys) {
          if (stop()) return;
          const centre = { x, y };
          const move: Change[] = [
            upper.make(centre, before),
            lower.make(centre, after),
            { tap, at: centre },
          ];
          yield move;
          if (
            y !== receiver.y &&
            Math.abs(y - receiver.y) <= 10 * grid &&
            receiver.outward.x
          ) {
            yield [...move, offset(g, receiver.id, along("y", y - receiver.y))];
          }
        }
    }
}

// A high impedance sample does not interrupt a divider. Start
// with the rail arm attached to the signal arm at the common tap.
// The sense receiver and its input marker can travel with the tap.
export function* sampleTaps(
  ir: CompiledCircuitIR,
  g: Graph,
  pins: Pin[],
  taps: Point[],
  stop: () => boolean,
) {
  const [tap] = taps;
  if (!tap || taps.length !== 1 || pins.length !== 3) return;
  const arms = pins.filter((p) => ir.nonPolarPassiveIds.has(p.id));
  const [p, q] = arms;
  const receiver = pins.find((t) => !arms.includes(t));
  if (!p || !q || !receiver) return;
  const host = g.parts.get(receiver.id);
  const sense = host?.pose.pinOffsets.get(receiver.name);
  if (
    !host ||
    !(
      sense?.role.includes("input") ||
      host.instance.channel?.gate === receiver.name
    )
  )
    return;
  const a = g.parts.get(p.id),
    b = g.parts.get(q.id);
  if (!a || !b || a.instance.deviceClass !== b.instance.deviceClass) return;
  yield* tapSpine(ir, g, p, q, tap, receiver, stop);
  const rail = (i: Pin) => {
    const pins = g.parts.get(i.id)?.pins;
    const out = pins && [...pins.values()].find((t) => t !== i);
    return (
      out && ir.effectiveRails.has(ir.logicalRoles.pinNet(i.id, out.name) ?? "")
    );
  };
  for (const [anchor, loose] of [
    [p, q],
    [q, p],
  ] as const) {
    if (!rail(loose)) continue;
    const leg = g.parts.get(loose.id);
    if (!leg) continue;
    const axis = anchor.outward.x ? "x" : "y",
      cross = axis === "x" ? "y" : "x";
    const dir = anchor.outward[axis];
    const ds = Math.sign(anchor[cross] - receiver[cross]);
    for (const pose of leg.instance.poses) {
      const contact = pose.pinOffsets.get(loose.name);
      if (!contact || contact.outward[axis] !== -dir) continue;
      for (const step of [1, 2, 3]) {
        const meeting = add(anchor, along(axis, dir * ir.grid * step));
        const target = add(meeting, along(axis, dir * ir.grid));
        const pos = difference(target, contact.contact);
        for (const shift of [0, 1, 2, 3]) {
          const base: Change[] = [
            at(loose.id, pos, pose),
            { tap, at: meeting },
          ];
          if (shift)
            base.push(
              offset(g, receiver.id, along(cross, ds * ir.grid * shift)),
            );
          yield base;
        }
      }
    }
  }
}
