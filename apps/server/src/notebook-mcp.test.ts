import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import pg from "pg";
import { beforeAll, afterAll, expect, it } from "vitest";
import { parseProject } from "@icm/project-protocol";
import { createApp } from "./app.js";
import { migrate } from "./migrate.js";

const url =
  process.env.AUTO_CANVAS_TEST_DATABASE_URL ?? "postgresql:///auto_canvas_test";
const schema = "mcp_" + randomUUID().replaceAll("-", "");
const admin = new pg.Pool({ connectionString: url });
const db = new pg.Pool({
  connectionString: url,
  options: `-c search_path=${schema}`,
});
let clock = 0;
let askOnly = false;
const stub = createServer((req, res) => {
  const token = req.headers.authorization?.slice(7);
  const agent = req.url === "/api/agent-mcp/me";
  if (
    agent
      ? !["snm_read.a", "snm_edit.a", "snm_delete.a", "snm_bob.b"].includes(
          token ?? "",
        )
      : req.url !== "/api/me" || token !== "web"
  ) {
    res.writeHead(401).end();
    return;
  }
  res.end(
    JSON.stringify({
      id: token === "snm_bob.b" ? "bob" : "alice",
      display_name: "Test",
      role: "user",
      ...(agent
        ? {
            token_id: token!.split(".")[0],
            profile_id: "p",
            profile_name: "P",
            scopes: askOnly
              ? ["ask"]
              : [
                  "read",
                  ...(token === "snm_edit.a"
                    ? ["contribute"]
                    : token === "snm_delete.a"
                      ? ["delete"]
                      : []),
                ],
          }
        : {}),
    }),
  );
});
let app: ReturnType<typeof createApp>;
beforeAll(async () => {
  await admin.query(`CREATE SCHEMA ${schema}`);
  await migrate(db);
  stub.listen(0, "127.0.0.1");
  await once(stub, "listening");
  app = createApp({
    basePath: "/canvas",
    now: () => clock,
    db,
    auth: {
      mode: "notebook",
      notebookApi: new URL(
        "http://127.0.0.1:" + (stub.address() as AddressInfo).port,
      ),
    },
  });
});
afterAll(async () => {
  stub.closeAllConnections();
  if (stub.listening) await new Promise((resolve) => stub.close(resolve));
  await db.end();
  try {
    await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
  } finally {
    await admin.end();
  }
});
const base = "http://canvas.test/canvas";
const post = (
  method: string,
  token: string,
  id?: string,
  params?: unknown,
  path = "/mcp",
  extra: Record<string, string> = {},
) =>
  app.request(base + path, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + token,
      ...(id ? { "Mcp-Session-Id": id } : {}),
      ...extra,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
async function client(token: string) {
  const res = await post("initialize", token, undefined, {}, "/mcp/");
  expect(res.status).toBe(200);
  expect(res.headers.get("MCP-Protocol-Version")).toBeTruthy();
  const id = res.headers.get("Mcp-Session-Id")!;
  const rpc = async (method: string, params?: unknown) =>
    (await (await post(method, token, id, params)).json()).result;
  const tool = async (name: string, args: unknown = {}) =>
    await rpc("tools/call", { name, arguments: args });
  const success = async (name: string, args: unknown = {}) => {
    const result = await tool(name, args);
    expect(result?.isError, JSON.stringify(result)).toBeFalsy();
    return JSON.parse(result.content[0].text);
  };
  return { id, rpc, tool, success };
}
it("authenticates, isolates sessions, and serves only credential-free onboarding", async () => {
  for (const token of ["", "web", "snm_revoked.x"]) {
    const response = await post("initialize", token);
    expect(response.status).toBe(401);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(response.headers.get("WWW-Authenticate")).toBe("Bearer");
  }
  expect(
    (
      await post("initialize", "web", undefined, {}, "/mcp", {
        "Sec-Fetch-Site": "cross-site",
      })
    ).status,
  ).toBe(403);
  const c = await client("snm_read.a");
  for (const token of ["snm_bob.b", "snm_edit.a"])
    expect((await post("ping", token, c.id)).status).toBe(404);
  const headers = {
    Authorization: "Bearer snm_read.a",
    "Mcp-Session-Id": c.id,
  };
  expect((await app.request(base + "/mcp", { headers })).status).toBe(405);
  expect(
    (await app.request(base + "/mcp/", { method: "DELETE", headers })).status,
  ).toBe(204);
  expect((await post("ping", "snm_read.a", c.id)).status).toBe(404);
  const onboarding = base + "/api/mcp/onboarding";
  expect(await (await app.request(onboarding)).text()).toContain(base + "/mcp");
  expect((await app.request(onboarding + "?token=x")).status).toBe(400);
  expect((await app.request(onboarding, { headers })).status).toBe(400);
  expect((await app.request(onboarding, { method: "HEAD" })).status).toBe(401);
  expect((await app.request(base + "/api/agent/sessions")).status).toBe(404);
  for (const mode of ["accounts", "local"] as const) {
    const other = createApp({ db, auth: { mode }, basePath: "/canvas" });
    for (const path of ["/mcp", "/api/mcp/onboarding"])
      expect((await other.request(base + path)).status).toBe(404);
  }
});
it("draws and saves with the headless editor, scopes tools, and reloads after a browser save", async () => {
  const edit = await client("snm_edit.a"),
    read = await client("snm_read.a");
  for (const c of [edit, read]) {
    const names = (await c.rpc("tools/list")).tools.map(
      (t: { name: string }) => t.name,
    );
    for (const tool of [
      "export_file",
      "import_file",
      "connect",
      "disconnect",
      "connection_status",
      "gallery_circuits",
    ]) {
      expect(names).not.toContain(tool);
      expect(
        (
          await (
            await post(
              "tools/call",
              c === edit ? "snm_edit.a" : "snm_read.a",
              c.id,
              { name: tool },
            )
          ).json()
        ).error.code,
      ).toBe(-32601);
    }
    expect(names.includes("circuit_place")).toBe(c === edit);
  }
  expect(await read.tool("inspect")).toMatchObject({
    isError: true,
    content: [{ text: expect.stringContaining("NO_ACTIVE_PROJECT") }],
  });
  for (const [name, args] of [
    ["circuit_place", {}],
    ["cloud_projects", { action: "create" }],
  ] as const)
    expect(await read.tool(name, args)).toMatchObject({
      isError: true,
      content: [{ text: expect.stringContaining("SCOPE_MISSING") }],
    });
  const { project, viewUrl } = await edit.success("cloud_projects", {
    action: "create",
    name: "Pair",
  });
  expect(viewUrl).toBe(base + "/?project=" + project.id);
  const place = (ref: string, x: number) => ({
    kind: "place-component",
    symbol: "resistor",
    reference: ref,
    position: { x, y: 100 },
    parameters: { value: "1k" },
  });
  await edit.success("circuit_place", {
    actions: [place("R1", 100), place("R2", 300)],
  });
  await edit.success("circuit_wire", {
    actions: [
      {
        kind: "connect",
        from: { kind: "pin", instance: "R1", pin: "2" },
        to: { kind: "pin", instance: "R2", pin: "1" },
      },
    ],
  });
  const web = base + "/api/projects/" + project.id,
    headers = { Authorization: "Bearer web" };
  const saved = (await (await app.request(web, { headers })).json()).project;
  expect(saved.revision).toBe(3);
  expect(parseProject(saved.projectText).documents[0]!.instances).toHaveLength(
    2,
  );
  expect(
    await (await app.request(web + "/preview.svg", { headers })).text(),
  ).toContain("<svg");
  expect(
    (await (await app.request(web + "/versions", { headers })).json()).versions,
  ).toHaveLength(2);
  expect(
    (await read.success("cloud_projects", { action: "list" })).projects[0].id,
  ).toEqual(project.id);
  await read.success("cloud_projects", {
    action: "open",
    projectId: project.id,
  });
  await read.success("user_components", { request: { action: "list" } });
  for (const c of [read, edit]) {
    await c.success("inspect", { target: { kind: "document" } });
    await c.success("verify");
    expect((await c.tool("render")).content[1].mimeType).toBe("image/svg+xml");
    await c.success("netlist_code", { action: "read" });
  }
  expect(
    (
      await app.request(web, {
        method: "PUT",
        headers: { ...headers, "if-match": "revision-3" },
        body: JSON.stringify({
          name: "Browser",
          projectText: saved.projectText,
        }),
      })
    ).status,
  ).toBe(200);
  expect(
    await edit.tool("circuit_place", { actions: [place("R3", 500)] }),
  ).toMatchObject({
    isError: true,
    content: [{ text: expect.stringContaining("CLOUD_REVISION_CONFLICT") }],
  });
  expect(
    (await (await app.request(web, { headers })).json()).project,
  ).toMatchObject({
    revision: 4,
    name: "Browser",
    projectText: saved.projectText,
  });
  await edit.success("cloud_projects", {
    action: "open",
    projectId: project.id,
  });
  await edit.success("circuit_place", { actions: [place("R3", 500)] });
  const imported = await edit.success("cloud_projects", {
    action: "create",
    spiceText: ".subckt pair a b\nR1 a b 1k\n.ends pair",
  });
  expect(imported.documentIds.length).toBeGreaterThan(0);
  await edit.success("project_cells", {
    action: "list-cells",
    cloudProjectId: project.id,
  });
  await edit.success("project_cells", {
    action: "import-cell",
    cloudProjectId: project.id,
    sourceDocumentId: "main",
  });
  expect(
    await edit.tool("cloud_projects", {
      action: "delete",
      projectId: project.id,
    }),
  ).toMatchObject({
    isError: true,
    content: [{ text: expect.stringContaining("SCOPE_MISSING") }],
  });
  await (
    await client("snm_delete.a")
  ).success("cloud_projects", { action: "delete", projectId: project.id });
  expect((await app.request(web, { headers })).status).toBe(404);
});

it("validates envelopes, refreshes permissions and expires idle sessions", async () => {
  const token = "snm_read.a";
  const c = await client(token);
  const raw = (body: string, type = "application/json") =>
    app.request(base + "/mcp", {
      method: "POST",
      headers: {
        authorization: "Bearer " + token,
        "content-type": type,
        "Mcp-Session-Id": c.id,
      },
      body,
    });
  expect((await raw("{}", "text/plain")).status).toBe(415);
  for (const body of [
    "null",
    "[]",
    "{",
    "{}",
    '{"jsonrpc":"2.0","method":"ping","id":{}}',
  ])
    expect((await raw(body)).status).toBe(400);
  expect((await raw(" ".repeat(4 * 1024 * 1024 + 1))).status).toBe(413);
  expect((await post("ping", token)).status).toBe(400);
  const notification = await raw(
    JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
  );
  expect(notification.status).toBe(202);
  expect(await notification.text()).toBe("");
  expect((await c.rpc("resources/list")).resources.length).toBeGreaterThan(0);
  try {
    askOnly = true;
    clock += 60_000;
    expect(
      (await c.rpc("tools/list")).tools.map(
        (tool: { name: string }) => tool.name,
      ),
    ).toEqual(["describe_tool"]);
    expect(await c.tool("cloud_projects", { action: "list" })).toMatchObject({
      isError: true,
      content: [{ text: expect.stringContaining("SCOPE_MISSING") }],
    });
    expect(
      (await (await post("resources/list", token, c.id)).json()).error.message,
    ).toContain("SCOPE_MISSING");
    clock += 30 * 60_000;
    expect((await post("ping", token, c.id)).status).toBe(404);
  } finally {
    askOnly = false;
    clock += 60_000;
  }
});
