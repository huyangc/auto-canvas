import { describe, expect, it, vi } from "vitest";

import {
  AGENT_API_VERSION,
  AGENT_FILE_RESOURCE_MAX_BYTES,
  AgentFileResourceResponseSchema,
  base64EncodeBytes,
} from "@icm/agent-adapter";
import { createEmptyProject } from "@icm/model";
import { resolveDocumentLogicalNets } from "@icm/derived";
import * as exporters from "@icm/exporters";
import { serializeProject } from "@icm/project-protocol";
import type { SymbolResolver } from "@icm/symbols";

import { BrowserAgentFileHost } from "./browser-agent-file-host";
import { EditorDocumentController } from "../document/document-controller";

it("inspects a staged Cell, commits it to an existing identity, retains failed candidates and supports one undo", async () => {
  const controller = new EditorDocumentController(
    createEmptyProject("live", "Live"),
  );
  const initial = structuredClone(controller.project);
  const approvals = vi.fn();
  const host = new BrowserAgentFileHost({
    getProjectSessionId: () => controller.projectSessionId,
    getProject: () => controller.project,
    getDocument: (id) =>
      controller.project.documents.find((d) => d.id === id) ?? null,
    getResolver: () => controller.resolver,
    getActiveDocumentId: () => controller.document.id,
    onApprovalRequested: approvals,
    commitProjectStructure: (project, active) => {
      controller.commitProjectStructure(project, active);
    },
  });
  const source = createEmptyProject("source", "Source");
  source.documents[0]!.instances.push({
    id: "r",
    reference: "R1",
    symbolId: "resistor",
    placement: null,
    netlist: { parameters: { value: "1k" } },
  });
  const bytes = new TextEncoder().encode(serializeProject(source));
  const stage = await host.handle({
    apiVersion: AGENT_API_VERSION,
    requestId: "stage-cell",
    operation: "stage",
    kind: "project",
    files: [
      {
        name: "source.json",
        mediaType: "application/json",
        encoding: "base64",
        data: base64EncodeBytes(bytes),
        byteLength: bytes.length,
        sha256: await sha256(bytes),
      },
    ],
  });
  if (!stage.ok || stage.operation !== "stage")
    throw new Error(JSON.stringify(stage));
  const candidateId = stage.candidate.candidateId;
  expect(stage.candidate.documents).toEqual([
    {
      id: source.topDocumentId,
      name: source.documents[0]!.name,
      instanceCount: 1,
      terminalNames: [],
    },
  ]);
  const inspect = await host.handle({
    apiVersion: AGENT_API_VERSION,
    requestId: "inspect-cell",
    operation: "inspect",
    candidateId,
    documentId: source.topDocumentId,
  });
  if (!inspect.ok || inspect.operation !== "inspect")
    throw new Error(JSON.stringify(inspect));
  expect(JSON.parse(inspect.documentCode!).instances[0].reference).toBe("R1");
  const request = {
    apiVersion: AGENT_API_VERSION,
    requestId: "replace-cell",
    operation: "import-cell" as const,
    candidateId,
    sourceDocumentId: source.topDocumentId,
    targetDocumentId: controller.document.id,
    mode: "replace-body" as const,
    expectedStructureRevision: initial.structureRevision,
    expectedRevision: controller.document.revision,
  };
  const stale = await host.handle({
    ...request,
    expectedStructureRevision: initial.structureRevision + 1,
  });
  expect(stale).toMatchObject({
    ok: false,
    error: { code: "STALE_STRUCTURE_REVISION" },
  });
  expect(controller.project).toEqual(initial);
  expect(
    await host.handle({
      ...request,
      expectedRevision: request.expectedRevision + 1,
    }),
  ).toMatchObject({ ok: false, error: { code: "STALE_REVISION" } });
  const result = await host.handle(request);
  expect(result).toMatchObject({
    ok: true,
    targetDocumentId: initial.topDocumentId,
    structureRevision: initial.structureRevision + 1,
  });
  expect(controller.document.instances[0]?.reference).toBe("R1");
  expect(controller.project.id).toBe(initial.id);
  expect(approvals).not.toHaveBeenCalled();
  expect(host.consumeApproved(candidateId)).toBeNull();
  expect(controller.transact([{ kind: "undo" }]).ok).toBe(true);
  expect(controller.document.instances).toEqual(
    initial.documents[0]!.instances,
  );
});

it("rechecks the bound Project after lazy feature loading before importing a Cell", async () => {
  let sessionId = "old";
  const project = createEmptyProject("live", "Live");
  const commit = vi.fn();
  const host = new BrowserAgentFileHost({
    getProjectSessionId: () => sessionId,
    getProject: () => project,
    getDocument: () => project.documents[0]!,
    getResolver: () => ({}) as SymbolResolver,
    onApprovalRequested: () => {},
    commitProjectStructure: commit,
    loadProjectCode: async () => {
      sessionId = "new";
      return import("../features/project-code/project-code");
    },
  });
  const result = await host.handle({
    apiVersion: AGENT_API_VERSION,
    requestId: "lost-target",
    operation: "import-cell",
    candidateId: "candidate",
    sourceDocumentId: "main",
    targetDocumentId: "main",
    mode: "replace-body",
    expectedStructureRevision: 0,
    expectedRevision: 0,
  });
  expect(result).toMatchObject({
    ok: false,
    error: { code: "PROJECT_REPLACED" },
  });
  expect(commit).not.toHaveBeenCalled();
});

it("uses the same Cadence bang naming profile as GUI SPICE import", async () => {
  const { host } = setup();
  const bytes = new TextEncoder().encode(
    "Cadence import\n.global vdd!\nR1 vdd! out 1k\nR2 out 0 2k\n.end\n",
  );
  const response = await host.handle({
    apiVersion: AGENT_API_VERSION,
    requestId: "cadence-profile",
    operation: "stage",
    kind: "structural-spice",
    entryPath: "circuit.cir",
    namingProfile: "cadence-bang",
    files: [
      {
        name: "circuit.cir",
        mediaType: "text/plain",
        encoding: "base64",
        data: base64EncodeBytes(bytes),
        byteLength: bytes.byteLength,
        sha256: await sha256(bytes),
      },
    ],
  });
  expect(response.ok).toBe(true);
  if (!response.ok || response.operation !== "stage")
    throw new Error(JSON.stringify(response));
  const project = host.consumeApproved(response.candidate.candidateId)!;
  const names = project.documents.flatMap((document) =>
    resolveDocumentLogicalNets(document).groups.map((net) => net.name),
  );
  expect(names).toContain("vdd");
  expect(names).not.toContain("vdd!");
});

it("shows imported device references and formal Pin names like GUI import", async () => {
  const { host } = setup();
  const bytes = new TextEncoder().encode(
    ".subckt stage vin vout\nR1 vin vout 1k\n.ends stage\n",
  );
  const stage = await host.handle({
    apiVersion: AGENT_API_VERSION,
    requestId: "stage-labelled-spice",
    operation: "stage",
    kind: "structural-spice",
    entryPath: "stage.spi",
    files: [
      {
        name: "stage.spi",
        mediaType: "text/plain",
        encoding: "base64",
        data: base64EncodeBytes(bytes),
        byteLength: bytes.byteLength,
        sha256: await sha256(bytes),
      },
    ],
  });
  expect(stage).toMatchObject({ ok: true, operation: "stage" });
  if (!stage.ok || stage.operation !== "stage") return;
  const project = host.consumeApproved(stage.candidate.candidateId)!;
  const document = project.documents.find(
    (candidate) => candidate.netlist?.name === "stage",
  )!;
  const resistor = document.instances.find(
    (instance) => instance.reference === "R1",
  )!;
  expect(document.annotations).toContainEqual(
    expect.objectContaining({
      kind: "instance-label",
      binding: { kind: "instance-reference", instanceId: resistor.id },
    }),
  );
  for (const terminal of document.netlist!.terminals) {
    expect(document.annotations).toContainEqual(
      expect.objectContaining({
        kind: "instance-label",
        binding: { kind: "cell-terminal-name", terminalId: terminal.id },
      }),
    );
  }
});

async function sha256(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new Uint8Array(bytes).buffer,
  );
  return [...new Uint8Array(digest)]
    .map((value) => value.toString(16).padStart(2, "0"))
    .join("");
}

function setup() {
  const live = createEmptyProject("live", "Live Project");
  const approvals: string[] = [];
  const host = new BrowserAgentFileHost({
    getProjectSessionId: () => "live-session",
    getProject: () => live,
    getDocument: (id) =>
      live.documents.find((document) => document.id === id) ?? null,
    getResolver: () => ({}) as SymbolResolver,
    onApprovalRequested: (candidate) => approvals.push(candidate.candidateId),
  });
  return { live, host, approvals };
}

describe("BrowserAgentFileHost", () => {
  it("reports PDF omissions through the existing Agent error response", async () => {
    const { live, host } = setup();
    const pdf = await import("@icm/exporters/browser-pdf");
    const vectorize = vi.spyOn(pdf, "vectorizeFormalSvgInBrowser");
    const measure = vi
      .spyOn(exporters, "createBrowserFormalExportSource")
      .mockImplementation(async (...args) =>
        exporters.createFormalExportSource(...args),
      );
    const bytes = new TextEncoder().encode("%PDF-1.7");
    vectorize
      .mockResolvedValueOnce({ bytes, omitted: ["한"] })
      .mockResolvedValueOnce({ bytes, omitted: [] });
    const request = {
      apiVersion: AGENT_API_VERSION,
      requestId: "download-pdf",
      operation: "download" as const,
      artifact: "pdf" as const,
      documentId: live.topDocumentId,
    };
    try {
      const refused = AgentFileResourceResponseSchema.parse(
        await host.handle(request),
      );
      expect(refused).toMatchObject({
        ok: false,
        error: {
          code: "PDF_CHARACTERS_LEFT_OUT",
          message: expect.stringContaining("한 (U+D55C)"),
        },
      });
      const completed = AgentFileResourceResponseSchema.parse(
        await host.handle(request),
      );
      expect(completed).toMatchObject({
        ok: true,
        artifact: {
          mediaType: "application/pdf",
          data: base64EncodeBytes(bytes),
        },
      });
    } finally {
      vectorize.mockRestore();
      measure.mockRestore();
    }
  });

  it("returns canonical Project bytes without changing the live Project", async () => {
    const { live, host } = setup();
    const response = await host.handle({
      apiVersion: AGENT_API_VERSION,
      requestId: "download-project",
      operation: "download",
      artifact: "project",
    });

    expect(response).toMatchObject({ ok: true, operation: "download" });
    if (!response.ok || response.operation !== "download") return;
    expect(response.artifact.mediaType).toBe("application/json");
    expect(
      new TextDecoder().decode(
        Uint8Array.from(atob(response.artifact.data), (value) =>
          value.charCodeAt(0),
        ),
      ),
    ).toBe(serializeProject(live));
    expect(live.name).toBe("Live Project");
  });

  it("downloads a Project past the old 1.5 MB ceiling, in a response a client accepts", async () => {
    // A Production Project of 75 Cells drawn through the Agent no longer
    // fitted under 1.5 MB.
    const { live, host } = setup();
    const document = live.documents[0]!;
    for (let index = 0; index < 14000; index++)
      document.instances.push({
        id: `r${index}`,
        symbolId: "resistor",
        reference: `R${index}`,
        placement: {
          position: { x: (index % 100) * 40, y: Math.floor(index / 100) * 60 },
          rotation: 0,
          mirror: "none",
        },
        netlist: { parameters: { value: "1k" } },
      });
    const response = await host.handle({
      apiVersion: AGENT_API_VERSION,
      requestId: "download-large-project",
      operation: "download",
      artifact: "project",
    });

    expect(response).toMatchObject({ ok: true, operation: "download" });
    if (!response.ok || response.operation !== "download") return;
    expect(response.artifact.byteLength).toBeGreaterThan(1_500_000);
    expect(response.artifact.byteLength).toBeLessThan(
      AGENT_FILE_RESOURCE_MAX_BYTES,
    );
    expect(AgentFileResourceResponseSchema.safeParse(response).success).toBe(
      true,
    );
  });

  it("stages a Project in memory and changes it only after explicit approval", async () => {
    const { live, host, approvals } = setup();
    const staged = createEmptyProject("staged", "Staged Project");
    const bytes = new TextEncoder().encode(serializeProject(staged));
    const stage = await host.handle({
      apiVersion: AGENT_API_VERSION,
      requestId: "stage-project",
      operation: "stage",
      kind: "project",
      files: [
        {
          name: "staged.icproj.json",
          mediaType: "application/json",
          encoding: "base64",
          data: base64EncodeBytes(bytes),
          byteLength: bytes.byteLength,
          sha256: await sha256(bytes),
        },
      ],
    });

    expect(stage).toMatchObject({ ok: true, operation: "stage" });
    if (!stage.ok || stage.operation !== "stage") return;
    expect(live.name).toBe("Live Project");

    const approval = await host.handle({
      apiVersion: AGENT_API_VERSION,
      requestId: "request-approval",
      operation: "request-approval",
      candidateId: stage.candidate.candidateId,
    });
    expect(approval).toMatchObject({ ok: true, approval: "pending-human" });
    expect(approvals).toEqual([stage.candidate.candidateId]);
    expect(host.consumeApproved(stage.candidate.candidateId)?.name).toBe(
      "Staged Project",
    );
    expect(host.consumeApproved(stage.candidate.candidateId)).toBeNull();
  });

  it("opens a staged import in a new tab without replacing the current Project", async () => {
    const live = createEmptyProject("live", "Live Project");
    const staged = createEmptyProject("staged", "Staged Project");
    const opened: string[] = [];
    const approvals: string[] = [];
    const host = new BrowserAgentFileHost({
      getProjectSessionId: () => "live-session",
      getProject: () => live,
      getDocument: (id) =>
        live.documents.find((document) => document.id === id) ?? null,
      getResolver: () => ({}) as SymbolResolver,
      onApprovalRequested: (candidate) => approvals.push(candidate.candidateId),
      openProjectInNewTab: async (project) => {
        opened.push(project.id);
        return true;
      },
    });
    const bytes = new TextEncoder().encode(serializeProject(staged));
    const stage = await host.handle({
      apiVersion: AGENT_API_VERSION,
      requestId: "stage-for-new-tab",
      operation: "stage",
      kind: "project",
      files: [
        {
          name: "staged.icproj.json",
          mediaType: "application/json",
          encoding: "base64",
          data: base64EncodeBytes(bytes),
          byteLength: bytes.byteLength,
          sha256: await sha256(bytes),
        },
      ],
    });
    if (!stage.ok || stage.operation !== "stage")
      throw new Error(JSON.stringify(stage));
    const result = await host.handle({
      apiVersion: AGENT_API_VERSION,
      requestId: "open-new-tab",
      operation: "open",
      candidateId: stage.candidate.candidateId,
    });
    expect(result).toMatchObject({
      ok: true,
      operation: "open",
    });
    expect(opened).toEqual([staged.id]);
    expect(approvals).toEqual([]);
    expect(live.name).toBe("Live Project");
    expect(host.consumeApproved(stage.candidate.candidateId)).toBeNull();
  });

  it("names what blocks opening a staged import, and keeps the candidate (#1462)", async () => {
    const live = createEmptyProject("live", "Live Project");
    const staged = createEmptyProject("staged", "Staged Project");
    let blocker: string | null = "the Publish to Gallery dialog is open";
    const host = new BrowserAgentFileHost({
      getProjectSessionId: () => "live-session",
      getProject: () => live,
      getDocument: (id) =>
        live.documents.find((document) => document.id === id) ?? null,
      getResolver: () => ({}) as SymbolResolver,
      onApprovalRequested: () => undefined,
      openProjectInNewTab: async () => blocker === null,
      describeOpenBlocker: () => blocker,
    });
    const bytes = new TextEncoder().encode(serializeProject(staged));
    const stage = await host.handle({
      apiVersion: AGENT_API_VERSION,
      requestId: "stage-blocked",
      operation: "stage",
      kind: "project",
      files: [
        {
          name: "staged.icproj.json",
          mediaType: "application/json",
          encoding: "base64",
          data: base64EncodeBytes(bytes),
          byteLength: bytes.byteLength,
          sha256: await sha256(bytes),
        },
      ],
    });
    if (!stage.ok || stage.operation !== "stage")
      throw new Error(JSON.stringify(stage));
    const open = () =>
      host.handle({
        apiVersion: AGENT_API_VERSION,
        requestId: "open-blocked",
        operation: "open",
        candidateId: stage.candidate.candidateId,
      });
    expect(await open()).toMatchObject({
      ok: false,
      error: {
        code: "FILE_OPEN_BLOCKED",
        message:
          "Can't open the imported Project yet: the Publish to Gallery dialog is open",
      },
    });
    // Once that is finished, the same candidate opens.
    blocker = null;
    expect(await open()).toMatchObject({ ok: true, operation: "open" });
  });

  it("rejects traversal names and hash mismatches before parsing", async () => {
    const { host } = setup();
    const bytes = new TextEncoder().encode("{}");
    const response = await host.handle({
      apiVersion: AGENT_API_VERSION,
      requestId: "unsafe-file",
      operation: "stage",
      kind: "project",
      files: [
        {
          name: "../project.icproj.json",
          mediaType: "application/json",
          encoding: "base64",
          data: base64EncodeBytes(bytes),
          byteLength: bytes.byteLength,
          sha256: "0".repeat(64),
        },
      ],
    });
    expect(response).toMatchObject({
      ok: false,
      error: { code: "FILE_CONTENT_INVALID" },
    });
  });

  it("refuses a stale browser host after Project replacement", async () => {
    const live = createEmptyProject("live", "Live Project");
    let projectSessionId = "session-live";
    const host = new BrowserAgentFileHost({
      getProjectSessionId: () => projectSessionId,
      getProject: () => live,
      getDocument: () => live.documents[0] ?? null,
      getResolver: () => ({}) as SymbolResolver,
      onApprovalRequested: () => undefined,
    });
    projectSessionId = "session-replaced";
    await expect(
      host.handle({
        apiVersion: AGENT_API_VERSION,
        requestId: "stale-download",
        operation: "download",
        artifact: "project",
      }),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "PROJECT_REPLACED" },
    });
  });
});
