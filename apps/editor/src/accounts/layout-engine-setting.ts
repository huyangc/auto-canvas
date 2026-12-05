import { apiUrl } from "../lib/app-url";

export type LayoutEngine = "existing" | "netlist2schematic" | "both";
export interface LayoutEngineSetting {
  engine: LayoutEngine;
  netlist2schematic: { available: boolean; reason?: string };
}

export async function layoutEngineSetting(
  engine?: LayoutEngine,
): Promise<LayoutEngineSetting> {
  // A stalled read must not hold a run in Planning: it falls back to Built-in.
  const signal = AbortSignal.timeout(engine === undefined ? 5000 : 10_000);
  try {
    const response =
      engine === undefined
        ? await fetch(apiUrl("layout-engine"), { cache: "no-store", signal })
        : await fetch(apiUrl("admin/layout-engine"), {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ engine }),
            signal,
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
  } catch (error) {
    if (
      engine !== undefined &&
      (signal.aborted ||
        ((error instanceof Error || error instanceof DOMException) &&
          error.name === "TimeoutError"))
    )
      throw new Error("Saving the Auto Layout algorithm timed out");
    throw error;
  }
}
