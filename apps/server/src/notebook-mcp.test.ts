import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout } from "node:timers/promises";
import pg from "pg";
import { beforeAll, afterAll, expect, it } from "vitest";
import { createEmptyDocument, createEmptyProject } from "@icm/model";
import { parseProject, serializeProject } from "@icm/project-protocol";
import { createApp } from "./app.js";
import { CloudMcpSession } from "./mcp/cloud-session.js";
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
let revokedToken: string | undefined;
const stub = createServer((req, res) => {
  const token = req.headers.authorization?.slice(7);
  const agent = req.url === "/api/agent-mcp/me";
  if (
    agent
      ? token === revokedToken ||
        !["snm_read.a", "snm_edit.a", "snm_delete.a", "snm_bob.b"].includes(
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
const notebookApi = () =>
  new URL("http://127.0.0.1:" + (stub.address() as AddressInfo).port);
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
      notebookApi: notebookApi(),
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
const post = async (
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
  const onboardingRes = await app.request(onboarding);
  expect(onboardingRes.status).toBe(200);
  expect(onboardingRes.headers.get("Content-Type")).toContain("text/markdown");
  expect(onboardingRes.headers.get("Cache-Control")).toBe("no-store");
  expect(onboardingRes.headers.get("X-Content-Type-Options")).toBe("nosniff");
  const onboardingBody = await onboardingRes.text();
  expect(onboardingBody).toContain(base + "/mcp");
  expect(onboardingBody).toContain(
    "--header 'Authorization: Bearer ${SILICON_NOTEBOOK_AGENT_TOKEN}'",
  );
  expect(onboardingBody).toContain("- `cloud_projects`");
  expect(onboardingBody).toContain("- `circuit_place`");
  for (const unsafe of [
    await app.request(onboarding + "?token=agent-token-secret"),
    await app.request(onboarding, {
      headers: { Authorization: "Bearer agent-token-secret" },
    }),
  ]) {
    expect(unsafe.status).toBe(400);
    expect(unsafe.headers.get("Cache-Control")).toBe("no-store");
    expect(await unsafe.text()).not.toContain("agent-token-secret");
  }
  expect((await app.request(onboarding, { method: "HEAD" })).status).toBe(401);
  expect((await app.request(base + "/api/agent/sessions")).status).toBe(404);
  for (const mode of ["accounts", "local"] as const) {
    const other = createApp({ db, auth: { mode }, basePath: "/canvas" });
    for (const path of ["/mcp", "/api/mcp/onboarding"])
      expect((await other.request(base + path)).status).toBe(404);
  }
});
it("validates Origin on both MCP paths, including behind a Host-rewriting proxy", async () => {
  const token = "snm_read.a";
  for (const path of ["/mcp", "/mcp/"]) {
    const rejected = await post("initialize", token, undefined, {}, path, {
      Origin: "http://other.test",
    });
    expect(rejected.status).toBe(403);
    expect(rejected.headers.get("Cache-Control")).toBe("private, no-store");
    expect(await rejected.json()).toEqual({ error: "forbidden" });
    for (const headers of [{}, { Origin: new URL(base).origin }])
      expect(
        (await post("initialize", token, undefined, {}, path, headers)).status,
      ).toBe(200);
  }
  const proxy = createApp({
    db,
    basePath: "/canvas",
    auth: {
      mode: "notebook",
      notebookApi: notebookApi(),
      publicOrigin: "https://notebook.test",
    },
  });
  const initialize = (origin: string) =>
    proxy.request(base + "/mcp", {
      method: "POST",
      headers: {
        Authorization: "Bearer " + token,
        "Content-Type": "application/json",
        Origin: origin,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }),
    });
  expect((await initialize("https://notebook.test")).status).toBe(200);
  expect((await initialize(new URL(base).origin)).status).toBe(403);
});

it("rejects unsupported protocol headers before dispatching mutations or closing sessions", async () => {
  const token = "snm_edit.a";
  const c = await client(token);
  const before = await c.success("cloud_projects", { action: "list" });
  const version = "1900-01-01";
  const rejected = await post(
    "tools/call",
    token,
    c.id,
    { name: "cloud_projects", arguments: { action: "create" } },
    "/mcp/",
    { "MCP-Protocol-Version": version },
  );
  expect(rejected.status).toBe(400);
  expect(await rejected.json()).toEqual({
    error: "unsupported-protocol-version",
  });
  expect(await c.success("cloud_projects", { action: "list" })).toEqual(before);
  const deletion = await app.request(base + "/mcp", {
    method: "DELETE",
    headers: {
      Authorization: "Bearer " + token,
      "Mcp-Session-Id": c.id,
      "MCP-Protocol-Version": version,
    },
  });
  expect(deletion.status).toBe(400);
  expect(await deletion.json()).toEqual({
    error: "unsupported-protocol-version",
  });
  for (const headers of [{}, { "MCP-Protocol-Version": "2025-03-26" }]) {
    const ping = await post("ping", token, c.id, {}, "/mcp", headers);
    expect(ping.status).toBe(200);
    expect(await ping.json()).toMatchObject({ result: {} });
  }
});

it("draws and saves with the headless editor, scopes tools, and reloads after a browser save", async () => {
  const edit = await client("snm_edit.a"),
    read = await client("snm_read.a");
  for (const c of [edit, read]) {
    const names = (await c.rpc("tools/list")).tools.map(
      (t: { name: string }) => t.name,
    );
    const directory = await c.success("describe_tool");
    expect(directory.tools.map((t: { name: string }) => t.name)).toEqual(names);
    expect(names).toContain("cloud_projects");
    for (const tool of [
      "export_file",
      "import_file",
      "connect",
      "disconnect",
      "connection_status",
      "gallery_circuits",
    ]) {
      expect(names).not.toContain(tool);
      expect(await c.tool("describe_tool", { tool })).toMatchObject({
        isError: true,
        content: [{ text: expect.stringContaining("UNKNOWN_TOOL_CONTRACT") }],
      });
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
    expect(
      await c.success("describe_tool", {
        tool: "cloud_projects",
        operations: ["open"],
        field: "/projectId",
      }),
    ).toMatchObject({
      tool: "cloud_projects",
      operations: ["open"],
      field: "/projectId",
    });
  }
  expect(
    await read.tool("describe_tool", { tool: "circuit_place" }),
  ).toMatchObject({
    isError: true,
  });
  expect(
    await edit.success("describe_tool", {
      tool: "circuit_place",
      operations: ["place-component"],
      field: "/actions/*/position",
    }),
  ).toMatchObject({
    tool: "circuit_place",
    operations: ["place-component"],
    field: "/actions/*/position",
  });
  expect(
    await edit.success("describe_tool", { editKind: "add_instance" }),
  ).toMatchObject({
    editKind: "add_instance",
    inputSchema: expect.any(Object),
  });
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
  expect(
    (await (await app.request(web, { headers })).json()).project,
  ).toMatchObject({ revision: 5, name: "Browser" });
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

it("keeps browser and active project names aligned across imports, renames and code replacements", async () => {
  const c = await client("snm_edit.a");
  const savedProject = async (id: string, name: string) => {
    const response = await app.request(base + "/api/projects/" + id, {
      headers: { Authorization: "Bearer web" },
    });
    expect(response.status).toBe(200);
    const { project } = await response.json();
    expect(project.name).toBe(name);
    expect(parseProject(project.projectText).name).toBe(name);
    return project;
  };
  const imported = await c.success("cloud_projects", {
    action: "create",
    name: "  SPICE title  ",
    spiceText: ".subckt pair a b\nR1 a b 1k\n.ends pair",
  });
  const { projectText } = await savedProject(
    imported.project.id,
    "SPICE title",
  );
  const { project } = await c.success("cloud_projects", {
    action: "create",
    name: "Code title",
    projectText,
  });
  await savedProject(project.id, "Code title");
  for (const [raw, expected] of [
    ["  Padded Name  ", "Padded Name"],
    ["a".repeat(121), "a".repeat(120)],
  ] as const) {
    const created = await c.success("cloud_projects", {
      action: "create",
      projectText: serializeProject({
        ...parseProject(projectText),
        name: raw,
      }),
    });
    await savedProject(created.project.id, expected);
    const code = await c.success("project_code", { action: "read" });
    expect(parseProject(code.projectCode).name).toBe(expected);
  }
  await c.success("cloud_projects", { action: "open", projectId: project.id });

  const rename = (name: string, projectId?: string) => ({
    action: "rename",
    name,
    projectId,
  });
  for (const name of ["   ", "a".repeat(121)])
    expect(await c.tool("cloud_projects", rename(name))).toMatchObject({
      isError: true,
      content: [{ text: expect.stringContaining("INVALID_INPUT") }],
    });
  const closed = await c.success(
    "cloud_projects",
    rename("Closed rename", imported.project.id),
  );
  expect(closed.project.isOpen).toBe(false);
  await savedProject(imported.project.id, "Closed rename");
  await c.success("cloud_projects", rename("  Open rename  "));
  const saved = await savedProject(project.id, "Open rename");
  expect(await c.success("cloud_projects", { action: "status" })).toMatchObject(
    {
      project: {
        id: project.id,
        name: "Open rename",
        revision: saved.revision,
      },
    },
  );
  const code = await c.success("project_code", { action: "read" });
  expect(parseProject(code.projectCode).name).toBe("Open rename");
  const replace = async (name: string) => {
    const current = await c.success("project_code", { action: "read" });
    await c.success("project_code", {
      action: "replace",
      projectCode: serializeProject({
        ...parseProject(current.projectCode),
        name,
      }),
    });
  };
  await replace("  " + "x".repeat(121));
  await savedProject(project.id, "x".repeat(120));
  await replace("Replacement");
  await replace("   ");
  await savedProject(project.id, "Replacement");
});

it("retains undo and redo across an open rename and Project Code normalization", async () => {
  const c = await client("snm_edit.a");
  const { project } = await c.success("cloud_projects", {
    action: "create",
    name: "Original",
  });
  const saved = async (name: string, instances: number) => {
    const response = await app.request(base + "/api/projects/" + project.id, {
      headers: { Authorization: "Bearer web" },
    });
    expect(response.status).toBe(200);
    const { project: row } = await response.json();
    const model = parseProject(row.projectText);
    expect(row.name).toBe(name);
    expect(model.name).toBe(name);
    expect(model.documents[0]!.instances).toHaveLength(instances);
  };
  const history = async (kind: "undo" | "redo") => {
    expect(
      await c.success("apply_actions", { actions: [{ kind }] }),
    ).toMatchObject({ ok: true });
  };
  await c.success("circuit_place", {
    actions: [
      {
        kind: "place-component",
        symbol: "resistor",
        reference: "R1",
        position: { x: 100, y: 100 },
      },
    ],
  });
  await c.success("cloud_projects", { action: "rename", name: "Renamed" });
  await saved("Renamed", 1);
  await history("undo");
  await saved("Original", 1);
  await history("undo");
  await saved("Original", 0);
  await history("redo");
  await history("redo");
  await saved("Renamed", 1);

  const current = await c.success("project_code", { action: "read" });
  await c.success("project_code", {
    action: "replace",
    projectCode: serializeProject({
      ...parseProject(current.projectCode),
      name: "  Replacement  ",
    }),
  });
  await saved("Replacement", 1);
  await history("undo");
  await saved("Renamed", 1);
  await history("redo");
  await saved("Replacement", 1);
});

it("rejects excess queued requests while a database write is waiting and accepts new work after draining", async () => {
  const token = "snm_edit.a";
  const c = await client(token);
  const { project } = await c.success("cloud_projects", { action: "create" });
  const lock = await db.connect();
  const deadline = new AbortController();
  let requests: Promise<Response>[] = [];
  try {
    await lock.query("BEGIN");
    await lock.query("SELECT id FROM cloud_projects WHERE id = $1 FOR UPDATE", [
      project.id,
    ]);
    requests = Array.from({ length: 9 }, () =>
      post("tools/call", token, c.id, {
        name: "cloud_projects",
        arguments: { action: "rename", name: "Queued rename" },
      }),
    );
    const rejected = await Promise.race([
      ...requests,
      setTimeout(3000, null, { ref: false, signal: deadline.signal }),
    ]);
    if (!rejected) throw new Error("No response while the project was locked");
    expect(rejected.status).toBe(429);
    expect(await rejected.json()).toEqual({ error: "session-busy" });
  } finally {
    deadline.abort();
    await lock.query("ROLLBACK");
    lock.release();
    await Promise.allSettled(requests);
  }
  const responses = await Promise.all(requests);
  expect(responses.map(({ status }) => status).sort()).toEqual([
    200, 200, 200, 200, 200, 200, 200, 200, 429,
  ]);
  for (const response of responses.filter(({ status }) => status === 200))
    expect((await response.json()).result.isError).toBeUndefined();
  expect(await c.success("cloud_projects", { action: "status" })).toMatchObject(
    {
      project: {
        id: project.id,
        name: "Queued rename",
        revision: project.revision + 1,
      },
    },
  );
});

it("releases a session slot when an operation rejects", async () => {
  const session = new CloudMcpSession(db, "alice", "test", base, 200, 1);
  const failed = session.tryRun(async () => {
    throw new Error("operation failed");
  });
  expect(session.tryRun(async () => "overflow")).toBeNull();
  await expect(failed).rejects.toThrow("operation failed");
  await expect(session.tryRun(async () => "next")).resolves.toBe("next");
});

it.each(["revoked", "downgraded", "deleted"] as const)(
  "stops a queued mutation when the token or session is %s",
  async (change) => {
    const token = "snm_edit.a";
    const c = await client(token);
    const { project } = await c.success("cloud_projects", { action: "create" });
    const lock = await db.connect();
    const deadline = new AbortController();
    const requests: Promise<Response>[] = [];
    let locked = false;
    try {
      await lock.query("BEGIN");
      locked = true;
      await lock.query(
        "SELECT id FROM cloud_projects WHERE id = $1 FOR UPDATE",
        [project.id],
      );
      const rename = (name: string) =>
        post("tools/call", token, c.id, {
          name: "cloud_projects",
          arguments: { action: "rename", name },
        });
      const running = rename("Running write");
      const queued = rename("Queued write");
      requests.push(running, queued);
      for (let i = 0; i < 7; i++) requests.push(post("ping", token, c.id));
      // The ninth response proves the queue filled before we change auth or
      // delete the session. The row lock keeps both mutations from finishing.
      const full = await Promise.race([
        ...requests,
        setTimeout(3000, null, { ref: false, signal: deadline.signal }),
      ]);
      expect(full?.status).toBe(429);

      if (change === "deleted") {
        const response = await app.request(base + "/mcp", {
          method: "DELETE",
          headers: { Authorization: "Bearer " + token, "Mcp-Session-Id": c.id },
        });
        expect(response.status).toBe(204);
        expect((await post("ping", token, c.id)).status).toBe(404);
      } else {
        if (change === "revoked") revokedToken = token;
        else askOnly = true;
        clock += 60_000;
      }

      await lock.query("ROLLBACK");
      locked = false;
      const first = await running;
      expect(first.status).toBe(200);
      expect((await first.json()).result.isError).toBeUndefined();
      const response = await queued;
      expect(response.headers.get("Cache-Control")).toBe("private, no-store");
      if (change === "revoked") {
        expect(response.status).toBe(401);
        expect(response.headers.get("WWW-Authenticate")).toBe("Bearer");
        expect(await response.json()).toEqual({ error: "unauthorized" });
      } else if (change === "downgraded") {
        expect(response.status).toBe(200);
        expect((await response.json()).result).toMatchObject({
          isError: true,
          content: [{ text: expect.stringContaining("SCOPE_MISSING") }],
        });
      } else {
        expect(response.status).toBe(404);
      }
      const { rows } = await db.query(
        "SELECT name, revision FROM cloud_projects WHERE id = $1",
        [project.id],
      );
      expect(rows).toEqual([
        { name: "Running write", revision: project.revision + 1 },
      ]);
    } finally {
      deadline.abort();
      if (locked) await lock.query("ROLLBACK");
      lock.release();
      await Promise.allSettled(requests);
      if (change !== "deleted") {
        askOnly = false;
        revokedToken = undefined;
        clock += 60_000;
      }
    }
  },
);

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
    expect(await c.success("describe_tool")).toMatchObject({
      tools: [{ name: "describe_tool" }],
    });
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

it("normalizes browser-saved padded names before establishing MCP undo history", async () => {
  const padded = createEmptyProject("browser-padded", "  Browser Padded  ");
  padded.documents[0]!.id = "main";
  padded.topDocumentId = "main";
  const created = await app.request(base + "/api/projects", {
    method: "POST",
    headers: {
      Authorization: "Bearer web",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      name: "Browser Padded",
      projectText: serializeProject(padded),
    }),
  });
  expect(created.status).toBe(201);
  const { project } = await created.json();
  const c = await client("snm_edit.a");
  await c.success("cloud_projects", { action: "open", projectId: project.id });
  await c.success("circuit_place", {
    actions: [
      {
        kind: "place-component",
        symbol: "resistor",
        reference: "R1",
        position: { x: 100, y: 100 },
      },
    ],
  });
  const check = async (instances: number) => {
    const response = await app.request(base + "/api/projects/" + project.id, {
      headers: { Authorization: "Bearer web" },
    });
    expect(response.status).toBe(200);
    const { project: row } = await response.json();
    const model = parseProject(row.projectText);
    expect(row.name).toBe("Browser Padded");
    expect(model.name).toBe("Browser Padded");
    expect(model.documents[0]!.instances).toHaveLength(instances);
  };
  await check(1);
  expect(
    await c.success("apply_actions", { actions: [{ kind: "undo" }] }),
  ).toMatchObject({ ok: true });
  await check(0);
  expect(
    await c.success("apply_actions", { actions: [{ kind: "redo" }] }),
  ).toMatchObject({ ok: true });
  await check(1);
});

it("resolves contract resources through the scoped cloud catalog", async () => {
  const read = await client("snm_read.a");
  const edit = await client("snm_edit.a");
  const readRes = (token: string, id: string, uri: string) =>
    post("resources/read", token, id, { uri }).then((r) => r.json());

  const cloudSchema = await readRes(
    "snm_read.a",
    read.id,
    "analog-canvas://contract/tools/cloud_projects",
  );
  expect(cloudSchema.result.contents[0].mimeType).toBe(
    "application/schema+json",
  );
  expect(JSON.parse(cloudSchema.result.contents[0].text)).toMatchObject({
    type: "object",
  });
  const narrowed = await readRes(
    "snm_read.a",
    read.id,
    "analog-canvas://contract/tools/cloud_projects?operations=open&field=/projectId",
  );
  expect(JSON.parse(narrowed.result.contents[0].text)).toMatchObject({
    tool: "cloud_projects",
    operations: ["open"],
    field: "/projectId",
  });
  for (const uri of [
    "analog-canvas://contract/tools/export_file",
    "analog-canvas://contract/tools/connect",
    "analog-canvas://contract/tools/circuit_place",
  ]) {
    const denied = await readRes("snm_read.a", read.id, uri);
    expect(denied.error.code).toBe(-32602);
  }
  const readEditKind = await readRes(
    "snm_read.a",
    read.id,
    "analog-canvas://contract/edits/add_instance",
  );
  expect(readEditKind.error.code).toBe(-32003);
  const editPlace = await readRes(
    "snm_edit.a",
    edit.id,
    "analog-canvas://contract/tools/circuit_place",
  );
  expect(editPlace.result.contents[0].mimeType).toBe("application/schema+json");
  const editKind = await readRes(
    "snm_edit.a",
    edit.id,
    "analog-canvas://contract/edits/add_instance",
  );
  expect(editKind.result.contents[0].mimeType).toBe("application/schema+json");
});

it("targets the current top cell when documentId is omitted across replace and open", async () => {
  const c = await client("snm_edit.a");
  const created = await c.success("cloud_projects", {
    action: "create",
    name: "Roster",
  });
  expect((await c.success("get_context")).documentId).toBe("main");

  const multi = createEmptyProject("multi-roster", "Roster");
  multi.documents.push(createEmptyDocument("amp_top", "amp_top"));
  multi.topDocumentId = "amp_top";
  await c.success("project_code", {
    action: "replace",
    projectCode: serializeProject(multi),
  });

  expect(await c.success("get_context")).toMatchObject({
    documentId: "amp_top",
  });
  expect(await c.success("verify")).toMatchObject({
    errors: 0,
    warnings: 0,
  });
  expect(
    await c.success("circuit_place", {
      actions: [
        {
          kind: "place-component",
          symbol: "resistor",
          reference: "R1",
          position: { x: 100, y: 100 },
        },
      ],
    }),
  ).toMatchObject({ ok: true });
  expect(await c.success("verify")).toMatchObject({
    revision: 1,
  });

  const saved = await app.request(
    base + "/api/projects/" + created.project.id,
    {
      headers: { Authorization: "Bearer web" },
    },
  );
  const savedProject = parseProject((await saved.json()).project.projectText);
  expect(
    savedProject.documents.find((doc) => doc.id === "amp_top")?.instances,
  ).toHaveLength(1);
  expect(
    savedProject.documents.find((doc) => doc.id === "document-main")?.instances,
  ).toHaveLength(0);

  const reopened = await client("snm_edit.a");
  await reopened.success("cloud_projects", {
    action: "open",
    projectId: created.project.id,
  });
  expect(await reopened.success("get_context")).toMatchObject({
    documentId: "amp_top",
  });
});
