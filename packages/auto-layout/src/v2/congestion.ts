import { reflectOrientation, routeEndpoints, type Point } from "@icm/model";
import type { SchematicEdit } from "@icm/edit-engine";
import type { Placement } from "../types.js";
import type { CompiledInstanceV2, PoseOptionV2 } from "./types.js";
import type { Run } from "./joint-routing.js";
import { length } from "../drawing-candidates.js";

function lead(run: Run, id: string) {
  const from = run.a === id;
  const endpoint = routeEndpoints(run.wire)[from ? 0 : 1];
  const remote = run.shape.centerline.at(from ? -1 : 0);
  if (endpoint.kind === "terminal" && endpoint.instanceId === id && remote)
    return { name: endpoint.pinName, remote, from };
}

// Rotate around the centre, pivot on either contact or align the new
// pins with their destinations. The two projections may come from
// different nets. Do not slide the device along a distant rail.
function* passiveSites(
  at: Point,
  old: PoseOptionV2,
  pose: PoseOptionV2,
  id: string,
  runs: Run[],
) {
  yield at;
  for (const [name, pin] of pose.pinOffsets) {
    const prior = old.pinOffsets.get(name);
    if (prior)
      yield {
        x: at.x + prior.contact.x - pin.contact.x,
        y: at.y + prior.contact.y - pin.contact.y,
      };
  }
  const xs = new Set([at.x]),
    ys = new Set([at.y]);
  for (const run of runs) {
    const end = lead(run, id);
    if (!end) continue;
    const pin = pose.pinOffsets.get(end.name);
    if (!pin) continue;
    xs.add(end.remote.x - pin.contact.x);
    ys.add(end.remote.y - pin.contact.y);
  }
  for (const x of xs) for (const y of ys) yield { x, y };
}

// Reflect across the channel rather than the symbol origin. Both
// contacts must stay at their exact world positions.
function channelReflection(
  instance: CompiledInstanceV2,
  at: Placement,
  old: PoseOptionV2,
) {
  const { poses, channel } = instance;
  if (!channel) return;
  const drain = old.pinOffsets.get(channel.drain)?.contact,
    source = old.pinOffsets.get(channel.source)?.contact;
  if (!drain || !source) return;
  const flip = reflectOrientation(
    at,
    drain.y === source.y ? "top-bottom" : "left-right",
  );
  // The legal pose list can express a vertical mirror as a half
  // turn and a horizontal mirror.
  const alt = reflectOrientation(
    reflectOrientation(flip, "left-right"),
    "top-bottom",
  );
  const pose =
    poses.find(
      (p) => p.rotation === flip.rotation && p.mirror === flip.mirror,
    ) ??
    poses.find(
      (p) =>
        p.rotation === (flip.rotation + 180) % 360 && p.mirror === alt.mirror,
    );
  const next = pose?.pinOffsets.get(channel.drain)?.contact,
    other = pose?.pinOffsets.get(channel.source)?.contact;
  if (!pose || !next || !other) return;
  const dx = drain.x - next.x,
    dy = drain.y - next.y;
  if (other.x + dx !== source.x || other.y + dy !== source.y) return;
  return { pose, position: { x: at.position.x + dx, y: at.position.y + dy } };
}

function* sites(
  instance: CompiledInstanceV2,
  at: Placement,
  old: PoseOptionV2,
  runs: Run[],
) {
  const { id, poses, channel } = instance;
  if (channel) {
    const reflected = channelReflection(instance, at, old);
    if (reflected) yield reflected;
  } else if (instance.kind === "passive" && old.pinOffsets.size === 2) {
    for (const pose of poses) {
      if (pose === old || pose.pinOffsets.size !== 2) continue;
      const seen = new Set<string>();
      for (const position of passiveSites(at.position, old, pose, id, runs)) {
        const key = position.x + "," + position.y;
        if (seen.has(key)) continue;
        seen.add(key);
        yield { pose, position };
      }
    }
  }
}

function retarget(
  run: Run,
  id: string,
  position: Point,
  old: PoseOptionV2,
  pose: PoseOptionV2,
  grid: number,
) {
  const end = lead(run, id);
  if (!end) return;
  const prev = old.pinOffsets.get(end.name),
    pin = pose.pinOffsets.get(end.name);
  const start = run.shape.centerline.at(end.from ? 0 : -1);
  if (!pin || !prev || !start) return;
  const x = position.x + pin.contact.x,
    y = position.y + pin.contact.y;
  if (x % grid || y % grid) return;
  const { outward } = pin;
  const key = end.from ? "from" : "to";
  const connections = run.shape.endpointConnections;
  const endpointConnections = {
    ...connections,
    [key]: { ...connections[key], outward },
  };
  const turn = prev.outward.x !== outward.x || prev.outward.y !== outward.y;
  // A sideways lead can keep its heading across a reflection when it
  // remains perpendicular. Never turn a straight exit into a sideways
  // one or let the old heading point back through the symbol.
  const adjacent = run.shape.centerline.at(end.from ? 1 : -2);
  if (!adjacent) return;
  const dx = adjacent.x - start.x,
    dy = adjacent.y - start.y;
  const sideways = (n: Point) => dx * n.x + dy * n.y === 0;
  const keepSideways = sideways(prev.outward) && sideways(outward);
  return {
    run: { ...run, shape: { ...run.shape, endpointConnections } },
    move: (p: Point) => ({ x: p.x + x - start.x, y: p.y + y - start.y }),
    // correctedExits credits a changed wire heading. At a turned pin
    // the new heading is compulsory. Replace that credit with the old
    // departure corner, even if the wire itself didn't change direction.
    exit:
      turn && !keepSideways
        ? {
            outward,
            correction:
              Number(sideways(prev.outward)) -
              Number(
                Math.sign(dx) !== outward.x || Math.sign(dy) !== outward.y,
              ),
          }
        : undefined,
    lower: Math.abs(x - end.remote.x) + Math.abs(y - end.remote.y),
  };
}

export function* orientationTrials(
  instance: CompiledInstanceV2,
  at: Placement,
  runs: Run[],
  grid: number,
  keepY: boolean,
  columns: ReadonlySet<string>,
  stop: () => boolean,
) {
  const { id: instanceId } = instance;
  const old = instance.poses.find(
    (p) => p.rotation === at.rotation && p.mirror === at.mirror,
  );
  if (!old || instance.fixed || runs.some((r) => r.a === r.b)) return;
  const limit = runs.reduce(
    (total, r) => total + length(r.shape.centerline),
    0,
  );
  trial: for (const { pose, position } of sites(instance, at, old, runs)) {
    if (stop()) return;
    const dx = position.x - at.position.x,
      dy = position.y - at.position.y;
    if (
      (keepY && dy) ||
      dx % grid ||
      dy % grid ||
      Math.abs(dx) + Math.abs(dy) > 20 * grid
    )
      continue;
    for (const name of columns) {
      const before = old.pinOffsets.get(name),
        after = pose.pinOffsets.get(name);
      if (!before || !after || before.contact.x !== dx + after.contact.x)
        continue trial;
    }
    const leads = [];
    let lower = 0;
    for (const run of runs) {
      const next = retarget(run, instanceId, position, old, pose, grid);
      if (!next) continue trial;
      lower += next.lower;
      if (lower > limit) continue trial;
      leads.push(next);
    }
    // Include the position even for a centre pivot so the body and pin
    // clearance checks see the changed footprint.
    const prefix: SchematicEdit[] = [
      { kind: "move_instance", instanceId, position },
    ];
    if (at.rotation !== pose.rotation)
      prefix.push({
        kind: "rotate_instance",
        instanceId,
        rotation: pose.rotation,
      });
    if (at.mirror !== pose.mirror)
      prefix.push({ kind: "mirror_instance", instanceId, mirror: pose.mirror });
    yield {
      leads,
      prefix,
      placements: new Map([[instanceId, { pose, position }]]),
    };
  }
}

export type DualRetarget = {
  run: Run;
  move: (p: Point) => Point;
  moveTo?: Point | undefined;
  exit?: { outward: Point; correction: number } | undefined;
  toExit?: { outward: Point; correction: number } | undefined;
  lower: number;
};

function retargetBetween(
  run: Run,
  firstSpec: {
    id: string;
    position: Point;
    old: PoseOptionV2;
    pose: PoseOptionV2;
  },
  secondSpec: {
    id: string;
    position: Point;
    old: PoseOptionV2;
    pose: PoseOptionV2;
  },
  grid: number,
): DualRetarget | undefined {
  const [ep0, ep1] = routeEndpoints(run.wire);
  if (ep0.kind !== "terminal" || ep1.kind !== "terminal") return;
  const spec0 =
    ep0.instanceId === firstSpec.id
      ? firstSpec
      : ep0.instanceId === secondSpec.id
        ? secondSpec
        : undefined;
  const spec1 =
    ep1.instanceId === firstSpec.id
      ? firstSpec
      : ep1.instanceId === secondSpec.id
        ? secondSpec
        : undefined;
  if (!spec0 || !spec1) return;
  const prev0 = spec0.old.pinOffsets.get(ep0.pinName),
    pin0 = spec0.pose.pinOffsets.get(ep0.pinName);
  const prev1 = spec1.old.pinOffsets.get(ep1.pinName),
    pin1 = spec1.pose.pinOffsets.get(ep1.pinName);
  const line = run.shape.centerline;
  const start = line[0],
    adjStart = line[1],
    end = line.at(-1),
    adjEnd = line.at(-2);
  if (
    !prev0 ||
    !pin0 ||
    !prev1 ||
    !pin1 ||
    !start ||
    !adjStart ||
    !end ||
    !adjEnd
  )
    return;
  const x0 = spec0.position.x + pin0.contact.x,
    y0 = spec0.position.y + pin0.contact.y;
  const x1 = spec1.position.x + pin1.contact.x,
    y1 = spec1.position.y + pin1.contact.y;
  if (x0 % grid || y0 % grid || x1 % grid || y1 % grid) return;
  const connections = run.shape.endpointConnections;
  const endpointConnections = {
    from: { ...connections.from, outward: pin0.outward },
    to: { ...connections.to, outward: pin1.outward },
  };
  const exitOf = (prevOut: Point, nextOut: Point, dx: number, dy: number) => {
    const turn = prevOut.x !== nextOut.x || prevOut.y !== nextOut.y;
    const sideways = (n: Point) => dx * n.x + dy * n.y === 0;
    const keepSideways = sideways(prevOut) && sideways(nextOut);
    return turn && !keepSideways
      ? {
          outward: nextOut,
          correction:
            Number(sideways(prevOut)) -
            Number(Math.sign(dx) !== nextOut.x || Math.sign(dy) !== nextOut.y),
        }
      : undefined;
  };
  return {
    run: { ...run, shape: { ...run.shape, endpointConnections } },
    move: (p: Point) => ({ x: p.x + x0 - start.x, y: p.y + y0 - start.y }),
    moveTo: { x: x1, y: y1 },
    exit: exitOf(
      prev0.outward,
      pin0.outward,
      adjStart.x - start.x,
      adjStart.y - start.y,
    ),
    toExit: exitOf(
      prev1.outward,
      pin1.outward,
      adjEnd.x - end.x,
      adjEnd.y - end.y,
    ),
    lower: Math.abs(x0 - x1) + Math.abs(y0 - y1),
  };
}

export function* pairOrientationTrials(
  leftInst: CompiledInstanceV2,
  atL: Placement,
  rightInst: CompiledInstanceV2,
  atR: Placement,
  runs: Run[],
  grid: number,
  keepY: boolean,
  columnsL: ReadonlySet<string>,
  columnsR: ReadonlySet<string>,
  stop: () => boolean,
) {
  if (
    stop() ||
    leftInst.id === rightInst.id ||
    leftInst.fixed ||
    rightInst.fixed ||
    runs.some((r) => r.a === r.b)
  )
    return;
  const oldL = leftInst.poses.find(
    (p) => p.rotation === atL.rotation && p.mirror === atL.mirror,
  );
  const oldR = rightInst.poses.find(
    (p) => p.rotation === atR.rotation && p.mirror === atR.mirror,
  );
  if (!oldL || !oldR) return;
  const refL = channelReflection(leftInst, atL, oldL);
  const refR = channelReflection(rightInst, atR, oldR);
  if (!refL || !refR) return;
  if (atL.position.y === atR.position.y && refL.position.y !== refR.position.y)
    return;
  const specs = [
    { inst: leftInst, at: atL, old: oldL, next: refL, cols: columnsL },
    { inst: rightInst, at: atR, old: oldR, next: refR, cols: columnsR },
  ] as const;
  for (const { at, old, next, cols } of specs) {
    const dx = next.position.x - at.position.x,
      dy = next.position.y - at.position.y;
    if (
      (keepY && dy) ||
      dx % grid ||
      dy % grid ||
      Math.abs(dx) + Math.abs(dy) > 20 * grid
    )
      return;
    for (const name of cols) {
      const before = old.pinOffsets.get(name),
        after = next.pose.pinOffsets.get(name);
      if (!before || !after || before.contact.x !== dx + after.contact.x)
        return;
    }
  }
  const limit = runs.reduce(
    (total, r) => total + length(r.shape.centerline),
    0,
  );
  const leads: DualRetarget[] = [];
  let lower = 0;
  for (const run of runs) {
    const touchesL = run.a === leftInst.id || run.b === leftInst.id;
    const touchesR = run.a === rightInst.id || run.b === rightInst.id;
    const next: DualRetarget | undefined =
      touchesL && touchesR
        ? retargetBetween(
            run,
            {
              id: leftInst.id,
              position: refL.position,
              old: oldL,
              pose: refL.pose,
            },
            {
              id: rightInst.id,
              position: refR.position,
              old: oldR,
              pose: refR.pose,
            },
            grid,
          )
        : touchesL
          ? retarget(run, leftInst.id, refL.position, oldL, refL.pose, grid)
          : touchesR
            ? retarget(run, rightInst.id, refR.position, oldR, refR.pose, grid)
            : undefined;
    if (!next) return;
    lower += next.lower;
    if (lower > limit) return;
    leads.push(next);
  }
  const prefix: SchematicEdit[] = [];
  for (const { inst, at, next } of specs) {
    prefix.push({
      kind: "move_instance",
      instanceId: inst.id,
      position: next.position,
    });
    if (at.rotation !== next.pose.rotation)
      prefix.push({
        kind: "rotate_instance",
        instanceId: inst.id,
        rotation: next.pose.rotation,
      });
    if (at.mirror !== next.pose.mirror)
      prefix.push({
        kind: "mirror_instance",
        instanceId: inst.id,
        mirror: next.pose.mirror,
      });
  }
  yield {
    leads,
    prefix,
    placements: new Map([
      [leftInst.id, refL],
      [rightInst.id, refR],
    ]),
  };
}
