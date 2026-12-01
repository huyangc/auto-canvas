import { CloudMcpSessionRegistry } from "./session-registry.js";
import type { Context, Hono } from "hono";
import type { Pool } from "pg";
import {
  handleMcpJsonRpcMessage,
  SUPPORTED_PROTOCOL_VERSIONS,
} from "@icm/mcp-server";
import type { createNotebookMcpIdentity } from "../notebook-mcp-identity.js";
import { cloudHandler, cloudServerInfo } from "./cloud-handler.js";
import { CloudMcpSession } from "./cloud-session.js";

const maxBytes = 4 * 1024 * 1024;
function identityError(c: Context, status: 401 | 503) {
  if (status === 401) c.header("WWW-Authenticate", "Bearer");
  return c.json(
    { error: status === 401 ? "unauthorized" : "identity-unavailable" },
    status,
  );
}

async function readMessage(request: Request) {
  if (Number(request.headers.get("content-length")) > maxBytes)
    return { status: 413 } as const;
  const reader = request.body?.getReader();
  if (!reader) return { status: 400 } as const;
  let size = 0;
  const chunks: Uint8Array[] = [];
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > maxBytes) {
        void reader.cancel().catch(() => undefined);
        return { status: 413 } as const;
      }
      chunks.push(chunk.value);
    }
    const message = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)),
    );
    if (
      !message ||
      Array.isArray(message) ||
      message.jsonrpc !== "2.0" ||
      typeof message.method !== "string" ||
      !message.method ||
      (message.id !== undefined &&
        typeof message.id !== "number" &&
        typeof message.id !== "string")
    )
      return { status: 400 } as const;
    return { status: 200, message } as const;
  } catch {
    return { status: 400 } as const;
  } finally {
    reader.releaseLock();
  }
}

export function registerNotebookMcp(
  app: Hono,
  db: Pool,
  basePath: string,
  limit: number,
  identity: ReturnType<typeof createNotebookMcpIdentity>,
  now = Date.now,
  publicOrigin?: string,
) {
  const sessions = new CloudMcpSessionRegistry(now);
  app.get("/api/mcp/onboarding", (c, next) => {
    if (c.req.method !== "GET") return next();
    c.header("Cache-Control", "no-store");
    c.header("X-Content-Type-Options", "nosniff");
    if (c.req.url.includes("?") || c.req.header("Authorization") !== undefined)
      return c.json({ error: "invalid-onboarding-request" }, 400);
    const endpoint = new URL(
      basePath + "/mcp",
      publicOrigin ?? c.req.url,
    ).href.replaceAll("'", "'\\''");
    return c.body(
      `# Connect to Analog Canvas

Use your Silicon-Notebook Agent MCP token in the Authorization header:

    Authorization: Bearer <SILICON_NOTEBOOK_AGENT_TOKEN>

Claude Code:

    claude mcp add --transport http analog-canvas '${endpoint}' --header 'Authorization: Bearer \${SILICON_NOTEBOOK_AGENT_TOKEN}'

Codex CLI:

    codex mcp add analog-canvas --url '${endpoint}' --bearer-token-env-var SILICON_NOTEBOOK_AGENT_TOKEN

Use cloud_projects to list and open a project (read) or create one (contribute or manage). Circuit edits save immediately. Open viewUrl in a browser to inspect the result. Deleting a project requires delete.
`,
      200,
      { "Content-Type": "text/markdown; charset=utf-8" },
    );
  });
  for (const path of ["/mcp", "/mcp/"])
    app.all(path, async (c) => {
      c.header("Cache-Control", "private, no-store");
      const expectedOrigin = publicOrigin ?? new URL(c.req.url).origin;
      const origin = c.req.header("Origin");
      if (
        c.req.header("Sec-Fetch-Site") === "cross-site" ||
        (origin !== undefined && origin !== expectedOrigin)
      )
        return c.json({ error: "forbidden" }, 403);
      const auth = await identity.resolve(c.req.raw);
      if (!auth.ok) return identityError(c, auth.status);
      const method = c.req.method;
      if (method !== "POST" && method !== "DELETE") {
        c.header("Allow", "POST, DELETE");
        return c.body(null, 405);
      }
      const principal = auth.profile;
      const protocolVersion = c.req.header("MCP-Protocol-Version");
      const unsupportedVersion =
        protocolVersion !== undefined &&
        !(SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(
          protocolVersion,
        );
      let id = c.req.header("Mcp-Session-Id");
      if (method === "DELETE") {
        if (unsupportedVersion)
          return c.json({ error: "unsupported-protocol-version" }, 400);
        if (!id || !sessions.remove(id, principal)) return c.body(null, 404);
        return c.body(null, 204);
      }
      if (
        c.req.header("Content-Type")?.split(";")[0]?.trim().toLowerCase() !==
        "application/json"
      )
        return c.json({ error: "unsupported-media-type" }, 415);
      const parsed = await readMessage(c.req.raw);
      if (parsed.status !== 200)
        return c.json(
          { error: parsed.status === 413 ? "too-large" : "invalid-request" },
          parsed.status,
        );
      const { message } = parsed;
      let session: CloudMcpSession | null;
      if (message.method === "initialize") {
        if (message.id === undefined)
          return c.json({ error: "invalid-request" }, 400);
        session = new CloudMcpSession(
          db,
          principal.id,
          principal.tokenId,
          expectedOrigin + basePath,
          limit,
        );
        id = sessions.add(session);
      } else {
        if (unsupportedVersion)
          return c.json({ error: "unsupported-protocol-version" }, 400);
        if (!id) return c.json({ error: "session-id-required" }, 400);
        session = sessions.lookup(id, principal);
        if (!session) return c.body(null, 404);
      }
      const bound = session;
      const pending = bound.tryRun(async () => {
        const fresh = await identity.resolve(c.req.raw);
        if (bound.isClosed) return c.body(null, 404);
        if (!fresh.ok) return identityError(c, fresh.status);
        if (
          fresh.profile.id !== bound.userId ||
          fresh.profile.tokenId !== bound.tokenId
        )
          return c.body(null, 404);
        const result = await handleMcpJsonRpcMessage(
          cloudHandler(bound, fresh.profile),
          cloudServerInfo,
          message,
        );
        c.header("Mcp-Session-Id", id);
        if (result.kind === "notification") return c.body(null, 202);
        if (result.protocolVersion)
          c.header("MCP-Protocol-Version", result.protocolVersion);
        return c.json(result.body);
      });
      if (!pending)
        return bound.isClosed
          ? c.body(null, 404)
          : c.json({ error: "session-busy" }, 429);
      return (await pending) ?? c.body(null, 404);
    });
  return () => sessions.dispose();
}
