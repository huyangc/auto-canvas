import { z } from "zod";
import { AgentSessionError } from "@icm/agent-client";
import {
  callTool,
  ContractQueryError,
  DescribeToolArgs,
  editContract,
  listToolDefinitions,
  listResourceEntries,
  listResourceTemplates,
  readResourceContent,
  RpcMethodError,
  MCP_SERVER_VERSION,
  operationDefinitions,
  ToolContractRegistry,
  type McpServerHandler,
} from "@icm/mcp-server";
import { cloudArgs, type CloudMcpSession } from "./cloud-session.js";
import type { NotebookMcpPrincipal } from "../notebook-mcp-identity.js";
import { CloudProjectError } from "../cloud-project-store.js";

export const cloudServerInfo = {
  name: "analog-canvas",
  version: MCP_SERVER_VERSION,
  instructions:
    "Use cloud_projects to list, open or create a personal Cloud Project. Circuit tools edit the open project and save each change. Open viewUrl in the browser to see it. Read analog-canvas:// resources for tool and circuit contracts.",
};
const reads = new Set(["get_context", "inspect", "search", "verify", "render"]);
const edits = new Set([
  "apply_actions",
  "advanced_transact",
  "circuit_place",
  "circuit_wire",
  "circuit_transform",
  "circuit_selection",
  "circuit_view",
  "circuit_text",
  "circuit_properties",
]);
// Mixed tools authorize each action separately. Anything outside these read
// actions must pass the edit check before the tool validates its arguments.
const readActions = new Map<string, readonly string[]>([
  ["cloud_projects", ["list", "status", "open"]],
  ["project_code", ["read"]],
  ["netlist_code", ["read"]],
  ["project_cells", ["list-projects", "list-cells"]],
  ["user_components", ["read", "list"]],
]);
const supported = (name: string) =>
  name === "describe_tool" ||
  reads.has(name) ||
  edits.has(name) ||
  readActions.has(name);

function requiredTier(name: string, action: string) {
  if (name === "cloud_projects" && action === "delete") return "delete";
  if (reads.has(name) || readActions.get(name)?.includes(action)) return "read";
  return "contribute or manage";
}
const cloudDefinition = {
  name: "cloud_projects",
  description:
    "List, open, create, rename or delete personal Cloud Projects and obtain the browser viewUrl.",
  inputSchema: { ...z.toJSONSchema(cloudArgs), type: "object" },
};
let catalog: ReturnType<typeof listToolDefinitions> | undefined;
let contracts: ReturnType<typeof operationDefinitions> | undefined;
function cloudCatalog() {
  return (catalog ??= [
    cloudDefinition,
    ...listToolDefinitions().filter((t) => supported(t.name)),
  ]);
}
export function cloudToolNames(): readonly string[] {
  return cloudCatalog().map((tool) => tool.name);
}
function text(value: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(value) }] };
}
function failure(code: string, message: string) {
  return { ...text({ ok: false, error: { code, message } }), isError: true };
}

export function cloudHandler(
  session: CloudMcpSession,
  { scopes }: NotebookMcpPrincipal,
): McpServerHandler {
  const permissions = {
    read: scopes.has("read"),
    "contribute or manage": scopes.has("contribute") || scopes.has("manage"),
    delete: scopes.has("delete"),
  };
  function listed(name: string) {
    if (name === "describe_tool") return true;
    if (name === "cloud_projects" && permissions.delete) return true;
    if (permissions.read && (reads.has(name) || readActions.has(name)))
      return true;
    return (
      permissions["contribute or manage"] &&
      (edits.has(name) || readActions.has(name))
    );
  }
  function resources<T>(fn: () => T) {
    if (!permissions.read)
      throw new RpcMethodError(-32003, "SCOPE_MISSING: read");
    return fn();
  }
  function cloudContracts() {
    // Discovery and tool-contract resources share canonical schemas, including
    // fields omitted from the compact declarations in tools/list.
    return (contracts ??= [
      cloudDefinition,
      ...operationDefinitions().filter(({ name }) => supported(name)),
    ]).filter(({ name }) => listed(name));
  }
  function describe(args: unknown) {
    const query = DescribeToolArgs.parse(args);
    if (query.editKind) {
      if (!permissions["contribute or manage"])
        return failure(
          "SCOPE_MISSING",
          "Requires Silicon-Notebook permission: contribute or manage",
        );
      return text({
        contractVersion: MCP_SERVER_VERSION,
        editKind: query.editKind,
        inputSchema: editContract(query.editKind),
      });
    }
    const description = new ToolContractRegistry(
      cloudContracts(),
      MCP_SERVER_VERSION,
    ).describe(query);
    if ("ok" in description && description.ok === false)
      return { ...text(description), isError: true };
    return text(description);
  }
  function readCloudResource(uri: string) {
    const toolPrefix = "analog-canvas://contract/tools/";
    if (uri.startsWith(toolPrefix)) {
      let parsed: URL;
      let toolName: string;
      try {
        parsed = new URL(uri);
        toolName = decodeURIComponent(parsed.pathname.slice("/tools/".length));
      } catch {
        throw new RpcMethodError(-32602, "Invalid tool contract selector");
      }
      const tools = cloudContracts();
      const tool = tools.find((entry) => entry.name === toolName);
      if (!tool) throw new RpcMethodError(-32602, "Unknown tool contract");
      if (parsed.search) {
        for (const key of parsed.searchParams.keys())
          if (
            !["operations", "field"].includes(key) ||
            parsed.searchParams.getAll(key).length !== 1
          )
            throw new RpcMethodError(
              -32602,
              "Unknown or repeated contract selector",
            );
        try {
          const described = new ToolContractRegistry(
            tools,
            MCP_SERVER_VERSION,
          ).describe({
            tool: toolName,
            ...(parsed.searchParams.has("operations")
              ? {
                  operations: parsed.searchParams.get("operations")!.split(","),
                }
              : {}),
            ...(parsed.searchParams.has("field")
              ? { field: parsed.searchParams.get("field")! }
              : {}),
          });
          if ("ok" in described && described.ok === false)
            throw new RpcMethodError(-32602, "Invalid tool contract selector");
          return {
            uri,
            mimeType: "application/json",
            text: JSON.stringify(described),
          };
        } catch (error) {
          if (error instanceof RpcMethodError) throw error;
          throw new RpcMethodError(-32602, "Invalid tool contract selector");
        }
      }
      return {
        uri,
        mimeType: "application/schema+json",
        text: JSON.stringify(tool.inputSchema),
      };
    }
    if (
      uri.startsWith("analog-canvas://contract/edits/") &&
      !permissions["contribute or manage"]
    )
      throw new RpcMethodError(-32003, "SCOPE_MISSING: contribute or manage");
    return readResourceContent(uri);
  }
  return {
    hasTool: supported,
    listTools: () => cloudCatalog().filter(({ name }) => listed(name)),
    listResources: () => resources(listResourceEntries),
    listResourceTemplates: () => resources(listResourceTemplates),
    readResource: (uri) => resources(() => readCloudResource(uri)),
    async callTool(name, args) {
      if (!supported(name)) return failure("UNKNOWN_TOOL", "Unknown tool");
      const input = args as {
        action?: unknown;
        request?: { action?: unknown };
      } | null;
      const rawAction =
        name === "user_components" ? input?.request?.action : input?.action;
      const action = typeof rawAction === "string" ? rawAction : "";
      const tier = requiredTier(name, action);
      if (name !== "describe_tool" && !permissions[tier])
        return failure(
          "SCOPE_MISSING",
          `Requires Silicon-Notebook permission: ${tier}`,
        );
      try {
        if (name === "describe_tool") return describe(args);
        if (name === "cloud_projects")
          return text(await session.projects(cloudArgs.parse(args)));
        const { operationSession } = session.current;
        if (
          name === "user_components" &&
          !["read", "list", "insert"].includes(action)
        )
          return failure(
            "WEBSITE_REQUIRED",
            "Use list, read or insert. Other component operations require the browser.",
          );
        if (
          name === "project_cells" &&
          !["list-projects", "list-cells", "import-cell"].includes(action)
        )
          return failure(
            "UNSUPPORTED_ACTION",
            "Use list-projects, list-cells or import-cell.",
          );
        const result = await callTool(name, args, operationSession);
        await session.persist();
        return result;
      } catch (error) {
        if (
          error instanceof AgentSessionError ||
          error instanceof CloudProjectError ||
          error instanceof ContractQueryError
        )
          return failure(error.code, error.message);
        if (error instanceof z.ZodError)
          return failure("INVALID_INPUT", error.message);
        return failure(
          "PROJECT_OPERATION_FAILED",
          "Could not complete the project operation.",
        );
      }
    },
  };
}
