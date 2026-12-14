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
function* sites(
  instance: CompiledInstanceV2,
  at: Placement,
  old: PoseOptionV2,
  runs: Run[],
) {
  const { id, poses, channel } = instance;
  if (channel) {
    const flip = reflectOrientation(at, "left-right");
    const pose = poses.find(
      (p) => p.rotation === flip.rotation && p.mirror === flip.mirror,
    );
    const drain = old.pinOffsets.get(channel.drain),
      next = pose?.pinOffsets.get(channel.drain);
    if (!pose || !drain || !next) return;
    const x = at.position.x + drain.contact.x - next.contact.x;
    for (const name of [channel.drain, channel.source]) {
      const a = old.pinOffsets.get(name),
        b = pose.pinOffsets.get(name);
      if (
        !a ||
        !b ||
        at.position.x + a.contact.x !== x + b.contact.x ||
        a.contact.y !== b.contact.y
      )
        return;
    }
    yield { pose, position: { x, y: at.position.y } };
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
    exit: turn && !keepSideways ? outward : undefined,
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
    yield { leads, prefix };
  }
}
