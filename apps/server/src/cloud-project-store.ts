import { randomInt } from "node:crypto";
import { createEmptyProject } from "@icm/model";
import type { Pool, PoolClient } from "pg";
import {
  CURRENT_PROJECT_FILE_VERSION,
  deriveCircuitLibraryMetadata,
  parseProject,
  sanitizeCircuitTags,
  serializeProject,
} from "@icm/project-protocol";
import {
  libraryMetadataSummary,
  metadataColumns,
  previewRevisionOf,
  validTags,
  type LibraryMetadataRow,
} from "./circuit-library-query.js";
import { renderPreview } from "./preview.js";

export interface ProjectRow extends LibraryMetadataRow {
  id: string;
  name: string;
  updated_at: Date;
  revision: number;
  schema_version: number;
  project_text: string;
  preview_svg: string;
  favorite: boolean;
}
export interface VersionRow {
  id: string;
  revision: number;
  name: string;
  saved_at: Date;
  project_text: string;
  preview_svg: string;
}

/** Columns a summary reads: listing never loads project text or previews. */
export const SUMMARY_COLUMNS = `id, name, updated_at, revision, schema_version, favorite, ${metadataColumns}`;
export type SummaryRow = Omit<ProjectRow, "project_text" | "preview_svg">;

export function summary(row: SummaryRow) {
  return {
    id: row.id,
    name: row.name,
    updatedAt: row.updated_at.toISOString(),
    revision: row.revision,
    schemaVersion: row.schema_version,
    favorite: row.favorite,
    ...libraryMetadataSummary(row),
  };
}
export function opened(row: ProjectRow) {
  return { ...summary(row), projectText: row.project_text };
}
export async function listCloudProjects(db: Pool | PoolClient, userId: string) {
  const result = await db.query<SummaryRow>(
    `SELECT ${SUMMARY_COLUMNS} FROM cloud_projects WHERE user_id = $1 ORDER BY updated_at DESC, id DESC`,
    [userId],
  );
  return result.rows.map(summary);
}
async function transaction<T>(
  db: Pool,
  operation: (connection: PoolClient) => Promise<T>,
): Promise<T> {
  const connection = await db.connect();
  try {
    await connection.query("BEGIN");
    const result = await operation(connection);
    await connection.query("COMMIT");
    return result;
  } catch (error) {
    await connection.query("ROLLBACK");
    throw error;
  } finally {
    connection.release();
  }
}
function shortId(): string {
  const alphabet = "23456789abcdefghjkmnpqrstvwxyz";
  return Array.from(
    { length: 10 },
    () => alphabet[randomInt(alphabet.length)],
  ).join("");
}
export type ProjectSummary = ReturnType<typeof summary>;
export class CloudProjectError extends Error {
  constructor(
    readonly code: string,
    readonly status: 400 | 401 | 404 | 409 | 413 | 428,
    readonly details: Record<string, unknown> = {},
  ) {
    super(code);
  }
}
export function emptyCloudProject(name: string) {
  const project = createEmptyProject(shortId(), name);
  project.documents[0]!.id = "main";
  project.topDocumentId = "main";
  return project;
}
export function createCloudProject(
  db: Pool,
  userId: string,
  limit: number,
  body: { name?: unknown; projectText?: unknown; tags?: unknown } = {},
) {
  return save(
    db,
    userId,
    {
      ...body,
      projectText:
        body.projectText === undefined
          ? serializeProject(
              emptyCloudProject(
                typeof body.name === "string" ? body.name : "Untitled",
              ),
            )
          : body.projectText,
    },
    limit,
  );
}
export function updateCloudProject(
  db: Pool,
  userId: string,
  id: string,
  body: { name?: unknown; projectText: unknown; expectedRevision?: number },
) {
  return save(db, userId, body, 0, id, body.expectedRevision);
}
async function save(
  db: Pool,
  userId: string,
  body: { name?: unknown; projectText: unknown; tags?: unknown },
  limit: number,
  id?: string,
  expectedRevision?: number,
) {
  const name =
    body?.name == null
      ? ""
      : typeof body.name === "string"
        ? body.name.trim()
        : null;
  if (
    !body ||
    (!id && body.tags !== undefined && !validTags(body.tags)) ||
    name === null ||
    name.length > 120 ||
    typeof body.projectText !== "string"
  )
    throw new CloudProjectError("invalid-fields", 400);
  if (Buffer.byteLength(body.projectText, "utf8") > 2 * 1024 * 1024)
    throw new CloudProjectError("too-large", 413);
  let project;
  try {
    project = parseProject(body.projectText);
  } catch {
    throw new CloudProjectError("invalid-project", 400);
  }
  if (id && expectedRevision === undefined)
    throw new CloudProjectError("expected-revision-required", 428);
  const text = serializeProject(project);
  // Tags are shelf metadata owned by POST (initial) and PATCH (updates), like
  // favorite, so a schematic PUT never silently overwrites newer PATCHed tags.
  const initialTags =
    !id && body.tags !== undefined ? sanitizeCircuitTags(body.tags) : [];
  const metadata = deriveCircuitLibraryMetadata(project);
  return transaction(db, async (connection) => {
    if (!id) {
      // The user row serializes creates so simultaneous requests cannot exceed the limit.
      // An account deleted since its session was checked owns nothing.
      const owner = await connection.query(
        "SELECT id FROM users WHERE id = $1 FOR UPDATE",
        [userId],
      );
      if (!owner.rowCount) {
        // As the authentication step answers, so the editor ends the session.
        throw new CloudProjectError("unauthorized", 401);
      }
      const count = await connection.query<{ count: string }>(
        "SELECT count(*) FROM cloud_projects WHERE user_id = $1",
        [userId],
      );
      if (Number(count.rows[0]!.count) >= limit)
        throw new CloudProjectError("project-limit", 409, {
          projects: await listCloudProjects(connection, userId),
        });
      const preview = await renderPreview(project);
      const result = await connection.query<ProjectRow>(
        `INSERT INTO cloud_projects
        (id, user_id, name, schema_version, project_text, preview_svg, component_count, component_count_version, netlistable, netlistable_version, preview_revision, tags)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING *`,
        [
          shortId(),
          userId,
          name,
          CURRENT_PROJECT_FILE_VERSION,
          text,
          preview,
          metadata.componentCount,
          metadata.componentCountVersion,
          metadata.netlistable,
          metadata.netlistableVersion,
          previewRevisionOf(preview),
          initialTags,
        ],
      );
      return summary(result.rows[0]!);
    }
    const result = await connection.query<ProjectRow>(
      "SELECT * FROM cloud_projects WHERE id = $1 AND user_id = $2 FOR UPDATE",
      [id, userId],
    );
    const current = result.rows[0];
    if (!current) throw new CloudProjectError("not-found", 404);
    if (
      current.name === name &&
      current.schema_version === CURRENT_PROJECT_FILE_VERSION &&
      current.project_text === text
    )
      return summary(current);
    if (current.revision !== expectedRevision)
      throw new CloudProjectError("revision-conflict", 409, {
        project: summary(current),
      });
    const preview = await renderPreview(project);
    await connection.query(
      `INSERT INTO cloud_project_versions
      (id, project_id, revision, name, saved_at, schema_version, project_text, preview_svg)
      SELECT id || ':' || revision, id, revision, name, updated_at, schema_version, project_text, preview_svg
      FROM cloud_projects WHERE id = $1 AND user_id = $2`,
      [id, userId],
    );
    const updated = await connection.query<ProjectRow>(
      `UPDATE cloud_projects
      SET name = $1, updated_at = clock_timestamp(), revision = revision + 1, schema_version = $2, project_text = $3, preview_svg = $4,
          component_count = $8, component_count_version = $9, netlistable = $10, netlistable_version = $11, preview_revision = $12
      WHERE id = $5 AND user_id = $6 AND revision = $7 RETURNING *`,
      [
        name,
        CURRENT_PROJECT_FILE_VERSION,
        text,
        preview,
        id,
        userId,
        expectedRevision,
        metadata.componentCount,
        metadata.componentCountVersion,
        metadata.netlistable,
        metadata.netlistableVersion,
        previewRevisionOf(preview),
      ],
    );
    await connection.query(
      `DELETE FROM cloud_project_versions v USING cloud_projects p
      WHERE v.project_id = p.id AND p.id = $1 AND p.user_id = $2 AND v.id NOT IN
      (SELECT id FROM cloud_project_versions WHERE project_id = $1 ORDER BY revision DESC LIMIT 3)`,
      [id, userId],
    );
    return summary(updated.rows[0]!);
  });
}

export async function getCloudProject(db: Pool, userId: string, id: string) {
  const result = await db.query<ProjectRow>(
    "SELECT * FROM cloud_projects WHERE id = $1 AND user_id = $2",
    [id, userId],
  );
  return result.rows[0] ? opened(result.rows[0]) : null;
}
export function deleteCloudProject(db: Pool, userId: string, id: string) {
  return transaction(db, async (connection) => {
    const result = await connection.query(
      "DELETE FROM cloud_projects WHERE id = $1 AND user_id = $2 RETURNING id",
      [id, userId],
    );
    return result.rowCount
      ? { deleted: id, projects: await listCloudProjects(connection, userId) }
      : null;
  });
}
