import {
  buildEndpointObjectLookup,
  resolveEndpointConnection,
} from "@icm/derived";
import type { SchematicDocument } from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import { geometryProblem, placementPitch, withPlacements } from "./geometry.js";
import { mosPolarity, type NetRoles } from "./net-roles.js";
import { recognizeSubstructures } from "./recognize.js";
import type { Placement, SymmetryComponent } from "./types.js";

/** Align the two drains of a shared-source pair with the facing sources of
 * its series partners. When the pairs share a row, open one row on the source
 * side of those partners, translating everything beyond that row together. */
export function stackedInputPair(
  document: SchematicDocument,
  resolver: SymbolResolver,
  roles: NetRoles,
  stages: SymmetryComponent[],
  poses: ReadonlyMap<string, Placement>,
  preservesAxes: (next: ReadonlyMap<string, Placement>) => boolean,
): Map<string, Placement> | undefined {
  const lookup = buildEndpointObjectLookup(document);
  const polarity = (id: string) =>
    mosPolarity(lookup.instancesById.get(id)!.symbolId);
  const row = (id: string) => poses.get(id)!.position.y;
  const pin = (id: string, name: string) =>
    resolveEndpointConnection(
      document,
      resolver,
      { kind: "terminal", instanceId: id, pinName: name },
      lookup,
    );
  function columnOffset(input: string, partner: string) {
    const drain = pin(input, "D"),
      source = pin(partner, "S");
    if (
      !drain?.outward ||
      !source?.outward ||
      !source.outward.y ||
      source.outward.x ||
      drain.outward.x ||
      source.outward.y !== -drain.outward.y
    )
      return;
    const dx = source.contactPoint.x - drain.contactPoint.x;
    if (dx % document.presentation.grid) return;
    return { dx, side: source.outward.y };
  }
  const { structures } = recognizeSubstructures(document, roles);
  for (const pair of structures) {
    if (pair.kind !== "differential-pair") continue;
    const inputs = pair.members.filter((m) => m.role === "input");
    if (inputs.length !== 2 || inputs.some((m) => m.instanceIds.length !== 1))
      continue;
    const a = inputs[0]!.instanceIds[0]!,
      b = inputs[1]!.instanceIds[0]!;
    const kind = polarity(a);
    if (!kind || row(a) !== row(b)) continue;
    const stage = stages.find((s) =>
      s.pairs.some((p) => p.includes(a) && p.includes(b)),
    );
    if (!stage) continue;
    const drainA = roles.pinNet(a, "D"),
      drainB = roles.pinNet(b, "D");
    for (const [u, v] of stage.pairs) {
      if (kind !== polarity(u) || kind !== polarity(v) || row(u) !== row(v))
        continue;
      const [left, right] = roles.pinNet(u, "S") === drainA ? [u, v] : [v, u];
      if (
        roles.pinNet(left, "S") !== drainA ||
        roles.pinNet(right, "S") !== drainB
      )
        continue;
      const first = columnOffset(a, left),
        second = columnOffset(b, right);
      if (!first || !second || first.side !== second.side) continue;
      const distance = (row(a) - row(u)) * first.side;
      if (distance < 0 || (distance > 0 && !first.dx && !second.dx)) continue;
      const dy = distance === 0 ? placementPitch(roles).row * first.side : 0;
      const next = new Map(poses);
      for (const [id, old] of poses) {
        const input = id === a || id === b;
        if (!input && (!dy || (row(id) - row(u)) * first.side <= 0)) continue;
        const dx = id === a ? first.dx : id === b ? second.dx : 0;
        next.set(id, {
          ...old,
          position: { x: old.position.x + dx, y: old.position.y + dy },
        });
      }
      if (
        preservesAxes(next) &&
        !geometryProblem(withPlacements(document, next), resolver)
      )
        return next;
    }
  }
}
