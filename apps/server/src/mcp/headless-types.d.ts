declare module "#headless" {
  type Project = import("@icm/model").CircuitProject;
  export const LOCAL_AGENT_SCOPES: readonly string[];
  export const NETLIST_PROFILE_IDS: readonly string[];
  export function createLocalEditor(options: {
    project: Project;
    process?: string;
    normalizeProjectCodeName?: (name: string) => string;
    cloudProjects?: {
      fetch: typeof fetch;
      listProjects(): Promise<{
        status: "listed";
        projects: import("../cloud-project-store.js").ProjectSummary[];
      }>;
      loadProject(
        id: string,
      ): Promise<
        { ok: true; project: Project } | { ok: false; message: string }
      >;
    };
  }): {
    readonly project: Project;
    renameProject(name: string): void;
    consumeStagedProject(id: string): Project | null;
    circuit(
      request: import("@icm/agent-adapter").AgentCircuitRequest,
    ): import("@icm/agent-adapter").AgentCircuitResponse;
    files(
      request: import("@icm/agent-adapter").AgentFileResourceRequest,
    ): Promise<import("@icm/agent-adapter").AgentFileResourceResponse>;
    projects(
      request: import("@icm/agent-adapter").AgentProjectResourceRequest,
    ): Promise<import("@icm/agent-adapter").AgentProjectResourceResponse>;
  };
}
