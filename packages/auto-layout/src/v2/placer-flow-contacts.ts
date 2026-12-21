import type { Point } from "@icm/model";
import type { AutoLayoutOptions } from "../types.js";
import { isHorizontalSignalBridgeV2 } from "./dc-spine-compaction.js";
import {
  parallelPassiveGroupsV2,
  twoTerminalNetPairKeyV2,
} from "./motif-passives.js";
import type { BiasColumns } from "./placer-flow-bias.js";
import { passivePatterns, physicalReturns } from "./placer-flow-passives.js";
import { isTrueRailV2 } from "./placement-rails.js";
import { poseOf } from "./placer-scoring.js";
import { canSearchTopology, type Axis } from "./topology-graph.js";
import type {
  CompiledCircuitIR,
  CompiledInstanceV2,
  CompiledNetV2,
  PlacementCandidateV2,
  PoseOptionV2,
} from "./types.js";

// Work on local pose choices. No tentative change is made to the
// primary placement, the compiled circuit or the document.
export interface Body {
  index: number;
  device: CompiledInstanceV2;
  pose: PoseOptionV2;
  home: Point;
  rail: boolean;
  port: boolean;
  paired: boolean;
  horizontal?: string;
}

export interface End {
  body: Body;
  name: string;
}
export interface Tree {
  ends: End[];
  role: CompiledNetV2["role"];
  rail: boolean;
}

export interface ContactPlan {
  ir: CompiledCircuitIR;
  bias: BiasColumns;
  seed: PlacementCandidateV2;
  bodies: Body[];
  byId: Map<string, Body>;
  trees: Tree[];
  stacks: ReturnType<typeof stackContacts>;
  dividers: [End, End][];
  groups: ReturnType<typeof groups>;
  patterns: ReturnType<typeof passivePatterns>;
}

export function contact({ body, name }: End, grid: number) {
  const pin = body.pose.pinOffsets.get(name)!;
  const axis: Axis = pin.outward.x ? "x" : "y";
  const offset = { x: pin.contact.x / grid, y: pin.contact.y / grid };
  return { body, axis, sign: pin.outward[axis], offset };
}

// Capture the direction of every intact column before changing any
// passive pose. Rotating its load must not remove the column constraint.
function stackContacts(ir: CompiledCircuitIR, byId: Map<string, Body>) {
  const stacks: { a: End; b: End; direction: number }[] = [];
  for (const { a, b } of ir.columnAlignmentStacks) {
    const first = byId.get(a.id);
    const second = byId.get(b.id);
    if (
      !first?.pose.pinOffsets.has(a.pin.name) ||
      !second?.pose.pinOffsets.has(b.pin.name)
    )
      continue;
    const firstEnd = { body: first, name: a.pin.name };
    const secondEnd = { body: second, name: b.pin.name };
    const p = contact(firstEnd, ir.grid);
    const q = contact(secondEnd, ir.grid);
    const intact =
      p.axis === "y" &&
      q.axis === "y" &&
      p.sign === -q.sign &&
      first.home.x + p.offset.x === second.home.x + q.offset.x &&
      p.sign * (second.home.y + q.offset.y - first.home.y - p.offset.y) > 0;
    stacks.push({ a: firstEnd, b: secondEnd, direction: intact ? p.sign : 0 });
  }
  return stacks;
}

// A capacitive tap at the sense input does not interrupt the DC path.
// Require two unambiguous resistor arms and a single choice of which
// arm faces the supply. Do not infer a divider at a driven output.
function sensedDivider(
  ir: CompiledCircuitIR,
  tree: Tree,
): [End, End] | undefined {
  if (tree.rail) return;
  const arms: End[] = [];
  let sensed = false;
  for (const end of tree.ends) {
    const { body, name } = end;
    const { device } = body;
    if (device.deviceClass === "resistor") arms.push(end);
    else if (
      device.channel?.gate === name ||
      body.pose.pinOffsets.get(name)?.role.includes("input")
    )
      sensed = true;
    else if (!body.port && device.deviceClass !== "capacitor") return;
  }
  const [a, b] = arms;
  if (!sensed || arms.length !== 2 || !a || !b || a.body === b.body) return;
  const rail = ({ body, name }: End) => {
    const other = [...body.pose.pinOffsets.keys()].find((k) => k !== name);
    return (
      other && isTrueRailV2(ir, ir.logicalRoles.pinNet(body.device.id, other))
    );
  };
  const first = rail(a),
    second = rail(b);
  if (first === second) return;
  return first === "supply" || second === "ground" ? [a, b] : [b, a];
}

// Use the same trees that the router will draw, including each local
// marker cluster. Pin order does not distinguish parallel devices.
function contactPairs(trees: Tree[]) {
  const contacts = new Map<Body, Map<string, string>>();
  for (const [i, tree] of trees.entries()) {
    for (const { body, name } of tree.ends) {
      const pins = contacts.get(body) ?? new Map<string, string>();
      pins.set(name, String(i));
      contacts.set(body, pins);
    }
  }
  return (body: Body, names?: string[]) => {
    const pins = contacts.get(body);
    if (!pins) return;
    return twoTerminalNetPairKeyV2(
      names ? names.map((k) => pins.get(k)) : [...pins.values()],
    );
  };
}

// Derive rigid loads, horizontal chains and the outside lane of a
// return once per start. Use the contact direction so custom passive
// symbols can have either native orientation.
function groups(
  ir: CompiledCircuitIR,
  bodies: Body[],
  byId: Map<string, Body>,
  trees: Tree[],
  logicalBanks: string[][],
) {
  const key = contactPairs(trees);
  const banks: Body[][] = [];
  for (const ids of logicalBanks) {
    const arms = new Map<string, Body[]>();
    for (const id of ids) {
      const body = byId.get(id);
      if (!body) continue;
      const pair = key(body);
      if (!pair) continue;
      const row = arms.get(pair) ?? [];
      row.push(body);
      arms.set(pair, row);
    }
    for (const row of arms.values()) if (row.length > 1) banks.push(row);
  }
  const feedback = physicalReturns(ir);
  const hosts = new Map<string, Body[]>();
  const outside: [Body, Body][] = [];
  for (const p of bodies) {
    const channel = p.device.channel;
    const pair = channel && key(p, [channel.drain, channel.source]);
    if (pair) hosts.set(pair, [...(hosts.get(pair) ?? []), p]);
    if (p.device.kind !== "block" || !feedback.length) continue;
    // A differential observer can touch both trees without owning the
    // return. Require the block to drive one end and sense the other.
    const inputs = new Set<string>(),
      outputs = new Set<string>();
    for (const [name, pin] of p.pose.pinOffsets) {
      const net = ir.roles.pinNet(p.device.id, name);
      if (!pin.visible || !net) continue;
      if (pin.role.includes("input")) inputs.add(net);
      if (pin.role.includes("output")) outputs.add(net);
    }
    for (const { memberIds, netA, netB } of feedback) {
      if (
        !(inputs.has(netA) && outputs.has(netB)) &&
        !(inputs.has(netB) && outputs.has(netA))
      )
        continue;
      for (const id of memberIds) {
        const q = byId.get(id);
        if (!q || q.home.y === p.home.y) continue;
        outside.push(p.home.y < q.home.y ? [p, q] : [q, p]);
      }
    }
  }
  const parallel: [Body, Body][] = [];
  const horizontal = new Set<Body>();
  for (const p of bodies) {
    if (p.device.kind !== "passive") continue;
    const pins = [...p.pose.pinOffsets.keys()];
    const pair = key(p, pins);
    const host = pair ? hosts.get(pair) : undefined;
    if (host?.length === 1 && host[0]) {
      p.paired = true;
      parallel.push([host[0], p]);
    }
    const first = pins[0]!;
    if (!p.pose.pinOffsets.get(first)?.outward.x) continue;
    const [a, b] = pins.map((k) => ir.logicalRoles.pinNet(p.device.id, k));
    if (pins.length !== 2 || !a || !b || a === b) continue;
    horizontal.add(p);
    if (isHorizontalSignalBridgeV2(ir, p.device, a, b)) p.horizontal = first;
  }
  // A feedback bridge can share the provisional row of a ladder. Keep
  // only adjacent through-path contacts facing each other. A shunt may
  // still tap the same tree vertically.
  const rows: [Body, Body][] = [];
  for (const { ends, rail } of trees) {
    if (rail) continue;
    const taps = ends.filter((e) => horizontal.has(e.body));
    if (taps.length !== 2) continue;
    const a = contact(taps[0]!, ir.grid);
    const b = contact(taps[1]!, ir.grid);
    if (
      a.body === b.body ||
      a.axis !== "x" ||
      b.axis !== "x" ||
      a.sign === b.sign
    )
      continue;
    const [left, right] = a.sign > 0 ? ([a, b] as const) : ([b, a] as const);
    if (
      left.body.home.y + left.offset.y !== right.body.home.y + right.offset.y ||
      left.body.home.x + left.offset.x >= right.body.home.x + right.offset.x
    )
      continue;
    left.body.paired = true;
    right.body.paired = true;
    rows.push([left.body, right.body]);
  }
  return { parallel, rows, outside, banks };
}

export function matchedDevices(ir: CompiledCircuitIR) {
  return new Set(
    ir.stages.flatMap(({ symmetry: s }) =>
      s ? [...s.axis, ...s.pairs.flat()] : [],
    ),
  );
}

const maxTreeContacts = 32;

function physicalTrees(net: CompiledNetV2, seed?: PlacementCandidateV2) {
  return seed?.localRailClusters?.get(net.netId) ?? [net.terminals];
}

// Check the primary before ordering or polishing. A later seed may
// partition its local markers differently, so validate its trees again
// while constructing the contact plan.
export function canSearchSignalFlow(
  ir: CompiledCircuitIR,
  options: AutoLayoutOptions,
  seed?: PlacementCandidateV2,
) {
  if (
    options.search?.signal?.aborted ||
    options.search?.deadline !== undefined ||
    ir.sharedStageAxes.size ||
    seed?.addedMarkers.length ||
    !canSearchTopology(ir, options)
  )
    return false;
  let pins = 0;
  for (const net of ir.nets.values()) {
    pins += net.terminals.length;
    if (pins > 256 || net.policy === "local-port-clusters") return false;
    if (net.terminals.length <= maxTreeContacts) continue;
    for (const tree of physicalTrees(net, seed)) {
      if (tree.length <= maxTreeContacts) continue;
      let visible = 0;
      for (const { instanceId, pinName } of tree) {
        const device = ir.instances.get(instanceId);
        const at = seed?.placements.get(instanceId);
        const pose = device && at ? poseOf(device, at) : device?.poses[0];
        if (
          pose?.pinOffsets.get(pinName)?.visible &&
          ++visible > maxTreeContacts
        )
          return false;
      }
    }
  }
  return true;
}

export function contactPlan(
  ir: CompiledCircuitIR,
  seed: PlacementCandidateV2,
  bias: BiasColumns,
): ContactPlan | undefined {
  if (seed.addedMarkers.length || ir.sharedStageAxes.size) return;
  const paired = matchedDevices(ir);
  const bodies: Body[] = [];
  for (const [id, at] of seed.placements) {
    const device = ir.instances.get(id);
    const pose = device && poseOf(device, at);
    if (!device || !pose || device.fixed) return;
    bodies.push({
      index: bodies.length,
      device,
      pose,
      home: { x: at.position.x / ir.grid, y: at.position.y / ir.grid },
      port: device.kind === "port",
      rail: device.kind === "ground" || device.kind === "vdd",
      paired: paired.has(id) || !!seed.alignedStageRowIds?.has(id),
    });
  }
  const byId = new Map(bodies.map((b) => [b.device.id, b]));
  const stacks = stackContacts(ir, byId);
  const trees: Tree[] = [],
    dividers: [End, End][] = [];
  for (const net of ir.nets.values()) {
    if (net.policy === "local-port-clusters") return;
    const rail = net.isRail || !!isTrueRailV2(ir, net.logicalNetId);
    // A local marker is part of its physical tree, not a reason to
    // align unrelated branches on opposite sides of the drawing.
    for (const terminals of physicalTrees(net, seed)) {
      const ends: End[] = [];
      for (const { instanceId, pinName: name } of terminals) {
        const body = byId.get(instanceId);
        if (!body?.pose.pinOffsets.get(name)?.visible) continue;
        ends.push({ body, name });
      }
      if (ends.length < 2) continue;
      if (ends.length > maxTreeContacts) return;
      const tree = { ends, role: net.role, rail };
      trees.push(tree);
      const divider = sensedDivider(ir, tree);
      if (divider) dividers.push(divider);
    }
  }
  const logicalBanks = parallelPassiveGroupsV2(ir);
  const related = groups(ir, bodies, byId, trees, logicalBanks);
  for (const [upper, lower] of dividers) {
    for (const end of [upper, lower]) {
      if (related.rows.some((row) => row.includes(end.body))) return;
      const { body, name } = end;
      const down = end === upper ? 1 : -1;
      if (body.pose.pinOffsets.get(name)?.outward.y !== down) {
        if (
          body.paired ||
          related.banks.some((row) => row.includes(body)) ||
          !ir.nonPolarPassiveIds.has(body.device.id)
        )
          return;
        const pose = body.device.poses.find(
          (p) => p.pinOffsets.get(name)?.outward.y === down,
        );
        if (!pose) return;
        body.pose = pose;
      }
      body.paired = true;
    }
  }
  // A coordinated turn still requires a common owner for the whole
  // logical group. Only physical pairs constrain independent moves.
  const patterns = passivePatterns(ir, trees, logicalBanks);
  // A rail load can start staggered. Preserve each existing bank of
  // like-facing, aligned signal pins and let the remaining shunts
  // approach that row. railLoads already separates both physical trees.
  for (const row of patterns.railLoads) {
    const levels = new Map<number, Body[]>();
    for (const end of row) {
      const { body } = end;
      if (body.device.kind !== "passive") continue;
      const y = body.home.y + contact(end, ir.grid).offset.y;
      const bank = levels.get(y) ?? [];
      bank.push(body);
      levels.set(y, bank);
    }
    for (const bank of levels.values())
      if (bank.length > 1) related.banks.push(bank);
  }
  // A parallel bank need not have a channel across it. Link every
  // arm to the same anchor and exclude it from individual turns.
  for (const bank of related.banks) {
    const anchor = bank[0]!;
    for (const member of bank) {
      member.paired = true;
      if (anchor !== member) related.parallel.push([anchor, member]);
    }
  }
  return {
    ir,
    seed,
    bodies,
    byId,
    trees,
    stacks,
    dividers,
    bias,
    groups: related,
    patterns,
  };
}
