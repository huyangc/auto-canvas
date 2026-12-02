import { buildEndpointObjectLookup, visibleInstanceBounds } from "@icm/derived";
import { deviceDescriptor } from "@icm/devices";
import {
  routeEnd,
  type Instance,
  type DerivedRect,
  type Point,
  type SchematicDocument,
} from "@icm/model";
import type { SymbolPin, SymbolResolver } from "@icm/symbols";
import {
  boxesIntersect,
  enclosingBox,
  pinExit,
  placement,
  placementPitch,
  transformPoint,
} from "./geometry.js";
import { classifyNets } from "./net-roles.js";
import { resolvedSymmetry } from "./symmetry.js";
import { straightTrace } from "./readability-tasks.js";
import { contactGeometryProblem, contactPolicy } from "./contact-placement.js";
import { freezePinGroups } from "./route.js";
import { planningMemo } from "./planning-reuse.js";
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

function branches(doc: SchematicDocument, res: SymbolResolver): Branch[] {
  return planningMemo(doc, res, "series-rc-branches", () => {
    const classes = new Set(
      doc.instances.map((i) => deviceDescriptor(i.symbolId)?.deviceClass),
    );
    if (!classes.has("resistor") || !classes.has("capacitor")) return [];
    const lookup = buildEndpointObjectLookup(doc);
    const logical = lookup.logicalNetResolution;
    const baseNets = new Map(doc.nets.map((net) => [net.id, net]));
    const claims = new Set(
      doc.connectivityEvidence.flatMap((e) =>
        e.kind === "name-claim"
          ? [e.netId, ...(e.signal?.members.map((m) => m.netId) ?? [])]
          : [],
      ),
    );
    for (const terminal of doc.netlist?.terminals ?? []) {
      claims.add(terminal.netId);
      for (const member of terminal.signal?.members ?? [])
        claims.add(member.netId);
    }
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
    for (const n of doc.nets) {
      if (
        n.terminals.length !== 2 ||
        claims.has(n.id) ||
        logical.byBaseNetId.get(n.id)?.baseNetIds.length !== 1 ||
        n.terminals.some((t) => t.memberId)
      )
        continue;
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
function isAligned({ r, c }: Branch, grid: number) {
  const a = transformPoint(r.pin.at, r.pose.position, r.pose),
    b = transformPoint(c.pin.at, c.pose.position, c.pose);
  const u = pinExit(r.pin, r.pose),
    v = pinExit(c.pin, c.pose);
  return (
    u.x === -v.x &&
    u.y === -v.y &&
    (b.x - a.x) * u.y === (b.y - a.y) * u.x &&
    (b.x - a.x) * u.x + (b.y - a.y) * u.y >= 0 &&
    distance(a, b) <= 4 * grid
  );
}

function observedBranches(doc: SchematicDocument, res: SymbolResolver) {
  return planningMemo(doc, res, "series-rc-traces", () => {
    const pairs = branches(doc, res);
    let lookup: ReturnType<typeof buildEndpointObjectLookup> | undefined;
    const unreadable = pairs.filter((pair) => {
      if (!isAligned(pair, doc.presentation.grid)) return true;
      const { r, c, junction } = pair;
      const a = transformPoint(r.pin.at, r.pose.position, r.pose);
      const b = transformPoint(c.pin.at, c.pose.position, c.pose);
      if (a.x === b.x && a.y === b.y) {
        return !planningMemo(doc, res, "series-rc-coincident-contacts", () => {
          const policy = contactPolicy(doc, freezePinGroups(doc, res), true);
          return !contactGeometryProblem(doc, res, policy);
        });
      }
      return !straightTrace(
        a,
        b,
        doc.routes.filter(
          (route) =>
            route.netId === junction &&
            !route.members &&
            !route.start.memberId &&
            !routeEnd(route).memberId,
        ),
        doc,
        res,
        (lookup ??= buildEndpointObjectLookup(doc)),
      );
    });
    return { opportunities: pairs.length, unreadable };
  });
}
export function seriesRcAlignment(doc: SchematicDocument, res: SymbolResolver) {
  const { opportunities, unreadable } = observedBranches(doc, res);
  return { opportunities, aligned: opportunities - unreadable.length };
}

/** Arrange one pair about the origin. The two real pin tips face each other
 * across a two-grid wire. The enclosing box reserves both symbols and the
 * wire corridor when another branch is seated. */
function horizontalSeat(
  doc: SchematicDocument,
  res: SymbolResolver,
  branch: Branch,
  direction: number,
) {
  const grid = doc.presentation.grid;
  const seat = (part: Part, sign: number) => {
    const rotation = ([0, 90, 180, 270] as const).find(
      (rot) => pinExit(part.pin, placement(0, 0, "none", rot)).x === sign,
    );
    if (rotation === undefined) return;
    const orientation = placement(0, 0, "none", rotation);
    const offset = transformPoint(
      part.pin.at,
      orientation.position,
      orientation,
    );
    const point = placement(
      -sign * grid - offset.x,
      -offset.y,
      "none",
      rotation,
    );
    if (point.position.x % grid || point.position.y % grid) return;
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
function translated(p: Placement, x: number, y: number) {
  return { ...p, position: { x: p.position.x + x, y: p.position.y + y } };
}

export function seriesRcPlacements(
  doc: SchematicDocument,
  res: SymbolResolver,
): Map<string, Placement>[] {
  const grid = doc.presentation.grid;
  const pairs = observedBranches(doc, res).unreadable;
  if (!pairs.length) return [];
  // The exact-seat router requires the incumbent port positions as well.
  // Rerunning generic placement here could reverse an unrelated resistor.
  const base = new Map(
    doc.instances.flatMap((i) =>
      i.placement ? [[i.id, i.placement] as const] : [],
    ),
  );
  if (base.size !== doc.instances.length) return [];
  const bounds = visibleInstanceBounds(doc, res);
  const row = placementPitch({ instanceCount: doc.instances.length }).row;
  const snap = (x: number) => Math.round(x / grid) * grid;
  const proposals: Map<string, Placement>[] = [];
  const seeds = pairs.map((pair) => ({
    ...pair,
    templates: [1, -1].flatMap(
      (direction) => horizontalSeat(doc, res, pair, direction) ?? [],
    ),
  }));
  const seen = new Set<string>();
  // Keep each reroute bounded to one band. A row beside the original pair
  // can free its connection from the transistor array's horizontal wires.
  for (const side of [-1, 0, 1]) {
    const poses = new Map(base);
    const obstacles = new Map(bounds.map((b) => [b.id, b.bounds]));
    let changed = false;
    for (const { r, c, templates } of seeds) {
      let best:
        | {
            r: Placement;
            c: Placement;
            box: DerivedRect;
            cost: number;
          }
        | undefined;
      const near = (at: Point, targets: Point[]) =>
        Math.min(...targets.map((p) => distance(at, p)));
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
            const rp = translated(template.r, x, y),
              cp = translated(template.c, x, y);
            const box = {
              ...template.box,
              x: template.box.x + x,
              y: template.box.y + y,
            };
            if (
              [...obstacles].some(
                ([id, b]) =>
                  id !== r.instance.id &&
                  id !== c.instance.id &&
                  boxesIntersect(box, b),
              )
            )
              continue;
            const cost =
              near(rp.position, r.outer) +
              near(cp.position, c.outer) +
              0.25 *
                (distance(rp.position, r.pose.position) +
                  distance(cp.position, c.pose.position));
            if (!best || cost < best.cost) best = { r: rp, c: cp, box, cost };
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
      const key = JSON.stringify(
        seeds.map(({ r, c }) => [
          poses.get(r.instance.id),
          poses.get(c.instance.id),
        ]),
      );
      if (!seen.has(key)) proposals.push(poses);
      seen.add(key);
    }
  }
  return proposals;
}

function samePose(a: Placement, b: Placement) {
  return (
    a.rotation === b.rotation &&
    a.mirror === b.mirror &&
    a.position.x === b.position.x &&
    a.position.y === b.position.y
  );
}

/** Every instance must match its intended placement up to the router's
 * common page translation. Only the recognized RC members may change seats.
 * If matched passives belong to different transistor stages, their new RC
 * row may have its own axis, but both sides must keep their prior order. */
export function preservesSeriesRcContext(
  before: SchematicDocument,
  after: SchematicDocument,
  res: SymbolResolver,
  placements: ReadonlyMap<string, Placement>,
) {
  const participants = new Set(
    branches(before, res).flatMap(({ r, c }) => [r.instance.id, c.instance.id]),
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
      if (!participants.has(i.id)) return false;
      moved.add(i.id);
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
  if (!moved.size) return false;
  const stages = planningMemo(
    before,
    res,
    "series-rc-symmetry",
    () => resolvedSymmetry(before, res, classifyNets(before, res)).components,
  );
  const original = new Map(before.instances.map((i) => [i.id, i.placement]));
  for (const stage of stages) {
    if (stage.axis.some((id) => moved.has(id))) return false;
    for (const [left, right] of stage.pairs) {
      if (!moved.has(left) && !moved.has(right)) continue;
      if (!moved.has(left) || !moved.has(right)) return false;
      const a = original.get(left)!.position,
        b = original.get(right)!.position;
      const c = placements.get(left)!.position,
        d = placements.get(right)!.position;
      if (
        a.y - b.y !== c.y - d.y ||
        Math.sign(a.x - b.x) !== Math.sign(c.x - d.x)
      )
        return false;
    }
  }
  return true;
}
