import { afterEach, describe, expect, it, vi } from "vitest";
import type { NotebookMcpPrincipal } from "../notebook-mcp-identity.js";
import type { CloudMcpSession } from "./cloud-session.js";
import { CloudMcpSessionRegistry } from "./session-registry.js";

function principal(id: string, tokenId = "tok"): NotebookMcpPrincipal {
  return {
    id,
    displayName: id,
    isAdmin: false,
    tokenId,
    profileId: "prof",
    profileName: "Agent",
    scopes: new Set(["read"]),
    defaultNotebookId: null,
    notebookIds: [],
  };
}

function fakeSession(userId: string, tokenId = "tok") {
  let closed = false;
  return {
    userId,
    tokenId,
    get isClosed() {
      return closed;
    },
    close() {
      closed = true;
    },
  } as unknown as CloudMcpSession;
}

describe("CloudMcpSessionRegistry", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("evicts the same owner's oldest session before displacing another user", () => {
    let clock = 0;
    const registry = new CloudMcpSessionRegistry(() => clock, {
      maxSessions: 4,
      maxPerUser: 2,
      sweepMs: 0,
    });
    const bob = fakeSession("bob");
    const bobId = registry.add(bob);
    const a1 = fakeSession("alice");
    const a1Id = registry.add(a1);
    const a2 = fakeSession("alice");
    const a2Id = registry.add(a2);
    const a3 = fakeSession("alice");
    const a3Id = registry.add(a3);
    const a4 = fakeSession("alice");
    const a4Id = registry.add(a4);

    expect(a1.isClosed).toBe(true);
    expect(a2.isClosed).toBe(true);
    expect(registry.lookup(a1Id, principal("alice"))).toBeNull();
    expect(registry.lookup(a2Id, principal("alice"))).toBeNull();
    expect(registry.lookup(a3Id, principal("alice"))).toBe(a3);
    expect(registry.lookup(a4Id, principal("alice"))).toBe(a4);
    expect(bob.isClosed).toBe(false);
    expect(registry.lookup(bobId, principal("bob"))).toBe(bob);
    clock += 1;
    registry.dispose();
  });

  it("sweeps idle sessions automatically on a timer and cleans up on dispose", () => {
    vi.useFakeTimers();
    let clock = 1_000;
    const registry = new CloudMcpSessionRegistry(() => clock, {
      idleMs: 1_000,
      sweepMs: 250,
    });
    const idle = fakeSession("alice");
    const idleId = registry.add(idle);
    clock += 1_000;
    vi.advanceTimersByTime(250);

    expect(idle.isClosed).toBe(true);
    expect(registry.lookup(idleId, principal("alice"))).toBeNull();
    expect(vi.getTimerCount()).toBe(0);

    const active = fakeSession("bob");
    const activeId = registry.add(active);
    expect(vi.getTimerCount()).toBe(1);
    registry.dispose();
    expect(active.isClosed).toBe(true);
    expect(registry.lookup(activeId, principal("bob"))).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });
});
