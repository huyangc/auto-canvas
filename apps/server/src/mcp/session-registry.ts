import { randomUUID } from "node:crypto";
import type { CloudMcpSession } from "./cloud-session.js";
import type { NotebookMcpPrincipal } from "../notebook-mcp-identity.js";

const defaultIdleMs = 30 * 60_000;
const defaultMaxSessions = 128;
const defaultMaxPerUser = 8;
const defaultSweepMs = 60_000;

interface SessionRegistryOptions {
  idleMs?: number;
  maxSessions?: number;
  maxPerUser?: number;
  sweepMs?: number;
}

export class CloudMcpSessionRegistry {
  private readonly entries = new Map<
    string,
    { session: CloudMcpSession; lastUsed: number }
  >();
  private readonly idleMs: number;
  private readonly maxSessions: number;
  private readonly maxPerUser: number;
  private readonly sweepMs: number;
  private timer: ReturnType<typeof setInterval> | null = null;
  constructor(
    private readonly now: () => number,
    options: SessionRegistryOptions = {},
  ) {
    this.idleMs = options.idleMs ?? defaultIdleMs;
    this.maxSessions = options.maxSessions ?? defaultMaxSessions;
    this.maxPerUser = options.maxPerUser ?? defaultMaxPerUser;
    this.sweepMs = options.sweepMs ?? defaultSweepMs;
  }
  private stopTimerIfEmpty() {
    if (this.entries.size === 0 && this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
  private ensureTimer() {
    if (this.timer || this.sweepMs <= 0) return;
    this.timer = setInterval(() => this.sweep(), this.sweepMs);
    this.timer.unref?.();
  }
  private evict(id: string) {
    this.entries.get(id)?.session.close();
    const removed = this.entries.delete(id);
    this.stopTimerIfEmpty();
    return removed;
  }
  sweep() {
    const stamp = this.now();
    for (const [key, entry] of this.entries) {
      if (stamp - entry.lastUsed >= this.idleMs) this.evict(key);
    }
  }
  add(session: CloudMcpSession) {
    this.sweep();
    const stamp = this.now();
    let owned = 0;
    let oldestOwned: string | null = null;
    for (const [key, entry] of this.entries) {
      if (entry.session.userId === session.userId) {
        owned++;
        if (!oldestOwned) oldestOwned = key;
      }
    }
    if (owned >= this.maxPerUser && oldestOwned) this.evict(oldestOwned);
    if (this.entries.size >= this.maxSessions) {
      const oldest = this.entries.keys().next().value;
      if (oldest) this.evict(oldest);
    }
    const id = randomUUID();
    this.entries.set(id, { session, lastUsed: stamp });
    this.ensureTimer();
    return id;
  }
  lookup(id: string, principal: NotebookMcpPrincipal) {
    const entry = this.entries.get(id);
    if (!entry) return null;
    const stamp = this.now();
    if (stamp - entry.lastUsed >= this.idleMs) {
      this.evict(id);
      return null;
    }
    if (
      entry.session.userId !== principal.id ||
      entry.session.tokenId !== principal.tokenId
    )
      return null;
    this.entries.delete(id);
    this.entries.set(id, { session: entry.session, lastUsed: stamp });
    return entry.session;
  }
  remove(id: string, principal: NotebookMcpPrincipal) {
    return !!this.lookup(id, principal) && this.evict(id);
  }
  dispose() {
    for (const id of [...this.entries.keys()]) this.evict(id);
  }
}
