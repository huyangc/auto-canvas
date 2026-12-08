import { railCurrentSourcePoseIndexV2 } from "./placement-rails.js";
import type {
  CompiledCircuitIR,
  CompiledInstanceV2,
  CompiledNetV2,
} from "./types.js";

/** Local takeoffs follow the stage unless a directed single-ended interface needs perimeter flow. */
export function portSymmetrySideV2(
  ir: CompiledCircuitIR,
  inst: CompiledInstanceV2,
): "left" | "right" | undefined {
  const nets = [...ir.nets.values()].filter((n) => !n.isRail);
  const directions = new Set(
    ir.cleaned.netlist?.terminals.map((t) => t.direction),
  );
  const directedInterface = directions.has("input") && directions.has("output");
  const net = nets.find((n) =>
    n.terminals.some((t) => t.instanceId === inst.id),
  );
  if (!net) return undefined;
  const hosts = ({ terminals }: (typeof nets)[number]) =>
    new Set(
      terminals.flatMap((t) =>
        ir.instances.get(t.instanceId)?.kind === "port" ? [] : [t.instanceId],
      ),
    );
  const peers = [...hosts(net)];
  if (!peers.length) return undefined;
  const outputHosts = nets
    .filter(
      (n) =>
        n.role === "output" &&
        n.terminals.some(
          (t) => ir.instances.get(t.instanceId)?.kind === "port",
        ),
    )
    .map(hosts);
  const inputHosts = nets
    .filter(
      (n) =>
        n.role === "input" &&
        !n.diodeOnlyDriver &&
        n.terminals.some(
          (t) => ir.instances.get(t.instanceId)?.kind === "port",
        ),
    )
    .map(hosts);
  const pairsMirrored = (
    hostSets: Set<string>[],
    leftToRight: Map<string, string>,
  ) =>
    hostSets.some((own) => {
      if (!own.size || ![...own].every((id) => leftToRight.has(id)))
        return false;
      return hostSets.some(
        (other) =>
          own.size === other.size &&
          [...own].every((id) => other.has(leftToRight.get(id)!)),
      );
    });
  for (const { symmetry } of ir.stages) {
    if (!symmetry) continue;
    const leftToRight = new Map(symmetry.pairs);
    const rightIds = new Set(leftToRight.values());
    const side = peers.every((id) => leftToRight.has(id))
      ? "left"
      : peers.every((id) => rightIds.has(id))
        ? "right"
        : undefined;
    if (!side) continue;
    if (!directedInterface && net.role !== "output") return side;
    if (pairsMirrored(outputHosts, leftToRight)) return side;
    if (
      net.role === "input" &&
      !net.diodeOnlyDriver &&
      pairsMirrored(inputHosts, leftToRight)
    ) {
      return side;
    }
  }
  return undefined;
}

export function portNet(
  ir: CompiledCircuitIR,
  inst: CompiledInstanceV2,
): CompiledNetV2 | undefined {
  const baseId = ir.roles.pinNet(inst.id, "P");
  return (
    (baseId ? ir.nets.get(baseId) : undefined) ??
    [...ir.nets.values()].find((net) =>
      net.terminals.some((t) => t.instanceId === inst.id),
    )
  );
}

/** A lower conducting branch owns the downward escape from its high terminal. */
export function outputExitsDownV2(
  ir: CompiledCircuitIR,
  net: CompiledNetV2,
): boolean {
  const hosts = net.terminals.flatMap(({ instanceId, pinName }) => {
    const inst = ir.instances.get(instanceId);
    if (!inst || inst.kind === "port") return [];
    const source = inst.deviceClass === "current-source";
    const index =
      source && !inst.fixed ? railCurrentSourcePoseIndexV2(ir, inst) : 0;
    const pin = inst.poses[Math.max(0, index)]?.pinOffsets.get(pinName);
    return [{ inst, pinName, pin, source }];
  });
  const transistorPins = hosts.filter(({ inst }) => inst.channel);
  if (
    hosts.some(
      ({ inst, pinName, pin, source }) =>
        (source || inst.conductingChannel?.[0] === pinName) &&
        pin?.outward.y === -1,
    )
  )
    return false;
  return (
    (transistorPins.length > 0 &&
      transistorPins.every(
        ({ inst, pinName, pin }) =>
          inst.kind === "mos" &&
          inst.polarity === "p" &&
          inst.channel?.drain === pinName &&
          pin?.outward.y === 1,
      )) ||
    (hosts.length > 0 && hosts.every(({ pin }) => pin && pin.outward.y > 0))
  );
}

/** Match the reflected host terminals before changing both output seats. */
export function symmetricOutputPartnerV2(
  ir: CompiledCircuitIR,
  port: CompiledInstanceV2,
): string | undefined {
  if (port.kind !== "port") return;
  const net = portNet(ir, port);
  if (net?.role !== "output") return;
  const hosts = ({ terminals }: CompiledNetV2) =>
    terminals.filter(
      ({ instanceId }) => ir.instances.get(instanceId)?.kind !== "port",
    );
  const own = hosts(net);
  if (!own.length || net.terminals.length - own.length !== 1) return;

  for (const { symmetry } of ir.stages) {
    if (!symmetry) continue;
    const reflected = new Map(
      symmetry.pairs.flatMap(([l, r]) => [
        [l, r],
        [r, l],
      ]),
    );
    if (!own.every(({ instanceId }) => reflected.has(instanceId))) continue;
    const peers = [...ir.nets.values()].flatMap((other) => {
      if (other === net || other.role !== "output") return [];
      const target = hosts(other);
      if (
        target.length !== own.length ||
        !own.every(({ instanceId, pinName }) =>
          target.some(
            (pin) =>
              pin.instanceId === reflected.get(instanceId) &&
              pin.pinName === pinName,
          ),
        )
      )
        return [];
      return other.terminals.flatMap(({ instanceId }) =>
        ir.instances.get(instanceId)?.kind === "port" ? [instanceId] : [],
      );
    });
    if (peers.length === 1) return peers[0];
  }
}
