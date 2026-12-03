import {
  buildEndpointObjectLookup,
  visibleInstanceBounds,
  type ResolvedDocumentLogicalNets,
} from "@icm/derived";
import { deviceDescriptor } from "@icm/devices";
import {
  equalJsonValue,
  routeEnd,
  type Instance,
  type DerivedRect,
  type Point,
  type SchematicDocument,
} from "@icm/model";
import { canonicalSpiceNumber } from "@icm/spice";
import type { SymbolPin, SymbolResolver } from "@icm/symbols";
import {
  boxesIntersect,
  enclosingBox,
  pinExit,
  placement,
  placementPitch,
  transformPoint,
  withPlacements,
} from "./geometry.js";
import {
  netlistMirrorPairs,
  reflectedPlacementSymmetry,
} from "./readability-netlist-symmetry.js";
import { readabilityNetlist, visibleCentres } from "./readability-netlist.js";
import { classifyNets } from "./net-roles.js";
import { resolvedSymmetry } from "./symmetry.js";
import { straightTrace } from "./readability-tasks.js";
import { contactGeometryProblem, contactPolicy } from "./contact-placement.js";
import { freezePinGroups } from "./route.js";
import { planningMemo } from "./planning-reuse.js";
import { isPortSymbol } from "./multi-port-nets.js";
import { planFacingCellPorts } from "./cell-port-plan.js";
import { compareIds } from "./recognize.js";
import type { Placement } from "./types.js";

interface Part {
  instance: Instance;
  outerNet: string;
  pose: Placement;
  pin: SymbolPin;
  outer: Point[];
}
interface Branch {
  junction: string;
  r: Part;
  c: Part;
}

/** A private series junction has exactly two scalar pins on a single physical
 * net. The logical projection includes scoped labels and individual interface
 * members, while SPICE source-name hints alone do not publish a connection. */
export function privateSeriesJunctions(
  doc: SchematicDocument,
  logical: ResolvedDocumentLogicalNets,
) {
  return doc.nets.filter((net) => {
    const group = logical.byBaseNetId.get(net.id);
    return (
      net.terminals.length === 2 &&
      !net.terminals.some((t) => t.memberId) &&
      group?.baseNetIds.length === 1 &&
      !group.name &&
      !group.conflicts.length &&
      !group.formalTerminalIds.length
    );
  });
}

export function seriesRcBranches(
  doc: SchematicDocument,
  res: SymbolResolver,
): Branch[] {
  return planningMemo(doc, res, "series-rc-branches", () => {
    const classes = new Set(
      doc.instances.map((i) => deviceDescriptor(i.symbolId)?.deviceClass),
    );
    if (!classes.has("resistor") || !classes.has("capacitor")) return [];
    const lookup = buildEndpointObjectLookup(doc);
    const logical = lookup.logicalNetResolution;
    const baseNets = new Map(doc.nets.map((net) => [net.id, net]));
    const part = (
      device: Instance,
      pinName: string,
      innerNet: string,
    ): Part | undefined => {
      const resolved = res.resolve(device.symbolId, device.symbolVariantId);
      const pins = resolved?.definition.pins;
      if (!device.placement || pins?.length !== 2) return;
      const pin = pins.find((p) => p.name === pinName);
      const opposite = pins.find((p) => p.name !== pinName);
      if (
        !pin ||
        !opposite ||
        pins.some(
          (p) =>
            p.signalMembers?.length ||
            p.presentation.visibility === "implicit" ||
            resolved?.variant?.hiddenPinNames?.includes(p.name),
        )
      )
        return;
      const net = doc.nets.find((n) =>
        n.terminals.some(
          (t) => t.instanceId === device.id && t.pinName === opposite.name,
        ),
      );
      const group = net && logical.byBaseNetId.get(net.id);
      if (!group || group.id === logical.byBaseNetId.get(innerNet)?.id) return;
      // The external host may be on a separate wire joined by a label.
      const terminals = group.baseNetIds.flatMap(
        (id) => baseNets.get(id)?.terminals ?? [],
      );
      if (terminals.some((t) => t.memberId)) return;
      const outer = terminals.flatMap((t) => {
        const i = lookup.instancesById.get(t.instanceId);
        return i?.placement && i.id !== device.id ? [i.placement.position] : [];
      });
      if (!outer.length) return;
      return {
        instance: device,
        outerNet: group.id,
        pose: device.placement,
        pin,
        outer,
      };
    };
    const found: Branch[] = [];
    for (const n of privateSeriesJunctions(doc, logical)) {
      const ends = n.terminals.map((t) => ({
        t,
        i: lookup.instancesById.get(t.instanceId),
      }));
      const r = ends.find(
        (e) =>
          e.i && deviceDescriptor(e.i.symbolId)?.deviceClass === "resistor",
      );
      const c = ends.find(
        (e) =>
          e.i && deviceDescriptor(e.i.symbolId)?.deviceClass === "capacitor",
      );
      if (!r?.i || !c?.i) continue;
      const resistor = part(r.i, r.t.pinName, n.id),
        cap = part(c.i, c.t.pinName, n.id);
      if (resistor && cap && resistor.outerNet !== cap.outerNet)
        found.push({ junction: n.id, r: resistor, c: cap });
    }
    // An alternating ladder has competing seats around its shared member.
    return found
      .filter(
        (b) =>
          !found.some(
            (o) =>
              o !== b &&
              (o.r.instance.id === b.r.instance.id ||
                o.c.instance.id === b.c.instance.id),
          ),
      )
      .sort((a, b) => compareIds(a.r.instance.id, b.r.instance.id));
  });
}

const distance = (a: Point, b: Point) =>
  Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
/** Length of the direct corridor between opposing inner pin tips. */
function facingRcGap({ r, c }: Branch) {
  const a = transformPoint(r.pin.at, r.pose.position, r.pose),
    b = transformPoint(c.pin.at, c.pose.position, c.pose);
  const u = pinExit(r.pin, r.pose),
    v = pinExit(c.pin, c.pose);
  if (
    u.x !== -v.x ||
    u.y !== -v.y ||
    (b.x - a.x) * u.y !== (b.y - a.y) * u.x ||
    (b.x - a.x) * u.x + (b.y - a.y) * u.y < 0
  )
    return;
  return distance(a, b);
}

/** Require the actual straight wire or legal contact, independently of the
 * spacing limit imposed by callers that want to compact the RC pair. */
export function hasStraightRcTrace(
  doc: SchematicDocument,
  res: SymbolResolver,
  pair: Branch,
  lookup: ReturnType<typeof buildEndpointObjectLookup>,
  maxGap = Infinity,
) {
  const gap = facingRcGap(pair);
  if (gap === undefined || gap > maxGap) return false;
  if (gap === 0)
    return planningMemo(doc, res, "series-rc-coincident-contacts", () => {
      const policy = contactPolicy(doc, freezePinGroups(doc, res), true);
      return !contactGeometryProblem(doc, res, policy);
    });
  const { r, c, junction } = pair;
  return straightTrace(
    transformPoint(r.pin.at, r.pose.position, r.pose),
    transformPoint(c.pin.at, c.pose.position, c.pose),
    doc.routes.filter(
      (route) =>
        route.netId === junction &&
        !route.members &&
        !route.start.memberId &&
        !routeEnd(route).memberId,
    ),
    doc,
    res,
    lookup,
  );
}

function observedSeriesRcBranches(doc: SchematicDocument, res: SymbolResolver) {
  return planningMemo(doc, res, "series-rc-traces", () => {
    const pairs = seriesRcBranches(doc, res);
    let lookup: ReturnType<typeof buildEndpointObjectLookup> | undefined;
    const unreadable = pairs.filter(
      (pair) =>
        !hasStraightRcTrace(
          doc,
          res,
          pair,
          (lookup ??= buildEndpointObjectLookup(doc)),
          4 * doc.presentation.grid,
        ),
    );
    const pending = new Set(unreadable);
    return {
      opportunities: pairs.length,
      unreadable,
      readable: pairs.filter((b) => !pending.has(b)),
    };
  });
}
export function seriesRcAlignment(doc: SchematicDocument, res: SymbolResolver) {
  const { opportunities, unreadable } = observedSeriesRcBranches(doc, res);
  return { opportunities, aligned: opportunities - unreadable.length };
}

/** Arrange one pair about the origin. The two real pin tips face each other
 * across the requested gap. The enclosing box reserves both symbols and the
 * wire corridor when another branch is seated. */
function axialSeat(
  doc: SchematicDocument,
  res: SymbolResolver,
  branch: Branch,
  direction: number,
  axis: "x" | "y",
  halfGap = doc.presentation.grid,
) {
  const seat = (part: Part, sign: number) => {
    const rotation = ([0, 90, 180, 270] as const).find(
      (rot) => pinExit(part.pin, placement(0, 0, "none", rot))[axis] === sign,
    );
    if (rotation === undefined) return;
    const orientation = placement(0, 0, "none", rotation);
    const offset = transformPoint(
      part.pin.at,
      orientation.position,
      orientation,
    );
    const point = placement(
      (axis === "x" ? -sign * halfGap : 0) - offset.x,
      (axis === "y" ? -sign * halfGap : 0) - offset.y,
      "none",
      rotation,
    );
    return point;
  };
  const r = seat(branch.r, direction),
    c = seat(branch.c, -direction);
  if (!r || !c) return;
  return {
    r,
    c,
    box: enclosingBox(
      {
        ...doc,
        instances: [
          { ...branch.r.instance, placement: r },
          { ...branch.c.instance, placement: c },
        ],
      },
      res,
    ),
  };
}
function onGrid(p: Placement, grid: number) {
  return p.position.x % grid === 0 && p.position.y % grid === 0;
}
function translated(p: Placement, x: number, y: number) {
  return { ...p, position: { x: p.position.x + x, y: p.position.y + y } };
}

interface Seat {
  r: Placement;
  c: Placement;
  box: DerivedRect;
}
function seatAt(
  pair: Branch,
  template: Seat,
  x: number,
  y: number,
  obstacles: ReadonlyMap<string, DerivedRect>,
  grid: number,
  movementWeight: number,
) {
  const r = translated(template.r, x, y),
    c = translated(template.c, x, y);
  if (!onGrid(r, grid) || !onGrid(c, grid)) return;
  const box = { ...template.box, x: template.box.x + x, y: template.box.y + y };
  for (const [id, bounds] of obstacles) {
    if (
      id !== pair.r.instance.id &&
      id !== pair.c.instance.id &&
      boxesIntersect(box, bounds)
    )
      return;
  }
  const near = (at: Point, points: Point[]) =>
    Math.min(...points.map((p) => distance(at, p)));
  const cost =
    near(r.position, pair.r.outer) +
    near(c.position, pair.c.outer) +
    movementWeight *
      (distance(r.position, pair.r.pose.position) +
        distance(c.position, pair.c.pose.position));
  return { r, c, box, cost };
}
export function seriesRcPlacements(
  doc: SchematicDocument,
  res: SymbolResolver,
  remainingTrials = 4,
): Map<string, Placement>[] {
  const grid = doc.presentation.grid;
  const { unreadable: pairs, readable } = observedSeriesRcBranches(doc, res);
  if (!pairs.length || remainingTrials <= 0) return [];
  // The exact-seat router requires the incumbent port positions as well.
  // Rerunning generic placement here could reverse an unrelated resistor.
  const base = new Map(
    doc.instances.flatMap((i) =>
      i.placement ? [[i.id, i.placement] as const] : [],
    ),
  );
  if (base.size !== doc.instances.length) return [];
  const bounds = visibleInstanceBounds(doc, res);
  const refs = readable.length
    ? matchedReferences(doc, res)
    : new Map<Branch, Branch>();
  const choices = [...refs].map(([pair, reference]) =>
    anchoredSeats(doc, res, base, bounds, pair, reference),
  );
  // Try one seat for each poor branch before spending a second trial on
  // any of them. Only the fully unchanged reroute is shared between lists.
  const budget = Math.min(4, remainingTrials);
  const anchored: Map<string, Placement>[] = [];
  for (let rank = 0; rank < 4 && anchored.length < budget; rank++) {
    for (const seats of choices) {
      const seat = seats[rank];
      if (seat && !anchored.includes(seat)) anchored.push(seat);
      if (anchored.length === budget) break;
    }
  }
  const matchedNets = new Set([...refs.keys()].map((pair) => pair.junction));
  const ordinary = pairs.filter((pair) => !matchedNets.has(pair.junction));
  if (!ordinary.length) return anchored.slice(0, remainingTrials);
  const row = placementPitch({ instanceCount: doc.instances.length }).row;
  const snap = (x: number) => Math.round(x / grid) * grid;
  const proposals: Map<string, Placement>[] = [];
  const seeds = ordinary.map((pair) => ({
    ...pair,
    templates: [1, -1].flatMap(
      (direction) => axialSeat(doc, res, pair, direction, "x") ?? [],
    ),
  }));
  const signature = (poses: ReadonlyMap<string, Placement>) =>
    JSON.stringify(
      ordinary.map(({ r, c }) => [
        poses.get(r.instance.id),
        poses.get(c.instance.id),
      ]),
    );
  const seen = new Set<string>();
  // Keep each reroute bounded to one band. A row beside the original pair
  // can free its connection from the transistor array's horizontal wires.
  for (const side of [-1, 0, 1]) {
    const poses = new Map(base);
    const obstacles = new Map(bounds.map((b) => [b.id, b.bounds]));
    let changed = false;
    for (const pair of seeds) {
      const { r, c, templates } = pair;
      let best: ReturnType<typeof seatAt>;
      const center = {
        x: (r.pose.position.x + c.pose.position.x) / 2,
        y: (r.pose.position.y + c.pose.position.y) / 2,
      };
      const xs = [
        r.pose.position.x,
        center.x,
        c.pose.position.x,
        ...r.outer.map((p) => p.x),
        ...c.outer.map((p) => p.x),
      ];
      const ys = [center.y + side * row, center.y + (side * row) / 2];
      for (const x of new Set(xs.map(snap)))
        for (const y of new Set(ys.map(snap))) {
          for (const template of templates) {
            const candidate = seatAt(
              pair,
              template,
              x,
              y,
              obstacles,
              grid,
              0.25,
            );
            if (candidate && (!best || candidate.cost < best.cost))
              best = candidate;
          }
        }
      if (!best) continue;
      changed = true;
      poses.set(r.instance.id, best.r);
      poses.set(c.instance.id, best.c);
      obstacles.set(r.instance.id, best.box);
      obstacles.set(c.instance.id, best.box);
    }
    if (changed) {
      const key = signature(poses);
      if (!seen.has(key)) proposals.push(poses);
      seen.add(key);
    }
  }
  if (!anchored.length) {
    const budget = Math.min(3, remainingTrials);
    if (readable.length || pairs.length < 2) return proposals.slice(0, budget);
    const centres = visibleCentres(bounds);
    const cold: Map<string, Placement>[] = [];
    for (const seat of reflectedRcSeats(doc, res, base, bounds, centres)) {
      const key = signature(seat);
      if (seen.has(key)) continue;
      seen.add(key);
      cold.push(seat);
      if (cold.length === budget) break;
    }
    const legacy = proposals.slice(0, budget);
    if (!cold.length) return legacy;
    const reflections = rcReflections(doc, res);
    const score = (points: ReadonlyMap<string, Point>) =>
      reflectedPlacementSymmetry(points, reflections, grid).violations;
    // Accepted reroutes preserve every proposed pose up to translation. A
    // shelf that violates the finished reflection guard cannot become valid.
    // Keep every legacy trial when one could still pass that guard.
    const baseline = score(centres);
    if (
      legacy.some(
        (seat) =>
          score(
            visibleCentres(
              visibleInstanceBounds(withPlacements(doc, seat), res),
            ),
          ) <= baseline,
      )
    )
      return legacy;
    return [...cold, ...legacy].slice(0, budget);
  }
  if (!proposals.length) return anchored.slice(0, remainingTrials);
  // Within the four mixed trials, leave room for an unrelated branch if
  // the matched repairs cannot pass their finished-routing checks.
  return [...anchored.slice(0, budget - 1), ...proposals].slice(0, budget);
}

function symmetryStages(doc: SchematicDocument, res: SymbolResolver) {
  return planningMemo(
    doc,
    res,
    "series-rc-symmetry",
    () => resolvedSymmetry(doc, res, classifyNets(doc, res)).components,
  );
}
function pairOrder(a: Point, b: Point, c: Point, d: Point) {
  return (
    a.y - b.y === c.y - d.y && Math.sign(a.x - b.x) === Math.sign(c.x - d.x)
  );
}

const target = (i: Instance) =>
  i.netlist?.binding ?? {
    kind: "primitive",
    deviceClass: deviceDescriptor(i.symbolId)?.deviceClass,
  };
export function equalRcPart(a: Part, b: Part) {
  const left = a.instance,
    right = b.instance;
  const ap = left.netlist?.parameters ?? {},
    bp = right.netlist?.parameters ?? {};
  const binding = target(left);
  // The primitive R and plain C have interchangeable ends. A polarized
  // C shares its device class, and a bound model may assign pin roles.
  const interchangeable =
    !left.symbolVariantId &&
    binding.kind === "primitive" &&
    binding.deviceClass === left.symbolId &&
    (left.symbolId === "resistor" || left.symbolId === "capacitor");
  return (
    left.symbolId === right.symbolId &&
    left.symbolVariantId === right.symbolVariantId &&
    (a.pin.name === b.pin.name || interchangeable) &&
    equalJsonValue(binding, target(right)) &&
    equalJsonValue(left.netlist?.control, right.netlist?.control) &&
    Object.keys(ap).length === Object.keys(bp).length &&
    Object.entries(ap).every(([name, value]) => {
      const other = bp[name];
      if (typeof other !== "string") return false;
      if (value === other) return true;
      const literal = canonicalSpiceNumber(value);
      return literal !== null && literal === canonicalSpiceNumber(other);
    })
  );
}

// A resolved stage or a verified netlist reflection may recognize the two
// RCs. Two parallel RCs can also be exchanged without changing any net;
// that needs matching component families and parameters on both sides.
function uniqueRcPeers(doc: SchematicDocument, res: SymbolResolver) {
  return planningMemo(doc, res, "series-rc-peers", () => {
    const { readable, unreadable } = observedSeriesRcBranches(doc, res);
    const result = new Map<Branch, Branch>();
    if (!unreadable.length || readable.length + unreadable.length < 2)
      return result;
    const all = [...readable, ...unreadable];
    const maps = [...symmetryStages(doc, res), ...rcReflections(doc, res)];
    const match = (a: Branch, b: Branch) =>
      a !== b &&
      equalRcPart(a.r, b.r) &&
      equalRcPart(a.c, b.c) &&
      ((a.r.outerNet === b.r.outerNet && a.c.outerNet === b.c.outerNet) ||
        maps.some(({ pairs }) => reflectedPair(a, b, pairs)));
    const others = new Map(all.map((a) => [a, all.filter((b) => match(a, b))]));
    for (const branch of unreadable) {
      const peers = others.get(branch);
      const peer = peers?.[0];
      if (peers?.length === 1 && peer && others.get(peer)?.length === 1)
        result.set(branch, peer);
    }
    return result;
  });
}

function matchedReferences(doc: SchematicDocument, res: SymbolResolver) {
  return planningMemo(doc, res, "series-rc-references", () => {
    const anchors = new Set(
      observedSeriesRcBranches(doc, res).readable.map((b) => b.junction),
    );
    if (!anchors.size) return new Map<Branch, Branch>();
    return new Map(
      [...uniqueRcPeers(doc, res)].filter(([, peer]) =>
        anchors.has(peer.junction),
      ),
    );
  });
}

function rcReflections(doc: SchematicDocument, res: SymbolResolver) {
  return planningMemo(doc, res, "series-rc-reflections", () => [
    ...netlistMirrorPairs(readabilityNetlist(doc, res)),
  ]);
}

function reflectedPair(
  a: Branch,
  b: Branch,
  pairs: readonly (readonly [string, string])[],
) {
  return (["r", "c"] as const).every((part) => {
    const left = a[part].instance.id,
      right = b[part].instance.id;
    return pairs.some(
      ([u, v]) => (left === u && right === v) || (left === v && right === u),
    );
  });
}

// Two poor branches have no good trace to copy. The other mirrored devices
// in the same electrical reflection supply its axis. Keep the resistor
// stations and place the capacitors outside them on the nearest clear row.
function* reflectedRcSeats(
  doc: SchematicDocument,
  res: SymbolResolver,
  base: Map<string, Placement>,
  bounds: ReturnType<typeof visibleInstanceBounds>,
  centres: ReadonlyMap<string, Point>,
) {
  const grid = doc.presentation.grid;
  const row = placementPitch({ instanceCount: doc.instances.length }).row;
  for (const [left, right] of uniqueRcPeers(doc, res)) {
    // Both directions exist in the peer map. Visit each pair left to right.
    if (
      left.r.pose.position.x >= right.r.pose.position.x ||
      left.r.pose.position.y !== right.r.pose.position.y ||
      left.c.pose.position.y !== right.c.pose.position.y ||
      left.c.pose.position.x >= right.c.pose.position.x
    )
      continue;
    const parts = new Set([
      left.r.instance.id,
      right.r.instance.id,
      left.c.instance.id,
      right.c.instance.id,
    ]);
    const reflection = rcReflections(doc, res).find(({ pairs }) =>
      reflectedPair(left, right, pairs),
    );
    if (!reflection) continue;
    // Use the same visible symbol midpoints as the routed symmetry check.
    const axes = reflection.pairs
      .flatMap(([l, r]) => {
        const x = centres.get(l)?.x,
          y = centres.get(r)?.x;
        return !parts.has(l) &&
          !parts.has(r) &&
          x !== undefined &&
          y !== undefined
          ? [(x + y) / 2]
          : [];
      })
      .sort((x, y) => x - y);
    if (!axes.length) continue;
    const median =
      (axes[Math.floor((axes.length - 1) / 2)]! +
        axes[Math.floor(axes.length / 2)]!) /
      2;
    // Two grid stations can reflect about a half grid.
    const axis = (Math.round((2 * median) / grid) * grid) / 2;
    const halfSpan = (right.r.pose.position.x - left.r.pose.position.x) / 2;
    const leftX = Math.round((axis - halfSpan) / grid) * grid;
    const rightX = 2 * axis - leftX;
    const first = axialSeat(doc, res, left, -1, "x"),
      second = axialSeat(doc, res, right, 1, "x");
    if (!first || !second) continue;
    const fixed = new Map(
      bounds.filter((v) => !parts.has(v.id)).map((v) => [v.id, v.bounds]),
    );
    for (const dy of [0, -row / 2, row / 2]) {
      const y = Math.round((left.r.pose.position.y + dy) / grid) * grid;
      const l = seatAt(
        left,
        first,
        leftX - first.r.position.x,
        y - first.r.position.y,
        fixed,
        grid,
        0,
      );
      const r = seatAt(
        right,
        second,
        rightX - second.r.position.x,
        y - second.r.position.y,
        fixed,
        grid,
        0,
      );
      if (!l || !r || boxesIntersect(l.box, r.box)) continue;
      const poses = new Map(base);
      poses.set(left.r.instance.id, l.r).set(left.c.instance.id, l.c);
      poses.set(right.r.instance.id, r.r).set(right.c.instance.id, r.c);
      yield poses;
    }
  }
}

export function hasMatchedRcReference(
  doc: SchematicDocument,
  res: SymbolResolver,
) {
  return matchedReferences(doc, res).size > 0;
}

function keepsPeerOrder(old: Point, peer: Point, next: Point) {
  const dy = old.y - peer.y,
    nextDy = next.y - peer.y;
  return (
    Math.sign(old.x - peer.x) === Math.sign(next.x - peer.x) &&
    (nextDy === 0 ||
      (Math.sign(dy) === Math.sign(nextDy) && Math.abs(nextDy) <= Math.abs(dy)))
  );
}

/** On a mixed drawing anchor each unreadable branch on its own resistor or
 * capacitor seat. Keeping a part at its existing location is often enough
 * to keep it in the same row as its already-readable matched peer. */
function anchoredSeats(
  doc: SchematicDocument,
  res: SymbolResolver,
  base: Map<string, Placement>,
  bounds: ReturnType<typeof visibleInstanceBounds>,
  pair: Branch,
  ref: Branch,
) {
  const proposals: Map<string, Placement>[] = [];
  const occupied = new Map(bounds.map((b) => [b.id, b.bounds]));
  const { r, c } = pair;
  const a = transformPoint(ref.r.pin.at, ref.r.pose.position, ref.r.pose);
  const b = transformPoint(ref.c.pin.at, ref.c.pose.position, ref.c.pose);
  const halfGap = distance(a, b) / 2;
  const exit = pinExit(ref.r.pin, ref.r.pose);
  if (exit.x && exit.y) return proposals;
  for (const sameAxis of [true, false])
    for (const anchorFirst of [true, false]) {
      const axis = (exit.x !== 0) === sameAxis ? "x" : "y";
      // First try keeping the member whose row already matches its peer.
      const resistorNearer =
        Math.abs(r.pose.position.y - ref.r.pose.position.y) <=
        Math.abs(c.pose.position.y - ref.c.pose.position.y);
      const anchor = resistorNearer === anchorFirst ? "r" : "c";
      let best: ReturnType<typeof seatAt>;
      for (const direction of [1, -1]) {
        const local = axialSeat(doc, res, pair, direction, axis, halfGap);
        if (!local) continue;
        const origin = pair[anchor].pose.position;
        const candidate = seatAt(
          pair,
          local,
          origin.x - local[anchor].position.x,
          origin.y - local[anchor].position.y,
          occupied,
          doc.presentation.grid,
          1,
        );
        if (
          candidate &&
          (!best || candidate.cost < best.cost) &&
          keepsPeerOrder(
            r.pose.position,
            ref.r.pose.position,
            candidate.r.position,
          ) &&
          keepsPeerOrder(
            c.pose.position,
            ref.c.pose.position,
            candidate.c.position,
          )
        )
          best = candidate;
      }
      if (!best) continue;
      const poses = new Map(base);
      poses.set(r.instance.id, best.r);
      poses.set(c.instance.id, best.c);
      proposals.push(poses);
    }
  // When both original anchors are obstructed, try one compact column at the
  // level of a matched component. Use the closest free grid column and keep
  // both peers on their original sides. Route at most one trial per anchor.
  if (!proposals.length) {
    const grid = doc.presentation.grid;
    for (const anchor of ["r", "c"] as const) {
      const original = pair[anchor].pose.position;
      const row = ref[anchor].pose.position.y;
      if (Math.abs(row - original.y) > 3 * grid) continue;
      let best: ReturnType<typeof seatAt>;
      for (const dx of [0, -1, 1, -2, 2]) {
        for (const direction of [1, -1] as const) {
          const local = axialSeat(doc, res, pair, direction, "y", 0);
          if (!local) continue;
          const seat = seatAt(
            pair,
            local,
            original.x + dx * grid - local[anchor].position.x,
            row - local[anchor].position.y,
            occupied,
            grid,
            1,
          );
          if (
            seat &&
            (!best || seat.cost < best.cost) &&
            keepsPeerOrder(
              pair.r.pose.position,
              ref.r.pose.position,
              seat.r.position,
            ) &&
            keepsPeerOrder(
              pair.c.pose.position,
              ref.c.pose.position,
              seat.c.position,
            )
          )
            best = seat;
        }
        if (best) break;
      }
      if (!best) continue;
      const poses = new Map(base);
      poses.set(pair.r.instance.id, best.r);
      poses.set(pair.c.instance.id, best.c);
      proposals.push(poses);
    }
  }
  // A detouring wire can be repairable at its own short gap, even when
  // copying the reference gap would move a component. Try that routing first.
  const gap = facingRcGap(pair);
  if (gap !== undefined && gap > 0 && gap <= 4 * doc.presentation.grid)
    proposals.unshift(base);
  const sameMembers = (a: Map<string, Placement>, b: Map<string, Placement>) =>
    equalJsonValue(a.get(r.instance.id), b.get(r.instance.id)) &&
    equalJsonValue(a.get(c.instance.id), b.get(c.instance.id));
  const unique: Map<string, Placement>[] = [];
  for (const proposal of proposals) {
    if (!unique.some((other) => sameMembers(proposal, other)))
      unique.push(sameMembers(proposal, base) ? base : proposal);
    if (unique.length === 4) break;
  }
  return unique;
}

function samePose(a: Placement, b: Placement) {
  return (
    a.rotation === b.rotation &&
    a.mirror === b.mirror &&
    a.position.x === b.position.x &&
    a.position.y === b.position.y
  );
}

/** The same device contacts must still define the same straight physical
 * segment. A common page translation preserves both endpoints. Exact-seat
 * callers already know that translation from every proposed device pose. */
export function preservesReadableRcBranches(
  before: SchematicDocument,
  after: SchematicDocument,
  res: SymbolResolver,
  verifiedTranslation?: Point,
) {
  const { readable, unreadable } = observedSeriesRcBranches(before, res);
  if (!readable.length) return true;
  const kept = new Map(
    observedSeriesRcBranches(after, res).readable.map((b) => [b.junction, b]),
  );
  let translation: Point | undefined;
  const same = readable.every((old) => {
    const next = kept.get(old.junction);
    return (
      next &&
      (["r", "c"] as const).every((key) => {
        const a = old[key],
          b = next[key];
        if (
          a.instance.id !== b.instance.id ||
          a.instance.symbolId !== b.instance.symbolId ||
          a.instance.symbolVariantId !== b.instance.symbolVariantId ||
          a.pin.name !== b.pin.name ||
          a.pose.rotation !== b.pose.rotation ||
          a.pose.mirror !== b.pose.mirror
        )
          return false;
        const first = transformPoint(a.pin.at, a.pose.position, a.pose),
          last = transformPoint(b.pin.at, b.pose.position, b.pose);
        const dx = last.x - first.x,
          dy = last.y - first.y;
        translation ??= { x: dx, y: dy };
        return dx === translation.x && dy === translation.y;
      })
    );
  });
  if (!same || !translation) return false;
  if (
    verifiedTranslation &&
    (translation.x !== verifiedTranslation.x ||
      translation.y !== verifiedTranslation.y)
  )
    return false;
  if (!translation.x && !translation.y) return true;
  // A nonzero page shift must also carry unrelated devices and interfaces.
  // Only unreadable RC members may independently change seats during repair.
  const movable = new Set(
    unreadable.flatMap(({ r, c }) => [r.instance.id, c.instance.id]),
  );
  const neighbors = new Map(after.instances.map((i) => [i.id, i]));
  const { x, y } = translation;
  return before.instances.every((i) => {
    if (movable.has(i.id)) return true;
    const next = neighbors.get(i.id);
    const start = i.placement,
      end = next?.placement;
    return (
      start &&
      end &&
      next.symbolId === i.symbolId &&
      next.symbolVariantId === i.symbolVariantId &&
      end.rotation === start.rotation &&
      end.mirror === start.mirror &&
      end.position.x - start.position.x === x &&
      end.position.y - start.position.y === y
    );
  });
}

/** Only ports on the newly coordinated RC hosts may join their exact seats. */
export function planSeriesRcPorts(
  doc: SchematicDocument,
  res: SymbolResolver,
  placements: ReadonlyMap<string, Placement>,
) {
  const hosts = new Set(
    observedSeriesRcBranches(doc, res).unreadable.flatMap(({ r, c }) =>
      [r, c].flatMap((p) => {
        const target = placements.get(p.instance.id);
        return target && !samePose(target, p.pose) ? [p.instance.id] : [];
      }),
    ),
  );
  return planFacingCellPorts(doc, res, placements, hosts);
}

/** Every instance must match its intended placement up to the router's
 * common page translation. Only the recognized RC members and their certified
 * single-host cell ports may change seats.
 * If matched passives belong to different transistor stages, their new RC
 * row may have its own axis, but both sides must keep their prior order. */
export function preservesSeriesRcContext(
  before: SchematicDocument,
  after: SchematicDocument,
  res: SymbolResolver,
  placements: ReadonlyMap<string, Placement>,
  plannedPorts?: ReadonlyMap<string, Placement>,
) {
  const { unreadable, readable } = observedSeriesRcBranches(before, res);
  const participants = new Set(
    unreadable.flatMap(({ r, c }) => [r.instance.id, c.instance.id]),
  );
  const anchors = new Set(
    readable.flatMap(({ r, c }) => [r.instance.id, c.instance.id]),
  );
  const moved = new Set<string>();
  const final = new Map(after.instances.map((i) => [i.id, i.placement]));
  let translation: Point | undefined;
  for (const i of before.instances) {
    const old = i.placement,
      placed = final.get(i.id),
      target = placements.get(i.id);
    if (!old || !placed || !target) return false;
    if (!samePose(old, target)) {
      if (participants.has(i.id)) moved.add(i.id);
      else {
        const planned = plannedPorts?.get(i.id);
        if (!planned || !isPortSymbol(i.symbolId) || !samePose(planned, target))
          return false;
      }
    }
    const dx = placed.position.x - target.position.x,
      dy = placed.position.y - target.position.y;
    if (
      placed.rotation !== target.rotation ||
      placed.mirror !== target.mirror ||
      (translation && (dx !== translation.x || dy !== translation.y))
    )
      return false;
    translation = { x: dx, y: dy };
  }
  const references = matchedReferences(before, res);
  if (!moved.size) {
    // With unchanged seats the only eligible repair is a formerly poor
    // matched branch whose same two inner pins now share a readable trace.
    const finished = new Map(
      observedSeriesRcBranches(after, res).readable.map((branch) => [
        branch.junction,
        branch,
      ]),
    );
    const straightened = [...references.keys()].some((old) => {
      const next = finished.get(old.junction);
      return (
        next &&
        (["r", "c"] as const).every(
          (key) =>
            next[key].instance.id === old[key].instance.id &&
            next[key].pin.name === old[key].pin.name,
        )
      );
    });
    if (!straightened) return false;
  }
  if (!preservesReadableRcBranches(before, after, res, translation))
    return false;
  for (const [poor, reference] of references) {
    for (const key of ["r", "c"] as const) {
      const next = placements.get(poor[key].instance.id);
      if (
        !next ||
        !keepsPeerOrder(
          poor[key].pose.position,
          reference[key].pose.position,
          next.position,
        )
      )
        return false;
    }
  }
  const stages = symmetryStages(before, res);
  const original = new Map(before.instances.map((i) => [i.id, i.placement]));
  for (const stage of stages) {
    if (stage.axis.some((id) => moved.has(id))) return false;
    for (const [left, right] of stage.pairs) {
      if (!moved.has(left) && !moved.has(right)) continue;
      if (
        (!moved.has(left) && !anchors.has(left)) ||
        (!moved.has(right) && !anchors.has(right))
      )
        return false;
      const a = original.get(left)!.position,
        b = original.get(right)!.position;
      const c = placements.get(left)!.position,
        d = placements.get(right)!.position;
      if (!pairOrder(a, b, c, d)) return false;
    }
  }
  return true;
}
