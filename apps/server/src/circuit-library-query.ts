import { createHash } from "node:crypto";
import type { Pool, QueryResultRow } from "pg";
import {
  ALL_KNOWN_CIRCUIT_LIBRARY_TAGS,
  CIRCUIT_LIBRARY_COMPONENT_RANGES,
  CIRCUIT_LIBRARY_CUSTOM_TAG_GROUP,
  COMPONENT_COUNT_RULE_VERSION,
  NETLIST_MARK_RULE_VERSION,
  deriveCircuitLibraryMetadata,
  knownTagsForCircuitGroup,
  parseProject,
  circuitTagGroup,
  normalizeCircuitSearchText,
  expandCircuitSearchTokens,
  parseCircuitLibraryOrder,
  type CircuitLibraryOrder,
  parseCsvParam,
  requestedComponentRanges,
  sanitizeCircuitTagGroups,
  sanitizeCircuitTags,
} from "@icm/project-protocol";

const tables = [
  "cloud_projects",
  "group_projects",
  "notebook_projects",
] as const;
type Table = (typeof tables)[number];
export interface LibraryMetadataRow {
  component_count: number;
  component_count_version: number;
  netlistable: boolean;
  netlistable_version: number;
  tags: string[];
  preview_revision: string;
}
export const metadataColumns =
  "component_count, component_count_version, netlistable, netlistable_version, tags, preview_revision";
export function libraryMetadataSummary(row: LibraryMetadataRow) {
  return {
    ...(row.component_count_version > 0
      ? { componentCount: row.component_count }
      : {}),
    netlistable: row.netlistable,
    tags: row.tags,
    previewRevision: row.preview_revision,
  };
}
export function validTags(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((tag) => typeof tag === "string");
}
export function previewRevisionOf(svg: string) {
  return svg ? createHash("sha256").update(svg).digest("hex").slice(0, 16) : "";
}

type SortField = {
  expression: string;
  ascending: boolean;
  type: "text" | "timestamp" | "integer";
};
function sortFields(order: CircuitLibraryOrder): SortField[] {
  const ascending = order === "oldest" || order === "name";
  const id: SortField = { expression: "id", ascending, type: "text" };
  if (order === "name" || order === "name-desc")
    return [{ expression: "lower(name)", ascending, type: "text" }, id];
  const date: SortField = {
    expression: "updated_at",
    ascending,
    type: "timestamp",
  };
  if (order === "parts" || order === "fewest")
    return [
      {
        expression: `CASE WHEN component_count_version > 0 THEN component_count ELSE ${order === "parts" ? -1 : 1000000000} END`,
        ascending: order === "fewest",
        type: "integer",
      },
      date,
      id,
    ];
  return [date, id];
}
function cursorKey(
  raw: string,
  order: CircuitLibraryOrder,
): (string | number)[] | null {
  try {
    if (!/^[\w-]+$/u.test(raw)) return null;
    const cursor = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
    const fields = sortFields(order);
    if (
      cursor.order !== order ||
      !Array.isArray(cursor.key) ||
      cursor.key.length !== fields.length
    )
      return null;
    const valid = fields.every(({ type }, i) => {
      const v = cursor.key[i];
      if (type === "integer")
        return Number.isInteger(v) && v >= -2147483648 && v <= 2147483647;
      if (typeof v !== "string" || v.includes("\0")) return false;
      if (type === "text") return true;
      if (
        !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/u.test(v) ||
        v.startsWith("0000")
      )
        return false;
      const millis = v.slice(0, 23) + "Z";
      const date = new Date(millis);
      return Number.isFinite(date.getTime()) && date.toISOString() === millis;
    });
    return valid ? cursor.key : null;
  } catch {
    return null;
  }
}
export function parseCircuitLibraryQuery(
  url: URL,
  options: { cloud?: boolean; author?: boolean },
) {
  const p = url.searchParams;
  const order = parseCircuitLibraryOrder(p.get("order"));
  const cursor = p.has("cursor") ? cursorKey(p.get("cursor")!, order) : null;
  if (p.has("cursor") && !cursor) return null;
  const integer = (key: string, fallback: number) => {
    const raw = p.get(key);
    const n = Number(raw);
    return raw?.trim() && Number.isSafeInteger(n) ? n : fallback;
  };
  return {
    search: normalizeCircuitSearchText(
      (p.get("q") ?? "").slice(0, 200).replaceAll("\0", ""),
    ),
    parts: requestedComponentRanges(parseCsvParam(p.get("parts") ?? undefined)),
    tags: sanitizeCircuitTags(parseCsvParam(p.get("tags") ?? undefined), 256),
    tagGroups: sanitizeCircuitTagGroups(
      parseCsvParam(p.get("tagGroups") ?? undefined),
    ),
    netlistable:
      p.get("netlistable") === "1"
        ? true
        : p.get("netlistable") === "0"
          ? false
          : null,
    favorite: options.cloud && p.get("favorite") === "1",
    author: options.author ? p.get("author")?.replaceAll("\0", "") : null,
    order,
    page: Math.max(1, integer("page", 1)),
    pageSize: Math.min(60, Math.max(1, integer("pageSize", 24))),
    cursor,
    includeStats: p.get("includeStats") !== "0",
  };
}
type Query = NonNullable<ReturnType<typeof parseCircuitLibraryQuery>>;
interface Config {
  table: Table;
  columns: string;
  scope: string;
  bindings: string[];
  query: Query;
  unbounded?: boolean;
  offset?: number;
}
function rangeSql(range: (typeof CIRCUIT_LIBRARY_COMPONENT_RANGES)[number]) {
  return range.max === null
    ? `component_count >= ${range.min}`
    : `component_count BETWEEN ${range.min} AND ${range.max}`;
}
function conditions(
  config: Config,
  exclude?: "parts" | "netlistable" | "favorite" | "author" | "tags",
) {
  const q = config.query;
  const values: unknown[] = [...config.bindings];
  const bind = (v: unknown) => `$${values.push(v)}`;
  const where = [config.scope];
  const fields =
    config.table === "cloud_projects"
      ? ["name"]
      : ["name", "description", "author_name"];
  for (const variants of expandCircuitSearchTokens(q.search)) {
    const alternatives = variants.flatMap((token) => {
      const pattern = bind("%" + token.replace(/[\\%_]/gu, "\\$&") + "%");
      const like = `LIKE ${pattern} ESCAPE E'\\\\'`;
      return [
        ...fields.map((f) => `lower(${f}) ${like}`),
        `EXISTS (SELECT FROM unnest(tags) t WHERE lower(t) ${like})`,
      ];
    });
    where.push("(" + alternatives.join(" OR ") + ")");
  }
  if (q.parts.length && exclude !== "parts")
    where.push(
      `component_count_version > 0 AND (${q.parts.map(rangeSql).join(" OR ")})`,
    );
  if ((q.tags.length || q.tagGroups.length) && exclude !== "tags") {
    const tagPredicates: string[] = [];
    const matchedTags = new Set<string>(q.tags);
    let includeCustom = false;
    for (const group of q.tagGroups) {
      if (group === CIRCUIT_LIBRARY_CUSTOM_TAG_GROUP) includeCustom = true;
      else {
        for (const member of knownTagsForCircuitGroup(group))
          matchedTags.add(member);
      }
    }
    if (matchedTags.size > 0)
      tagPredicates.push(`tags && ${bind([...matchedTags])}::text[]`);
    if (includeCustom)
      tagPredicates.push(
        `EXISTS (SELECT FROM unnest(tags) t WHERE NOT (t = ANY(${bind([...ALL_KNOWN_CIRCUIT_LIBRARY_TAGS])}::text[])))`,
      );
    if (tagPredicates.length > 0)
      where.push("(" + tagPredicates.join(" OR ") + ")");
  }
  if (q.netlistable !== null && exclude !== "netlistable")
    where.push(
      `netlistable_version > 0 AND netlistable = ${bind(q.netlistable)}`,
    );
  if (q.favorite && exclude !== "favorite") where.push("favorite");
  if (q.author && exclude !== "author")
    where.push(`author_id = ${bind(q.author)}`);
  return {
    sql: ` FROM ${config.table} WHERE ${where.join(" AND ")}`,
    values,
    bind,
  };
}
async function facetStats(db: Pool, config: Config) {
  const run = async <R extends QueryResultRow>(
    select: string,
    facet: Parameters<typeof conditions>[1],
    suffix = "",
  ) => {
    const { sql, values } = conditions(config, facet);
    return (await db.query<R>("SELECT " + select + sql + suffix, values)).rows;
  };
  const counts = CIRCUIT_LIBRARY_COMPONENT_RANGES.map(
    (r) =>
      `count(*) FILTER (WHERE component_count_version > 0 AND ${rangeSql(r)})::int AS "${r.key}"`,
  );
  const [componentRanges] = await run<Record<string, number>>(
    counts.join(", "),
    "parts",
  );
  const [netlists] = await run<{ netlistable: number; withoutNetlist: number }>(
    `count(*) FILTER (WHERE netlistable_version > 0 AND netlistable)::int AS netlistable, count(*) FILTER (WHERE netlistable_version > 0 AND NOT netlistable)::int AS "withoutNetlist"`,
    "netlistable",
  );
  const cloud = config.table === "cloud_projects";
  const favorites = cloud
    ? (
        await run<{ favorites: number }>(
          "count(*) FILTER (WHERE favorite)::int AS favorites",
          "favorite",
        )
      )[0]
    : undefined;
  const authors = cloud
    ? undefined
    : await run<{ authorId: string; authorName: string; count: number }>(
        `author_id AS "authorId", max(author_name) AS "authorName", count(*)::int AS count`,
        "author",
        ` GROUP BY author_id ORDER BY count DESC, "authorName", author_id`,
      );
  const rows = await run<{ tags: string[] }>(
    "tags",
    "tags",
    " AND cardinality(tags)>0",
  );
  const tags = new Map<string, number>(),
    groups = new Map<string, number>();
  for (const row of rows) {
    for (const tag of new Set(row.tags))
      tags.set(tag, (tags.get(tag) ?? 0) + 1);
    for (const group of new Set(row.tags.map(circuitTagGroup)))
      groups.set(group, (groups.get(group) ?? 0) + 1);
  }
  const ranked = (map: Map<string, number>) =>
    [...map].sort(([a, x], [b, y]) => y - x || a.localeCompare(b));
  return {
    filterCounts: { componentRanges, ...netlists, ...favorites },
    tags: ranked(tags).map(([tag, count]) => ({
      tag,
      count,
      group: circuitTagGroup(tag),
    })),
    tagGroups: ranked(groups).map(([group, count]) => ({ group, count })),
    ...(authors ? { authors } : {}),
  };
}
export async function queryCircuitLibraryPage<Row extends QueryResultRow>(
  db: Pool,
  config: Config,
) {
  const q = config.query;
  const filter = conditions(config);
  const total = (
    await db.query<{ count: number }>(
      "SELECT count(*)::int AS count" + filter.sql,
      filter.values,
    )
  ).rows[0]!.count;
  const fields = sortFields(q.order);
  // Build the cursor from PostgreSQL values so sub-millisecond ties survive pg's Date conversion.
  const keyExpressions = fields.map((field) =>
    field.type === "timestamp"
      ? `to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`
      : field.expression,
  );
  let sql =
    `SELECT ${config.columns}, json_build_array(${keyExpressions.join(", ")}) AS sort_key` +
    filter.sql;
  if (q.cursor) {
    const keys = q.cursor.map((v) => filter.bind(v));
    const clauses = fields.map((f, i) =>
      [
        ...fields
          .slice(0, i)
          .map((prev, j) => `${prev.expression} = ${keys[j]}`),
        `${f.expression} ${f.ascending ? ">" : "<"} ${keys[i]}`,
      ].join(" AND "),
    );
    sql += " AND (" + clauses.join(" OR ") + ")";
  }
  sql +=
    " ORDER BY " +
    fields
      .map((f) => f.expression + (f.ascending ? " ASC" : " DESC"))
      .join(",");
  if (!config.unbounded) {
    sql += " LIMIT " + filter.bind(q.pageSize + 1);
    if (!q.cursor) {
      const rowOffset =
        config.offset !== undefined
          ? BigInt(config.offset)
          : BigInt(q.page - 1) * BigInt(q.pageSize);
      sql += " OFFSET " + filter.bind(rowOffset.toString());
    }
  } else if (config.offset) {
    sql += " OFFSET " + filter.bind(BigInt(config.offset).toString());
  }
  const result = await db.query<Row & { sort_key: (string | number)[] }>(
    sql,
    filter.values,
  );
  const hasMore = !config.unbounded && result.rows.length > q.pageSize;
  const rows = hasMore ? result.rows.slice(0, q.pageSize) : result.rows;
  const nextCursor = hasMore
    ? Buffer.from(
        JSON.stringify({ order: q.order, key: rows.at(-1)!.sort_key }),
      ).toString("base64url")
    : null;
  return {
    rows,
    total,
    totalPages: Math.max(1, Math.ceil(total / q.pageSize)),
    page: q.page,
    pageSize: q.pageSize,
    hasMore,
    nextCursor,
    ...(q.search ? { search: q.search } : {}),
    ...(q.includeStats ? await facetStats(db, config) : {}),
  };
}
export function summarizeUnfilteredCloudRows<
  Row extends LibraryMetadataRow & { favorite: boolean },
>(rows: readonly Row[], pageSize = 24) {
  const componentRanges = Object.fromEntries(
    CIRCUIT_LIBRARY_COMPONENT_RANGES.map((r) => [r.key, 0]),
  );
  let netlistable = 0;
  let withoutNetlist = 0;
  let favorites = 0;
  const tags = new Map<string, number>();
  const groups = new Map<string, number>();
  for (const row of rows) {
    if (row.component_count_version > 0) {
      for (const r of CIRCUIT_LIBRARY_COMPONENT_RANGES) {
        if (
          row.component_count >= r.min &&
          (r.max === null || row.component_count <= r.max)
        ) {
          componentRanges[r.key] = (componentRanges[r.key] ?? 0) + 1;
          break;
        }
      }
    }
    if (row.netlistable_version > 0) {
      if (row.netlistable) netlistable += 1;
      else withoutNetlist += 1;
    }
    if (row.favorite) favorites += 1;
    for (const tag of new Set(row.tags))
      tags.set(tag, (tags.get(tag) ?? 0) + 1);
    for (const group of new Set(row.tags.map(circuitTagGroup)))
      groups.set(group, (groups.get(group) ?? 0) + 1);
  }
  const ranked = (map: Map<string, number>) =>
    [...map].sort(([a, x], [b, y]) => y - x || a.localeCompare(b));
  const total = rows.length;
  return {
    total,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
    page: 1,
    pageSize,
    hasMore: false,
    nextCursor: null,
    filterCounts: { componentRanges, netlistable, withoutNetlist, favorites },
    tags: ranked(tags).map(([tag, count]) => ({
      tag,
      count,
      group: circuitTagGroup(tag),
    })),
    tagGroups: ranked(groups).map(([group, count]) => ({ group, count })),
  };
}
export async function backfillCircuitLibraryMetadata(
  db: Pool,
  {
    batchSize = 50,
    maxBatches = Infinity,
    signal,
  }: { batchSize?: number; maxBatches?: number; signal?: AbortSignal } = {},
) {
  let batches = 0;
  for (const table of tables) {
    while (!signal?.aborted && batches < maxBatches) {
      const client = await db.connect();
      try {
        await client.query("BEGIN");
        const result = await client.query<{
          id: string;
          project_text: string;
          preview_svg: string;
        }>(
          `SELECT id, project_text, preview_svg FROM ${table} WHERE component_count_version < $1 OR netlistable_version < $2 OR (preview_svg <> '' AND preview_revision = '') ORDER BY id LIMIT $3 FOR UPDATE`,
          [COMPONENT_COUNT_RULE_VERSION, NETLIST_MARK_RULE_VERSION, batchSize],
        );
        for (const row of result.rows) {
          let componentCount = 0,
            netlistable = false;
          try {
            ({ componentCount, netlistable } = deriveCircuitLibraryMetadata(
              parseProject(row.project_text),
            ));
          } catch {
            /* Stamp unreadable projects so subsequent batches advance. */
          }
          await client.query(
            `UPDATE ${table} SET component_count=$1,component_count_version=$2,netlistable=$3,netlistable_version=$4,preview_revision=$5 WHERE id=$6`,
            [
              componentCount,
              COMPONENT_COUNT_RULE_VERSION,
              netlistable,
              NETLIST_MARK_RULE_VERSION,
              previewRevisionOf(row.preview_svg),
              row.id,
            ],
          );
        }
        await client.query("COMMIT");
        if (!result.rows.length) break;
        batches++;
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    }
  }
}
