import { defaultLayoutSearch, planAutoLayout } from "@icm/auto-layout";
import {
  deriveElectricalTopologyProjection,
  endpointKey,
  resolveDocumentLogicalNets,
} from "@icm/derived";
import {
  executeProjectTransaction,
  executeTransaction,
} from "@icm/edit-engine";
import { createEmptyProject, parseProjectSnapshot } from "@icm/model";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { describe, expect, it } from "vitest";

import { createLibraryExampleProject } from "../../examples/library-examples";
import { planPlacedCellPin } from "../component-insert/cell-pin-placement";
import { runAutoLayout } from "./auto-layout-core";
import {
  NETLIST_A,
  NETLIST_B,
  refusedFrameProject,
  resistorChainNetlist,
} from "./auto-layout-fixture.test-support";
import { importNetlistProject } from "./netlist-import.test-support";
import type {
  AutoLayoutWorkerMessage,
  AutoLayoutWorkerRequest,
} from "./auto-layout-protocol";

const QUICK = { seed: 1, evaluations: 0 };

function example(id: string) {
  const project = createLibraryExampleProject(id);
  if (!project) throw new Error(`Missing example ${id}`);
  return project;
}

function run(request: AutoLayoutWorkerRequest): AutoLayoutWorkerMessage[] {
  const messages: AutoLayoutWorkerMessage[] = [];
  runAutoLayout(request, (message) => messages.push(message));
  return messages;
}

describe("runAutoLayout", () => {
  it.each([
    { name: "VSS" },
    { name: "AGND", presentation: "netlist" as const },
  ])(
    "places the named return $name below its host and preserves its Cell pin",
    ({ name, presentation }) => {
      const empty = createEmptyProject("named-return", "Named return");
      const source = empty.documents[0]!;
      source.instances = [
        { id: "R", symbolId: "resistor", placement: null },
        { id: "S", symbolId: "resistor", placement: null },
      ];
      source.nets = [
        {
          id: "signal",
          terminals: [
            { instanceId: "R", pinName: "1" },
            { instanceId: "S", pinName: "1" },
          ],
        },
      ];
      const created = executeProjectTransaction(empty, {
        transactionId: "insert-return",
        projectId: empty.id,
        expectedStructureRevision: empty.structureRevision,
        actor: { kind: "human", id: "test" },
        edits: planPlacedCellPin(
          empty,
          source.id,
          createProjectSymbolResolver(empty, builtInSymbols),
          {
            instance: {
              id: "G",
              symbolId: "named-ground",
              placement: {
                position: { x: 100, y: 100 },
                rotation: 0,
                mirror: "none",
              },
            },
            name,
            netId: "return",
            terminalId: "ret",
            direction: "inout",
            connectionEdits: [
              {
                kind: "connect_endpoints",
                from: { kind: "terminal", instanceId: "R", pinName: "2" },
                to: { kind: "terminal", instanceId: "G", pinName: "P" },
                newNetId: "return",
              },
            ],
          },
        ),
      });
      if (!created.ok) throw new Error(created.error.message);
      // Keep the editor-authored electrical interface and caption, then ask
      // Auto Layout to find the marker's initial seat from the tray.
      const project = structuredClone(created.project);
      const doc = project.documents[0]!;
      doc.instances.find((i) => i.id === "G")!.placement = null;
      expect(
        doc.connectivityEvidence.filter((e) => e.kind === "name-claim"),
      ).toEqual([]);
      const message = run({
        type: "plan",
        runId: 1,
        project,
        documentIds: [doc.id],
        ...(presentation ? { presentation } : {}),
      }).at(-1);
      if (message?.type !== "result") throw new Error(JSON.stringify(message));
      const resolver = createProjectSymbolResolver(project, builtInSymbols);
      const applied = executeTransaction(
        doc,
        {
          transactionId: "named-return-layout",
          expectedRevision: doc.revision,
          documentId: doc.id,
          actor: { kind: "agent", id: "test" },
          edits: message.results[0]!.result.edits,
        },
        { symbolResolver: resolver },
      );
      if (!applied.ok) throw new Error(applied.error.message);
      const final = applied.document;
      const marker = final.instances.find((i) => i.id === "G")!;
      expect(marker.symbolId).toBe("named-ground");
      expect(marker.placement!.position.y).toBeGreaterThan(
        final.instances.find((i) => i.id === "R")!.placement!.position.y,
      );
      expect(final.netlist?.terminals).toEqual(doc.netlist?.terminals);
      expect(
        final.annotations.find((a) => a.kind === "power-label"),
      ).toMatchObject({
        netId: "return",
        binding: { kind: "cell-terminal-name", terminalId: "ret" },
        anchor: { kind: "object", objectId: "G" },
      });
      expect(
        resolveDocumentLogicalNets(final).byBaseNetId.get("return")?.name,
      ).toBe(name);
      const physical = deriveElectricalTopologyProjection(
        final,
        resolver,
      ).endpointToPhysicalComponent;
      const component = (instanceId: string, pinName: string) =>
        physical.get(endpointKey({ kind: "terminal", instanceId, pinName }));
      expect(component("G", "P")).toBeDefined();
      expect(component("G", "P")).toBe(component("R", "2"));
    },
  );

  it("posts the same plan a direct planner call makes", () => {
    const project = example("two-stage-op-amp");
    const messages = run({
      type: "plan",
      runId: 7,
      project,
      documentIds: [project.topDocumentId],
      search: QUICK,
    });
    const document = project.documents.find(
      (item) => item.id === project.topDocumentId,
    )!;
    const direct = planAutoLayout(
      document,
      createProjectSymbolResolver(project, builtInSymbols),
      { search: QUICK },
    );
    // Quick mode may report its zero-evaluation search; the result is last.
    expect(messages.filter((m) => m.type === "result")).toHaveLength(1);
    const message = messages.at(-1);
    if (message?.type !== "result") throw new Error("expected a result");
    expect(message.runId).toBe(7);
    const [cell] = message.results;
    expect(message.results).toHaveLength(1);
    expect(cell!.documentId).toBe(project.topDocumentId);
    expect(cell!.milliseconds).toBeGreaterThanOrEqual(0);
    expect(cell!.result.edits.length).toBeGreaterThan(0);
    expect(JSON.stringify(cell!.result)).toBe(JSON.stringify(direct));
    // It crosses the worker boundary intact.
    expect(structuredClone(message.results)).toEqual(message.results);
  }, 60_000);

  it("reports search progress against the posted budget", () => {
    const project = example("current-mirror-loaded-differential-pair");
    const budget = 3;
    const messages = run({
      type: "plan",
      runId: 1,
      project,
      documentIds: [project.topDocumentId],
      search: { seed: 1, evaluations: budget },
    });
    const progress = messages.filter((m) => m.type === "progress");
    expect(progress.length).toBeGreaterThan(0);
    for (const message of progress) {
      expect(message).toMatchObject({ runId: 1, budget });
      expect(message.evaluations).toBeLessThanOrEqual(budget);
    }
    expect(messages.at(-1)?.type).toBe("result");
  }, 60_000);

  it("searches with the planner's default budget when none is posted", () => {
    // The smallest search budget among the examples (step-1 measurement).
    const project = example("current-mirror-loaded-differential-pair");
    const document = project.documents.find(
      (item) => item.id === project.topDocumentId,
    )!;
    const budget = defaultLayoutSearch(document).evaluations;
    const messages = run({
      type: "plan",
      runId: 4,
      project,
      documentIds: [project.topDocumentId],
    });
    const progress = messages.filter((m) => m.type === "progress");
    expect(progress.length).toBeGreaterThan(0);
    for (const message of progress) expect(message.budget).toBe(budget);
    const result = messages.at(-1);
    if (result?.type !== "result") throw new Error("expected a result");
    expect(JSON.stringify(result.results[0]!.result)).toBe(
      JSON.stringify(
        planAutoLayout(
          document,
          createProjectSymbolResolver(project, builtInSymbols),
        ),
      ),
    );
  }, 60_000);

  it("fails when the Document is not in the Project", () => {
    const project = example("two-stage-op-amp");
    expect(
      run({
        type: "plan",
        runId: 2,
        project,
        documentIds: ["missing"],
        search: QUICK,
      }),
    ).toEqual([
      {
        type: "failed",
        runId: 2,
        message: "Document missing is not in the Project",
      },
    ]);
  });

  it("posts the planner's refusal of a drawn frame unchanged", () => {
    const project = parseProjectSnapshot(refusedFrameProject());
    const message = run({
      type: "plan",
      runId: 3,
      project,
      documentIds: [project.topDocumentId],
      search: QUICK,
    }).at(-1);
    if (message?.type !== "result") throw new Error("expected a result");
    expect(message.results[0]!.result.edits).toEqual([]);
    expect(
      message.results[0]!.result.diagnostics.filter(
        (d) => d.severity === "error",
      ),
    ).toEqual([
      expect.objectContaining({
        code: "AUTO_LAYOUT_DRAFTING_INTERFACE_UNSUPPORTED",
      }),
    ]);
  }, 60_000);

  describe("imported netlists", () => {
    const results = (request: AutoLayoutWorkerRequest) => {
      const message = run(request).at(-1);
      if (message?.type !== "result") throw new Error("expected a result");
      return message.results;
    };
    it("aligns the three transistor pairs of a netlist into two vertical branches", async () => {
      const project = await importNetlistProject(`
.subckt dut VDD
XM1 VDD vip vop 0 sky130_fd_pr__nfet_01v8 l=0.15 w=1 nf=1 m=1
XM2 VDD vin von 0 sky130_fd_pr__nfet_01v8 l=0.15 w=1 nf=1 m=1
XM3 vop vb1 net0 0 sky130_fd_pr__nfet_01v8 l=0.15 w=1 nf=1 m=1
XM4 von vb1 net1 0 sky130_fd_pr__nfet_01v8 l=0.15 w=1 nf=1 m=1
XM5 net0 vb2 0 0 sky130_fd_pr__nfet_01v8 l=0.15 w=1 nf=1 m=1
XM6 net1 vb2 0 0 sky130_fd_pr__nfet_01v8 l=0.15 w=1 nf=1 m=1
.ends dut
`);
      const document = project.documents.find(
        (d) => d.id === project.topDocumentId,
      )!;
      expect(document.routes).toHaveLength(0);
      const [cell] = results({
        type: "plan",
        runId: 1,
        project,
        documentIds: [document.id],
        presentation: "netlist",
      });
      const applied = executeTransaction(
        document,
        {
          transactionId: "differential-branches",
          documentId: document.id,
          expectedRevision: document.revision,
          actor: { kind: "agent", id: "test" },
          edits: cell!.result.edits,
        },
        {
          symbolResolver: createProjectSymbolResolver(project, builtInSymbols),
        },
      );
      if (!applied.ok || !applied.applied)
        throw Error("Expected a routed netlist");
      const position = (id: string) =>
        applied.document.instances.find((i) => i.id === id)!.placement!
          .position;
      const left = ["XM1", "XM3", "XM5"].map(position),
        right = ["XM2", "XM4", "XM6"].map(position);
      expect(new Set(left.map((p) => p.x)).size).toBe(1);
      expect(new Set(right.map((p) => p.x)).size).toBe(1);
      expect(left[0]!.x).not.toBe(right[0]!.x);
      expect(left.map((p) => p.y)).toEqual(right.map((p) => p.y));
      expect(left[0]!.y).toBeLessThan(left[1]!.y);
      expect(left[1]!.y).toBeLessThan(left[2]!.y);
    }, 60_000);
    const direct = (
      project: Awaited<ReturnType<typeof importNetlistProject>>,
      documentId: string,
      presentation?: "netlist",
    ) =>
      planAutoLayout(
        project.documents.find((d) => d.id === documentId)!,
        createProjectSymbolResolver(project, builtInSymbols),
        { ...(presentation ? { presentation } : {}), search: QUICK },
      );

    it("plans one Cell with the netlist presentation as the planner does", async () => {
      const project = await importNetlistProject(NETLIST_A);
      const [cell] = results({
        type: "plan",
        runId: 1,
        project,
        documentIds: [project.topDocumentId],
        presentation: "netlist",
        search: QUICK,
      });
      expect(JSON.stringify(cell!.result)).toBe(
        JSON.stringify(direct(project, project.topDocumentId, "netlist")),
      );
      // R165 drew ground symbols the plain plan has no reason to add.
      expect(
        cell!.result.edits.some(
          (edit) =>
            edit.kind === "add_instance" && edit.instance.symbolId === "ground",
        ),
      ).toBe(true);
    }, 60_000);

    it("plans without the presentation exactly as T014 did", async () => {
      const project = await importNetlistProject(NETLIST_A);
      const [cell] = results({
        type: "plan",
        runId: 1,
        project,
        documentIds: [project.topDocumentId],
        search: QUICK,
      });
      expect(JSON.stringify(cell!.result)).toBe(
        JSON.stringify(direct(project, project.topDocumentId)),
      );
    }, 60_000);

    it("plans every listed Cell in order, top first", async () => {
      const project = await importNetlistProject(NETLIST_B);
      const ids = [
        project.topDocumentId,
        ...project.documents
          .map((d) => d.id)
          .filter((id) => id !== project.topDocumentId),
      ];
      expect(ids).toHaveLength(2);
      const messages = run({
        type: "plan",
        runId: 5,
        project,
        documentIds: ids,
        presentation: "netlist",
        search: QUICK,
      });
      const progress = messages.filter((m) => m.type === "progress");
      expect(progress.map((m) => [m.cell, m.cells])).toContainEqual([1, 2]);
      expect(progress.map((m) => [m.cell, m.cells])).toContainEqual([2, 2]);
      const last = messages.at(-1);
      if (last?.type !== "result") throw new Error("expected a result");
      expect(last.results.map((r) => r.documentId)).toEqual(ids);
      for (const [index, id] of ids.entries())
        expect(JSON.stringify(last.results[index]!.result)).toBe(
          JSON.stringify(direct(project, id, "netlist")),
        );
    }, 60_000);

    it("keeps the other Cells' plans when the planner throws on one", async () => {
      const project = await importNetlistProject(NETLIST_B);
      const ids = [
        project.topDocumentId,
        ...project.documents
          .map((d) => d.id)
          .filter((id) => id !== project.topDocumentId),
      ];
      // A planner double at the core's seam: the second Cell throws.
      const messages: AutoLayoutWorkerMessage[] = [];
      runAutoLayout(
        {
          type: "plan",
          runId: 8,
          project,
          documentIds: ids,
          presentation: "netlist",
          search: QUICK,
        },
        (message) => messages.push(message),
        (document, resolver, options) => {
          if (document.id === ids[1]) throw new Error("planner bug");
          return planAutoLayout(document, resolver, options);
        },
      );
      const last = messages.at(-1);
      if (last?.type !== "result") throw new Error("expected a result");
      expect(last.results.map((r) => r.documentId)).toEqual(ids);
      expect(JSON.stringify(last.results[0]!.result)).toBe(
        JSON.stringify(direct(project, ids[0]!, "netlist")),
      );
      expect(last.results[1]!.result).toEqual({
        edits: [],
        groups: [],
        diagnostics: [
          {
            severity: "error",
            code: "AUTO_LAYOUT_PLANNER_FAILED",
            rule: "worker",
            message: "Auto Layout failed: planner bug",
          },
        ],
      });
    }, 60_000);

    it("still fails a one-Cell run whose planner throws, as T014 did", () => {
      const project = example("two-stage-op-amp");
      const messages: AutoLayoutWorkerMessage[] = [];
      runAutoLayout(
        {
          type: "plan",
          runId: 9,
          project,
          documentIds: [project.topDocumentId],
          search: QUICK,
        },
        (message) => messages.push(message),
        () => {
          throw new Error("planner bug");
        },
      );
      expect(messages).toEqual([
        { type: "failed", runId: 9, message: "planner bug" },
      ]);
    });

    it("refuses a Cell over the size limit and still plans the next", async () => {
      const project = await importNetlistProject(resistorChainNetlist(121));
      const chain = project.documents.find(
        (d) => d.id !== project.topDocumentId,
      )!;
      expect(chain.instances.length).toBeGreaterThan(120);
      const [top, refused] = results({
        type: "plan",
        runId: 6,
        project,
        documentIds: [project.topDocumentId, chain.id],
        presentation: "netlist",
        search: QUICK,
      });
      expect(top!.result.edits.length).toBeGreaterThan(0);
      expect(
        top!.result.diagnostics.filter((d) => d.severity === "error"),
      ).toEqual([]);
      expect(refused!.documentId).toBe(chain.id);
      expect(refused!.result.edits).toEqual([]);
      expect(
        refused!.result.diagnostics.filter((d) => d.severity === "error"),
      ).toEqual([expect.objectContaining({ code: "AUTO_LAYOUT_TOO_LARGE" })]);
    }, 60_000);

    it("forwards engine selection when requested by caller", () => {
      const project = example("two-stage-op-amp");
      const seenEngines: (string | undefined)[] = [];
      const messages: AutoLayoutWorkerMessage[] = [];
      runAutoLayout(
        {
          type: "plan",
          runId: 12,
          project,
          documentIds: [project.topDocumentId],
          engine: "v2",
          search: QUICK,
        },
        (message) => messages.push(message),
        (_doc, _resolver, options) => {
          seenEngines.push(options?.engine);
          return { edits: [], groups: [], diagnostics: [] };
        },
      );
      expect(messages.at(-1)?.type).toBe("result");
      expect(seenEngines).toEqual(["v2"]);
    });

    it("lays out >120 instance netlist cleanly when engine is v2 (no v1 size cliff)", async () => {
      const project = await importNetlistProject(resistorChainNetlist(121));
      const chain = project.documents.find(
        (d) => d.id !== project.topDocumentId,
      )!;
      expect(chain.instances.length).toBeGreaterThan(120);
      const msgs = run({
        type: "plan",
        runId: 13,
        project,
        documentIds: [chain.id],
        presentation: "netlist",
        engine: "v2",
        search: QUICK,
      });
      const last = msgs.at(-1);
      expect(last?.type).toBe("result");
      if (last?.type === "result") {
        expect(
          last.results[0]!.result.diagnostics.filter(
            (d) => d.severity === "error",
          ),
        ).toEqual([]);
        expect(last.results[0]!.result.edits.length).toBeGreaterThan(0);
      }
    }, 60_000);
  });
});
