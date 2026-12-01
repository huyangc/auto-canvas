import { describe, expect, it } from "vitest";
import { cloudToolNames } from "./cloud-handler.js";
import { renderNotebookMcpOnboarding } from "./onboarding.js";

describe("renderNotebookMcpOnboarding", () => {
  it("renders Claude Code first with safe env-var interpolation and agent handoff rules", () => {
    const url = "https://notebook.example.test/canvas/mcp";
    const doc = renderNotebookMcpOnboarding(url, cloudToolNames());

    expect(doc).toContain("intended to be read and acted on by an Agent");
    expect(doc).toContain(`\`${url}\``);
    expect(doc).toContain(
      `claude mcp add --transport http analog-canvas \\\n  '${url}' \\\n  --header 'Authorization: Bearer \${SILICON_NOTEBOOK_AGENT_TOKEN}'`,
    );
    expect(doc).toContain(
      `codex mcp add analog-canvas \\\n  --url '${url}' \\\n  --bearer-token-env-var SILICON_NOTEBOOK_AGENT_TOKEN`,
    );
    // Claude Code section precedes Codex CLI section.
    expect(doc.indexOf("### Claude Code")).toBeLessThan(
      doc.indexOf("### Codex CLI"),
    );
    // Never instruct an Agent subprocess to export the secret into its parent.
    expect(doc).not.toContain("export SILICON_NOTEBOOK_AGENT_TOKEN");
    expect(doc).toContain("cannot export `SILICON_NOTEBOOK_AGENT_TOKEN`");
    expect(doc).toContain("restart Claude Code");
    expect(doc).toContain("describe_tool({})");
    expect(doc).toContain('cloud_projects({ "action": "list" })');
    expect(doc).toContain("explicitly authorizes literal-header storage");
    expect(doc).toContain(
      'cloud_projects({ "action": "open", "projectId": "<projectId>" })',
    );
    expect(doc).toContain("reopening itself requires `read`");
    expect(doc).toContain("Reopening requires `read`");
    expect(doc).not.toContain('cloud_projects({ "action": "open" })');
    expect(doc).toContain("`SCOPE_MISSING`");
    expect(doc).toContain("refresh the tool list or reconnect");
    expect(doc).toContain("Mcp-Session-Id");
    expect(doc).toContain("With `contribute` or `manage` only (no `read`)");
    expect(doc).toContain(
      "Do not create, edit, rename, or delete projects during onboarding setup",
    );
    expect(doc).toContain("including write-only tokens");
    expect(doc).toContain("`CLOUD_REVISION_CONFLICT`");
    expect(doc).toContain("Never echo or print the bearer token back.");
  });

  it("lists every live cloud tool exactly once and excludes stdio-only and gallery tools", () => {
    const tools = cloudToolNames();
    const doc = renderNotebookMcpOnboarding(
      "https://notebook.example.test/canvas/mcp",
      tools,
    );

    expect(tools).toContain("cloud_projects");
    expect(tools).toContain("describe_tool");
    expect(tools).toContain("circuit_place");
    expect(tools).toContain("verify");
    expect(tools).toContain("render");

    for (const tool of tools) {
      expect(doc.split(`- \`${tool}\``).length - 1).toBe(1);
    }
    for (const excluded of [
      "export_file",
      "import_file",
      "connect",
      "disconnect",
      "connection_status",
      "gallery_circuits",
    ]) {
      expect(tools).not.toContain(excluded);
      expect(doc).not.toContain(`- \`${excluded}\``);
    }
  });

  it("escapes single quotes in shell snippets and double quotes in TOML", () => {
    const doc = renderNotebookMcpOnboarding(
      "https://notebook.example.test/it's/mcp",
      ["cloud_projects"],
    );
    expect(doc).toContain("'https://notebook.example.test/it'\\''s/mcp'");
    expect(doc).toContain('url = "https://notebook.example.test/it\'s/mcp"');
  });
});
