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
