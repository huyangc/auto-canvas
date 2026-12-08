import type { CircuitProject, Instance, SchematicDocument } from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import type { visibleInstanceBounds } from "@icm/derived";
import { pinExit, type pinPoints } from "../geometry.js";
import type { NetRoles } from "../net-roles.js";
import { devicePins } from "../placement-connectivity.js";
import {
  channelPinsV2,
  isMarkerV2,
  polarityV2,
} from "./energy-device-roles.js";
import { deviceClassV2, netPinOwnersV2 } from "./energy-net-conventions.js";
import type { RouteGeometryPair } from "./energy-routing.js";

export function countDcConventionsV2(
  document: SchematicDocument,
  resolver: SymbolResolver,
  roles: NetRoles,
  rails: ReadonlyMap<string, "supply" | "ground">,
  channels: ReadonlyMap<string, readonly [string, string]>,
  devices: readonly Instance[],
  pins: ReturnType<typeof pinPoints>,
  boxes: ReturnType<typeof visibleInstanceBounds>,
  routes: readonly RouteGeometryPair[],
  mirrored: ReadonlySet<string>,
  feedbackNets: ReadonlySet<string>,
  project?: Pick<CircuitProject, "componentDefinitions">,
) {
  const byId = new Map(document.instances.map((i) => [i.id, i]));
  const owners = netPinOwnersV2(devices, resolver, roles);
  const points = new Map(
    pins.map((p) => [p.instanceId + ":" + p.pinName, p.point]),
  );
  const outer = new Set<string>();
  const core = boxes.filter(
    ({ id }) => !isMarkerV2(byId.get(id)!, resolver, project),
  );
  const top = Math.min(...core.map(({ bounds }) => bounds.y));
  const bottom = Math.max(
    ...core.map(({ bounds }) => bounds.y + bounds.height),
  );
  const margin = 2 * document.presentation.grid;
  const isOuter = (rail: "ground" | "supply", y: number) =>
    rail === "supply" ? y <= top + margin : y >= bottom - margin;
  const supplyYs: number[] = [];
  const groundYs: number[] = [];
  let potentialInversions = 0;
  for (const pin of pins) {
    const marker = byId.get(pin.instanceId);
    if (!marker || !isMarkerV2(marker, resolver, project)) continue;
    const net = roles.pinNet(pin.instanceId, pin.pinName);
    const rail = net && rails.get(net);
    if (!net || !rail) continue;
    const { y } = pin.point;
    if (isOuter(rail, y)) outer.add(net);
    if (mirrored.has(marker.id)) continue;
    (rail === "supply" ? supplyYs : groundYs).push(y);
    if (core.length && (rail === "supply" ? y > bottom : y < top))
      potentialInversions++;
  }
  if (
    supplyYs.length > 0 &&
    groundYs.length > 0 &&
    Math.min(...supplyYs) > Math.max(...groundYs)
  )
    potentialInversions++;
  for (const { logicalNet, segments } of routes) {
    const rail = rails.get(logicalNet);
    if (
      rail &&
      segments.some(({ from, to }) => from.y === to.y && isOuter(rail, from.y))
    )
      outer.add(logicalNet);
  }
  const onRail = (instance: Instance, end: 0 | 1) => {
    const pin = channels.get(instance.id)?.[end];
    return pin !== undefined && rails.has(roles.pinNet(instance.id, pin) ?? "");
  };
  for (const [net, pinsOnNet] of owners) {
    const rail = rails.get(net);
    const instances = [
      ...new Map(
        pinsOnNet.map(({ instance }) => [instance.id, instance]),
      ).values(),
    ].filter(
      (instance) =>
        !mirrored.has(instance.id) &&
        // A current arrow does not impose a voltage order between its pins.
        !["current-source", "vccs", "cccs"].includes(
          deviceClassV2(instance, resolver, project) ?? "",
        ),
    );
    if (!rail) {
      const signal = roles.byNet.get(net) === "output" || feedbackNets.has(net);
      for (const a of instances) {
        const low = channels.get(a.id)?.[1];
        if (!low || roles.pinNet(a.id, low) !== net) continue;
        const pa = a.placement!.position;
        for (const b of instances) {
          const high = channels.get(b.id)?.[0];
          const pb = b.placement!.position;
          if (
            a.id === b.id ||
            !high ||
            roles.pinNet(b.id, high) !== net ||
            pa.y <= pb.y
          )
            continue;
          const aContact = points.get(a.id + ":" + low);
          const bContact = points.get(b.id + ":" + high);
          const alignedContacts =
            aContact && bContact && aContact.x === bContact.x;
          if (
            Math.abs(pa.x - pb.x) >= margin &&
            (signal || (!alignedContacts && onRail(a, 0) && onRail(b, 1)))
          )
            continue;
          potentialInversions++;
        }
      }
    } else if (outer.has(net)) {
      for (const instance of instances) {
        const kind = deviceClassV2(instance, resolver, project);
        if (kind !== "resistor" && kind !== "inductor" && kind !== "diode")
          continue;
        const pair = devicePins(instance, resolver);
        if (pair.length !== 2) continue;
        const railPin = pair.find(
          (p) => roles.pinNet(instance.id, p.name) === net,
        );
        const otherPin = pair.find(
          (p) => roles.pinNet(instance.id, p.name) !== net,
        );
        const railPt = railPin && points.get(instance.id + ":" + railPin.name);
        const otherPt =
          otherPin && points.get(instance.id + ":" + otherPin.name);
        if (
          railPt &&
          otherPt &&
          (rail === "supply" ? railPt.y > otherPt.y : railPt.y < otherPt.y)
        )
          potentialInversions++;
      }
    }
  }

  let transistorOrientationViolations = 0;
  for (const instance of devices) {
    if (mirrored.has(instance.id)) continue;
    const channel = channelPinsV2(instance, resolver, project);
    const polarity = polarityV2(instance, resolver, project);
    if (channels.has(instance.id) && channel && polarity) {
      const drain = roles.pinNet(instance.id, channel.drain);
      const source = roles.pinNet(instance.id, channel.source);
      if (drain !== undefined && drain === source) continue;
      const low = polarity === "p" ? channel.drain : channel.source;
      const pin = devicePins(instance, resolver).find(
        ({ name }) => name === low,
      );
      if (pin && pinExit(pin, instance.placement!).y !== 1)
        transistorOrientationViolations++;
    }
    if (deviceClassV2(instance, resolver, project) === "voltage-source") {
      const pos = points.get(instance.id + ":+");
      const neg = points.get(instance.id + ":-");
      if (pos && neg && pos.y > neg.y) transistorOrientationViolations++;
    }
  }
  return { potentialInversions, transistorOrientationViolations };
}
