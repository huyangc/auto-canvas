import { deviceDescriptor, drawnMagneticNetwork } from "@icm/devices";
import type { Instance } from "@icm/model";
import { resolveInstanceSymbol, type SymbolResolver } from "@icm/symbols";
import type { NetRoles } from "../net-roles.js";
import { devicePins, isSignalBlock } from "../placement-connectivity.js";
import type { Stack } from "../stack-snap.js";
import type {
  CompiledCircuitIR,
  CompiledInstanceV2,
  PoseOptionV2,
  SymmetryUnitV2,
} from "./types.js";

export function coreDeviceCountV2(ir: CompiledCircuitIR): number {
  return [...ir.instances.values()].filter(
    ({ kind, deviceClass }) =>
      kind !== "vdd" &&
      kind !== "ground" &&
      kind !== "port" &&
      deviceClass !== "net-marker",
  ).length;
}

type Rails = ReadonlyMap<string, "supply" | "ground">;

export function isControlledSourceV2(deviceClass: string | undefined): boolean {
  return (
    deviceClass === "vccs" ||
    deviceClass === "vcvs" ||
    deviceClass === "cccs" ||
    deviceClass === "ccvs"
  );
}

export function filterComponentPosesV2(
  instance: Instance,
  resolver: SymbolResolver,
  poses: PoseOptionV2[],
  roles?: NetRoles,
  rails?: Rails,
  channel?: readonly [string, string],
): PoseOptionV2[] {
  const descriptor = deviceDescriptor(
    instance.symbolId,
    resolver.projectContext,
  );
  if (isControlledSourceV2(descriptor?.deviceClass)) {
    return poses.filter((pose) => {
      const pins = [...pose.pinOffsets].filter(([, pin]) => pin.visible);
      const plus = pins.find(([, pin]) => pin.role === "positive");
      const minus = pins.find(([, pin]) => pin.role === "negative");
      if (!plus || !minus) return true;
      const rail = (pin: string) =>
        rails?.get(roles?.pinNet(instance.id, pin) ?? "");
      const inverted = channel
        ? channel[0] === minus[0]
        : rail(plus[0]) === "ground" || rail(minus[0]) === "supply";
      const [high, low] = inverted ? [minus[1], plus[1]] : [plus[1], minus[1]];
      return (
        high.contact.y < low.contact.y &&
        pins.every(
          ([name, pin]) =>
            !(name === "CP" || name === "CN" || pin.role.includes("input")) ||
            pin.contact.x <= Math.min(high.contact.x, low.contact.x),
        )
      );
    });
  }
  if (descriptor?.deviceClass === "switch") {
    const visible = [...poses[0]!.pinOffsets.values()].filter(
      (pin) => pin.visible,
    );
    if (visible.length === 2)
      return poses.filter((pose) => pose.mirror === "none");
    return poses.filter((pose) => {
      const pin = (name: string) => pose.pinOffsets.get(name)?.contact;
      const inp = pin("INP");
      const inn = pin("INN");
      const outp = pin("OUTP");
      const outn = pin("OUTN");
      if (inp && inn && outp && outn) {
        return (
          Math.max(inp.x, inn.x) < Math.min(outp.x, outn.x) &&
          inp.y < inn.y &&
          outp.y < outn.y
        );
      }
      const com = pin("COM");
      const a = pin("A");
      const b = pin("B");
      if (com && a && b) {
        return (
          (a.x === b.x && a.x !== com.x && a.y < b.y) ||
          (a.y === b.y && a.y !== com.y && a.x < b.x)
        );
      }
      const p = pin("P");
      const n = pin("N");
      if (!p || !n) return true;
      const cp = pin("CP");
      const cn = pin("CN");
      const ctrl = pin("CTRL");
      if (cp && cn) return p.y === n.y && cp.y === cn.y && cp.y > p.y;
      if (ctrl) return p.y === n.y ? ctrl.y > p.y : ctrl.x < p.x;
      return true;
    });
  }
  const magnetic = descriptor && drawnMagneticNetwork(descriptor);
  if (magnetic) {
    const pins = new Map(
      magnetic.ports.map(({ port, pinName }) => [port, pinName]),
    );
    return poses.filter((pose) => {
      const contact = (port: string) =>
        pose.pinOffsets.get(pins.get(port)!)!.contact;
      const [primary, secondary] = magnetic.windings;
      const p = contact(primary.dotted);
      const pEnd = contact(primary.undotted);
      const s = contact(secondary.dotted);
      const sEnd = contact(secondary.undotted);
      if (primary.undotted === secondary.dotted) {
        return p.y === sEnd.y && p.x < s.x && s.x < sEnd.x && p.y < s.y;
      }
      return (
        p.x === pEnd.x &&
        s.x === sEnd.x &&
        p.x < s.x &&
        p.y < pEnd.y &&
        s.y < sEnd.y
      );
    });
  }
  const isHierarchicalBlock =
    resolveInstanceSymbol(resolver, instance)?.definition.pins.some(
      (pin) => pin.role === "hierarchical-port",
    ) ?? false;
  if (isSignalBlock(instance, resolver) || isHierarchicalBlock) {
    const supplyPinName = /^(?:[ad]?vdd|[ad]?vcc|vpwr|v\+)$/iu;
    const groundPinName = /^(?:[ad]?vss|[ad]?gnd|ground)$/iu;
    const visiblePins = [...poses[0]!.pinOffsets]
      .filter(([, pin]) => pin.visible)
      .map(([name]) => name);
    const supplyPins = visiblePins.filter(
      (name) =>
        rails?.get(roles?.pinNet(instance.id, name) ?? "") === "supply" ||
        supplyPinName.test(name),
    );
    const groundPins = visiblePins.filter(
      (name) =>
        rails?.get(roles?.pinNet(instance.id, name) ?? "") === "ground" ||
        groundPinName.test(name),
    );
    const avgY = (pose: PoseOptionV2, names: readonly string[]) =>
      names.reduce(
        (sum, name) => sum + (pose.pinOffsets.get(name)?.contact.y ?? 0),
        0,
      ) / names.length;
    if (supplyPins.length && groundPins.length) {
      const aligned = poses.filter(
        (pose) => avgY(pose, supplyPins) < avgY(pose, groundPins),
      );
      if (aligned.length) return aligned;
    } else if (supplyPins.length) {
      const aligned = poses.filter((pose) => {
        const ys = visiblePins.map(
          (name) => pose.pinOffsets.get(name)?.contact.y ?? 0,
        );
        return avgY(pose, supplyPins) <= Math.min(...ys) + 1e-6;
      });
      if (aligned.length) return aligned;
    } else if (groundPins.length) {
      const aligned = poses.filter((pose) => {
        const ys = visiblePins.map(
          (name) => pose.pinOffsets.get(name)?.contact.y ?? 0,
        );
        return avgY(pose, groundPins) >= Math.max(...ys) - 1e-6;
      });
      if (aligned.length) return aligned;
    }
    const upright = poses.filter((pose) => pose.rotation === 0);
    if (upright.length) return upright;
  }
  return poses;
}

export function findTappedRailStacksV2(
  devices: readonly Instance[],
  instances: ReadonlyMap<string, CompiledInstanceV2>,
  resolver: SymbolResolver,
  roles: NetRoles,
  rails: Rails,
  symmetry: readonly Pick<SymmetryUnitV2, "pairs" | "axis">[],
): Stack[] {
  const terminals = new Map<
    string,
    { id: string; pin: ReturnType<typeof devicePins>[number] }[]
  >();
  const loads: { net: string; rail: "supply" | "ground"; end: Stack["a"] }[] =
    [];
  for (const device of devices) {
    const pins = devicePins(device, resolver);
    for (const pin of pins) {
      const net = roles.pinNet(device.id, pin.name);
      if (!net || rails.has(net)) continue;
      const list = terminals.get(net) ?? [];
      list.push({ id: device.id, pin });
      terminals.set(net, list);
    }
    const cls = deviceDescriptor(
      device.symbolId,
      resolver.projectContext,
    )?.deviceClass;
    if (
      pins.length !== 2 ||
      (cls !== "resistor" && cls !== "inductor" && cls !== "diode")
    )
      continue;
    for (const [node, railPin] of [
      [pins[0]!, pins[1]!],
      [pins[1]!, pins[0]!],
    ] as const) {
      const net = roles.pinNet(device.id, node.name);
      const rail = rails.get(roles.pinNet(device.id, railPin.name) ?? "");
      if (net && !rails.has(net) && rail) {
        loads.push({
          net,
          rail,
          end: { id: device.id, pin: node, transistor: false },
        });
      }
    }
  }

  const candidates = new Map<string, Stack>();
  for (const { net, rail, end } of loads) {
    const onNet = terminals.get(net)!;
    if (
      onNet.length < 3 ||
      loads.some(
        (load) =>
          load.end.id !== end.id && load.net === net && load.rail === rail,
      )
    )
      continue;
    const channels = onNet.filter(({ id, pin }) => {
      const inst = instances.get(id);
      const channel = inst?.channel;
      return (
        (inst?.kind === "mos" || inst?.kind === "bjt") &&
        channel &&
        (pin.name === channel.drain || pin.name === channel.source)
      );
    });
    if (channels.length !== 1) continue;
    const active = channels[0]!;
    if (
      onNet.some(({ id, pin }) => {
        if (id === end.id || (id === active.id && pin.name === active.pin.name))
          return false;
        const inst = instances.get(id)!;
        return !(
          inst.symbolId.includes("capacitor") ||
          inst.kind === "port" ||
          pin.name === inst.channel?.gate ||
          (inst.kind === "block" && pin.role.includes("input"))
        );
      })
    )
      continue;
    if (instances.get(end.id)?.fixed || instances.get(active.id)?.fixed)
      continue;
    candidates.set(end.id, {
      net,
      a: end,
      b: { ...active, transistor: true },
      transistors: 1,
    });
  }

  const partner = new Map(
    symmetry.flatMap(({ pairs }) =>
      pairs.flatMap(
        ([a, b]) =>
          [
            [a, b],
            [b, a],
          ] as const,
      ),
    ),
  );
  const axis = new Set(symmetry.flatMap((unit) => unit.axis));
  return [...candidates.values()].filter(({ a, b }) => {
    const peerA = partner.get(a.id);
    const peerB = partner.get(b.id);
    if (peerA || peerB)
      return !!peerA && !!peerB && candidates.get(peerA)?.b.id === peerB;
    return !axis.has(a.id) || axis.has(b.id);
  });
}

/** Keep internal DC divider legs in the column graph, where their Y order is explicit. */
export function internalDcDropIdsV2(
  devices: readonly Instance[],
  instances: ReadonlyMap<string, CompiledInstanceV2>,
  resolver: SymbolResolver,
  roles: NetRoles,
  rails: Rails,
): Set<string> {
  const inputs = new Set<string>();
  const outputs = new Set<string>();
  const railFed = new Set<string>();
  for (const { id } of devices) {
    const inst = instances.get(id)!;
    const pose = inst.poses[0];
    if (inst.deviceClass === "resistor" && inst.conductingChannel) {
      const [a, b] = inst.conductingChannel.map((pin) => roles.pinNet(id, pin));
      if (a && b && rails.has(a) !== rails.has(b))
        railFed.add(rails.has(a) ? b : a);
    }
    for (const [name, pin] of pose?.pinOffsets ?? []) {
      const net = roles.pinNet(id, name);
      if (!net || !pin.visible) continue;
      if (name === inst.channel?.gate || pin.role.includes("input"))
        inputs.add(net);
      if (name === inst.channel?.drain || pin.role.includes("output"))
        outputs.add(net);
    }
  }
  const eligible = devices.filter((device) => {
    const { id } = device;
    const inst = instances.get(id)!;
    const cls = deviceDescriptor(
      device.symbolId,
      resolver.projectContext,
    )?.deviceClass;
    if (
      !inst.conductingChannel ||
      (cls !== "resistor" && cls !== "inductor" && cls !== "diode")
    )
      return false;
    const [a, b] = inst.conductingChannel.map((pin) => roles.pinNet(id, pin));
    return (
      a !== undefined &&
      b !== undefined &&
      !rails.has(a) &&
      !rails.has(b) &&
      (!(inputs.has(a) && outputs.has(b)) ||
        (cls === "resistor" && railFed.has(a))) &&
      (!(inputs.has(b) && outputs.has(a)) ||
        (cls === "resistor" && railFed.has(b)))
    );
  });
  return new Set(eligible.map(({ id }) => id));
}
