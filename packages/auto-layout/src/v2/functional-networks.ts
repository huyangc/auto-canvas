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
  retainSpan: boolean,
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
    (!retainSpan && !facing(a.p, b.p))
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
  if (retainSpan) {
    const together = series(a.p, b.p);
    // A shorter total span can still widen a lateral offset. When
    // the channels are perpendicular, each drain defines its own axis.
    const offset = (p: Pin, q: Pin) =>
      Math.abs(p.outward.y ? p.x - q.x : p.y - q.y);
    const leftOffset = offset(a.p, b.p),
      rightOffset = offset(b.p, a.p);
    return (parts) => {
      const p = contact(parts, a.p),
        q = contact(parts, b.p);
      return (
        !!p &&
        !!q &&
        offset(p, q) <= leftOffset &&
        offset(q, p) <= rightOffset &&
        together(parts)
      );
    };
  }
  return (parts) => {
    const p = contact(parts, a.p),
      q = contact(parts, b.p);
    return !!p && !!q && facing(p, q);
  };
}

// A passive return between a block's own output and input is one path.
// A staggered load or input arm on an end of that path is not part of
// the path just because it has the same device class as the last element.
function localReturns(ir: CompiledCircuitIR, stop: () => boolean) {
  type ReturnPath = { owner: string; input: string; output: string };
  const paths = new Map<string, ReturnPath>();
  for (const m of ir.feedbackModules) {
    if (stop()) return;
    if (
      m.kind !== "two-port-bridge" ||
      m.memberIds.length < 2 ||
      m.netA === m.netB ||
      ir.effectiveRails.has(m.netA) ||
      ir.effectiveRails.has(m.netB)
    )
      continue;
    // Do not decide which block owns a shared or shorted return by iteration order.
    let path: ReturnPath | undefined;
    for (const device of ir.instances.values()) {
      if (stop()) return;
      if (device.kind !== "block") continue;
      const inputs: string[] = [],
        outputs: string[] = [];
      for (const [name, pin] of device.poses[0]?.pinOffsets ?? []) {
        const net = ir.logicalRoles.pinNet(device.id, name);
        if (!pin.visible || (net !== m.netA && net !== m.netB)) continue;
        if (pin.role.includes("input")) inputs.push(net);
        if (pin.role.includes("output")) outputs.push(net);
      }
      const input = inputs[0],
        output = outputs[0];
      if (!input || !output) continue;
      if (
        path ||
        inputs.length !== 1 ||
        outputs.length !== 1 ||
        input === output
      ) {
        path = undefined;
        break;
      }
      path = { owner: device.id, input, output };
    }
    if (path) for (const id of m.memberIds) paths.set(id, path);
  }
  return paths;
}

export type NetworkPhase = "checked" | "guide" | "intent";

// Use a physical signal tree for the common end. At the far end use
// logical identity so independent ground symbols still denote one rail.
// Sharing a supply alone never establishes a branch.
export function preserveNetworkGroups(
  ir: CompiledCircuitIR,
  graph: Graph,
  stop: () => boolean,
  phase: NetworkPhase,
) {
  const returns = localReturns(ir, stop);
  if (!returns) return;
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
    const output = outputColumn(
      ir,
      sides,
      net.logicalNetId,
      phase === "intent",
    );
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
    ) {
      const left = returns.get(a.p.id),
        right = returns.get(b.p.id);
      // An unfinished guide can rotate or unfold a return as a unit.
      // Its internal series link is checked again against the verified
      // drawing after emission, never against an accidental guide pose.
      const internal =
        phase === "guide" && pins.length === 2 && left && left === right;
      const path = left ?? right;
      const external = left ? b : a;
      const node = net.logicalNetId;
      // Keep a sensed divider tied to a rail and any established axis.
      // An output is driven, so its shunt need not follow the return.
      const differentArms =
        pins.length > 2 &&
        path &&
        (!left || !right) &&
        pins.some((p) => p.id === path.owner) &&
        (path.output === node ||
          (path.input === node && !ir.effectiveRails.has(external.other))) &&
        !facing(a.p, b.p);
      if (!internal && !differentArms) checks.push(series(a.p, b.p));
    }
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
