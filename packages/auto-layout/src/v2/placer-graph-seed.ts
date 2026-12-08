import type { TopologyState } from "./placer-stages.js";
import type { CompiledCircuitIR } from "./types.js";

interface SignalNet {
  devices: Set<string>;
  anchors: Set<-1 | 1>;
}

function signalNets(ir: CompiledCircuitIR): SignalNet[] {
  const byLogicalNet = new Map<string, SignalNet>();
  for (const net of ir.nets.values()) {
    if (net.isRail) continue;
    const signal = byLogicalNet.get(net.logicalNetId) ?? {
      devices: new Set<string>(),
      anchors: new Set<-1 | 1>(),
    };
    for (const { instanceId } of net.terminals) {
      if (ir.instances.get(instanceId)?.kind === "port") {
        if (net.role === "input") signal.anchors.add(-1);
        if (net.role === "output") signal.anchors.add(1);
      } else {
        signal.devices.add(instanceId);
      }
    }
    byLogicalNet.set(net.logicalNetId, signal);
  }
  return [...byLogicalNet.values()];
}

function relaxOrder(
  order: number[],
  members: (unit: number) => readonly string[],
  nets: readonly SignalNet[],
  ir: CompiledCircuitIR,
): number[] {
  if (order.length < 2) return order;
  const unitByDevice = new Map<string, number>();
  const locked = order.map((unit, i) => {
    const ids = members(unit);
    for (const id of ids) unitByDevice.set(id, i);
    return ids.some((id) => ir.instances.get(id)?.fixed);
  });
  const weights = order.map(() => order.map(() => 0));
  const anchors = order.map(() => new Set<-1 | 1>());
  for (const net of nets) {
    const units = [
      ...new Set(
        [...net.devices].flatMap((id) => {
          const unit = unitByDevice.get(id);
          return unit === undefined ? [] : [unit];
        }),
      ),
    ];
    const weight = 1 / Math.max(1, units.length - 1);
    for (const i of units) {
      for (const anchor of net.anchors) anchors[i]!.add(anchor);
      for (const j of units) if (i !== j) weights[i]![j]! += weight;
    }
  }

  const initial = order.map((_, i) => (2 * i) / (order.length - 1) - 1);
  let x = initial;
  for (let step = 0; step < 12; step++) {
    const next = x.map((coord, i) => {
      if (locked[i]) return initial[i]!;
      let weight = 0;
      let moment = 0;
      for (const anchor of anchors[i]!) {
        weight += 0.25;
        moment += 0.25 * anchor;
      }
      for (const [j, edge] of weights[i]!.entries()) {
        weight += edge;
        moment += edge * x[j]!;
      }
      return weight ? 0.5 * coord + 0.5 * (moment / weight) : initial[i]!;
    });
    const low = Math.min(...next);
    const span = Math.max(...next) - low;
    if (span < 1e-9) break;
    x = next.map((coord, i) =>
      locked[i] ? initial[i]! : (2 * (coord - low)) / span - 1,
    );
  }

  const free = order
    .map((unit, i) => ({ unit, i }))
    .filter(({ i }) => !locked[i])
    .sort((a, b) => x[a.i]! - x[b.i]! || a.i - b.i);
  let nextFree = 0;
  return order.map((unit, i) => (locked[i] ? unit : free[nextFree++]!.unit));
}

/** A deterministic linear arrangement seed from the non-rail connectivity graph. */
export function buildBarycenterLinearSeedV2(
  ir: CompiledCircuitIR,
  baseState: TopologyState,
): TopologyState | undefined {
  const count = ir.stages.reduce((sum, stage) => sum + stage.columns.length, 0);
  if (count < 4 || count > 16 || baseState.stageSections) return;
  const nets = signalNets(ir);
  const stageOrder =
    ir.stages.length >= 3
      ? relaxOrder(
          baseState.stageOrder,
          (i) => ir.stages[i]!.memberIds,
          nets,
          ir,
        )
      : baseState.stageOrder;
  const colOrders = baseState.colOrders.map((order, i) => {
    const stage = ir.stages[i]!;
    if (stage.symmetry) return order;
    const mirrored = baseState.stageMirror[i];
    const arranged = relaxOrder(
      mirrored ? [...order].reverse() : order,
      (j) => stage.columns[j]!.members,
      nets,
      ir,
    );
    return mirrored ? arranged.reverse() : arranged;
  });
  if (
    stageOrder.every((stage, i) => stage === baseState.stageOrder[i]) &&
    colOrders.every((order, i) =>
      order.every((column, j) => column === baseState.colOrders[i]![j]),
    )
  )
    return;
  return { ...baseState, stageOrder, colOrders };
}
