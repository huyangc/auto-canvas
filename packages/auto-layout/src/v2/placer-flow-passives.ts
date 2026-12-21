import { twoTerminalNetPairKeyV2 } from "./motif-passives.js";
import type { Body, End, Tree } from "./placer-flow-contacts.js";
import { isTrueRailV2 } from "./placement-rails.js";
import type {
  CompiledCircuitIR,
  CompiledNetV2,
  PoseOptionV2,
} from "./types.js";

interface ReturnPath {
  netA: string;
  netB: string;
  memberIds: string[];
}

// The compiler recognizes a feedback module by logical net name. Walk
// its arms only through physical internal connections, stopping at each
// port. Two arms can share just one end or neither end on the drawing.
export function physicalReturns(ir: CompiledCircuitIR): ReturnPath[] {
  if (!ir.feedbackModules.length) return [];
  const incident = new Map<string, CompiledNetV2[]>();
  for (const net of ir.nets.values()) {
    for (const { instanceId } of net.terminals) {
      const nets = incident.get(instanceId) ?? [];
      nets.push(net);
      incident.set(instanceId, nets);
    }
  }
  const paths = new Map<string, ReturnPath>();
  for (const module of ir.feedbackModules) {
    const remaining = new Set(module.memberIds);
    const visited = new Set<CompiledNetV2>();
    for (const id of module.memberIds) {
      if (!remaining.delete(id)) continue;
      const arm = [id];
      const a = new Set<string>(),
        b = new Set<string>();
      for (const member of arm) {
        for (const net of incident.get(member) ?? []) {
          if (net.logicalNetId === module.netA) a.add(net.netId);
          else if (net.logicalNetId === module.netB) b.add(net.netId);
          else if (!visited.has(net)) {
            visited.add(net);
            for (const { instanceId } of net.terminals)
              if (remaining.delete(instanceId)) arm.push(instanceId);
          }
        }
      }
      // Never infer a wire between disconnected or ambiguous branches.
      if (a.size !== 1 || b.size !== 1) continue;
      const netA = [...a][0]!,
        netB = [...b][0]!;
      const key = twoTerminalNetPairKeyV2([netA, netB]);
      if (!key) continue;
      const path = paths.get(key);
      if (path) path.memberIds.push(...arm);
      else paths.set(key, { netA, netB, memberIds: arm });
    }
  }
  return [...paths.values()];
}

function pin(end: End) {
  return end.body.pose.pinOffsets.get(end.name)!;
}

// Identify a shunt by the function of its other end. A shared supply
// does not by itself make two passives corresponding loads.
function loadOwner(tree: Tree) {
  const peers = tree.ends.filter((end) => {
    const { body, name } = end;
    const { channel, kind } = body.device;
    return channel
      ? name === channel.drain || name === channel.source
      : kind === "block" && pin(end).role.includes("output");
  });
  if (peers.length !== 1) return;
  const { body, name } = peers[0]!;
  const { channel, deviceClass, kind } = body.device;
  const role = !channel
    ? "output"
    : name === channel.drain
      ? "drain"
      : "source";
  return { body, key: [deviceClass ?? kind, role].join("/") };
}

type Bridge = {
  input: End;
  output: End;
  arm: Body;
  pose: PoseOptionV2;
};

// Associate the two ends of a return with a single block. Either
// terminal of a nonpolar part can be on the input side.
function feedbackArm(arm: Body, ends: { name: string; tree: Tree }[]) {
  const owners: Bridge[] = [];
  for (const [i, start] of ends.entries()) {
    const finish = ends[1 - i]!;
    for (const input of start.tree.ends) {
      if (
        input.body.device.kind !== "block" ||
        !pin(input).role.includes("input")
      )
        continue;
      for (const output of finish.tree.ends) {
        if (input.body !== output.body || !pin(output).role.includes("output"))
          continue;
        const side = pin(input).outward.x;
        if (
          !side ||
          pin(output).outward.x !== -side ||
          (pin(input).contact.x - pin(output).contact.x) * side <= 0
        )
          return;
        const faces = (q: PoseOptionV2) =>
          q.pinOffsets.get(start.name)?.outward.x === side &&
          q.pinOffsets.get(finish.name)?.outward.x === -side;
        const pose = faces(arm.pose) ? arm.pose : arm.device.poses.find(faces);
        if (!pose) return;
        owners.push({ input, output, arm, pose });
      }
    }
  }
  if (owners.length === 1) return owners[0];
}

// Match both physical trees. Signals with the same logical name
// can belong to different stages. A gate on either tree does not
// count as a channel endpoint.
function railLoadGroups(ir: CompiledCircuitIR, trees: Tree[]) {
  const rails = new Map<Body, { key: string; signalPin?: string }>();
  for (const [index, tree] of trees.entries()) {
    if (!tree.rail) continue;
    for (const { body, name } of tree.ends) {
      const { id, channel, kind, polarity } = body.device;
      if (channel && polarity && !ir.passSwitches.ids.has(id)) {
        if (name !== channel.source && name !== channel.drain) continue;
        const source = name === channel.source;
        rails.set(body, {
          key: [index, kind, polarity, source].join("/"),
          signalPin: source ? channel.drain : channel.source,
        });
      } else if (ir.nonPolarPassiveIds.has(id)) {
        rails.set(body, { key: index + "/passive" });
      }
    }
  }
  const rows: End[][] = [];
  for (const tree of trees) {
    if (tree.rail) continue;
    const loads = new Map<string, End[]>();
    for (const end of tree.ends) {
      const rail = rails.get(end.body);
      if (!rail || (rail.signalPin && rail.signalPin !== end.name)) continue;
      const row = loads.get(rail.key) ?? [];
      row.push(end);
      loads.set(rail.key, row);
    }
    for (const row of loads.values()) {
      if (row.length >= 2)
        rows.push(row.sort((a, b) => a.body.home.x - b.body.home.x));
    }
  }
  return rows;
}

// Electrical membership is stable, but a free load can turn during
// compact search. Align only the contacts still facing the same way.
function railLoadRows(groups: End[][]) {
  const rows: End[][] = [];
  for (const group of groups) {
    for (const side of [-1, 1]) {
      const row = group.filter((end) => pin(end).outward.y === side);
      if (row.length >= 2) rows.push(row);
    }
  }
  return rows;
}

// A complete row already expresses one bank on two physical trees.
// A subset can block the remaining arms from joining the row if it
// is locked before the solver has a chance to turn or space them.
function intactShunts(groups: End[][], grid: number) {
  const rows: Body[][] = [];
  const height = (end: End) => end.body.home.y + pin(end).contact.y / grid;
  for (const group of groups) {
    const first = group[0];
    if (!first || first.body.device.kind !== "passive") continue;
    const side = pin(first).outward.y;
    const level = height(first);
    if (
      side &&
      group.every((end) => pin(end).outward.y === side && height(end) === level)
    )
      rows.push(group.map((e) => e.body));
  }
  return rows;
}

// A shunt may have its own copy of the supply symbol. Its signal end
// still has to share a real wire with one identifiable driver. Keep
// this an optional pose of the group, never a permanent constraint.
function localLoads(ir: CompiledCircuitIR, trees: Tree[]) {
  const shunts = new Map<Body, string>();
  for (const tree of trees) {
    if (
      !tree.rail ||
      tree.ends.length !== 2 ||
      !tree.ends.some((e) => e.body.rail)
    )
      continue;
    for (const { body, name } of tree.ends) {
      const { id } = body.device;
      if (!ir.nonPolarPassiveIds.has(id)) continue;
      const net = ir.logicalRoles.pinNet(id, name);
      if (net) shunts.set(body, net);
    }
  }
  const loads: [Body, Body][] = [];
  if (!shunts.size) return loads;
  for (const tree of trees) {
    if (tree.rail) continue;
    // A source may be powered through a label without a drawn rail.
    const drivers = tree.ends.flatMap(({ body, name }) => {
      const { id, channel } = body.device;
      if (!channel || name !== channel.drain || ir.passSwitches.ids.has(id))
        return [];
      return [{ body, supply: ir.logicalRoles.pinNet(id, channel.source) }];
    });
    for (const { body } of tree.ends) {
      const net = shunts.get(body);
      if (!net) continue;
      const hosts = drivers.filter((d) => d.supply === net);
      const host = hosts[0];
      if (host && hosts.length === 1) loads.push([host.body, body]);
    }
  }
  return loads;
}

export function passivePatterns(
  ir: CompiledCircuitIR,
  trees: Tree[],
  banks: string[][],
) {
  const signals = new Map<Body, { name: string; tree: Tree }[]>();
  for (const tree of trees) {
    if (tree.rail) continue;
    for (const { body, name } of tree.ends) {
      const d = body.device;
      if (
        d.kind !== "passive" ||
        body.paired ||
        body.pose.pinOffsets.size !== 2 ||
        !ir.nonPolarPassiveIds.has(d.id)
      )
        continue;
      const ends = signals.get(body) ?? [];
      ends.push({ name, tree });
      signals.set(body, ends);
    }
  }
  const shunts: End[][] = [];
  for (const tree of trees) {
    if (!tree.rail) continue;
    const rows = new Map<string, { end: End; net: string; owner: Body }[]>();
    for (const end of tree.ends) {
      const { body } = end;
      const y = pin(end).outward.y;
      const taps = signals.get(body);
      if (!y || taps?.length !== 1) continue;
      const tap = taps[0]!;
      const owner = loadOwner(tap.tree);
      const net = ir.logicalRoles.pinNet(body.device.id, tap.name);
      if (
        !owner ||
        ir.passSwitches.ids.has(owner.body.device.id) ||
        !net ||
        isTrueRailV2(ir, net)
      )
        continue;
      const key = [body.device.deviceClass, y, owner.key].join("/");
      const row = rows.get(key) ?? [];
      row.push({ end, net, owner: owner.body });
      rows.set(key, row);
    }
    for (const row of rows.values()) {
      if (
        row.length < 2 ||
        new Set(row.map((p) => p.net)).size !== row.length ||
        new Set(row.map((p) => p.owner)).size !== row.length
      )
        continue;
      shunts.push(row.map((p) => p.end));
    }
  }
  let bridges: Bridge[] = [];
  for (const [body, ends] of signals) {
    const kind = body.device.deviceClass;
    if (
      ends.length !== 2 ||
      ends[0]!.tree === ends[1]!.tree ||
      (kind !== "resistor" && kind !== "capacitor")
    )
      continue;
    const bridge = feedbackArm(body, ends);
    if (bridge) bridges.push(bridge);
  }
  // Face a return toward its block only if every parallel arm can
  // participate on the same block. Identical logical net names can
  // occur on separate physical trees at different blocks.
  for (const ids of banks) {
    const members = bridges.filter(({ arm }) => ids.includes(arm.device.id));
    const owner = members[0]?.input.body;
    if (
      members.length !== ids.length ||
      members.some((arm) => arm.input.body !== owner)
    )
      bridges = bridges.filter((b) => !members.includes(b));
  }
  // A single local return needs no coordination between stages.
  if (new Set(bridges.map((b) => b.input.body)).size < 2) bridges.length = 0;
  const loadGroups = railLoadGroups(ir, trees);
  const originalRows = railLoadRows(loadGroups);
  return {
    shunts,
    bridges,
    intactShunts: intactShunts(loadGroups, ir.grid),
    get railLoads() {
      return railLoadRows(loadGroups);
    },
    get splitLoadRows() {
      let split = 0;
      for (const row of originalRows) {
        const side = pin(row[0]!).outward.y;
        if (!side || row.some((end) => pin(end).outward.y !== side)) split++;
      }
      return split;
    },
    localLoads: localLoads(ir, trees),
  };
}
