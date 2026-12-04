import { Hono } from "hono";
import { expect, it } from "vitest";
import { createApp } from "./app.js";
import { componentLibraryHarness } from "./component-library.test-support.js";
import { registerLayoutEngineSetting } from "./layout-engine-setting.js";

const read = "/api/layout-engine";
const write = "/api/admin/layout-engine";
const put = (body: unknown, headers: Record<string, string> = {}) => ({
  method: "PUT",
  headers: { "content-type": "application/json", ...headers },
  body: JSON.stringify(body),
});

it("defaults to built-in, validates the setting and preserves it across app restarts", async () => {
  const { db } = await componentLibraryHarness();
  const start = () => createApp({ db, auth: { mode: "local" }, jobsEnv: {} });
  const app = start();
  const res = await app.request(read);
  expect(res.headers.get("cache-control")).toBe("private, no-store");
  const availability = {
    available: false,
    reason: "AUTO_CANVAS_N2S_PYTHON is unset",
  };
  expect(await res.json()).toEqual({
    engine: "existing",
    netlist2schematic: availability,
  });
  for (const body of [
    null,
    [],
    {},
    { engine: 2 },
    { engine: "bad" },
    { engine: "both", extra: true },
  ]) {
    const invalid = await app.request(write, put(body));
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toEqual({ error: "invalid-fields" });
  }
  for (const engine of ["netlist2schematic", "existing", "both"]) {
    const saved = await app.request(write, put({ engine }));
    expect(saved.status).toBe(200);
    expect(await saved.json()).toEqual({
      engine,
      netlist2schematic: availability,
    });
  }
  expect(await (await start().request(read)).json()).toMatchObject({
    engine: "both",
  });
  for (const [path, init] of [
    [read, {}],
    [write, put({ engine: "existing" })],
  ] as const)
    expect((await app.request("http://foreign.test" + path, init)).status).toBe(
      403,
    );
});

it("requires the bound admin account to save and allows signed-in users to read", async () => {
  const { db } = await componentLibraryHarness();
  const app = createApp({ db, auth: { mode: "accounts" } });
  expect((await app.request(read)).status).toBe(401);
  const registered = await app.request("/api/auth/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "u00000001", password: "passphrase" }),
  });
  expect(registered.status).toBe(201);
  const Cookie = registered.headers.get("set-cookie")!.split(";")[0]!;
  const { user } = await (
    await app.request("/api/session", { headers: { Cookie } })
  ).json();
  const bound = { Cookie, "X-Canvas-Account": user.id };
  expect((await app.request(read, { headers: bound })).status).toBe(200);
  const save = (headers?: Record<string, string>) =>
    app.request(write, put({ engine: "both" }, headers));
  expect((await save()).status).toBe(401);
  const forbidden = await save(bound);
  expect(forbidden.status).toBe(403);
  expect(await forbidden.json()).toEqual({ error: "forbidden" });
  await db.query(
    "UPDATE standalone_accounts SET role='admin' WHERE user_id=$1",
    [user.id],
  );
  expect((await save({ Cookie })).status).toBe(401);
  expect((await save(bound)).status).toBe(200);
});

it("includes only the availability fields from the job manager's health", async () => {
  const { db } = await componentLibraryHarness();
  const app = new Hono();
  app.use("*", async (c, next) => {
    c.set("sessionUser", {
      id: "local",
      displayName: "Local",
      email: null,
      provider: "local",
      role: "user",
      isAdmin: true,
    });
    await next();
  });
  registerLayoutEngineSetting(app, db, {
    health: () => ({
      available: true,
      running: 1,
      unfinished: 2,
      leaseSeconds: 8,
      totalSeconds: 300,
      layoutBudgetPolicy: "adaptive",
    }),
  });
  expect(await (await app.request(read)).json()).toEqual({
    engine: "existing",
    netlist2schematic: { available: true },
  });
});
