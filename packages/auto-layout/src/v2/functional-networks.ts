import { length, terminals, type Graph, type Pin } from "./topology-graph.js";
import type { CompiledCircuitIR, CompiledInstanceV2 } from "./types.js";

type Parts = Graph["parts"];
type Check = (parts: Parts) => boolean;

function contact(parts: Parts, p: Pin) {
  return parts.get(p.id)?.pins.get(p.name);
}

// A straight, facing pair reads as one branch. Compare the two actual
// contacts, so that a whole branch can still turn around or rotate.
function facing(p: Pin, q: Pin) {
  const { x, y } = p.outward;
  return (
    x === -q.outward.x &&
    y === -q.outward.y &&
    ((p.y === q.y && (q.x - p.x) * x > 0) ||
      (p.x === q.x && (q.y - p.y) * y > 0))
  );
}

function series(a: Pin, b: Pin): Check {
  const inline = facing(a, b),
    span = length(a, b);
  return (parts) => {
    const p = contact(parts, a),
      q = contact(parts, b);
    return !!p && !!q && length(p, q) <= span && (!inline || facing(p, q));
  };
}

function beside(a: Pin, b: Pin, c: Pin, d: Pin) {
  return (
    (a.x === c.x && b.x === d.x && a.y === b.y && c.y === d.y) ||
    (a.y === c.y && b.y === d.y && a.x === b.x && c.x === d.x)
  );
}

function parallel(a: Pin, b: Pin, c: Pin, d: Pin): Check {
  const aligned = beside(a, b, c, d),
    span = length(a, b) + length(c, d);
  return (parts) => {
    const p = contact(parts, a),
      q = contact(parts, b),
      r = contact(parts, c),
      s = contact(parts, d);
    return (
      !!p &&
      !!q &&
      !!r &&
      !!s &&
      length(p, q) + length(r, s) <= span &&
      (!aligned || beside(p, q, r, s))
    );
  };
}

type Side = {
  p: Pin;
  far: Pin;
  other: string;
  passive: boolean;
  device: CompiledInstanceV2;
};

// A load and its driver can look like a matched row when the actual
// output column is split. Require a unique complementary pair on the
// signal, with both controls separate from the junction.
function outputColumn(
  ir: CompiledCircuitIR,
  sides: Side[],
  signal: string,
): Check | undefined {
  const channels = sides.filter((s) => s.device.channel);
  const [a, b] = channels;
  if (
    channels.length !== 2 ||
    !a ||
    !b ||
    a.device.kind !== b.device.kind ||
    !a.device.polarity ||
    !b.device.polarity ||
    a.device.polarity === b.device.polarity ||
    !facing(a.p, b.p)
  )
    return;
  const rail = (s: Side) => {
    const { channel } = s.device;
    if (
      !channel ||
      channel.drain !== s.p.name ||
      ir.passSwitches.ids.has(s.p.id)
    )
      return;
    const gate = ir.logicalRoles.pinNet(s.p.id, channel.gate);
    if (!gate || gate === signal || ir.effectiveRails.has(gate)) return;
    return ir.effectiveRails.get(s.other);
  };
  const left = rail(a),
    right = rail(b);
  if (!left || !right || left === right) return;
  return (parts) => {
    const p = contact(parts, a.p),
      q = contact(parts, b.p);
    return !!p && !!q && facing(p, q);
  };
}

// Use a physical signal tree for the common end. At the far end use
// logical identity so independent ground symbols still denote one rail.
// Sharing a supply alone never establishes a branch.
export function preserveNetworkGroups(
  ir: CompiledCircuitIR,
  graph: Graph,
  stop: () => boolean,
) {
  const checks: Check[] = [];
  for (const [tree, leads] of graph.trees) {
    if (stop()) return;
    const net = ir.nets.get(tree.netId);
    if (!net || net.isRail || ir.effectiveRails.has(net.logicalNetId)) continue;
    const pins = terminals(leads);
    const sides: Side[] = [];
    for (const p of pins) {
      const part = graph.parts.get(p.id);
      if (!part) continue;
      const { kind, channel } = part.instance;
      const passive = kind === "passive" && part.pins.size === 2;
      let far: Pin | undefined;
      if (passive) far = [...part.pins.values()].find((t) => t.name !== p.name);
      else if (channel) {
        if (p.name === channel.source) far = part.pins.get(channel.drain);
        if (p.name === channel.drain) far = part.pins.get(channel.source);
      }
      if (!far) continue;
      const other = ir.logicalRoles.pinNet(p.id, far.name);
      if (!other || other === net.logicalNetId) continue;
      sides.push({ p, far, other, passive, device: part.instance });
    }
    const output = outputColumn(ir, sides, net.logicalNetId);
    if (output) checks.push(output);
    const passives = sides.filter((s) => s.passive);
    const [a, b] = passives;
    // A two-terminal junction includes series RC. A tap can also serve
    // another input. Require like elements and two distinct outside nets
    // in that case. A bus with several possible pairs is ambiguous.
    if (
      passives.length === 2 &&
      a &&
      b &&
      a.p.id !== b.p.id &&
      a.other !== b.other &&
      (pins.length === 2 ||
        (a.device.deviceClass && a.device.deviceClass === b.device.deviceClass))
    )
      checks.push(series(a.p, b.p));
    const paired = new Set<Side>();
    for (const u of passives) {
      if (stop()) return;
      for (const v of sides) {
        if (u === v || u.p.id === v.p.id || u.other !== v.other) continue;
        if (paired.has(v)) continue;
        checks.push(parallel(u.p, v.p, u.far, v.far));
      }
      paired.add(u);
    }
  }
  return (parts: Parts) => checks.every((keeps) => keeps(parts));
}
