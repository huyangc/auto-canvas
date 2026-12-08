# T205 Review

## Round 1 — accepted

Task lead implemented and verified all acceptance commands independently on `task/T205-mcp-onboarding-doc`. Ready for PR creation and independent Codex (`gpt-6.2-sol`) PR review.

## Reviewer fix after codex PR review round 1

Codex (`gpt-6.2-sol`) round 1 on `e01dca68` reported 0 P0/P1, 2 P2s, and 1 P3. Fixed all 3 directly:

1. **P2 — Use `describe_tool({})` to verify connectivity without `read` scope (`apps/server/src/mcp/onboarding.ts`, `docs/agent/mcp/notebook-onboarding.md`)**: Updated Claude Code, Codex CLI, and first-connection verification instructions so any valid token without `read` (`contribute`/`manage`/`delete`/`ask`) verifies connectivity via `describe_tool({})`, while tokens with `read` also run `cloud_projects({ "action": "list" })`.
2. **P2 — Require explicit user consent before storing a literal bearer token (`apps/server/src/mcp/onboarding.ts`, `docs/agent/mcp/notebook-onboarding.md`)**: Clarified that Agents must never persist a plaintext bearer token into `~/.claude.json`, `.mcp.json`, or command arguments without explicit user authorization.
3. **P3 — Include `projectId` in 404 session-recovery call (`apps/server/src/mcp/onboarding.ts`)**: Changed `cloud_projects({ "action": "open" })` to `cloud_projects({ "action": "open", "projectId": "<projectId>" })` with guidance to reuse the previous `projectId` or rediscover it with `list` if `read` is granted. Pinned all 3 fixes in `apps/server/src/mcp/onboarding.test.ts`.

## Reviewer fix after codex PR review round 2

Codex (`gpt-6.2-sol`) round 2 on `57df73ba` reported 0 P0/P1 and 3 P2s. Fixed all 3 directly:

1. **P2 — Keep pasted tokens out of shell history (`docs/agent/mcp/notebook-onboarding.md`)**: Replaced inline `export SILICON_NOTEBOOK_AGENT_TOKEN='...'` with a non-echoing `IFS= read -rs` prompt in both Claude Code and Codex CLI examples.
2. **P2 — Keep smoke-check bearer token out of `curl` argv (`docs/agent/mcp/notebook-onboarding.md`)**: Passed the `Authorization` header to `curl` via stdin (`-K -`).
3. **P2 — Clarify `read` scope requirement for reopening projects (`apps/server/src/mcp/onboarding.ts`, `docs/agent/mcp/notebook-onboarding.md`, `apps/server/src/mcp/onboarding.test.ts`)**: Documented that `cloud_projects({ "action": "open", "projectId": "<projectId>" })` after HTTP 404 or `CLOUD_REVISION_CONFLICT` requires `read` scope.

## Reviewer fix after codex PR review round 3

Codex (`gpt-6.2-sol`) round 3 on `2c16a97c` reported 0 P0/P1, 2 P2s, and 1 P3. Fixed all 3 directly:

1. **P2 — Refresh tool discovery after granting new permissions (`apps/server/src/mcp/onboarding.ts`, `docs/agent/mcp/notebook-onboarding.md`)**: Noted that while server-side enforcement updates within ≤60s with no new token, clients should refresh the tool list or reconnect if newly granted tools are not yet visible (`tools.listChanged: false`).
2. **P2 — Split new-project vs existing-project workflow (`docs/agent/mcp/notebook-onboarding.md`)**: Clarified that `cloud_projects.create` immediately makes the new project active so write-only (`contribute`/`manage`) tokens proceed straight to editing without calling `open`.
3. **P3 — Document `Mcp-Session-Id` header reuse for direct HTTP clients (`apps/server/src/mcp/onboarding.ts`)**: Added the `initialize` → `Mcp-Session-Id` reuse sequence for clients without an MCP SDK. Pinned in `apps/server/src/mcp/onboarding.test.ts`.

## Reviewer fix after codex PR review round 4

Codex (`gpt-6.2-sol`) round 4 on `c4649f8e` reported 0 P0/P1, 1 P2, and 2 P3s. Fixed all 3 directly:

1. **P2 — Branch agent workflow on token permissions (`apps/server/src/mcp/onboarding.ts`, `apps/server/src/mcp/onboarding.test.ts`)**: Split step 3 by scope (`read` vs `contribute`/`manage`-only vs `delete`) and directed write-only clients to `describe_tool` rather than `analog-canvas://` resources.
2. **P3 — Close the smoke-check MCP session (`docs/agent/mcp/notebook-onboarding.md`)**: Captured `Mcp-Session-Id` from the `initialize` probe and sent `DELETE` to avoid leaving an idle session slot behind.
3. **P3 — Register `docs/agent/mcp/notebook-onboarding.md` in `docs/agent/distribution.json`**: Registered `repo/notebook-mcp-onboarding` (`consumers: ["maintainer"]`) and regenerated `docs/agent/distribution.generated.json` via `pnpm agent-docs:generate`.

## Reviewer fix after codex PR review round 5

Codex (`gpt-6.2-sol`) round 5 on `4e2fb007` reported 0 P0/P1, 2 P2s, and 2 P3s. Fixed all 4 directly:

1. **P2 — Keep first-connection verification strictly read-only (`apps/server/src/mcp/onboarding.ts`, `apps/server/src/mcp/onboarding.test.ts`)**: Separated read-only setup verification (`describe_tool({})` + optional `cloud_projects.list`) from user-requested circuit authoring/mutations and explicitly instructed Agents not to create, edit, rename, or delete projects during onboarding setup.
2. **P2 & P3 — Harden smoke check and warn on eviction (`docs/agent/mcp/notebook-onboarding.md`)**: Used `curl -fsS`, required a non-empty `Mcp-Session-Id`, failed non-zero on init or cleanup errors, and warned operators that probing an account already at its 8-session cap can evict its oldest live session.
3. **P3 — Split edit vs inspect/verify/render by scope (`docs/agent/mcp/notebook-onboarding.md`)**: Separated `contribute`/`manage` editing tools from `read` inspect/verify/render tools and regenerated `docs/agent/distribution.generated.json`.
