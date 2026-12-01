import type { Context, Hono } from "hono";
import type { Pool } from "pg";
import { sanitizeCircuitTags } from "@icm/project-protocol";
import {
  parseCircuitLibraryQuery,
  queryCircuitLibraryPage,
  summarizeUnfilteredCloudRows,
  validTags,
} from "./circuit-library-query.js";
import {
  CloudProjectError,
  SUMMARY_COLUMNS,
  createCloudProject,
  deleteCloudProject,
  getCloudProject,
  opened,
  summary,
  updateCloudProject,
  type ProjectRow,
  type SummaryRow,
  type VersionRow,
} from "./cloud-project-store.js";
const notFound = () => Response.json({ error: "not-found" }, { status: 404 });
async function save(
  c: Context,
  db: Pool,
  userId: string,
  limit: number,
  id?: string,
  restored?: { name: string; projectText: string; tags?: unknown },
) {
  const body =
    restored ?? (await c.req.json<Record<string, unknown>>().catch(() => null));
  if (!body || typeof body.projectText !== "string")
    return c.json({ error: "invalid-fields" }, 400);
  const match = c.req.header("if-match")?.match(/^revision-(\d+)$/u);
  try {
    const project = id
      ? await updateCloudProject(db, userId, id, {
          name: body.name,
          projectText: body.projectText,
          ...(match ? { expectedRevision: Number(match[1]) } : {}),
        })
      : await createCloudProject(db, userId, limit, body);
    return c.json({ project }, id ? 200 : 201);
  } catch (error) {
    if (!(error instanceof CloudProjectError)) throw error;
    if (error.status === 401) c.header("X-Canvas-Session", "expired");
    return c.json({ error: error.code, ...error.details }, error.status);
  }
}
export function registerProjects(
  app: Hono,
  db: Pool,
  userOf: (c: Context) => string,
  limit: number,
): void {
  app.get("/api/projects", async (c) => {
    const userId = userOf(c);
    c.header("cache-control", "no-store");
    const url = new URL(c.req.url);
    if (url.searchParams.size === 0) {
      const result = await db.query<SummaryRow>(
        `SELECT ${SUMMARY_COLUMNS} FROM cloud_projects WHERE user_id = $1 ORDER BY updated_at DESC, id DESC`,
        [userId],
      );
      return c.json({
        projects: result.rows.map(summary),
        limit,
        totalAll: result.rows.length,
        ...summarizeUnfilteredCloudRows(result.rows),
      });
    }
    const query = parseCircuitLibraryQuery(url, { cloud: true });
    if (!query) return c.json({ error: "invalid-cursor" }, 400);
    const { rows, ...page } = await queryCircuitLibraryPage<SummaryRow>(db, {
      table: "cloud_projects",
      scope: "user_id=$1",
      bindings: [userId],
      columns: SUMMARY_COLUMNS,
      query,
      unbounded: !["page", "pageSize", "cursor"].some((key) =>
        url.searchParams.has(key),
      ),
    });
    const totalAll = (
      await db.query<{ count: number }>(
        "SELECT count(*)::int AS count FROM cloud_projects WHERE user_id=$1",
        [userId],
      )
    ).rows[0]!.count;
    return c.json({ projects: rows.map(summary), limit, totalAll, ...page });
  });
  app.post("/api/projects", (c) => save(c, db, userOf(c), limit));
  app.get("/api/projects/:id", async (c) => {
    const userId = userOf(c);
    c.header("cache-control", "no-store");
    const project = await getCloudProject(db, userId, c.req.param("id"));
    return project ? c.json({ project }) : notFound();
  });
  app.put("/api/projects/:id", (c) =>
    save(c, db, userOf(c), limit, c.req.param("id")),
  );
  app.patch("/api/projects/:id", async (c) => {
    const userId = userOf(c);
    const body = await c.req
      .json<{ favorite?: unknown; tags?: unknown }>()
      .catch(() => null);
    if (
      !body ||
      (body.favorite === undefined && body.tags === undefined) ||
      (body.favorite !== undefined && typeof body.favorite !== "boolean") ||
      (body.tags !== undefined && !validTags(body.tags))
    )
      return c.json({ error: "invalid-fields" }, 400);
    const result = await db.query<ProjectRow>(
      "UPDATE cloud_projects SET favorite = COALESCE($1,favorite), tags=COALESCE($4,tags) WHERE id = $2 AND user_id = $3 RETURNING *",
      [
        body.favorite,
        c.req.param("id"),
        userId,
        body.tags === undefined ? null : sanitizeCircuitTags(body.tags),
      ],
    );
    return result.rows[0]
      ? c.json({ project: opened(result.rows[0]) })
      : notFound();
  });
  app.delete("/api/projects/:id", async (c) => {
    const result = await deleteCloudProject(db, userOf(c), c.req.param("id"));
    return result ? c.json(result) : notFound();
  });
  app.get("/api/projects/:id/preview.svg", async (c) => {
    const userId = userOf(c);
    const result = await db.query<ProjectRow>(
      "SELECT * FROM cloud_projects WHERE id = $1 AND user_id = $2",
      [c.req.param("id"), userId],
    );
    const row = result.rows[0];
    if (!row?.preview_svg) return notFound();
    return new Response(row.preview_svg, {
      headers: {
        "content-type": "image/svg+xml; charset=utf-8",
        "cache-control":
          c.req.query("v") === String(row.revision) ||
          (row.preview_revision && c.req.query("v") === row.preview_revision)
            ? "private, max-age=31536000, immutable"
            : "private, no-cache",
      },
    });
  });
  app.use("/api/projects/:id/versions/*", async (c, next) => {
    c.header("cache-control", "private, no-store");
    await next();
  });
  app.get("/api/projects/:id/versions", async (c) => {
    const userId = userOf(c);
    c.header("cache-control", "private, no-store");
    const current = await db.query<Pick<ProjectRow, "revision">>(
      "SELECT revision FROM cloud_projects WHERE id = $1 AND user_id = $2",
      [c.req.param("id"), userId],
    );
    if (!current.rows[0]) return notFound();
    const result = await db.query<
      Pick<VersionRow, "id" | "revision" | "name" | "saved_at">
    >(
      `SELECT v.id, v.revision, v.name, v.saved_at FROM cloud_project_versions v JOIN cloud_projects p ON p.id = v.project_id
      WHERE p.id = $1 AND p.user_id = $2 ORDER BY v.revision DESC`,
      [c.req.param("id"), userId],
    );
    return c.json({
      versions: result.rows.map((row) => ({
        versionId: row.id,
        versionNo: row.revision,
        name: row.name,
        createdAt: row.saved_at.toISOString(),
        author: "",
        tags: [],
      })),
      revision: current.rows[0].revision,
    });
  });
  for (const action of ["project", "preview.svg", "restore"] as const) {
    app.on(
      action === "restore" ? "POST" : "GET",
      `/api/projects/:id/versions/:vid/${action}`,
      async (c) => {
        const userId = userOf(c);
        const result = await db.query<VersionRow>(
          `SELECT v.* FROM cloud_project_versions v JOIN cloud_projects p ON p.id = v.project_id
        WHERE p.id = $1 AND p.user_id = $2 AND v.id = $3`,
          [c.req.param("id"), userId, c.req.param("vid")],
        );
        const version = result.rows[0];
        if (!version) return notFound();
        if (action === "restore")
          return save(c, db, userId, limit, c.req.param("id"), {
            name: version.name,
            projectText: version.project_text,
          });
        if (action === "project")
          return c.json({ projectText: version.project_text });
        return new Response(version.preview_svg, {
          headers: {
            "content-type": "image/svg+xml",
            "cache-control": "private, no-store",
          },
        });
      },
    );
  }
}
