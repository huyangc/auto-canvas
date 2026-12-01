import { createHash, randomUUID } from "node:crypto";
import { Hono } from "hono";
import { registerComponents } from "../components.js";
import type { Pool } from "pg";
import { z } from "zod";
import {
  createLocalEditor,
  LOCAL_AGENT_SCOPES,
  NETLIST_PROFILE_IDS,
} from "#headless";
import {
  AGENT_API_VERSION,
  type AgentCircuitRequest,
  type AgentFileResourceRequest,
  type AgentProjectResourceRequest,
} from "@icm/agent-adapter";
import {
  AgentHttpClient,
  AgentSessionClient,
  ConnectorStore,
  AgentSessionError,
} from "@icm/agent-client";
import { parseProject, serializeProject } from "@icm/project-protocol";
import {
  createCloudProject,
  deleteCloudProject,
  emptyCloudProject,
  getCloudProject,
  listCloudProjects,
  updateCloudProject,
  type ProjectSummary,
  CloudProjectError,
} from "../cloud-project-store.js";

type Editor = ReturnType<typeof createLocalEditor>;
const rejected = (code: string, message: string) =>
  new AgentSessionError(code, message, "request-rejected");
const processId = z
  .string()
  .refine((value) => NETLIST_PROFILE_IDS.includes(value), "Unknown Process")
  .optional();
const id = z.string().min(1);
const maxNameLength = 120;
const name = z.string().trim().min(1).max(maxNameLength);
function normalizeProjectName(raw: string, fallback: string) {
  return (
    raw.trim().slice(0, maxNameLength).toWellFormed().trimEnd() || fallback
  );
}
export const cloudArgs = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("list") }),
  z.strictObject({ action: z.literal("status") }),
  z.strictObject({
    action: z.literal("open"),
    projectId: id,
    process: processId,
  }),
  z.strictObject({
    action: z.literal("create"),
    name: name.optional(),
    projectText: z.string().optional(),
    spiceText: z.string().optional(),
    process: processId,
  }),
  z.strictObject({
    action: z.literal("rename"),
    projectId: id.optional(),
    name,
  }),
  z.strictObject({ action: z.literal("delete"), projectId: id }),
]);

function documentIdsOf(project: Editor["project"]): string[] {
  const ids = project.documents.map((document) => document.id);
  return ids.includes(project.topDocumentId)
    ? [
        project.topDocumentId,
        ...ids.filter((documentId) => documentId !== project.topDocumentId),
      ]
    : ids;
}

// The client resumes an in-memory credential. No transport can reach a relay.
class EditorHttp extends AgentHttpClient {
  constructor(readonly editor: Editor) {
    super({
      baseUrl: "https://cloud.invalid",
      fetch: async () => {
        throw rejected("UNAVAILABLE", "This operation needs a browser");
      },
    });
  }
  override async resumeConnector() {
    return {
      sessionId: "local",
      agentToken: "local",
      connectorToken: "local",
      connectorExpiresAt: Number.MAX_SAFE_INTEGER,
      tokenExpiresAt: Number.MAX_SAFE_INTEGER,
      scopes: [...LOCAL_AGENT_SCOPES],
      projectId: this.editor.project.id,
      documentIds: documentIdsOf(this.editor.project),
    };
  }
  override async circuit(
    _id: string,
    _token: string,
    request: AgentCircuitRequest,
  ) {
    return this.editor.circuit(request);
  }
  override async files(
    _id: string,
    _token: string,
    request: AgentFileResourceRequest,
  ) {
    if (
      request.operation === "download" &&
      ["svg", "png", "pdf"].includes(request.artifact)
    )
      throw rejected("WEBSITE_REQUIRED", "Use render for formal SVG.");
    return this.editor.files(request);
  }
  override async projects(
    _id: string,
    _token: string,
    request: AgentProjectResourceRequest,
  ) {
    return this.editor.projects(request);
  }
  override async status() {
    return {
      ok: true as const,
      sessionId: "local",
      projectId: this.editor.project.id,
      documentIds: documentIdsOf(this.editor.project),
      authorization: "active" as const,
      editor: "attached" as const,
      observedAt: Date.now(),
      expiresAt: Number.MAX_SAFE_INTEGER,
    };
  }
  override async activity() {
    return [];
  }
}
class EditorConnector extends ConnectorStore {
  constructor(private readonly http: EditorHttp) {
    super("");
  }
  override async load() {
    return {
      version: 1 as const,
      apiBaseUrl: this.http.baseUrl,
      sessionId: "local",
      connectorToken: "local",
      connectorExpiresAt: Number.MAX_SAFE_INTEGER,
      storedAt: Date.now(),
    };
  }
  override async save() {}
  override async clear() {}
}
class EditorClient extends AgentSessionClient {
  refreshProjectStructure(project: Editor["project"]) {
    this.cache.clear();
    this.knownRevisions.clear();
    if (this.session) {
      this.session.projectId = project.id;
      this.session.documentIds = documentIdsOf(project);
    }
  }
}
interface Active {
  summary: ProjectSummary;
  lastText: string;
  structureRevision: number;
  editor: Editor;
  operationSession: { client: EditorClient };
}
export class CloudMcpSession {
  private active: Active | null = null;
  private queue: Promise<void> = Promise.resolve();
  private pending = 0;
  private closed = false;
  constructor(
    private readonly db: Pool,
    readonly userId: string,
    readonly tokenId: string,
    private readonly baseUrl: string,
    private readonly limit: number,
    private readonly maxPending = 8,
  ) {}
  get isClosed() {
    return this.closed;
  }
  close() {
    this.closed = true;
    if (this.pending === 0) this.active = null;
  }
  tryRun<T>(operation: () => Promise<T>) {
    if (this.closed || this.pending >= this.maxPending) return null;
    this.pending++;
    const result = this.queue
      .then(() => (this.closed ? undefined : operation()))
      .finally(() => {
        this.pending--;
        if (this.closed) this.active = null;
      });
    this.queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
  get current() {
    if (!this.active)
      throw rejected(
        "NO_ACTIVE_PROJECT",
        "Call cloud_projects to list, open or create a project.",
      );
    return this.active;
  }
  private view(summary: ProjectSummary) {
    return {
      ...summary,
      isOpen: this.active?.summary.id === summary.id,
      viewUrl: `${this.baseUrl}/?project=${encodeURIComponent(summary.id)}`,
    };
  }
  private async load(id: string) {
    const row = await getCloudProject(this.db, this.userId, id);
    if (!row) throw new CloudProjectError("not-found", 404);
    return row;
  }
  private bind(summary: ProjectSummary, editor: Editor) {
    const http = new EditorHttp(editor);
    this.active = {
      summary,
      lastText: serializeProject(editor.project),
      structureRevision: editor.project.structureRevision,
      editor,
      operationSession: {
        client: new EditorClient({
          http,
          connectorStore: new EditorConnector(http),
        }),
      },
    };
    const project = this.view(summary);
    return {
      project,
      viewUrl: project.viewUrl,
      documentIds: editor.project.documents.map((d) => d.id),
      topDocumentId: editor.project.topDocumentId,
    };
  }
  private editor(project: Editor["project"], process?: string) {
    // The project host uses the same component catalog and placement logic
    // as the browser. Resolve its GETs in process, with no network fallback.
    const components = new Hono();
    registerComponents(components, this.db, async () => ({
      id: this.userId,
      displayName: this.userId,
      isAdmin: false,
    }));

    return createLocalEditor({
      project,
      ...(process ? { process } : {}),
      normalizeProjectCodeName: (raw) =>
        normalizeProjectName(raw, this.current.summary.name || "Untitled"),
      cloudProjects: {
        fetch: async (input, init) => {
          if (
            typeof input !== "string" ||
            !input.startsWith("/api/components") ||
            (init?.method ?? "GET") !== "GET"
          )
            return new Response(null, { status: 403 });
          return components.request(input, init);
        },
        listProjects: async () => ({
          status: "listed",
          projects: await listCloudProjects(this.db, this.userId),
        }),
        loadProject: async (id) => {
          const row = await getCloudProject(this.db, this.userId, id);
          return row
            ? { ok: true, project: parseProject(row.projectText) }
            : { ok: false, message: "Project not found" };
        },
      },
    });
  }
  private async save(
    summary: ProjectSummary,
    name: string,
    projectText: string,
  ) {
    try {
      return await updateCloudProject(this.db, this.userId, summary.id, {
        expectedRevision: summary.revision,
        name,
        projectText,
      });
    } catch (error) {
      if (this.active?.summary.id === summary.id) this.active = null;
      if (
        error instanceof CloudProjectError &&
        error.code === "revision-conflict"
      )
        throw rejected(
          "CLOUD_REVISION_CONFLICT",
          "Project was modified elsewhere. Call cloud_projects with action 'open' to reload the latest revision before retrying.",
        );
      throw error;
    }
  }
  async persist() {
    const active = this.current;
    const project = active.editor.project;
    const text = serializeProject(project);
    if (text === active.lastText) return;

    const name = normalizeProjectName(
      project.name,
      active.summary.name || "Untitled",
    );
    await this.saveActive(active, name, text);
  }
  // Cloud saves normalize names after standard edits; raw advanced_transact
  // rename_project inputs are intentionally not rewritten ahead of the engine.
  private async saveActive(
    active: Active,
    name: string,
    text = active.lastText,
  ) {
    if (active.editor.project.name !== name) {
      active.editor.renameProject(name);
      text = serializeProject(active.editor.project);
    }
    const summary = await this.save(active.summary, name, text);
    active.summary = summary;
    active.lastText = text;
    const revision = active.editor.project.structureRevision;
    if (revision !== active.structureRevision) {
      // The retained client must use the new structure fence and cell roster.
      active.operationSession.client.refreshProjectStructure(
        active.editor.project,
      );
      active.structureRevision = revision;
    }
    return summary;
  }
  async projects(args: z.infer<typeof cloudArgs>) {
    switch (args.action) {
      case "list":
        return {
          projects: (await listCloudProjects(this.db, this.userId)).map((row) =>
            this.view(row),
          ),
        };
      case "status":
        return { project: this.active ? this.view(this.active.summary) : null };
      case "open": {
        const { projectText, ...summary } = await this.load(args.projectId);
        const parsed = parseProject(projectText);
        const normalized = normalizeProjectName(
          summary.name || parsed.name,
          "Untitled",
        );
        const project =
          parsed.name === normalized ? parsed : { ...parsed, name: normalized };
        return this.bind(summary, this.editor(project, args.process));
      }
      case "create": {
        if (args.projectText !== undefined && args.spiceText !== undefined)
          throw rejected("INVALID_INPUT", "Supply one project source.");
        if (
          args.projectText !== undefined &&
          Buffer.byteLength(args.projectText) > 2 * 1024 * 1024
        )
          throw new CloudProjectError("too-large", 413);
        let project =
          args.projectText === undefined
            ? emptyCloudProject(args.name ?? "Untitled")
            : parseProject(args.projectText);
        if (args.spiceText !== undefined) {
          const editor = this.editor(project, args.process);
          const data = Buffer.from(args.spiceText);
          const staged = await editor.files({
            apiVersion: AGENT_API_VERSION,
            operation: "stage",
            requestId: randomUUID(),
            kind: "structural-spice",
            entryPath: "inline.sp",
            files: [
              {
                name: "inline.sp",
                mediaType: "text/plain",
                encoding: "base64",
                data: data.toString("base64"),
                byteLength: data.length,
                sha256: createHash("sha256").update(data).digest("hex"),
              },
            ],
          });
          if (!staged.ok || staged.operation !== "stage")
            throw rejected("INVALID_SPICE", "Could not stage inline SPICE.");
          const imported = editor.consumeStagedProject(
            staged.candidate.candidateId,
          );
          if (!imported)
            throw rejected("INVALID_SPICE", "Imported project is unavailable.");
          project = imported;
        }
        project = {
          ...project,
          name: normalizeProjectName(args.name ?? project.name, "Untitled"),
        };
        const editor = this.editor(project, args.process);
        const summary = await createCloudProject(
          this.db,
          this.userId,
          this.limit,
          {
            name: editor.project.name,
            projectText: serializeProject(editor.project),
          },
        );
        return this.bind(summary, editor);
      }
      case "rename": {
        const id = args.projectId ?? this.current.summary.id;
        const name = normalizeProjectName(args.name, "Untitled");
        const active = this.active?.summary.id === id ? this.active : null;
        if (active) {
          const summary = await this.saveActive(active, name);
          return { project: this.view(summary) };
        }
        const row = await this.load(id);
        const project = { ...parseProject(row.projectText), name };
        const summary = await this.save(row, name, serializeProject(project));
        return { project: this.view(summary) };
      }
      case "delete": {
        const result = await deleteCloudProject(
          this.db,
          this.userId,
          args.projectId,
        );
        if (!result) throw new CloudProjectError("not-found", 404);
        if (this.active?.summary.id === args.projectId) this.active = null;
        return { deleted: result.deleted };
      }
    }
  }
}
