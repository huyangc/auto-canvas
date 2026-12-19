import {
  reflectOrientation,
  type CircuitProject,
  type Instance,
  type Point,
  type SchematicDocument,
} from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import { transformPoint } from "../geometry.js";
import type { NetRoles } from "../net-roles.js";
import { devicePins, isSignalBlock } from "../placement-connectivity.js";
import type { Stack } from "../stack-snap.js";
import { channelPinsV2 } from "./energy-device-roles.js";
import {
  deviceClassV2,
  electricalNamesV2,
  isSignalPortV2,
  OUTPUT_NAME,
  passiveNetLinksV2,
  reachesNetV2,
} from "./energy-net-conventions.js";

type ProjectDefs = Pick<CircuitProject, "componentDefinitions">;
type Pair = readonly [string, string];
export type SymmetryStageV2 = "proposal" | "drawing";

export function namedPinsReflectV2(
  a: Instance,
  b: Instance,
  resolver: SymbolResolver,
  axis: "left-right" | "top-bottom",
): boolean {
  const left = a.placement;
  const right = b.placement;
  if (!left || !right || a.symbolId !== b.symbolId) return false;
  const pinsA = devicePins(a, resolver);
  const pinsB = devicePins(b, resolver);
  if (!pinsA.length || pinsA.length !== pinsB.length) return false;
  const origin = { x: 0, y: 0 };
  return pinsA.every((pin) => {
    const other = pinsB.find(({ name }) => name === pin.name);
    if (!other) return false;
    const p = transformPoint(pin.at, origin, left);
    const q = transformPoint(other.at, origin, right);
    return (
      Math.abs((axis === "left-right" ? -p.x : p.x) - q.x) <= 1e-3 &&
      Math.abs((axis === "top-bottom" ? -p.y : p.y) - q.y) <= 1e-3
    );
  });
}

export function sharesSeriesChannelV2(
  a: Instance,
  b: Instance,
  resolver: SymbolResolver,
  roles: NetRoles,
  rails: ReadonlyMap<string, "supply" | "ground">,
  project?: ProjectDefs,
): boolean {
  const nets = (instance: Instance) => {
    const pins = channelPinsV2(instance, resolver, project);
    if (!pins) return;
    const { id } = instance;
    return {
      drain: roles.pinNet(id, pins.drain),
      gate: roles.pinNet(id, pins.gate),
      source: roles.pinNet(id, pins.source),
    };
  };
  const left = nets(a);
  const right = nets(b);
  if (!left || !right) return false;
  const shares = (first?: string, second?: string) =>
    first !== undefined && first === second;
  if (
    shares(left.gate, right.gate) ||
    shares(left.source, right.source) ||
    shares(left.drain, right.drain)
  ) {
    return false;
  }
  return !!(
    (left.drain && !rails.has(left.drain) && left.drain === right.source) ||
    (left.source && !rails.has(left.source) && left.source === right.drain)
  );
}

export function drivesControlV2(
  a: Instance,
  b: Instance,
  resolver: SymbolResolver,
  roles: NetRoles,
  project?: ProjectDefs,
  rails?: ReadonlyMap<string, "supply" | "ground">,
  passiveLinks?: ReadonlyMap<string, ReadonlySet<string>>,
): boolean {
  const ca = channelPinsV2(a, resolver, project);
  const cb = channelPinsV2(b, resolver, project);
  const gate = cb && roles.pinNet(b.id, cb.gate);
  return !!(
    ca &&
    gate &&
    !rails?.has(gate) &&
    [ca.drain, ca.source].some((pin) => {
      const net = roles.pinNet(a.id, pin);
      return (
        net &&
        !rails?.has(net) &&
        (net === gate || passiveLinks?.get(net)?.has(gate))
      );
    })
  );
}

export function hasTranslatedCascadePoseV2(a: Instance, b: Instance): boolean {
  const left = a.placement;
  const right = b.placement;
  return (
    !!left &&
    !!right &&
    a.symbolId === b.symbolId &&
    a.symbolVariantId === b.symbolVariantId &&
    left.position.x !== right.position.x &&
    Math.abs(left.position.y - right.position.y) <= 20 &&
    left.rotation === right.rotation &&
    left.mirror === right.mirror
  );
}

export function hasHorizontalSymmetryAxisV2(
  pairs: readonly Pair[],
  byId: ReadonlyMap<string, Instance>,
  resolver: SymbolResolver,
): boolean {
  const axes: number[] = [];
  for (const [aId, bId] of pairs) {
    const a = byId.get(aId);
    const b = byId.get(bId);
    const left = a?.placement;
    const right = b?.placement;
    if (
      !a ||
      !b ||
      !left ||
      !right ||
      Math.abs(left.position.x - right.position.x) > 40
    )
      return false;
    const reflected = reflectOrientation(left, "top-bottom");
    if (
      !(left.rotation === right.rotation && left.mirror === right.mirror) &&
      !(
        reflected.rotation === right.rotation &&
        reflected.mirror === right.mirror
      ) &&
      !namedPinsReflectV2(a, b, resolver, "top-bottom")
    )
      return false;
    axes.push((left.position.y + right.position.y) / 2);
  }
  return Math.max(...axes) - Math.min(...axes) <= 40;
}

function median(values: number[]): number {
  values.sort((a, b) => a - b);
  return (
    (values[Math.floor((values.length - 1) / 2)]! +
      values[Math.floor(values.length / 2)]!) /
    2
  );
}

/** Shared steering junctions connect two halves of a pair, rather than
 * extending that pair's vertical columns into the next sub-stage. */
export function localSymmetryAxesV2(
  pairs: readonly Pair[],
  centres: ReadonlyMap<string, Point>,
  channels: ReadonlyMap<string, readonly string[]>,
  roles: NetRoles,
  rails: ReadonlyMap<string, "supply" | "ground">,
  stacks: readonly Stack[],
  stage: SymmetryStageV2 = "drawing",
) {
  const columns = pairs.map(([a, b]) => {
    const left = centres.get(a),
      right = centres.get(b);
    if (!left || !right) return;
    return { left, right, mid: (left.x + right.x) / 2 };
  });
  // Equal axes can hide different column pitches. Compare both ways
  // of connecting the two arms. A geometric tie gives no evidence
  // for assigning a shared load to either pair.
  const distance = (a: Point, b: Point) =>
    Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
  const nearest = (from: number, choices: readonly number[]) => {
    const source = columns[from];
    if (!source) return;
    let best = Infinity;
    let span = Infinity;
    let winner: number | undefined;
    for (const index of choices) {
      const target = columns[index];
      if (!target || index === from) continue;
      const gap = Math.abs(source.mid - target.mid);
      if (!(gap <= 40 && gap <= best)) continue;
      // During search, guide the branch toward the first equally close
      // axis in the proposal. The column pitches can still change. Only
      // a finished drawing needs geometric evidence to resolve a tie.
      if (stage === "proposal") {
        if (gap < best) winner = index;
        best = gap;
        continue;
      }
      const reach = Math.min(
        distance(source.left, target.left) +
          distance(source.right, target.right),
        distance(source.left, target.right) +
          distance(source.right, target.left),
      );
      if (gap === best && reach > span) continue;
      winner = gap === best && reach === span ? undefined : index;
      best = gap;
      span = reach;
    }
    return winner;
  };
  const byNet = new Map<string, { index: number; end: number }[]>();
  const parents = pairs.map((_, index) => index);
  const find = (index: number): number => {
    if (parents[index] !== index) parents[index] = find(parents[index]!);
    return parents[index]!;
  };
  const join = (a: number, b: number) => {
    parents[find(b)] = find(a);
  };
  const byDevice = new Map<string, number>();
  const shared = new Set<string>();
  for (const [index, [a, b]] of pairs.entries()) {
    const nets = (id: string) =>
      (channels.get(id) ?? []).map((pin) => roles.pinNet(id, pin));
    const left = nets(a);
    const right = nets(b);
    for (const net of left) if (net && right.includes(net)) shared.add(net);
    for (const end of [0, 1]) {
      for (const net of new Set([left[end], right[end]])) {
        if (!net || rails.has(net)) continue;
        const group = byNet.get(net) ?? [];
        group.push({ index, end });
        byNet.set(net, group);
      }
    }
    byDevice.set(a, index);
    byDevice.set(b, index);
  }
  const branched = new Set<string>();
  for (const [net, members] of byNet) {
    if (shared.has(net)) continue;
    const highs = members.filter(({ end }) => end === 0);
    const lows = members.filter(({ end }) => end === 1);
    if (highs.length > 1 || lows.length > 1) branched.add(net);
    if (highs.length === 1 && lows.length === 1) {
      join(highs[0]!.index, lows[0]!.index);
      continue;
    }
    const sources = highs.map(({ index }) => index);
    const proposed = new Map<number, number[]>();
    for (const { index: low } of lows) {
      const high = nearest(low, sources);
      if (high === undefined) continue;
      const targets = proposed.get(high) ?? [];
      targets.push(low);
      proposed.set(high, targets);
    }
    for (const [high, targets] of proposed) {
      const low = nearest(high, targets);
      if (low !== undefined) join(high, low);
    }
  }
  for (const { a, b, net } of stacks) {
    const first = byDevice.get(a.id);
    const second = byDevice.get(b.id);
    if (
      first !== undefined &&
      second !== undefined &&
      !shared.has(net) &&
      !branched.has(net)
    )
      join(first, second);
  }
  const midpoints = new Map<number, number[]>();
  for (const [i, column] of columns.entries()) {
    if (!column || !Number.isFinite(column.mid)) continue;
    const { mid } = column;
    const root = find(i);
    const own = midpoints.get(root) ?? [];
    own.push(mid);
    midpoints.set(root, own);
  }
  const axes = new Map(
    [...midpoints].map(([id, values]) => [id, median(values)]),
  );
  const all = [...axes.values()];
  if (!all.length) return { axes: pairs.map(() => NaN), tailAxis: NaN };
  const min = Math.min(...all);
  const max = Math.max(...all);
  return {
    axes: pairs.map((_, index) => axes.get(find(index)) ?? NaN),
    tailAxis: max - min <= 40 ? median(all) : (min + max) / 2,
  };
}

export function symmetryAxisOffsetsV2(
  contacts: readonly Point[],
  axis: number,
  groupAxes: readonly number[],
): number[] {
  if (
    contacts.length === 2 &&
    Math.max(...groupAxes) - Math.min(...groupAxes) > 40 &&
    Math.abs(contacts[0]!.y - contacts[1]!.y) <= 20
  ) {
    return [Math.abs((contacts[0]!.x + contacts[1]!.x) / 2 - axis)];
  }
  return contacts.map(({ x }) => Math.abs(x - axis));
}

export function detectHorizontalMirrorSymmetryV2(
  document: SchematicDocument,
  resolver: SymbolResolver,
  roles: NetRoles,
  rails: ReadonlyMap<string, "supply" | "ground">,
  project?: ProjectDefs,
) {
  const reflected = (a: Instance, b: Instance) => {
    const top = a.placement!;
    const bottom = b.placement!;
    const pose = reflectOrientation(top, "top-bottom");
    return (
      Math.abs(top.position.x - bottom.position.x) <= 20 &&
      ((pose.rotation === bottom.rotation && pose.mirror === bottom.mirror) ||
        namedPinsReflectV2(a, b, resolver, "top-bottom"))
    );
  };
  const devices = document.instances.filter((instance) => instance.placement);
  const names = electricalNamesV2(document, resolver, roles);
  const outputs = devices.filter((instance) => {
    const net = roles.pinNet(instance.id, "P");
    return (
      isSignalPortV2(instance) && net && names.netMatches(net, OUTPUT_NAME)
    );
  });
  const differentialInputs = devices
    .filter(({ symbolId }) => symbolId.startsWith("opamp-differential"))
    .map((instance) => ({
      axisY: instance.placement!.position.y,
      nets: new Set(
        devicePins(instance, resolver)
          .filter((pin) => pin.role.includes("input"))
          .flatMap((pin) => roles.pinNet(instance.id, pin.name) ?? []),
      ),
    }));
  const lowerIds = new Set<string>();
  const axes = new Set<number>();
  const links = passiveNetLinksV2(document.instances, resolver, roles, [
    "resistor",
    "capacitor",
    "inductor",
    "switch",
  ]);
  const blockNets = new Set<string>();
  const active = devices.flatMap((instance) => {
    const ch = channelPinsV2(instance, resolver, project);
    if (ch || isSignalBlock(instance, resolver)) {
      for (const pin of devicePins(instance, resolver)) {
        const net = roles.pinNet(instance.id, pin.name);
        if (net) blockNets.add(net);
      }
    }
    if (!ch) return [];
    const drain = roles.pinNet(instance.id, ch.drain);
    const nets = [ch.drain, ch.source, ch.gate]
      .map((pin) => roles.pinNet(instance.id, pin))
      .filter((net): net is string => net !== undefined && !rails.has(net));
    return [{ instance, drain, nets }];
  });
  const reaches = (from: readonly string[], target: string) =>
    from.some((start) =>
      reachesNetV2(
        start,
        links,
        (net) => net === target,
        (net) =>
          rails.has(net) ||
          (net !== start && net !== target && blockNets.has(net)),
      ),
    );
  for (const { instance: top, drain: topNet, nets: topNets } of active) {
    for (const {
      instance: bottom,
      drain: bottomNet,
      nets: bottomNets,
    } of active) {
      const topY = top.placement!.position.y;
      const bottomY = bottom.placement!.position.y;
      if (
        top.symbolId !== bottom.symbolId ||
        bottomY - topY <= 20 ||
        !reflected(top, bottom)
      )
        continue;
      const mid = (topY + bottomY) / 2;
      const aligns = (axisY: number) =>
        topY < axisY && bottomY > axisY && Math.abs(mid - axisY) <= 30;
      const separate =
        topNets.length &&
        bottomNets.length &&
        topNets.every((net) => !bottomNets.includes(net));
      let axis = separate
        ? differentialInputs.find(
            ({ axisY, nets }) =>
              aligns(axisY) &&
              [...nets].some(
                (topInput) =>
                  reaches(topNets, topInput) &&
                  [...nets].some(
                    (bottomInput) =>
                      bottomInput !== topInput &&
                      reaches(bottomNets, bottomInput),
                  ),
              ),
          )?.axisY
        : undefined;
      if (axis === undefined && topNet && bottomNet && topNet !== bottomNet) {
        const a = outputs.find((port) => roles.pinNet(port.id, "P") === topNet);
        const b = outputs.find(
          (port) => roles.pinNet(port.id, "P") === bottomNet,
        );
        if (
          a &&
          b &&
          (reflected(a, b) ||
            [
              [/^v?_?out_?(?:p|\+)$/iu, /^v?_?out_?(?:n|-)$/iu],
              [/^q$/iu, /^(?:qb|qn)$/iu],
            ].some(
              ([positive, negative]) =>
                (names.netMatches(topNet, positive!) &&
                  names.netMatches(bottomNet, negative!)) ||
                (names.netMatches(bottomNet, positive!) &&
                  names.netMatches(topNet, negative!)),
            )) &&
          Math.abs(a.placement!.position.x - b.placement!.position.x) <= 20 &&
          b.placement!.position.y > a.placement!.position.y + 20
        ) {
          const axisY = (a.placement!.position.y + b.placement!.position.y) / 2;
          if (aligns(axisY)) axis = axisY;
        }
      }
      if (axis === undefined) continue;
      axes.add(axis);
      lowerIds.add(bottom.id);
    }
  }
  for (const marker of devices.filter(
    ({ symbolId }) => symbolId === "vdd-port",
  )) {
    const { x, y } = marker.placement!.position;
    if (
      [...axes].some(
        (axis) =>
          y > axis &&
          devices.some(
            (top) =>
              top.symbolId === marker.symbolId &&
              top.placement!.position.y < axis &&
              Math.abs(top.placement!.position.x - x) <= 20 &&
              Math.abs((top.placement!.position.y + y) / 2 - axis) <= 30,
          ),
      )
    )
      lowerIds.add(marker.id);
  }
  return { lowerIds, axes };
}

export function countDifferentialPassiveAsymmetryV2(
  devices: readonly Instance[],
  resolver: SymbolResolver,
  roles: NetRoles,
  grid: number,
  project?: ProjectDefs,
): number {
  const branches = devices.flatMap((instance) => {
    const kind = deviceClassV2(instance, resolver, project);
    if (!instance.placement || (kind !== "resistor" && kind !== "capacitor"))
      return [];
    const nets = devicePins(instance, resolver).map(({ name }) =>
      roles.pinNet(instance.id, name),
    );
    return [{ id: instance.id, kind, nets, ...instance.placement.position }];
  });
  const staggered = new Set<string>();
  for (const amp of devices) {
    if (!amp.placement || !amp.symbolId.startsWith("opamp-differential"))
      continue;
    const axisY = amp.placement.position.y;
    for (const role of ["input", "output"]) {
      const pins = devicePins(amp, resolver).filter((pin) =>
        pin.role.includes(role),
      );
      const positive = pins.find(({ name }) => name.endsWith("+"));
      const negative = pins.find(({ name }) => name.endsWith("-"));
      if (!positive || !negative) continue;
      const plus = roles.pinNet(amp.id, positive.name);
      const minus = roles.pinNet(amp.id, negative.name);
      if (!plus || !minus || plus === minus) continue;
      for (const kind of ["resistor", "capacitor"]) {
        const onSide = (net: string, opposite: string) =>
          branches
            .filter(
              (branch) =>
                branch.kind === kind &&
                branch.nets.includes(net) &&
                !branch.nets.includes(opposite),
            )
            .sort(
              (a, b) =>
                Math.abs(a.y - axisY) - Math.abs(b.y - axisY) || a.x - b.x,
            );
        const plusSide = onSide(plus, minus);
        const minusSide = onSide(minus, plus);
        // Pair branches from the axis outward, without reusing a device.
        const compareSides = (
          topSide: typeof branches,
          bottomSide: typeof branches,
        ) => {
          const top = topSide.filter(({ y }) => y < axisY);
          const bottom = bottomSide.filter(({ y }) => y > axisY);
          for (const [index, a] of top.entries()) {
            const b = bottom[index];
            if (b && Math.abs(a.x - b.x) > 2 * grid)
              staggered.add(JSON.stringify([a.id, b.id]));
          }
        };
        compareSides(plusSide, minusSide);
        compareSides(minusSide, plusSide);
      }
    }
  }
  return staggered.size;
}
