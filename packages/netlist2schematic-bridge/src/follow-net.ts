import { endpointKey } from "@icm/derived";
import type { SchematicDocument } from "@icm/model";

// A redraw can split one authored base net across new conductors. Only its
// original identity and surviving terminals tie these fragments to the source.
export function savedNetIds(
  source: SchematicDocument,
  seated: SchematicDocument,
  netId: string,
): Set<string> {
  const original = source.nets.find((n) => n.id === netId);
  if (!original) return new Set();
  const terminalKey = (pin: (typeof original.terminals)[number]) =>
    endpointKey({ kind: "terminal", ...pin });
  const pins = new Set(original.terminals.map(terminalKey));
  return new Set(
    seated.nets
      .filter(
        (n) =>
          n.id === netId ||
          n.terminals.some((pin) => pins.has(terminalKey(pin))),
      )
      .map((n) => n.id),
  );
}
