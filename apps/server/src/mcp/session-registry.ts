import { randomUUID } from "node:crypto";
import type { CloudMcpSession } from "./cloud-session.js";
import type { NotebookMcpPrincipal } from "../notebook-mcp-identity.js";

const idleMs = 30 * 60_000;
export class CloudMcpSessionRegistry {
  private readonly entries = new Map<
    string,
    { session: CloudMcpSession; lastUsed: number }
  >();
  constructor(private readonly now: () => number) {}
  private evict(id: string) {
    this.entries.get(id)?.session.close();
    return this.entries.delete(id);
  }
  add(session: CloudMcpSession) {
    const stamp = this.now();
    for (const [key, entry] of this.entries) {
      if (stamp - entry.lastUsed >= idleMs) this.evict(key);
    }
    if (this.entries.size >= 128) this.evict(this.entries.keys().next().value!);
    const id = randomUUID();
    this.entries.set(id, { session, lastUsed: stamp });
    return id;
  }
  lookup(id: string, principal: NotebookMcpPrincipal) {
    const entry = this.entries.get(id);
    if (!entry) return null;
    const stamp = this.now();
    if (stamp - entry.lastUsed >= idleMs) {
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
}
