import { randomUUID } from "node:crypto";
import pg from "pg";
import { beforeAll, afterAll, it, expect } from "vitest";
import { serializeProject } from "@icm/project-protocol";
import { createEmptyProject } from "@icm/model";
import { migrate } from "./migrate.js";
import {
  backfillCircuitLibraryMetadata,
  parseCircuitLibraryQuery,
  queryCircuitLibraryPage,
  previewRevisionOf,
} from "./circuit-library-query.js";

const connectionString =
  process.env.AUTO_CANVAS_TEST_DATABASE_URL ?? "postgresql:///auto_canvas_test";
const schema = "library_" + randomUUID().replaceAll("-", "");
const admin = new pg.Pool({ connectionString });
const db = new pg.Pool({
  connectionString,
  options: `-c search_path=${schema}`,
});
beforeAll(async () => {
  await admin.query("CREATE SCHEMA " + schema);
  await migrate(db);
  await db.query("INSERT INTO users(id,display_name) VALUES ('a','Alice')");
  await db.query(`INSERT INTO cloud_projects(id,user_id,name,schema_version,project_text,component_count,component_count_version,netlistable_version,netlistable,tags,updated_at,favorite)
 SELECT id,'a',name,1,'invalid',parts,version,version,ready,tags,('2026-01-01'::timestamptz + us * interval '1 microsecond'),ready FROM (VALUES
 ('a','C 核心',6,1,1,true,ARRAY['bandgap','bias']),
 ('b','A 核心',12,1,2,false,ARRAY['bandgap']),
 ('c','B 核心',3,1,3,true,ARRAY['bgr']),
 ('d','0 other%_\\',0,0,4,false,ARRAY[]::text[])
 ) data(id,name,parts,version,us,ready,tags)`);
});
afterAll(async () => {
  await db.end();
  try {
    await admin.query("DROP SCHEMA IF EXISTS " + schema + " CASCADE");
  } finally {
    await admin.end();
  }
});
function page(params: string) {
  const query = parseCircuitLibraryQuery(new URL("http://local/?" + params), {
    cloud: true,
  })!;
  return queryCircuitLibraryPage<{ id: string }>(db, {
    table: "cloud_projects",
    scope: "user_id=$1",
    bindings: ["a"],
    columns: "id",
    query,
  });
}
it.each([
  ["newest", "dcba"],
  ["oldest", "abcd"],
  ["parts", "bacd"],
  ["fewest", "cabd"],
  ["name", "dbca"],
  ["name-desc", "acbd"],
])(
  "resumes the %s order with its full database key",
  async (order, expected) => {
    const params = "order=" + order + "&pageSize=2&includeStats=0";
    const first = await page(params);
    const second = await page(params + "&cursor=" + first.nextCursor);
    expect(second.rows).toEqual((await page(params + "&page=2")).rows);
    expect([...first.rows, ...second.rows].map((r) => r.id).join("")).toBe(
      expected,
    );
    expect(second.hasMore).toBe(false);
  },
);
it("searches the whole library and excludes only the counted facet", async () => {
  const params = "q=核+bgr&order=oldest&pageSize=1";
  const first = await page(params);
  expect(first.total).toBe(3);
  const second = await page(params + "&page=2");
  expect(second.rows[0]!.id).toBe("b");
  expect((await page(params + "&cursor=" + first.nextCursor)).rows).toEqual(
    second.rows,
  );
  const filtered = await page("parts=6-10&tags=bandgap&netlistable=1");
  expect(filtered.total).toBe(1);
  expect(filtered.filterCounts).toMatchObject({
    componentRanges: { "6-10": 1, "11-15": 0 },
    netlistable: 1,
    favorites: 1,
  });
  expect(filtered.tags).toContainEqual({
    tag: "bias",
    count: 1,
    group: "Bias & references",
  });
  expect(first.tagGroups).toContainEqual({
    group: "Bias & references",
    count: 3,
  });
  expect(
    (await page("tags=bandgap&netlistable=1")).filterCounts?.withoutNetlist,
  ).toBe(1);
  for (const q of ["%25", "_", "%5C"])
    expect((await page("q=" + q)).rows.map((r) => r.id)).toEqual(["d"]);
});
it("backfills current and unreadable rows in bounded batches exactly once", async () => {
  await db.query(
    "UPDATE cloud_projects SET component_count_version=0,netlistable_version=0,preview_svg='<svg/>',project_text=$1 WHERE id='a'",
    [serializeProject(createEmptyProject("p", "P"))],
  );
  await backfillCircuitLibraryMetadata(db, { batchSize: 1, maxBatches: 1 });
  const read = () =>
    db.query(
      "SELECT id,component_count_version,netlistable_version,preview_revision,xmin::text FROM cloud_projects WHERE id IN ('a','d') ORDER BY id",
    );
  expect((await read()).rows.map((r) => r.component_count_version)).toEqual([
    1, 0,
  ]);
  await backfillCircuitLibraryMetadata(db);
  const rows = (await read()).rows;
  expect(rows[0]).toMatchObject({
    preview_revision: previewRevisionOf("<svg/>"),
    netlistable_version: 15,
  });
  expect(rows[1]).toMatchObject({ netlistable_version: 15 });
  await backfillCircuitLibraryMetadata(db);
  expect((await read()).rows).toEqual(rows);
});
it("rejects invalid cursors and clamps pagination", () => {
  const parse = (search: string) =>
    parseCircuitLibraryQuery(new URL("http://local/?" + search), {});
  expect(parse("page=-2&pageSize=200")).toMatchObject({
    page: 1,
    pageSize: 60,
  });
  for (const cursor of [
    "",
    "garbage",
    Buffer.from(JSON.stringify({ order: "name", key: ["a", "b"] })).toString(
      "base64url",
    ),
  ])
    expect(parse("cursor=" + cursor)).toBeNull();
});
it("filters by standard and custom tagGroups without tag-count truncation", async () => {
  expect(
    (await page("tagGroups=" + encodeURIComponent("Bias & references"))).rows
      .map((r) => r.id)
      .sort(),
  ).toEqual(["a", "b", "c"]);
  await db.query("UPDATE cloud_projects SET tags = $1 WHERE id = 'd'", [
    ["my-custom-tag-65"],
  ]);
  try {
    expect(
      (
        await page("tagGroups=" + encodeURIComponent("Custom & legacy"))
      ).rows.map((r) => r.id),
    ).toEqual(["d"]);
  } finally {
    await db.query(
      "UPDATE cloud_projects SET tags = '{}'::text[] WHERE id = 'd'",
    );
  }
});
