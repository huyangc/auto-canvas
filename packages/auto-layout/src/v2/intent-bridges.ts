import type { CompiledCircuitIR } from "./types.js";
import type { Graph, Pin } from "./topology-graph.js";
import { add, difference, from } from "./topology-graph.js";
import { at } from "./topology-moves.js";

export type BridgePlacement = {
  bridge: string;
  near: string;
  far: string;
  owner: string;
  input: string;
  output: string;
  level: number;
  grid: number;
  benefit: number;
};
// A return goes to the same gain device on both sides. Check the
// base trees before associating it with the input and output pins.
export function initialBridges(
  ir: CompiledCircuitIR,
  parts: Graph["parts"],
  stop: () => boolean,
) {
  const result: BridgePlacement[] = [];
  for (const id of ir.nonPolarPassiveIds) {
    if (stop()) return [];
    const part = parts.get(id);
    if (!part || part.pins.size !== 2) continue;
    const [first, second] = part.pins.values();
    if (!first || !second) continue;
    const netOf = (p: Pin) => {
      const n = ir.roles.pinNet(p.id, p.name);
      const net = n ? ir.nets.get(n) : undefined;
      return !net ||
        net.isRail ||
        ir.effectiveRails.has(net.logicalNetId) ||
        net.policy === "local-port-clusters"
        ? undefined
        : net;
    };
    for (const [a, b] of [
      [first, second],
      [second, first],
    ] as const) {
      const near = netOf(a),
        far = netOf(b);
      if (!near || !far || near.logicalNetId === far.logicalNetId) continue;
      const candidates = near.terminals.filter((t) => {
        const device = ir.instances.get(t.instanceId);
        return device?.channel
          ? t.pinName === device.channel.gate
          : t.role.includes("input");
      });
      const [input] = candidates;
      if (
        !input ||
        candidates.length !== 1 ||
        ir.passSwitches.ids.has(input.instanceId)
      )
        continue;
      const owner = parts.get(input.instanceId);
      if (!owner) continue;
      const ch = owner.instance.channel;
      const outputs = far.terminals.filter(
        (t) =>
          t.instanceId === input.instanceId &&
          (ch ? ch.drain === t.pinName : t.role.includes("output")),
      );
      const [output] = outputs;
      if (!output || outputs.length !== 1) continue;
      const p = owner.pins.get(input.pinName),
        q = owner.pins.get(output.pinName);
      if (!p || !q || !p.outward.x) continue;
      if (p.x === q.x) continue;
      result.push({
        bridge: id,
        near: a.name,
        far: b.name,
        owner: p.id,
        input: p.name,
        output: q.name,
        level: b.y - q.y,
        grid: ir.grid,
        benefit: 18,
      });
    }
  }
  return result;
}
export function* bridgePlacements(g: Graph, m: BridgePlacement) {
  const { grid } = m;
  const part = g.parts.get(m.bridge),
    host = g.parts.get(m.owner);
  const a = part?.pins.get(m.near),
    b = part?.pins.get(m.far),
    p = host?.pins.get(m.input),
    q = host?.pins.get(m.output);
  if (!part || !host || !a || !b || !p || !q) return;
  const dir = Math.sign(q.x - p.x);
  if (!dir) return;
  const levels = new Set([q.y, q.y + m.level, a.y, b.y]);
  const levelsAt = (pin: Pin) => {
    const xs = new Set([pin.x]);
    for (const l of g.incident.get(pin.id) ?? []) {
      if (l.a !== pin && l.b !== pin) continue;
      const { end, line } = from(l, pin.id);
      xs.add(end.x);
      levels.add(end.y);
      for (const point of line.slice(1, -1)) {
        xs.add(point.x);
        levels.add(point.y);
      }
    }
    return xs;
  };
  const left = levelsAt(a),
    right = levelsAt(b);
  for (const d of [1, 2, 3, 4]) {
    left.add(p.x - dir * d * grid);
    right.add(q.x + dir * grid * d);
    levels.add(q.y + d * grid);
    levels.add(q.y - d * grid);
    if (q.outward.y) levels.add(q.y + q.outward.y * grid * (4 + d));
  }
  for (const pose of [part.pose, ...part.instance.poses]) {
    const first = pose.pinOffsets.get(a.name),
      second = pose.pinOffsets.get(b.name);
    if (first?.outward.x !== -dir || second?.outward.x !== dir) continue;
    const width = second.contact.x - first.contact.x;
    for (const x of left) right.add(x + width);
    right.add(q.x);
    for (const y of levels)
      for (const x of right) {
        const position = difference({ x, y }, second.contact);
        if (
          dir * (x - p.x) < 0 ||
          dir * (x - q.x) > Math.abs(width) * 2 ||
          Math.abs(y - p.y) > 14 * grid
        )
          continue;
        const firstAt = add(position, first.contact);
        if (firstAt.y !== y) continue;
        yield [at(a.id, position, pose)];
      }
    break;
  }
}
