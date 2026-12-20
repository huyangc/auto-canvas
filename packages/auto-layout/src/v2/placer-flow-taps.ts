import { contact, type ContactPlan, type End } from "./placer-flow-contacts.js";
import { other } from "./topology-graph.js";

function terminal(end: End, grid: number) {
  const { body, name } = end;
  const { channel, deviceClass } = body.device;
  const role = channel
    ? name === channel.gate
      ? "gate"
      : "channel"
    : body.device.kind === "passive"
      ? deviceClass
      : body.pose.pinOffsets.get(name)?.role;
  const pin = contact(end, grid);
  return {
    ...pin,
    role,
    x: body.home.x + pin.offset.x,
    y: body.home.y + pin.offset.y,
  };
}

type Pin = ReturnType<typeof terminal>;
interface Match {
  start: Pin;
  end: Pin;
  through: boolean;
  cost: number;
}

// Try a straight connection across a multi-terminal tree. Like taps
// entering from the same side can form a row beside that connection.
// Measure the displacement needed to align the contacts on the seed,
// then prefer shorter spans and retain the existing direction.
export function tapPairs({ ir, trees }: ContactPlan) {
  const choices: Match[] = [];
  for (const tree of trees) {
    if (tree.rail || tree.ends.length < 3) continue;
    const pins = tree.ends.map((e) => terminal(e, ir.grid));
    for (const [i, p] of pins.entries()) {
      for (let j = 0; j < i; j++) {
        const q = pins[j]!;
        if (p.body === q.body || p.axis !== q.axis) continue;
        const axis = p.axis,
          normal = other(axis);
        const offset = Math.abs(p[normal] - q[normal]);
        const along = Math.abs(p[axis] - q[axis]);
        if (p.sign === q.sign) {
          if (
            p.body.port ||
            q.body.port ||
            p.body.device.kind !== q.body.device.kind ||
            !p.role ||
            p.role !== q.role
          )
            continue;
          const [start, end] = p[normal] < q[normal] ? [p, q] : [q, p];
          const mismatch = p.body.device.polarity !== q.body.device.polarity;
          choices.push({
            start,
            end,
            through: false,
            cost: along + 0.15 * offset + (mismatch ? 4 : 0),
          });
        } else {
          const [start, end] = p.sign > 0 ? [p, q] : [q, p];
          const reversal = start[axis] > end[axis];
          const same = p.role === q.role;
          choices.push({
            start,
            end,
            through: true,
            cost:
              offset +
              0.2 * along +
              (reversal ? 10 : 0) -
              (same ? 1 : 0) +
              (p.body.port || q.body.port ? 1 : 0),
          });
        }
      }
    }
  }
  return choices.sort((a, b) => a.cost - b.cost);
}
