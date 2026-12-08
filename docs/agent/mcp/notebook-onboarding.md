# Analog Canvas Notebook MCP Onboarding Guide

When `auto-canvas` runs as a Silicon-Notebook companion service (`AUTO_CANVAS_AUTH=notebook`, published under `/canvas`), external MCP clients — primarily **Claude Code** and **Codex CLI** — can create, edit, verify, and render personal Cloud Projects headlessly at `<origin>/canvas/mcp` without opening a browser tab.

Analog Canvas **reuses your existing Silicon-Notebook Agent MCP token** (`snm_...`). There is no separate Canvas token to issue or rotate.

## 1. Zero-friction Agent handoff (Link + Token)

Every Notebook-mode deployment publishes a public, credential-free Markdown setup document at:

```text
https://<your-host>/canvas/api/mcp/onboarding
```

To let Claude Code (or another Agent) configure Analog Canvas MCP for you:

1. Issue or copy an Agent MCP token (`snm_...`) from **Agent 接入** in Silicon-Notebook (if you already issued one for Silicon-Notebook MCP, reuse it directly).
2. Hand the Agent **two separate values**:
   - The onboarding URL: `https://<your-host>/canvas/api/mcp/onboarding`
   - Your `snm_...` token
3. Never append the token to the onboarding URL or any query string (`GET /canvas/api/mcp/onboarding` rejects query strings and `Authorization` headers with HTTP `400`).

The onboarding page is written for an Agent to read and execute directly: it prints the deployment's exact published `/canvas/mcp` URL (respecting `AUTO_CANVAS_PUBLIC_ORIGIN`), safe Claude Code and Codex CLI commands, the live cloud tool list, permission mapping, and verification steps.

## 2. Configure Claude Code (primary client)

Claude Code interpolates `${VAR}` in HTTP headers at connect time, so the bearer token does not need to be written into `~/.claude.json` or shell history:

```bash
# Paste the token copied from Silicon-Notebook Agent 接入 (hidden input, stays out of shell history)
printf 'SILICON_NOTEBOOK_AGENT_TOKEN: ' && IFS= read -rs SILICON_NOTEBOOK_AGENT_TOKEN && echo
export SILICON_NOTEBOOK_AGENT_TOKEN

claude mcp add --transport http analog-canvas \
  'https://<your-host>/canvas/mcp' \
  --header 'Authorization: Bearer ${SILICON_NOTEBOOK_AGENT_TOKEN}'

claude mcp list
```

Four details that determine whether this actually works:

1. **Single-quote the `--header` flag.** Double quotes let your shell expand `${SILICON_NOTEBOOK_AGENT_TOKEN}` before `claude` sees it, either writing the plaintext secret into `~/.claude.json` or saving an empty string when unset.
2. **Scope (`-s`).** Without `-s`, `claude mcp add` registers `analog-canvas` for the current directory only (local scope). Add `-s user` to make it available across all projects on this machine, or `-s project` to write `.mcp.json` (still using `${SILICON_NOTEBOOK_AGENT_TOKEN}`, never a literal secret).
3. **Launch environment and restart.** The variable must exist in the environment that launches `claude`. An Agent running _inside_ Claude Code can save the MCP server entry, but it cannot export variables into its already-running parent process or hot-load new MCP tools into the current session — after setting `SILICON_NOTEBOOK_AGENT_TOKEN`, restart Claude Code or open a new session.
4. **Undefined variables fail silently at config time.** If `SILICON_NOTEBOOK_AGENT_TOKEN` is unset or misspelled, Claude Code sends the literal `${...}` string and fails with HTTP `401` on connect. Confirm with `claude mcp list` (`Connected`) and a live `describe_tool({})` call (works for any valid token, including tokens without `read`) plus `cloud_projects({ "action": "list" })` when the token grants `read` in the restarted session.

If you already configured `silicon-notebook` MCP using `SILICON_NOTEBOOK_AGENT_TOKEN`, you do **not** need a new variable or token — run only the `claude mcp add` command above and restart Claude Code.

Never let an Agent store a literal bearer token in `~/.claude.json` or `.mcp.json` without your explicit authorization. Only if you explicitly choose to persist a literal header (for example in a client that cannot interpolate environment variables) should you pass the literal token and treat that file as a credential store with short expiry and least privilege.

## 3. Configure Codex CLI

```bash
# Paste the token copied from Silicon-Notebook Agent 接入 (hidden input, stays out of shell history)
printf 'SILICON_NOTEBOOK_AGENT_TOKEN: ' && IFS= read -rs SILICON_NOTEBOOK_AGENT_TOKEN && echo
export SILICON_NOTEBOOK_AGENT_TOKEN

codex mcp add analog-canvas \
  --url 'https://<your-host>/canvas/mcp' \
  --bearer-token-env-var SILICON_NOTEBOOK_AGENT_TOKEN

codex mcp list
```

Or in `.codex/config.toml` (variable name only, never the token value):

```toml
[mcp_servers.analog-canvas]
url = "https://<your-host>/canvas/mcp"
bearer_token_env_var = "SILICON_NOTEBOOK_AGENT_TOKEN"
enabled = true
```

Start a new Codex session after setting `SILICON_NOTEBOOK_AGENT_TOKEN` and verify with `describe_tool({})` (plus `cloud_projects({ "action": "list" })` when the token grants `read`).

## 4. Permission mapping

Analog Canvas checks your Silicon-Notebook token's live permission tiers through loopback `GET /api/agent-mcp/me` (cached for up to 60 seconds). Canvas operates on the token owner's personal Cloud Projects and does not require a Silicon-Notebook notebook allowlist:

| Silicon-Notebook tier    | Analog Canvas MCP capabilities                                                                                                                                                                                               |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `read`                   | `cloud_projects` (`list`, `status`, `open`), `get_context`, `inspect`, `search`, `verify`, `render`, read actions on `project_code` / `netlist_code` / `project_cells` / `user_components`, and `analog-canvas://` resources |
| `contribute` or `manage` | `cloud_projects` (`create`, `rename`), all schematic editing tools (`circuit_*`, `apply_actions`, `advanced_transact`), code replacement, Cell import, and inserting User Components                                         |
| `delete`                 | `cloud_projects` (`delete`)                                                                                                                                                                                                  |
| `ask` only               | `describe_tool` only                                                                                                                                                                                                         |

Local-disk tools (`import_file`, `export_file`), browser-pairing tools (`connect`, `disconnect`, `connection_status`), and `gallery_circuits` are intentionally excluded in Notebook mode.

Permission edits made via **修改权限** under **Agent 接入** in Silicon-Notebook take effect on the server after the ≤60s cache window with no new token. Because the server advertises `tools.listChanged: false`, refresh the tool list or reconnect the MCP server if newly granted tools are not yet visible in an already-connected client.

## 5. Browserless authoring workflow

- **New project (`contribute` or `manage`):** call `cloud_projects({ "action": "create", "name": "...", "spiceText": "..." })` (empty Cell, `projectText`, or inline `spiceText`). Creation immediately makes the new project active in the session — proceed directly to editing without calling `open`.
- **Existing project (`read`):** call `cloud_projects({ "action": "list" })` to discover existing Cloud Projects, then `cloud_projects({ "action": "open", "projectId": "..." })` to load it into the headless editor session.
- **Edit (`contribute` or `manage`):** place, wire, lay out, and update text/properties/code with `circuit_place`, `circuit_wire`, `circuit_transform`, `circuit_properties`, `circuit_text`, `apply_actions`, `advanced_transact`, `netlist_code`, and `project_code`. Every edit saves immediately to PostgreSQL with optimistic revision locking.
- **Inspect, verify, and render (`read`):** call `get_context`, `inspect`, `search`, `verify`, and `render` to check and render the active schematic.
- **Inspect in the browser:** open the returned `viewUrl` in a browser whenever you want to visually inspect or fine-tune the schematic.

## 6. Operator smoke check and troubleshooting

Verify the published onboarding page without credentials:

```bash
curl -fsS 'https://<your-host>/canvas/api/mcp/onboarding' | head -n 30
```

Verify live MCP initialization with a token (reading the Authorization header from stdin keeps the bearer token out of process arguments; `curl -f` fails non-zero on HTTP 4xx/5xx, and `DELETE` frees the probe slot afterward). Note that if the token owner already holds 8 active sessions (or the server is at its 128-session cap), running `initialize` can evict the oldest live session before `DELETE` runs — prefer a dedicated test account when probing a busy deployment:

```bash
headers=$(mktemp)
trap 'rm -f "$headers"' EXIT
printf 'header = "Authorization: Bearer %s"\n' "$SILICON_NOTEBOOK_AGENT_TOKEN" | \
  curl -fsS -D "$headers" -K - -X POST 'https://<your-host>/canvas/mcp' \
    -H 'Content-Type: application/json' \
    -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}'
session_id=$(awk 'tolower($1) == "mcp-session-id:" { gsub(/\r/, "", $2); print $2 }' "$headers")
test -n "$session_id" || { echo "Missing Mcp-Session-Id" >&2; exit 1; }
printf 'header = "Authorization: Bearer %s"\n' "$SILICON_NOTEBOOK_AGENT_TOKEN" | \
  curl -fsS -K - -X DELETE 'https://<your-host>/canvas/mcp' \
    -H "Mcp-Session-Id: ${session_id}"
```

Common responses:

- **401 Unauthorized**: invalid, expired, or revoked token, disabled account/profile, or unexpanded `${SILICON_NOTEBOOK_AGENT_TOKEN}`.
- **403 Forbidden**: cross-site request or mismatched `Origin` header (CLI clients should omit `Origin`).
- **404 Not Found**: expired or unknown `Mcp-Session-Id` (30-minute idle timeout, per-owner 8-session cap, or server restart) — re-initialize and reopen the project (reopening requires `read`; grant `read` first if the token lacks it).
- **429 Too Many Requests**: more than 8 active/queued requests on one session — retry after earlier requests finish.
- **503 Service Unavailable**: Canvas cannot reach Silicon-Notebook's loopback `GET /api/agent-mcp/me` or cannot persist the user profile.
- **`CLOUD_REVISION_CONFLICT`**: the project was saved concurrently (for example in the browser) — reopening requires `read`; call `cloud_projects({ "action": "open", "projectId": "<projectId>" })` before retrying (or grant `read` if the token lacks it).
- **Wrong host/origin printed in onboarding**: set `AUTO_CANVAS_PUBLIC_ORIGIN` to the browser-facing HTTP(S) origin when a reverse proxy rewrites `Host` (see [docs/specs/server.md](../../specs/server.md#browserless-mcp)).
