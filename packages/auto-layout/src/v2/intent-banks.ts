import type { CompiledCircuitIR } from "./types.js";
import { type Graph, type Pin, along, type Axis } from "./topology-graph.js";
import { offset } from "./topology-moves.js";
import { snapToGrid } from "./placer-scoring.js";

type Member = { id: string; near: string; far: string };
export type Bank = {
  bank: Member[];
  benefit: number;
  level: number;
  axis: Axis;
};

function contacts(parts: Graph["parts"], member: Member) {
  const item = parts.get(member.id);
  const a = item?.pins.get(member.near);
  const b = item?.pins.get(member.far);
  if (!a || !b) return;
  return { a, b };
}
function level(a: Pin, b: Pin, axis: Axis) {
  return (a[axis] + b[axis]) / 2;
}

// A common output is not enough. Use both nodes, keeping independent
// physical trees distinct unless the return is a named rail.
export function initialBanks(
  ir: CompiledCircuitIR,
  parts: Graph["parts"],
  stop: () => boolean,
) {
  const result: Bank[] = [];
  for (const net of ir.nets.values()) {
    if (stop()) return [];
    if (
      net.isRail ||
      ir.effectiveRails.has(net.logicalNetId) ||
      net.policy === "local-port-clusters"
    )
      continue;
    const groups = new Map<string, Member[]>();
    for (const { instanceId: id, pinName: near } of net.terminals) {
      const part = parts.get(id);
      if (!part) continue;
      const ch = part.instance.channel;
      const far = ch
        ? near === ch.source
          ? ch.drain
          : near === ch.drain
            ? ch.source
            : undefined
        : ir.nonPolarPassiveIds.has(id) && part.pins.size === 2
          ? [...part.pins.keys()].find((k) => k !== near)
          : undefined;
      if (!far) continue;
      const logical = ir.logicalRoles.pinNet(id, far);
      const other = ir.roles.pinNet(id, far);
      if (!logical || !other || logical === net.logicalNetId) continue;
      const rail = ir.effectiveRails.has(logical);
      if (
        !rail &&
        (net.netId >= other ||
          ir.nets.get(other)?.policy === "local-port-clusters")
      )
        continue;
      const key = JSON.stringify([!!ch, rail, rail ? logical : other]);
      const group = groups.get(key) ?? [];
      groups.set(key, group);
      group.push({ id, near, far });
    }
    for (const bank of groups.values()) {
      if (bank.length < 2 || bank.length > 8) continue;
      const taps = bank.map((m) => contacts(parts, m));
      const first = taps[0];
      if (!first) continue;
      const axis = first.a.x === first.b.x ? "y" : "x";
      const levels = taps.flatMap((t) => (t ? [level(t.a, t.b, axis)] : []));
      if (levels.length !== bank.length) continue;
      result.push({
        bank,
        axis,
        level: snapToGrid(
          levels.reduce((a, b) => a + b, 0) / levels.length,
          ir.grid,
        ),
        benefit: 16,
      });
    }
  }
  return result;
}
export function* bankPlacements(g: Graph, { bank, axis, level: seat }: Bank) {
  const positions = new Map<string, number>();
  let sign: number | undefined;
  for (const m of bank) {
    const t = contacts(g.parts, m);
    if (!t) return;
    const d = Math.sign(t.a[axis] - t.b[axis]);
    if (!d || (sign !== undefined && sign !== d)) return;
    sign = d;
    positions.set(m.id, level(t.a, t.b, axis));
  }
  const levels = new Set(positions.values());
  if (levels.size < 2) return;
  levels.add(seat);
  for (const to of levels) {
    const changes = [...positions].flatMap(([id, p]) =>
      p === to ? [] : [offset(g, id, along(axis, to - p))],
    );
    if (changes.length) yield changes;
  }
}

// On a local supply, a centred T can put a marker and one load
// opposite one another, with a second load on the stem. It is safe
// to replace this particular symmetry by a real load row only when
// both ends of those two elements become aligned on the same nets.
export function railAttachment(g: Graph, stem: Pin, a: Pin, b: Pin) {
  const isPower = (p: Pin) => {
    const kind = g.parts.get(p.id)?.instance.kind;
    return kind === "ground" || kind === "vdd";
  };
  const arm = isPower(a) ? b : isPower(b) ? a : stem;
  if (arm.id === stem.id) return;
  function member(p: Pin) {
    const part = g.parts.get(p.id);
    if (part?.instance.kind !== "passive" || part.pins.size !== 2) return;
    const far = [...part.pins.values()].find((t) => t !== p);
    const tree =
      far &&
      g.incident.get(p.id)?.find((l) => l.a === far || l.b === far)?.tree;
    if (far && tree) return { far, tree };
  }
  const s = member(stem),
    r = member(arm);
  if (!s || !r || s.tree !== r.tree) return;
  const first = s.far,
    second = r.far;
  function aligned(graph: Graph) {
    const position = (p: Pin) => graph.parts.get(p.id)?.pins.get(p.name);
    const x = position(stem),
      y = position(arm),
      u = position(first),
      v = position(second);
    return (
      !!x &&
      !!y &&
      !!u &&
      !!v &&
      ((x.y === y.y && u.y === v.y && x.x === u.x && y.x === v.x) ||
        (x.x === y.x && u.x === v.x && x.y === u.y && y.y === v.y))
    );
  }
  return aligned(g) ? undefined : { aligned, loads: [first, second] };
}
