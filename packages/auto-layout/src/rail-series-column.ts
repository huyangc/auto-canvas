import {
  buildDocumentDerivedContext,
  endpointKey,
  type DocumentDerivedContext,
} from "@icm/derived";
import {
  equalJsonValue,
  isPowerMarkerSymbol,
  routeEndpoints,
  type Point,
  type RouteEndpoint,
  type SchematicDocument,
} from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import { pinExit, transformPoint } from "./geometry.js";
import { classifyNets } from "./net-roles.js";
import { devicePins, isMarker } from "./placement-connectivity.js";
import { privateSeriesJunctions } from "./series-rc-layout.js";
import { compareIds } from "./recognize.js";
import type { Placement } from "./types.js";

type Pin = { instanceId: string; pinName: string };
const endpoint = (pin: Pin) => ({ kind: "terminal" as const, ...pin });

/** Physical length to a specified terminal, across real route endpoints and
 * coincident contacts. Two disconnected supply aliases do not make a wire. */
function traceLength(ctx: DocumentDerivedContext, net: string, a: Pin, b: Pin) {
  const node = (e: RouteEndpoint) => {
    const key = endpointKey(e);
    return ctx.contactEvidence.byEndpointKey.get(key)?.id ?? key;
  };
  const edges = new Map<string, { to: string; length: number }[]>();
  for (const route of ctx.routesByNetId.get(net) ?? []) {
    if (route.members || (route.presentation && route.presentation !== "wire"))
      return Infinity;
    const points = ctx.routingGeometry.routes.get(route.id)?.centerline;
    if (!points) return Infinity;
    let length = 0;
    for (let i = 1; i < points.length; i++)
      length += Math.hypot(
        points[i]!.x - points[i - 1]!.x,
        points[i]!.y - points[i - 1]!.y,
      );
    const [start, end] = routeEndpoints(route);
    for (const [from, to] of [
      [node(start), node(end)],
      [node(end), node(start)],
    ] as const) {
      const exits = edges.get(from) ?? [];
      exits.push({ to, length });
      edges.set(from, exits);
    }
  }
  const target = node(endpoint(b)),
    queue = [{ to: node(endpoint(a)), length: 0 }],
    seen = new Set<string>();
  while (queue.length) {
    queue.sort((a, b) => b.length - a.length);
    const next = queue.pop()!;
    if (next.to === target) return next.length;
    if (seen.has(next.to)) continue;
    seen.add(next.to);
    for (const exit of edges.get(next.to) ?? [])
      if (!seen.has(exit.to))
        queue.push({ to: exit.to, length: next.length + exit.length });
  }
  return Infinity;
}

export function* railSeriesColumns(
  doc: SchematicDocument,
  res: SymbolResolver,
) {
  // A degree-two private junction identifies the middle of a series chain.
  if (doc.instances.filter((i) => i.symbolId === "resistor").length < 2) return;
  const ctx = buildDocumentDerivedContext(doc, res),
    roles = classifyNets(doc, res);
  const grid = doc.presentation.grid;
  const part = (p: Pin) => {
    const instance = ctx.instancesById.get(p.instanceId);
    if (!instance?.placement || instance.symbolId !== "resistor") return;
    const pins = devicePins(instance, res);
    const inner = pins.find((x) => x.name === p.pinName),
      outer = pins.find((x) => x.name !== p.pinName);
    const outerNet = outer && roles.pinNet(instance.id, outer.name);
    if (pins.length !== 2 || !inner || !outer || !outerNet) return;
    return { instance, inner, outer, outerNet };
  };
  const protectedIds = new Set(
    [...doc.constraints, ...doc.layoutGroups].flatMap((g) => g.objectIds),
  );
  const junctions = privateSeriesJunctions(doc, ctx.logicalNetResolution);
  for (const mid of junctions.sort((a, b) => compareIds(a.id, b.id))) {
    if (roles.rails.has(mid.id)) continue;
    const [a, b] = mid.terminals.map(part);
    if (!a || !b || a.instance === b.instance) continue;
    const [load, foot] = roles.rails.has(a.outerNet) ? [b, a] : [a, b];
    const rail = roles.rails.get(foot.outerNet),
      signal = load.outerNet;
    if (
      !rail ||
      roles.rails.has(signal) ||
      signal === mid.id ||
      protectedIds.has(load.instance.id) ||
      protectedIds.has(foot.instance.id)
    )
      continue;
    const nets = new Set([signal, mid.id, foot.outerNet]);
    if (
      [...nets].some(
        (id) =>
          ctx.logicalNetResolution.byBaseNetId.get(id)?.baseNetIds.length !==
            1 || ctx.netsById.get(id)?.terminals.some((t) => t.memberId),
      )
    )
      continue;
    const markerPins = ctx.netsById
      .get(foot.outerNet)
      ?.terminals.filter((p) =>
        isPowerMarkerSymbol(ctx.instancesById.get(p.instanceId)!.symbolId),
      );
    if (markerPins?.length !== 1) continue;
    const railPin = markerPins[0]!,
      footPin = { instanceId: foot.instance.id, pinName: foot.outer.name };
    const railLength = traceLength(ctx, foot.outerNet, footPin, railPin);
    if (!Number.isFinite(railLength)) continue;
    const sign = rail === "ground" ? 1 : -1;
    const signalPin = {
      instanceId: load.instance.id,
      pinName: load.outer.name,
    };
    const innerA = { instanceId: load.instance.id, pinName: load.inner.name };
    const innerB = { instanceId: foot.instance.id, pinName: foot.inner.name };
    const oldInner = traceLength(ctx, mid.id, innerA, innerB);
    const railContact = ctx.endpointConnections.get(
      endpointKey(endpoint(railPin)),
    );
    if (!railContact || !Number.isFinite(oldInner) || oldInner < grid) continue;
    const hosts =
      ctx.netsById
        .get(signal)
        ?.terminals.filter(
          (p) =>
            p.instanceId !== load.instance.id &&
            !isMarker(ctx.instancesById.get(p.instanceId)!),
        )
        .sort(
          (a, b) =>
            compareIds(a.instanceId, b.instanceId) ||
            compareIds(a.pinName, b.pinName),
        ) ?? [];
    const orient = (p: typeof load, name: string, at: Point) => {
      const pin = devicePins(p.instance, res).find((pin) => pin.name === name)!;
      for (const rotation of [0, 90, 180, 270] as const) {
        const pose = { ...p.instance.placement!, rotation };
        if (pinExit(pin, pose).y !== -sign) continue;
        const offset = transformPoint(pin.at, { x: 0, y: 0 }, pose);
        return {
          ...pose,
          position: { x: at.x - offset.x, y: at.y - offset.y },
        };
      }
    };
    for (const host of hosts) {
      const h = ctx.endpointConnections.get(endpointKey(endpoint(host)));
      if (h?.outward?.y !== sign || h.outward.x !== 0) continue;
      const oldLead = traceLength(ctx, signal, host, signalPin);
      if (!Number.isFinite(oldLead)) continue;
      for (const span of [2, 1]) {
        if (span * grid > oldLead) continue;
        const at = {
          x: h.contactPoint.x,
          y: h.contactPoint.y + sign * span * grid,
        };
        const upper = orient(load, load.outer.name, at);
        if (!upper) continue;
        const joint = transformPoint(load.inner.at, upper.position, upper);
        const lower = orient(foot, foot.inner.name, {
          x: joint.x,
          y: joint.y + sign * grid,
        });
        if (
          !lower ||
          (equalJsonValue(upper, load.instance.placement) &&
            equalJsonValue(lower, foot.instance.placement))
        )
          continue;
        // The routed path cannot be shorter than the distance between its
        // ends. Leave a good outside lead alone if the new foot cannot reach
        // the original marker within its existing wire length.
        const railExit = transformPoint(foot.outer.at, lower.position, lower);
        if (
          Math.hypot(
            railContact.contactPoint.x - railExit.x,
            railContact.contactPoint.y - railExit.y,
          ) > railLength
        )
          continue;
        const moves = new Map<string, Placement>([
          [load.instance.id, upper],
          [foot.instance.id, lower],
        ]);
        if (
          [...moves.values()].some(
            (p) => p.position.x % grid || p.position.y % grid,
          )
        )
          continue;
        yield {
          moves,
          nets,
          accepts(after: SchematicDocument) {
            const out = buildDocumentDerivedContext(after, res);
            const newRail = traceLength(out, foot.outerNet, footPin, railPin);
            return (
              traceLength(out, signal, host, signalPin) === span * grid &&
              traceLength(out, mid.id, innerA, innerB) === grid &&
              newRail <= railLength &&
              (span * grid < oldLead || grid < oldInner || newRail < railLength)
            );
          },
        };
      }
    }
  }
}
