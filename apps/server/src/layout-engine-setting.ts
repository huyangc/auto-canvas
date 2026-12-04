import type { Hono } from "hono";
import type { Pool } from "pg";
import type { Netlist2schematicJobs } from "./netlist2schematic-jobs.js";

export function registerLayoutEngineSetting(
  app: Hono,
  db: Pool,
  jobs: Pick<Netlist2schematicJobs, "health">,
) {
  const view = (engine: string) => {
    const { available, reason } = jobs.health();
    return {
      engine,
      netlist2schematic: { available, ...(reason && { reason }) },
    };
  };
  app.get("/api/layout-engine", async (c) => {
    c.header("Cache-Control", "private, no-store");
    if (!c.get("sessionUser")) return c.json({ error: "unauthorized" }, 401);
    const { rows } = await db.query<{ value: string }>(
      "SELECT value FROM app_settings WHERE key = 'layoutEngine'",
    );
    return c.json(view(rows[0]?.value ?? "existing"));
  });
  app.put("/api/admin/layout-engine", async (c) => {
    c.header("Cache-Control", "private, no-store");
    const user = c.get("sessionUser");
    if (!user) return c.json({ error: "unauthorized" }, 401);
    if (!user.isAdmin) return c.json({ error: "forbidden" }, 403);
    const body = await c.req.json().catch(() => null);
    if (
      !body ||
      Object.keys(body).length !== 1 ||
      !["existing", "netlist2schematic", "both"].includes(body.engine)
    )
      return c.json({ error: "invalid-fields" }, 400);
    await db.query(
      `INSERT INTO app_settings(key, value, updated_by)
       VALUES ('layoutEngine', to_jsonb($1::text), $2)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value,
         updated_by = EXCLUDED.updated_by, updated_at = now()`,
      [body.engine, user.id],
    );
    return c.json(view(body.engine));
  });
}
