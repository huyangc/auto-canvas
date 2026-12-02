import type { SchematicDocument } from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import { recognizeStructures } from "./recognize.js";
import { classifyNets } from "./net-roles.js";
import { seriesRcBranches } from "./series-rc-layout.js";

/** A prior auto-layout can have persisted the recognized transistor groups.
 * Permit an exact RC repair only outside those groups. Compare membership
 * with fresh recognition; the group ID prefix does not establish ownership. */
export function sourceRcGroupsUntouched(
  source: SchematicDocument,
  resolver: SymbolResolver,
) {
  if (!source.layoutGroups.length) return true;
  if (source.layoutGroups.some((g) => g.locked || g.kind === "custom"))
    return false;
  const participants = new Set(
    seriesRcBranches(source, resolver).flatMap(({ r, c }) => [
      r.instance.id,
      c.instance.id,
    ]),
  );
  const inferred = recognizeStructures(
    { ...source, layoutGroups: [] },
    classifyNets(source, resolver),
  );
  return source.layoutGroups.every((g) => {
    if (g.objectIds.some((id) => participants.has(id))) return false;
    const match = inferred.find(
      (other) => other.id === g.id && other.kind === g.kind,
    );
    if (!match) return false;
    const members = [...match.members, ...(match.extraMemberIds ?? [])];
    return (
      members.length === g.objectIds.length &&
      members.every((id) => g.objectIds.includes(id))
    );
  });
}
