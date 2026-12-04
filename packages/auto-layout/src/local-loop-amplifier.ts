import { deviceDescriptor } from "@icm/devices";
import type { SchematicDocument } from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import { conductingPairs } from "./dc-connectivity.js";
import type { NetRoles } from "./net-roles.js";
import { devicePins, isMarker } from "./placement-connectivity.js";
import { compareIds } from "./recognize.js";

/** Rail-cut DC connectivity; windings stay separate and control pins never join. */
export function localLoopAmplifiers(
  document: SchematicDocument,
  resolver: SymbolResolver,
  roles: NetRoles,
) {
  const devices = [...document.instances]
    .filter((i) => !isMarker(i))
    .sort((a, b) => compareIds(a.id, b.id));
  const branch = new Map<string, Set<string>>();
  for (const device of devices)
    for (const pair of conductingPairs(device)) {
      const nets = pair.flatMap((name) => {
        const net = roles.pinNet(device.id, name);
        return net && !roles.rails.has(net) ? [net] : [];
      });
      for (const net of nets) {
        if (!branch.has(net)) branch.set(net, new Set());
        for (const other of nets) branch.get(net)!.add(other);
      }
    }
  return devices.flatMap((device) => {
    const pins = devicePins(device, resolver);
    const outputs = pins.filter((p) => p.role.includes("output"));
    const inputs = pins.filter((p) => p.role.includes("input"));
    if (pins.length <= 2 || outputs.length !== 1 || !inputs.length) return [];
    const output = outputs[0]!;
    const net = roles.pinNet(device.id, output.name);
    if (!net || roles.rails.has(net)) return [];
    const receiversOn = (controlNet: string) =>
      devices
        .filter((i) => i !== device)
        .flatMap((host) =>
          devicePins(host, resolver)
            .filter(
              (p) =>
                roles.pinNet(host.id, p.name) === controlNet &&
                (p.role.includes("gate") ||
                  p.role.includes("base") ||
                  p.role.includes("control")),
            )
            .map((pin) => ({ host, pin })),
        );
    let receivers = receiversOn(net);
    // A direct gate bank takes precedence over passive output loads. Otherwise
    // follow exactly one passive, never a second link or an ambiguous fanout.
    const chains = receivers.length
      ? []
      : devices.flatMap((passive) => {
          const kind = deviceDescriptor(passive.symbolId)?.deviceClass;
          if (
            !kind ||
            !["resistor", "capacitor", "inductor", "diode"].includes(kind)
          )
            return [];
          const pins = devicePins(passive, resolver);
          if (pins.length !== 2) return [];
          const input = pins.find(
            (p) => roles.pinNet(passive.id, p.name) === net,
          );
          const output = pins.find((p) => p !== input);
          const control = output && roles.pinNet(passive.id, output.name);
          if (
            !input ||
            !output ||
            !control ||
            control === net ||
            roles.rails.has(control)
          )
            return [];
          const receivers = receiversOn(control);
          return receivers.length
            ? [{ passive, input, output, receivers }]
            : [];
        });
    if (chains.length > 1) return [];
    const chain = chains[0];
    if (chain) receivers = chain.receivers;
    if (!receivers.length) return [];
    const sensed = new Set(
      receivers.flatMap(({ host }) =>
        conductingPairs(host)
          .flat()
          .flatMap((name) => {
            const n = roles.pinNet(host.id, name);
            return n && !roles.rails.has(n) ? [n] : [];
          }),
      ),
    );
    for (const n of sensed)
      for (const next of branch.get(n) ?? []) sensed.add(next);
    const feedback = inputs.filter((p) =>
      sensed.has(roles.pinNet(device.id, p.name) ?? ""),
    );
    return feedback.length
      ? [{ device, output, inputs: feedback, receivers, chain }]
      : [];
  });
}
