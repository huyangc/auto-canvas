import { compareIds } from "../recognize.js";
import { topologicalOrderNodesV2 } from "./dc-spine-compaction.js";
import { isTrueRailV2 } from "./placement-rails.js";
import type { CompiledCircuitIR } from "./types.js";

const ordersByCircuit = new WeakMap<
  CompiledCircuitIR,
  WeakMap<readonly string[], string[]>
>();

export function orderColumnVertical(
  ir: CompiledCircuitIR,
  memberIds: readonly string[],
): string[] {
  if (memberIds.length < 2) return [...memberIds];
  let orders = ordersByCircuit.get(ir);
  if (!orders) {
    orders = new WeakMap();
    ordersByCircuit.set(ir, orders);
  }
  const cached = orders.get(memberIds);
  if (cached) return cached;

  const members = memberIds.map((id) => {
    const inst = ir.instances.get(id)!;
    const pinNet = (pin: string) => ir.logicalRoles.pinNet(id, pin);
    const pins = [...(inst.poses[0]?.pinOffsets ?? [])]
      .filter(([, pin]) => pin.visible)
      .map(([name]) => name);
    const nets = (inst.conductingChannel ?? pins).map(pinNet);
    const ranks = nets
      .flatMap((net) => (net ? [ir.potentialRanks.get(net) ?? 50] : []))
      .filter(Number.isFinite);
    const rails = nets.map((net) => isTrueRailV2(ir, net));
    const channel = inst.conductingChannel?.map(pinNet);
    const signalNets = nets.filter((net) => net && !isTrueRailV2(ir, net));
    return {
      id,
      minRank: ranks.length ? Math.min(...ranks) : 50,
      maxRank: ranks.length ? Math.max(...ranks) : 50,
      polarity: inst.polarity,
      upper: channel?.[0],
      lower: channel?.[1],
      drain: inst.channel && pinNet(inst.channel.drain),
      supply: rails.includes("supply"),
      ground: rails.includes("ground"),
      signalNets,
      twoPin: pins.length === 2,
    };
  });
  members.sort(
    (a, b) =>
      a.minRank - b.minRank ||
      a.maxRank - b.maxRank ||
      Number(b.polarity === "p") - Number(a.polarity === "p") ||
      compareIds(a.id, b.id),
  );
  const edges = members.flatMap((a, from) =>
    members.flatMap((b, to) => {
      if (from === to) return [];
      const series =
        a.lower && a.lower === b.upper && a.signalNets.includes(a.lower);
      const complementary =
        a.polarity === "p" &&
        b.polarity === "n" &&
        a.drain &&
        a.drain === b.drain &&
        a.signalNets.includes(a.drain);
      const railLoad =
        ((a.twoPin && a.supply) || (b.twoPin && b.ground)) &&
        a.signalNets.some((net) => b.signalNets.includes(net));
      // A shared conducting terminal is stronger evidence than a rail anchor
      // when a branched or cyclic column presents conflicting constraints.
      const weight =
        series || complementary || railLoad ? 2 : a.supply && b.ground ? 1 : 0;
      return weight ? [{ from, to, weight }] : [];
    }),
  );
  const order = topologicalOrderNodesV2(
    members.map((_, index) => index),
    edges,
    (index) => index,
  ).map((index) => members[index]!.id);
  orders.set(memberIds, order);
  return order;
}
