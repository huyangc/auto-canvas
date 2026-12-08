import { compareIds } from "../recognize.js";
import type { CompiledCircuitIR, PassiveModuleV2 } from "./types.js";

export function twoTerminalNetPairKeyV2(nets: readonly (string | undefined)[]) {
  const [a, b] = nets;
  return nets.length === 2 && a && b && a !== b
    ? JSON.stringify([a, b].sort(compareIds))
    : undefined;
}

export function isParallelPassiveModuleV2(
  ir: CompiledCircuitIR,
  module: PassiveModuleV2,
) {
  if (module.kind !== "two-port-bridge" || module.memberIds.length < 2)
    return false;
  const key = twoTerminalNetPairKeyV2([module.netA, module.netB]);
  return (
    key !== undefined &&
    module.memberIds.every((id) => {
      const device = ir.instances.get(id);
      if (
        !device ||
        device.fixed ||
        (device.kind !== "passive" && device.kind !== "diode")
      )
        return false;
      const pins = [...(device.poses[0]?.pinOffsets ?? [])];
      return (
        twoTerminalNetPairKeyV2(
          pins
            .filter(([, pin]) => pin.visible)
            .map(([name]) => ir.logicalRoles.pinNet(id, name)),
        ) === key
      );
    })
  );
}

export function parallelPassiveGroupsV2(ir: CompiledCircuitIR) {
  return [...ir.feedbackModules, ...ir.bridgeModules]
    .filter((module) => isParallelPassiveModuleV2(ir, module))
    .map(({ memberIds }) => memberIds);
}
