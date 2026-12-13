import type { SchematicDocument } from "@icm/model";
import type { SymbolResolver } from "@icm/symbols";
import { classifyNets, type NetRoles } from "./net-roles.js";

/** Explicit interface direction wins; otherwise reuse the existing Net role. */
export function portDirection(
  document: SchematicDocument,
  roles: NetRoles,
  net: string,
): "input" | "output" | undefined {
  if (roles.rails.has(net)) return undefined;
  const directions = new Set(
    document.netlist?.terminals
      .filter((t) => t.netId === net)
      .map((t) => t.direction),
  );
  if (directions.has("input") !== directions.has("output"))
    return directions.has("input") ? "input" : "output";
  const role = roles.byNet.get(net);
  return role === "input" || role === "output" ? role : undefined;
}

export function portRoles(source: SchematicDocument, resolver: SymbolResolver) {
  const roles = classifyNets(source, resolver);
  const ports = source.instances.flatMap((i) => {
    if (i.symbolId !== "port" && i.symbolId !== "port-filled") return [];
    const net = roles.pinNet(i.id, "P");
    if (!net) return [];
    const dir = portDirection(source, roles, net);
    return dir ? [{ id: i.id, net, left: dir === "input" }] : [];
  });
  return { roles, ports };
}
