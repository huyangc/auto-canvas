import { afterEach, expect, it, vi } from "vitest";
import { createNotebookMcpIdentity } from "./notebook-mcp-identity.js";
const body = {
  id: "alice",
  role: "admin",
  display_name: " Alice ",
  token_id: "first",
  profile_id: "p",
  profile_name: "profile",
  scopes: ["read", "read", "unknown", "ask"],
};
const request = (header: string) =>
  new Request("http://canvas/mcp", { headers: { Authorization: header } });
const token = request("Bearer snm_first.secret");
function fixture(send: typeof fetch) {
  const onProfile = vi.fn(async () => {});
  return {
    onProfile,
    ...createNotebookMcpIdentity({
      notebookApi: new URL("http://localhost"),
      onProfile,
      fetch: send,
    }),
  };
}
afterEach(() => vi.restoreAllMocks());
it("rejects web sessions and malformed credentials before lookup", async () => {
  const send = vi.fn();
  const identity = fixture(send);
  for (const header of [
    "",
    "Bearer web-session",
    "Bearer snm_",
    "Basic snm_id.secret",
    "Bearer snm_id. sec",
    "Bearer snm_" + "x".repeat(509),
  ]) {
    expect(await identity.resolve(request(header))).toEqual({
      ok: false,
      status: 401,
    });
  }
  expect(send).not.toHaveBeenCalled();
});
it.each(["wall", "monotonic"])(
  "deduplicates validation, bounds trust on the %s clock",
  async (clock) => {
    const wall = vi.spyOn(Date, "now").mockReturnValue(1000);
    const mono = vi.spyOn(performance, "now").mockReturnValue(1000);
    const send = vi.fn(async () => Response.json(body));
    const identity = fixture(send);
    const result = await Promise.all([
      identity.resolve(token),
      identity.resolve(token),
    ]);
    expect(result[0]).toMatchObject({
      ok: true,
      profile: {
        id: "alice",
        displayName: "Alice",
        isAdmin: true,
        scopes: new Set(["read", "ask"]),
        notebookIds: [],
      },
    });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(
      new URL("http://localhost/api/agent-mcp/me"),
      {
        redirect: "manual",
        headers: { Authorization: "Bearer snm_first.secret" },
        signal: expect.any(AbortSignal),
      },
    );
    expect(identity.onProfile).toHaveBeenCalledTimes(1);
    (clock === "wall" ? wall : mono).mockReturnValue(61000);
    await identity.resolve(token);
    expect(send).toHaveBeenCalledTimes(2);
  },
);
it.each([
  { id: "local" },
  { token_id: "" },
  { profile_name: null },
  { notebook_ids: [1] },
  { scopes: [3] },
  { default_notebook_id: false },
])("rejects malformed principal %j", async (change) => {
  expect(
    await fixture(async () => Response.json({ ...body, ...change })).resolve(
      token,
    ),
  ).toEqual({ ok: false, status: 503 });
});
it.each([
  [401, 401],
  [403, 503],
  [302, 503],
  [500, 503],
])("maps upstream %i and retries failures", async (status, expected) => {
  const send = vi.fn(
    async () => new Response("sensitive upstream text", { status }),
  );
  const log = vi.spyOn(console, "error");
  const identity = fixture(send);
  for (let i = 0; i < 2; i++)
    expect(await identity.resolve(token)).toEqual({
      ok: false,
      status: expected,
    });
  expect(send).toHaveBeenCalledTimes(2);
  expect(log).not.toHaveBeenCalled();
});
