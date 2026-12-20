import type { Body, ContactPlan } from "./placer-flow-contacts.js";
import type { PoseOptionV2 } from "./types.js";

// Keep the vertical current direction. Within a matched group, moving
// the contacts of a single leg would silently break its reflection.
function allowedPoses(plan: ContactPlan, body: Body) {
  const { device, pose, horizontal } = body;
  if (
    body.paired ||
    body.rail ||
    device.deviceClass === "switch" ||
    plan.ir.passSwitches.ids.has(device.id)
  )
    return [pose];
  const source = device.channel?.source;
  return device.poses.filter((q) => {
    if (horizontal && !q.pinOffsets.get(horizontal)?.outward.x) return false;
    return (
      !source ||
      q.pinOffsets.get(source)?.outward.y ===
        pose.pinOffsets.get(source)?.outward.y
    );
  });
}

// A port and the series component next to it may both have to turn
// before either one can be connected directly. Make a second start
// with all such contacts facing along the signal or toward their rail.
function directionCost(plan: ContactPlan, body: Body, pose: PoseOptionV2) {
  let cost = 0;
  for (const { rail, role, ends } of plan.trees)
    for (const end of ends) {
      if (end.body !== body) continue;
      const { x, y } = pose.pinOffsets.get(end.name)!.outward;
      if (body.port) {
        if (role === "output" && x !== -1) cost += 3;
        if (role === "input" && x !== 1) cost += 3;
      }
      if (rail) {
        const sign = role === "supply" ? -1 : role === "ground" ? 1 : 0;
        if (!y || (sign && sign !== y)) cost += 3;
        continue;
      }
      if (body.device.kind === "passive") {
        if (role === "input" && x !== -1) cost++;
        if (role === "output" && x !== 1) cost++;
        if (
          !x &&
          ends.some(
            (q) => q.body !== body && q.body.device.channel?.gate === q.name,
          )
        )
          cost += 0.65;
      }
      for (const peer of ends) {
        const dx = peer.body.home.x - body.home.x;
        const dy = peer.body.home.y - body.home.y;
        if (x * dx + y * dy < 0) cost += 1 / ends.length;
      }
    }
  return cost;
}

export function explorePoses(
  plan: ContactPlan,
  generate: () => number,
  stop: () => boolean,
) {
  const { bodies } = plan;
  const home = bodies.map((p) => p.pose);
  const options = bodies.map((p) => allowedPoses(plan, p));
  const oriented = bodies.map((p) => {
    const choices = options[p.index]!;
    let pose = p.pose;
    if (choices.length < 2) return pose;
    let min = directionCost(plan, p, pose);
    for (const option of choices) {
      const cost = directionCost(plan, p, option);
      if (cost < min) {
        pose = option;
        min = cost;
      }
    }
    return pose;
  });
  const key = (poses: PoseOptionV2[]) =>
    poses.map((q, i) => bodies[i]!.device.poses.indexOf(q)).join();
  const seen = new Set<string>();
  const expanded = new Set<string>();
  const frontier: { poses: PoseOptionV2[]; id: string; cost: number }[] = [];
  function visit(poses: PoseOptionV2[]) {
    const id = key(poses);
    if (seen.has(id)) return;
    seen.add(id);
    for (const p of bodies) p.pose = poses[p.index]!;
    const cost = generate();
    if (Number.isFinite(cost)) frontier.push({ poses, id, cost });
  }

  visit(home);
  visit(oriented);
  // Expand each set of poses once. Bound the number of expansions
  // independently of the size of the Cartesian product.
  for (let step = 0; step < 7; step++) {
    const prior =
      step === 0
        ? home
        : step === 1
          ? oriented
          : frontier
              .sort((a, b) => a.cost - b.cost)
              .find((p) => !expanded.has(p.id))?.poses;
    if (!prior || stop()) break;
    const id = key(prior);
    if (expanded.has(id)) continue;
    expanded.add(id);
    for (const [i, choices] of options.entries())
      for (const pose of choices) {
        if (stop()) return;
        if (pose === prior[i]) continue;
        const next = prior.slice();
        next[i] = pose;
        visit(next);
      }
  }
  for (const p of bodies) p.pose = home[p.index]!;
}
