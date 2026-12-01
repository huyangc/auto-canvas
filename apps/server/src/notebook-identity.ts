import { createHash } from "node:crypto";
import * as http from "node:http";
import * as https from "node:https";
import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import { BlockList, type LookupFunction } from "node:net";
import { Readable } from "node:stream";

export interface NotebookProfile {
  id: string;
  displayName: string;
  isAdmin: boolean;
}
export type NotebookIdentityResult<
  P extends NotebookProfile = NotebookProfile,
> = { ok: true; profile: P } | { ok: false; status: 401 | 503 };

interface NotebookIdentityOptions {
  notebookApi: URL;
  onProfile: (profile: NotebookProfile) => Promise<void>;
  /** Replaces the direct, proxy-free transport. */
  fetch?: typeof globalThis.fetch;
  now?: () => number;
  timeoutMs?: number;
  capacity?: number;
}

/** How long a validated session is trusted, from the start of its validation. */
const AUTHORIZATION_WINDOW_MS = 60_000;
const MAX_IN_FLIGHT = 32;
const MAX_BODY_BYTES = 64 * 1024;
const MAX_ID_LENGTH = 200;
const MAX_DISPLAY_NAME_LENGTH = 80;
// Notebook issues URL-safe ASCII session tokens. Anything wider must not reach
// it: notebook strips the token before deciding whether to fall back to its
// anonymous administrator, and Python strips more characters than JavaScript.
const BEARER = /^Bearer ([A-Za-z0-9._~+/=-]{1,512})$/u;

export function parseBearer(header: string | null): string | null {
  return BEARER.exec(header ?? "")?.[1] ?? null;
}

const unauthorized = { ok: false, status: 401 } as const;
const unavailable = { ok: false, status: 503 } as const;

/** Thrown inside validation only; carries no token, header or body. */
class Rejected extends Error {
  constructor(readonly status: 401 | 503) {
    super(`Notebook identity ${status}`);
  }
}

// Dedicated agents without `proxyEnv`: unlike the global agents and `fetch`,
// they ignore NODE_USE_ENV_PROXY / --use-env-proxy and every *_PROXY variable,
// so the bearer token always goes straight to the configured notebook host.
const directAgents = {
  "http:": new http.Agent({ keepAlive: false }),
  "https:": new https.Agent({ keepAlive: false }),
};

/**
 * The default transport: one direct GET that never follows a redirect, shaped
 * as the part of `fetch` used below. A non-200 response carries no body.
 */
const loopback = new BlockList();
loopback.addSubnet("127.0.0.0", 8, "ipv4");
loopback.addAddress("::1", "ipv6");

/** The loopback addresses among a resolver's answers, in their order. */
export function onlyLoopback(
  addresses: readonly LookupAddress[],
): LookupAddress[] {
  return addresses.filter(({ address, family }) =>
    loopback.check(address, family === 6 ? "ipv6" : "ipv4"),
  );
}

// "localhost" passed the configuration check as a loopback name, but what it
// resolves to is the resolver's business. Only loopback answers reach the
// socket, so a wrong hosts entry cannot send the token to another machine.
const loopbackLookup: LookupFunction = (hostname, options, callback) => {
  dnsLookup(hostname, { ...options, all: true }, (error, addresses) => {
    const local = error ? [] : onlyLoopback(addresses);
    const first = local[0];
    if (!first) {
      callback(
        error ?? new Error("The notebook API host is not a loopback address"),
        options.all ? [] : "",
      );
      return;
    }
    if (options.all) callback(null, local);
    else callback(null, first.address, first.family);
  });
};

export function directNotebookGet(
  url: URL,
  { headers, signal }: { headers: Record<string, string>; signal: AbortSignal },
): Promise<Response> {
  return new Promise((resolve, reject) => {
    const client = url.protocol === "https:" ? https : http;
    const agent =
      url.protocol === "https:"
        ? directAgents["https:"]
        : directAgents["http:"];
    const request = client.request(
      url,
      { method: "GET", agent, signal, lookup: loopbackLookup },
      (incoming) => {
        try {
          const status = incoming.statusCode ?? 0;
          if (status !== 200) {
            incoming.destroy();
            resolve(new Response(null, { status }));
            return;
          }
          resolve(
            new Response(Readable.toWeb(incoming) as ReadableStream, {
              status,
            }),
          );
        } catch (error) {
          incoming.destroy();
          reject(error instanceof Error ? error : new Error("Bad response"));
        }
      },
    );
    // Set on the request, not in the options above: Node's connection debug
    // output (NODE_DEBUG=net, https) prints those options.
    for (const [name, value] of Object.entries(headers))
      request.setHeader(name, value);
    request.on("error", reject);
    // A request can end without a response and without an error: Node closes
    // a 101 answer nobody listens for that way. (After a response this
    // rejection changes nothing.)
    request.on("close", () =>
      reject(new Error("The notebook API closed without a response")),
    );
    request.end();
  });
}

export async function readNotebookCapped(
  response: Response,
  signal: AbortSignal,
  maxBytes = MAX_BODY_BYTES,
): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  // Best effort: a stream that ignores this is left behind by the deadline.
  signal.addEventListener(
    "abort",
    () => void reader.cancel().catch(() => undefined),
    { once: true },
  );
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) throw new Rejected(503);
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(
    Buffer.concat(chunks),
  );
}

export function profileOfBody(body: unknown): NotebookProfile {
  if (!body || typeof body !== "object" || Array.isArray(body))
    throw new Rejected(503);
  const { id, display_name: name, role } = body as Record<string, unknown>;
  if (
    typeof id !== "string" ||
    !id ||
    id.length > MAX_ID_LENGTH ||
    // Reserved for the standalone user's rows.
    id === "local" ||
    typeof name !== "string" ||
    typeof role !== "string"
  )
    throw new Rejected(503);
  // By code point, and well formed: half of a surrogate pair would be stored
  // by the database as a different character than the one answered here.
  const displayName = Array.from(name.trim().toWellFormed())
    .slice(0, MAX_DISPLAY_NAME_LENGTH)
    .join("");
  return { id, displayName: displayName || id, isAdmin: role === "admin" };
}

/**
 * Resolves a request's notebook bearer token to a notebook user through
 * notebook's GET /api/me, caching each validated token for a bounded window.
 */
export function createNotebookIdentity(options: NotebookIdentityOptions) {
  return createIdentityResolver(options, "/api/me", parseBearer, profileOfBody);
}

export function createIdentityResolver<P extends NotebookProfile>(
  {
    notebookApi,
    onProfile,
    fetch,
    now,
    timeoutMs = 5000,
    capacity = 10_000,
  }: NotebookIdentityOptions,
  path: string,
  tokenOf: typeof parseBearer,
  profileOf: (body: unknown) => P,
): {
  resolve(request: Request): Promise<NotebookIdentityResult<P>>;
} {
  const endpoint = new URL(path, notebookApi);
  // The window is measured on two clocks and ends when either says so. The
  // monotonic one cannot be stretched by a wall clock set backwards; the wall
  // clock keeps counting while the host is suspended, which the monotonic
  // clock does not do on every platform. An injected clock replaces both.
  const clocks = now ? [now] : [() => performance.now(), () => Date.now()];
  const stamp = () => clocks.map((clock) => clock());
  const windowOver = (start: readonly number[]) =>
    clocks.some(
      (clock, index) => clock() - start[index]! >= AUTHORIZATION_WINDOW_MS,
    );
  const cache = new Map<string, { profile: P; start: readonly number[] }>();
  const pending = new Map<string, Promise<NotebookIdentityResult<P>>>();
  /** Tokens whose profile write outlived the validation that started it. */
  const lateWrites = new Set<string>();
  const send = fetch ?? directNotebookGet;

  /** Rejects with 503 after `timeoutMs`, aborting `controller`. */
  function deadline(controller: AbortController): {
    passed: Promise<never>;
    clear: () => void;
  } {
    let timer: ReturnType<typeof setTimeout>;
    const passed = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Rejected(503));
      }, timeoutMs).unref();
    });
    return { passed, clear: () => clearTimeout(timer) };
  }

  async function lookup(token: string, signal: AbortSignal): Promise<P> {
    let response: Response;
    try {
      response = await send(endpoint, {
        headers: { Authorization: `Bearer ${token}` },
        redirect: "manual",
        signal,
      });
    } catch {
      throw new Rejected(503);
    }
    if (response.status !== 200) {
      void response.body?.cancel().catch(() => undefined);
      throw new Rejected(response.status === 401 ? 401 : 503);
    }
    let text: string;
    try {
      text = await readNotebookCapped(response, signal);
    } catch {
      void response.body?.cancel().catch(() => undefined);
      throw new Rejected(503);
    }
    return profileOf(JSON.parse(text));
  }

  // One deadline for headers, body and cleanup: it ends the wait itself,
  // whatever the transport or the stream does with the signal.
  async function fetchProfile(token: string): Promise<P> {
    const controller = new AbortController();
    const limit = deadline(controller);
    try {
      return await Promise.race([
        lookup(token, controller.signal),
        limit.passed,
      ]);
    } finally {
      limit.clear();
      controller.abort();
    }
  }

  async function validate(
    token: string,
    key: string,
  ): Promise<NotebookIdentityResult<P>> {
    const start = stamp();
    let profile: P;
    try {
      profile = await fetchProfile(token);
    } catch (error) {
      return error instanceof Rejected && error.status === 401
        ? unauthorized
        : unavailable;
    }
    // The hook writes to the database. A write that stalls does not keep its
    // caller past the deadline, but it is left to finish or fail. Until it
    // does, it counts against the validations in flight and its token starts
    // no other validation: retries cannot queue more writes.
    let writing = true;
    const write = (async () => onProfile(profile))().finally(() => {
      writing = false;
    });
    const limit = deadline(new AbortController());
    try {
      await Promise.race([write, limit.passed]);
    } catch {
      if (writing) {
        lateWrites.add(key);
        void write.catch(() => undefined).finally(() => lateWrites.delete(key));
      }
      return unavailable;
    } finally {
      limit.clear();
    }
    // A slow hook must not hand out a profile after its window has passed.
    if (windowOver(start)) return unavailable;
    cache.delete(key);
    while (cache.size >= capacity) {
      const oldest = cache.keys().next();
      if (oldest.done) break;
      cache.delete(oldest.value);
    }
    if (capacity > 0) cache.set(key, { profile, start });
    return { ok: true, profile };
  }

  return {
    async resolve(request) {
      const token = tokenOf(request.headers.get("authorization"));
      if (token === null) return unauthorized;
      const key = createHash("sha256").update(token).digest("hex");
      const entry = cache.get(key);
      if (entry) {
        if (!windowOver(entry.start))
          return { ok: true, profile: entry.profile };
        cache.delete(key);
      }
      const joined = pending.get(key);
      if (joined) return joined;
      // One validation per token, also while its write is still running.
      if (lateWrites.has(key)) return unavailable;
      if (pending.size + lateWrites.size >= MAX_IN_FLIGHT) return unavailable;
      const validation = validate(token, key).finally(() =>
        pending.delete(key),
      );
      pending.set(key, validation);
      return validation;
    },
  };
}
