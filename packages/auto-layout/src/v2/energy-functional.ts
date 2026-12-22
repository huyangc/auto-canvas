import { deriveElectricalTopologyProjection, endpointKey } from "@icm/derived";
import type { Point } from "@icm/model";
import type { Structure } from "../types.js";
import type { Stack } from "../stack-snap.js";
import type { NetRoles } from "../net-roles.js";
import { devicePins } from "../placement-connectivity.js";
import {
  instanceUsesDrawnPhase,
  resolveDocumentImplicitNetlistSignatures,
} from "./energy-phase.js";
import { deviceClassV2 } from "./energy-net-conventions.js";
import { channelPinsV2 } from "./energy-device-roles.js";
import {
  buildMergedNetWires,
  type RouteGeometryPair,
} from "./energy-wire-merge.js";
import {
  type Contact,
  type ContactModel,
  type Channel,
  type Element,
  type Drive,
  type Group,
  type SignalGroups,
  groupContacts,
  isSwitchControl,
} from "./energy-contact-groups.js";
import type { SignalCrossingV2 } from "./energy-routing.js";
import {
  controlCrossings,
  reflectedDrivePaths,
  type DriveLink,
} from "./energy-drive-path.js";

type Wire = (tree: string, a: Point, b: Point) => boolean;
function reverseControl({ inputs, outputs, channels, ambiguous }: Drive) {
  const [target] = inputs;
  if (
    ambiguous ||
    !target?.control ||
    outputs.length ||
    inputs.length !== 1 ||
    !channels.length ||
    channels.length > 2
  )
    return false;
  // Flipping a gate or base about its conducting line cannot bring a
  // driver on that line any closer. Only assign a side when every
  // driver lies strictly beyond the channel, away from the control.
  const { drainPoint, sourcePoint } = target.control;
  if (!drainPoint || !sourcePoint) return false;
  const { exit } = target;
  const side = (p: Point) =>
    (p.x - drainPoint.x) * exit.x + (p.y - drainPoint.y) * exit.y;
  return (
    side(sourcePoint) === 0 &&
    side(target.point) > 0 &&
    channels.every((t) => side(t.point) < 0)
  );
}
type Interface = Drive["inputs"][number];

function opposite(a: Interface, b: Interface) {
  return a.exit.x === -b.exit.x && a.exit.y === -b.exit.y;
}

// Two outputs can fan out to matching receivers. Preserve the pair's
// order, shared centre and depth, even when the receiving pin pitch is
// wider than the transmitting one. Opposite sides are independent.
function fanout(
  a: DriveLink,
  b: DriveLink,
  devices: ReadonlyMap<string, ContactModel["devices"][number]>,
  model: ContactModel,
  routes: readonly RouteGeometryPair[],
) {
  const p = devices.get(a.to.id),
    q = devices.get(b.to.id);
  if (
    !p ||
    !q ||
    p === q ||
    p.symbolId !== q.symbolId ||
    p.symbolVariantId !== q.symbolVariantId ||
    !opposite(a.from, a.to) ||
    !opposite(b.from, b.to) ||
    !opposite(a.from, b.to)
  )
    return false;
  const along = a.from.exit.x ? "x" : "y",
    across = along === "x" ? "y" : "x";
  const x = a.from.point,
    y = b.from.point,
    u = a.to.point,
    v = b.to.point;
  return (
    x[along] === y[along] &&
    u[along] === v[along] &&
    (u[along] - x[along]) * a.from.exit[along] > 0 &&
    (x[across] - y[across]) * (u[across] - v[across]) > 0 &&
    x[across] + y[across] === u[across] + v[across] &&
    // Equal pitch allows a straight run. Test each wire separately.
    x[across] !== u[across] &&
    reflectedDrivePaths(model, routes, a, b, across)
  );
}

function misaligned(
  model: ContactModel,
  drives: Iterable<Drive>,
  routes: readonly RouteGeometryPair[],
  straight: Wire,
) {
  const groups = new Map<string, DriveLink[]>();
  for (const { outputs, inputs, channels, ambiguous } of drives) {
    const [from] = outputs,
      [to] = inputs;
    if (
      ambiguous ||
      channels.length ||
      !from ||
      !to ||
      outputs.length !== 1 ||
      inputs.length !== 1
    )
      continue;
    const pair = groups.get(from.id) ?? [];
    pair.push({ from, to });
    groups.set(from.id, pair);
  }
  let count = 0;
  const devices = new Map(model.devices.map((d) => [d.id, d]));
  for (const links of groups.values()) {
    const [first, second] = links;
    if (
      links.length === 2 &&
      first &&
      second &&
      fanout(first, second, devices, model, routes)
    )
      continue;
    for (const { from: a, to: b } of links) {
      const dx = b.point.x - a.point.x,
        dy = b.point.y - a.point.y;
      if (
        !opposite(a, b) ||
        dx * a.exit.x + dy * a.exit.y < 0 ||
        dx * a.exit.y !== dy * a.exit.x ||
        !straight(a.tree, a.point, b.point)
      )
        count++;
    }
  }
  return count;
}
// Use the midpoint of the two source contacts rather than an axis
// through a symbol origin. A bias bank or a shared gate is ambiguous.
function tailOffset(paths: Channel[]) {
  if (paths.length !== 3) return 0;
  const [a, b] = paths.filter((t) => t.source),
    l = paths.filter((t) => !t.source);
  const c = l[0];
  if (
    !a ||
    !b ||
    !c ||
    a.polarity !== b.polarity ||
    b.polarity !== c.polarity ||
    a.control === b.control ||
    a.far.net === b.far.net
  )
    return 0;
  const axis = c.far.point.x === c.end.point.x ? "x" : "y";
  const p = a.end.point[axis],
    q = b.end.point[axis],
    r = c.end.point[axis];
  return p === q ? 0 : Math.min(1, Math.abs(p + q - 2 * r) / Math.abs(q - p));
}

// Walk only an unbranched passive feed. A shared node, a different
// physical tree, another input or a ring makes the origin ambiguous.
function upstream(
  start: Element,
  drives: ReadonlyMap<string, Drive>,
  groups: ReadonlyMap<string, Group>,
  treeAt: NetRoles["pinNet"],
) {
  let member = start;
  const visited = new Set<string>();
  while (!visited.has(member.id)) {
    visited.add(member.id);
    const tree = treeAt(member.id, member.outer.name);
    if (tree === undefined) return;
    // The driver's output is part of the feed. A passive branch there
    // is just as ambiguous as one between two elements of the chain.
    const group = groups.get(tree);
    if (!group || group.count !== 2) return;
    const from = drives.get(tree);
    if (from) {
      const [driver] = from.outputs;
      return !from.ambiguous &&
        from.outputs.length === 1 &&
        !from.channels.length &&
        !from.inputs.length
        ? driver
        : undefined;
    }
    if (group.passives.length !== 2) return;
    const next = group.passives.find((q) => q.id !== member.id);
    if (!next) return;
    member = next;
  }
}

// In a feed-forward capacitive network the upstream coupling capacitor
// can continue directly into the next input, while a shunt drops from
// that run. Do not demand a broken signal path to line up the two caps.
function coupledInput(
  a: Element,
  b: Element,
  tree: string,
  signals: SignalGroups,
  straight: Wire,
) {
  const { rails, drives, groups, treeAt } = signals;
  const [pass, shunt] = rails.has(a.outer.net) ? [b, a] : [a, b];
  if (
    !pass ||
    !shunt ||
    pass.kind !== "capacitor" ||
    !rails.has(shunt.outer.net) ||
    rails.has(pass.outer.net)
  )
    return false;
  const driver = upstream(pass, drives, groups, treeAt);
  const to = drives.get(tree);
  const input = to?.inputs[0];
  if (
    !driver ||
    !to ||
    to.inputs.length !== 1 ||
    !input ||
    input.id === driver.id
  )
    return false;
  const along = input.exit.x ? "x" : "y",
    across = along === "x" ? "y" : "x";
  const sign = input.exit[along];
  const [p, q, r, s] = [
    pass.outer.point,
    pass.inner.point,
    shunt.inner.point,
    shunt.outer.point,
  ];
  const spine = { ...r, [across]: input.point[across] };
  return (
    p[across] === input.point[across] &&
    q[across] === p[across] &&
    sign * (p[along] - q[along]) > 0 &&
    sign * (q[along] - r[along]) > 0 &&
    sign * (r[along] - input.point[along]) > 0 &&
    r[along] === s[along] &&
    (r[across] - spine[across]) * (s[across] - r[across]) >= 0 &&
    straight(tree, q, input.point) &&
    straight(tree, spine, r)
  );
}

function distance(a: Contact, b: Contact) {
  return Math.abs(a.point.x - b.point.x) + Math.abs(a.point.y - b.point.y);
}
// Measure an exposed internal link in units of the two elements
// themselves. The excess tends to one as they move far apart.
function separation(a: Element, b: Element, link: number) {
  const span = distance(a.inner, a.outer) + distance(b.inner, b.outer);
  return span > 0 && link > span ? 1 - span / link : 0;
}
// Resolve the owner by both signal nets, independent of the passive
// pin order. A capacitor from an input to ground is never a return.
// Parallel gain cells do not have a unique owner for this inference.
function displacedBridge(
  { inner, outer, id, kind }: Element,
  { treeAt, drives }: SignalGroups,
) {
  if (kind !== "capacitor" && kind !== "resistor") return 0;
  const tree = treeAt(id, inner.name),
    far = treeAt(id, outer.name);
  if (!tree || !far) return 0;
  const a = drives.get(tree),
    b = drives.get(far);
  if (!a || !b || a.ambiguous || b.ambiguous) return 0;
  const [input] = a.inputs;
  if (!input || a.inputs.length !== 1) return 0;
  const matches = [...b.outputs, ...b.channels].filter(
    (o) => o.id === input.id,
  );
  const [output] = matches;
  if (!output || matches.length !== 1) return 0;
  const p = input.point,
    q = output.point;
  const axis = inner.point.x === outer.point.x ? "y" : "x";
  const run = outer.point[axis] - inner.point[axis];
  // A block reads along its input axis. A gate and a drain can be
  // bridged from either side as long as the two ends are in order.
  if (!input.control && !input.exit[axis]) return 1;
  if (run * (q[axis] - p[axis]) <= 0) return 1;
  // Limit the return loop in the perpendicular direction as well.
  // A remote capacitor can be perfectly centred on the signal axis.
  // Use the contacts of both devices as the local length scale.
  const across = axis === "x" ? "y" : "x";
  const separation = Math.max(
    Math.min(p[across], q[across]) - inner.point[across],
    inner.point[across] - Math.max(p[across], q[across]),
  );
  const span = Math.max(
    Math.abs(run),
    Math.abs(q.x - p.x) + Math.abs(q.y - p.y),
  );
  if (separation > 2 * span) return 1;
  const mid = (inner.point[axis] + outer.point[axis]) / 2;
  const lead = input.control ? Math.abs(run) : 0;
  return Number(
    mid < Math.min(p[axis], q[axis]) - lead ||
      mid > Math.max(p[axis], q[axis]) + lead,
  );
}
function staggered(bank: Element[]) {
  const levels = new Map<string, number>();
  let aligned = 0;
  for (const member of bank) {
    const a = member.inner.point,
      b = member.outer.point;
    const axis = a.x === b.x ? "y" : "x";
    const direction = axis + Math.sign(b[axis] - a[axis]);
    for (const [kind, position] of [
      a[axis],
      b[axis],
      (a[axis] + b[axis]) / 2,
    ].entries()) {
      const key = direction + "/" + kind + "/" + position;
      const count = (levels.get(key) ?? 0) + 1;
      levels.set(key, count);
      aligned = Math.max(aligned, count);
    }
  }
  return bank.length - aligned;
}

// Compare the average pitch to two device lengths. One bank has
// one spacing penalty, even if many members share its two buses.
function bankSpacing(bank: Element[]) {
  let left = Infinity,
    top = Infinity,
    right = -Infinity,
    bottom = -Infinity,
    total = 0;
  for (const { inner, outer } of bank) {
    const x = (inner.point.x + outer.point.x) / 2;
    const y = (inner.point.y + outer.point.y) / 2;
    left = Math.min(left, x);
    right = Math.max(right, x);
    top = Math.min(top, y);
    bottom = Math.max(bottom, y);
    total += distance(inner, outer);
  }
  const pitch = (right - left + bottom - top) / (bank.length - 1);
  return pitch > 0 ? Math.max(0, 1 - (2 * total) / (bank.length * pitch)) : 0;
}
// A parallel branch must share both contacts. Keep split power
// markers on one logical rail but require the same physical trees
// for signal nets. Only charge once if both contacts are signals.
function besideCost(
  tree: string,
  group: Group,
  treeAt: NetRoles["pinNet"],
  rails: ReadonlyMap<string, string>,
) {
  const pairs = new Map<string, Element[]>();
  for (const arm of [...group.passives, ...group.across]) {
    const rail = rails.has(arm.outer.net);
    const far = rail ? arm.outer.net : treeAt(arm.id, arm.outer.name);
    if (!far || (!rail && tree >= far)) continue;
    const bin = pairs.get(far) ?? [];
    bin.push(arm);
    pairs.set(far, bin);
  }
  let cost = 0,
    misaligned = 0;
  for (const bin of pairs.values()) {
    const passive = bin.filter((t) => t.kind !== "channel");
    const [a, b] = bin;
    if (!a || !b) continue;
    const active = bin.filter((t) => t.kind === "channel");
    if (active.length >= 2) misaligned += staggered(active);
    if (!passive.length) continue;
    // Do not pick two arbitrary elements from a larger bank, even
    // if it is drawn beside an active load. Use the most common
    // alignment, allowing unequal symbol lengths on a shared bus.
    if (passive.length >= 2) misaligned += staggered(passive);
    if (passive.length > 2) cost += bankSpacing(passive);
    else if (passive.length === 2 || bin.length === 2)
      cost += separation(
        a,
        b,
        (distance(a.inner, b.inner) + distance(a.outer, b.outer)) / 2,
      );
  }
  return { cost, misaligned };
}
function through(a: Element, b: Element, tree: string, straight: Wire) {
  const path = [a.outer.point, a.inner.point, b.inner.point, b.outer.point];
  return (["x", "y"] as const).some((axis) => {
    const across = axis === "x" ? "y" : "x";
    const dir = Math.sign(b.outer.point[axis] - a.outer.point[axis]);
    return (
      path.every((p, i) => {
        const q = path[i - 1];
        return (
          !q ||
          (q[across] === p[across] &&
            (i === 2
              ? dir * (p[axis] - q[axis]) >= 0
              : dir * (p[axis] - q[axis]) > 0))
        );
      }) && straight(tree, a.inner.point, b.inner.point)
    );
  });
}

function directRun(routes: readonly RouteGeometryPair[]): Wire {
  let wires: ReturnType<typeof buildMergedNetWires> | undefined;
  return (tree, a, b) => {
    if (!routes.length || (a.x === b.x && a.y === b.y)) return true;
    wires ??= buildMergedNetWires(routes, "base");
    const branches = wires.get(tree);
    if (!branches) return true;
    const axis = a.x === b.x ? "y" : "x",
      level = axis === "y" ? a.x : a.y;
    const lines = axis === "y" ? branches.vert : branches.horiz;
    return lines.some(
      (t) =>
        t.line === level &&
        t.lo <= Math.min(a[axis], b[axis]) &&
        t.hi >= Math.max(a[axis], b[axis]),
    );
  };
}

// A named Base Net can have separately drawn local trees. The route
// measurements and device grouping must use the same physical key.
// An unwired net on a placement-only input has no route evidence.
function localTrees(model: ContactModel, routes: readonly RouteGeometryPair[]) {
  const { base, document, resolver } = model;
  if (!routes.length) return { treeAt: base.pinNet, lines: routes };
  const { endpointToPhysicalComponent } = deriveElectricalTopologyProjection(
    document,
    resolver,
  );
  const drawn = new Set(routes.map((r) => r.netId));
  const key = (net: string, end: string) =>
    JSON.stringify([
      net,
      drawn.has(net) ? endpointToPhysicalComponent.get(end) : undefined,
    ]);
  function treeAt(instanceId: string, pinName: string) {
    const net = base.pinNet(instanceId, pinName);
    if (net !== undefined)
      return key(net, endpointKey({ kind: "terminal", instanceId, pinName }));
  }
  // extractRouteGeometryPairs preserves the document's route order.
  // Keep original node IDs for endpoint incidence along each path.
  const lines = routes.map((route, i) => {
    const wire = document.routes[i];
    return wire
      ? { ...route, netId: key(route.netId, endpointKey(wire.start)) }
      : route;
  });
  return { treeAt, lines };
}

// Count all control consumers on the logical signal. Component inputs
// and controlled sources can share a bias without being mirror legs.
function controlUses(model: ContactModel) {
  const { document, resolver, logical, project } = model;
  const uses = new Map<string, number>();
  const add = (net: string | undefined) => {
    if (net !== undefined) uses.set(net, (uses.get(net) ?? 0) + 1);
  };
  let aliases: ReadonlyMap<string, string> | undefined;
  for (const device of document.instances) {
    const channel = channelPinsV2(device, resolver, project);
    const kind = deviceClassV2(device, resolver, project);
    for (const { name, role } of devicePins(device, resolver)) {
      if (
        name === channel?.gate ||
        role === "gate" ||
        role === "base" ||
        role.includes("input") ||
        isSwitchControl(kind, name)
      )
        add(logical.pinNet(device.id, name));
    }
    const control = device.netlist?.control;
    if (control?.kind !== "voltage") continue;
    aliases ??= deriveElectricalTopologyProjection(
      document,
      resolver,
    ).logicalNetByBaseNet;
    for (const net of [control.positiveNetId, control.negativeNetId])
      if (net !== undefined) add(aliases.get(net) ?? net);
  }
  if (
    document.instances.some(
      (d) =>
        d.netlist?.binding?.kind === "subcircuit" ||
        instanceUsesDrawnPhase(d, resolver, project),
    )
  ) {
    const projection = deriveElectricalTopologyProjection(document, resolver);
    const phaseNets = new Set<string>();
    resolveDocumentImplicitNetlistSignatures(
      document,
      projection,
      (_, __, net) => net,
      resolver,
      project,
      phaseNets,
    );
    for (const net of phaseNets)
      add(projection.logicalNetByBaseNet.get(net) ?? net);
  }
  return uses;
}

function mirrorLeg(
  model: ContactModel,
  id: string,
  treeAt: NetRoles["pinNet"],
) {
  const d = model.devices.find((d) => d.id === id);
  if (!d || model.passSwitches.has(id)) return;
  const ch = channelPinsV2(d, model.resolver, model.project);
  if (!ch) return;
  const point = (name: string) =>
    model.pins.find((p) => p.instanceId === id && p.pinName === name)?.point;
  const source = point(ch.source),
    drain = point(ch.drain),
    gate = point(ch.gate);
  if (!source || !drain || !gate) return;
  // A component definition can already be horizontal at zero rotation.
  const dx = source.x !== drain.x,
    dy = source.y !== drain.y;
  if (dx === dy) return;
  const axis = dx ? "x" : "y";
  return {
    axis,
    track: gate[axis],
    net: model.logical.pinNet(id, ch.gate),
    tree: treeAt(id, ch.gate),
    drain: treeAt(id, ch.drain),
  };
}

// Logical recognition permits separate named islands. Only a local pair
// sharing one visible control tree should read as a single mirror row.
function splitMirrorPairs(
  model: ContactModel,
  { treeAt, lines }: ReturnType<typeof localTrees>,
  mirrors: readonly Structure[],
) {
  if (!mirrors.length) return 0;
  const uses = controlUses(model);
  let count = 0;
  for (const pair of mirrors) {
    const id = pair.members.find((m) => m.role === "reference")?.instanceIds[0];
    const copy = pair.members.find((m) => m.role === "output")?.instanceIds[0];
    if (!id || !copy) continue;
    const a = mirrorLeg(model, id, treeAt),
      b = mirrorLeg(model, copy, treeAt);
    if (!a || !b || a.axis !== b.axis || !a.net || a.net !== b.net) continue;
    if (model.rails.has(a.net) || uses.get(a.net) !== 2) continue;
    if (a.tree === undefined || a.tree !== a.drain || a.tree !== b.tree)
      continue;
    // Placement-only sketches have no routing evidence. Once routes
    // exist, require the actual control branch on this island.
    if (lines.length && !lines.some((line) => line.netId === a.tree)) continue;
    if (Math.abs(a.track - b.track) > model.document.presentation.grid) count++;
  }
  return count;
}

export function functionalDefects(
  model: ContactModel,
  stacks: readonly Stack[],
  routes: readonly RouteGeometryPair[],
  mirrors: readonly Structure[],
  crossings: readonly SignalCrossingV2[],
) {
  const trees = localTrees(model, routes);
  const { treeAt, lines } = trees;
  const signals = groupContacts(model, treeAt);
  const { groups, drives, rails } = signals;
  const straight = directRun(lines);
  let displacedBridges = 0,
    misalignedLoads = 0,
    tails = 0,
    parallelSeparation = 0,
    seriesSeparation = 0,
    splitDividers = 0,
    splitOutputColumns = 0,
    alreadyStacked = 0;
  for (const [tree, group] of groups) {
    const { passives, conducting, drains, count } = group;
    for (const arm of passives)
      displacedBridges += displacedBridge(arm, signals);
    if (passives.length || group.across.length >= 2) {
      const loads = besideCost(tree, group, treeAt, rails);
      parallelSeparation += loads.cost;
      misalignedLoads += loads.misaligned;
    }
    if (conducting === 3) tails += tailOffset(group.paths);
    const [u, v] = drains;
    if (
      conducting === 2 &&
      u &&
      v &&
      u.kind !== v.kind &&
      rails.get(u.outer.net) !== rails.get(v.outer.net) &&
      !through(u, v, tree, straight)
    ) {
      splitOutputColumns++;
      if (
        stacks.some(
          ({ net, a, b }) =>
            net === u.inner.net &&
            ((a.id === u.id && b.id === v.id) ||
              (a.id === v.id && b.id === u.id)),
        )
      )
        alreadyStacked++;
    }
    const [a, b] = passives;
    if (passives.length !== 2 || !a || !b || a.outer.net === b.outer.net)
      continue;
    if (count === 2)
      seriesSeparation += separation(a, b, distance(a.inner, b.inner));
    if (
      !drives.get(tree)?.inputs.length ||
      signals.driven.has(a.inner.net) ||
      a.kind !== b.kind ||
      a.kind === "inductor"
    )
      continue;
    if (!rails.has(a.outer.net) && !rails.has(b.outer.net)) continue;

    if (
      !through(a, b, tree, straight) &&
      !coupledInput(a, b, tree, signals, straight)
    )
      splitDividers++;
  }
  const misalignedDrives = misaligned(model, drives.values(), lines, straight);
  const reverseControls = [...drives.values()].filter(reverseControl).length;
  return {
    displacedBridges,
    tailOffset: tails,
    misalignedLoads,
    reverseControls,
    misalignedDrives,
    parallelSeparation,
    splitDividers,
    splitOutputColumns,
    splitMirrorPairs: splitMirrorPairs(model, trees, mirrors),
    controlCrossings: controlCrossings(model, signals, lines, crossings),
    seriesSeparation,
    alreadyStacked,
  };
}
