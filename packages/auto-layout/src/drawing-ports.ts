import { equalJsonValue, type SchematicDocument } from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import { portSeatReader } from "./place-markers.js";
import { classifyNets } from "./net-roles.js";
import { planningMemo } from "./planning-reuse.js";

export type PortCheck = (
  before: SchematicDocument,
  after: SchematicDocument,
) => boolean;

// A channel cut can invalidate a port seat even when the port itself
// does not move. Rebuild R146 choices from the new host geometry, without
// the incumbent. Do not make an existing nonstandard seat a new error.
export function preservePortSeats(
  resolver: SymbolResolver,
  stopped: () => boolean,
): PortCheck {
  function missing(doc: SchematicDocument) {
    return planningMemo(doc, resolver, "unreproduciblePorts", () => {
      const ids = new Set<string>();
      const ports = doc.instances.filter(
        (i) => i.symbolId === "port" || i.symbolId === "port-filled",
      );
      if (!ports.length) return ids;
      const roles = classifyNets(doc, resolver);
      const generated = portSeatReader(doc, resolver, roles);
      for (const port of ports) {
        if (stopped()) return;
        const net = roles.pinNet(port.id, "P");
        const at = port.placement?.position;
        if (!net || !at || roles.rails.has(net)) continue;
        if (!generated(port.id, at)) ids.add(port.id);
      }
      return ids;
    });
  }
  return (before, after) => {
    if (stopped()) return false;
    if (equalJsonValue(before.instances, after.instances)) return true;
    const invalid = missing(after);
    if (!invalid || stopped()) return false;
    if (!invalid.size) return true;
    const prior = missing(before);
    return !!prior && !stopped() && [...invalid].every((id) => prior.has(id));
  };
}
