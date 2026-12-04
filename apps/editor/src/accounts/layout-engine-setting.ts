import { apiUrl } from "../lib/app-url";

export type LayoutEngine = "existing" | "netlist2schematic" | "both";
export interface LayoutEngineSetting {
  engine: LayoutEngine;
  netlist2schematic: { available: boolean; reason?: string };
}

export async function layoutEngineSetting(
  engine?: LayoutEngine,
): Promise<LayoutEngineSetting> {
  const response =
    engine === undefined
      ? // A stalled read must not hold a run in Planning: it falls back to Built-in.
        await fetch(apiUrl("layout-engine"), {
          cache: "no-store",
          signal: AbortSignal.timeout(5000),
        })
      : await fetch(apiUrl("admin/layout-engine"), {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ engine }),
        });
  if (!response.ok)
    throw new Error(
      `Auto Layout engine request failed (HTTP ${response.status})`,
    );
  const setting = await response.json();
  if (
    !["existing", "netlist2schematic", "both"].includes(setting?.engine) ||
    typeof setting.netlist2schematic?.available !== "boolean"
  )
    throw new Error("Invalid Auto Layout engine setting");
  return setting;
}
