import { createEmptyDocument } from "@icm/model";
import { expect, it, vi } from "vitest";
import type { LayoutEngine } from "../../accounts/layout-engine-setting";
import { createLibraryExampleProject } from "../../examples/library-examples";
import { unavailableNote, type EngineChoice } from "./both-engines-worker";
import { createEngineSelectionWorker } from "./engine-selection-worker";
import type { AutoLayoutWorkerRequest } from "./auto-layout-protocol";
import type { AutoLayoutWorker } from "./auto-layout-session";

const project = createLibraryExampleProject("two-stage-op-amp")!;
const request: AutoLayoutWorkerRequest = {
  type: "plan",
  runId: 9,
  project,
  documentIds: [project.topDocumentId],
};
function withDocuments(count: number): AutoLayoutWorkerRequest {
  const documents = [
    ...project.documents,
    ...Array.from({ length: count - project.documents.length }, (_, i) =>
      createEmptyDocument(`additional-${i}`, `Additional Cell ${i}`),
    ),
  ];
  return {
    ...request,
    project: { ...project, documents },
    documentIds: documents.map((document) => document.id),
  };
}
function withBodyBytes(count: number, bytes: number): AutoLayoutWorkerRequest {
  const request = { ...withDocuments(count), presentation: "netlist" as const };
  const { project } = request;
  project.name = "";
  const baseBytes = Buffer.byteLength(JSON.stringify(request));
  const padding = bytes - baseBytes;
  project.name = "é".repeat(Math.floor(padding / 2)) + "x".repeat(padding % 2);
  return request;
}
const progress = {
  type: "progress",
  runId: 9,
  cell: 1,
  cells: 1,
  evaluations: 0,
  budget: 0,
} as const;
function delegate() {
  const worker: AutoLayoutWorker = {
    postMessage: vi.fn(),
    terminate: vi.fn(),
    onerror: null,
    onmessage: null,
  };
  return worker;
}
function harness(engine: LayoutEngine, available = true) {
  const built = delegate(),
    remote = delegate();
  const setting = vi.fn(async () => ({
    engine,
    netlist2schematic: { available },
  }));
  const choice = Promise.withResolvers<EngineChoice>();
  const chooser = {
    choose: vi.fn(() => choice.promise),
    close: vi.fn(() => choice.resolve(null)),
  };
  const onNote = vi.fn(),
    onProgress = vi.fn(),
    receive = vi.fn();
  const server = vi.fn(() => remote);
  const worker = createEngineSelectionWorker({
    setting,
    existing: () => built,
    server,
    chooser,
    onNote,
    onProgress,
  });
  worker.onmessage = receive;
  const start = async (input = request) => {
    worker.postMessage(input);
    await Promise.resolve();
    await Promise.resolve();
  };
  return {
    worker,
    start,
    setting,
    built,
    remote,
    server,
    choice,
    chooser,
    onNote,
    onProgress,
    receive,
  };
}
const result = (ms: number) => ({
  type: "result" as const,
  runId: 9,
  results: [
    {
      documentId: project.topDocumentId,
      milliseconds: ms,
      result: { groups: [], diagnostics: [], edits: [] },
    },
  ],
});
const failed = (message: string) => ({
  type: "failed" as const,
  runId: 9,
  message,
});
const v2Request = (
  input: AutoLayoutWorkerRequest,
): AutoLayoutWorkerRequest => ({
  ...input,
  engine: "v2",
  maxInstances: 120,
});

it.each(["existing", "netlist2schematic"] as const)(
  "runs only %s",
  async (engine) => {
    const h = harness(engine);
    await h.start();
    const [chosen, other, expectedRequest] =
      engine === "existing"
        ? [h.built, h.remote, v2Request(request)]
        : [h.remote, h.built, request];
    expect(chosen.postMessage).toHaveBeenCalledExactlyOnceWith(expectedRequest);
    expect(other.postMessage).not.toHaveBeenCalled();
    chosen.onmessage!({ data: result(7) });
    expect(h.receive).toHaveBeenCalledExactlyOnceWith({ data: result(7) });
    expect(h.onNote).not.toHaveBeenCalled();
  },
);
it.each(["netlist2schematic", "both"] as const)(
  "falls back for unavailable %s",
  async (engine) => {
    const h = harness(engine, false);
    await h.start();
    expect(h.remote.postMessage).not.toHaveBeenCalled();
    expect(h.built.postMessage).toHaveBeenCalledExactlyOnceWith(
      v2Request(request),
    );
    h.built.onmessage!({ data: result(1) });
    expect(h.onNote).toHaveBeenCalledExactlyOnceWith(
      "Algorithm B unavailable — used Algorithm A",
    );
  },
);
it.each([
  [
    "33 Cells",
    () => withDocuments(33),
    "Algorithm B handles at most 32 Cells — used Algorithm A",
  ],
  [
    "more than 8 MiB",
    () => withBodyBytes(1, 8 * 1024 * 1024 + 1),
    "Project too large for Algorithm B — used Algorithm A",
  ],
] as const)(
  "falls back for %s in both Algorithm B modes",
  async (_limit, input, note) => {
    const oversized = input();
    for (const engine of ["netlist2schematic", "both"] as const) {
      const h = harness(engine);
      await h.start(oversized);
      expect(h.server).not.toHaveBeenCalled();
      expect(h.built.postMessage).toHaveBeenCalledExactlyOnceWith(
        v2Request(oversized),
      );
      h.built.onmessage!({ data: result(1) });
      expect(h.receive).toHaveBeenCalledExactlyOnceWith({ data: result(1) });
      expect(h.onNote).toHaveBeenCalledExactlyOnceWith(note);
    }
  },
);
it.each(["netlist2schematic", "both"] as const)(
  "runs Algorithm B in %s at exactly 32 Cells and 8 MiB",
  async (engine) => {
    const h = harness(engine);
    const input = withBodyBytes(32, 8 * 1024 * 1024);
    await h.start(input);
    expect(h.server).toHaveBeenCalledOnce();
    expect(h.remote.postMessage).toHaveBeenCalledExactlyOnceWith(input);
  },
);
it("uses built-in when the setting cannot be read", async () => {
  const h = harness("both");
  h.setting.mockRejectedValue(new Error("offline"));
  await h.start();
  expect(h.built.postMessage).toHaveBeenCalledExactlyOnceWith(
    v2Request(request),
  );
  expect(h.remote.postMessage).not.toHaveBeenCalled();
});
it("stops before the setting arrives", async () => {
  const h = harness("both");
  h.worker.postMessage(request);
  h.worker.terminate();
  await Promise.resolve();
  await Promise.resolve();
  expect(h.built.postMessage).not.toHaveBeenCalled();
  expect(h.remote.postMessage).not.toHaveBeenCalled();
});
it.each(["netlist2schematic", "both"] as const)(
  "uses a single built-in run after a submit 503 in %s",
  async (engine) => {
    const h = harness(engine);
    await h.start();
    const data = { ...failed("unavailable"), code: "submit-unavailable" };
    h.remote.onmessage!({ data });
    expect(h.built.postMessage).toHaveBeenCalledExactlyOnceWith(
      v2Request(request),
    );
    h.built.onmessage!({ data: result(1) });
    await vi.waitFor(() =>
      expect(h.receive).toHaveBeenCalledExactlyOnceWith({ data: result(1) }),
    );
    expect(h.onNote).toHaveBeenCalledWith(unavailableNote);
    expect(h.chooser.choose).not.toHaveBeenCalled();
  },
);
it.each(["existing", "netlist2schematic", null] as const)(
  "compares both plans, then respects choice %s",
  async (choice) => {
    const h = harness("both");
    await h.start();
    expect(h.built.postMessage).toHaveBeenCalledExactlyOnceWith(
      v2Request(request),
    );
    expect(h.remote.postMessage).toHaveBeenCalledExactlyOnceWith(request);
    for (const worker of [h.built, h.remote]) {
      worker.onmessage!({ data: progress });
    }
    expect(h.receive).toHaveBeenCalledExactlyOnceWith({ data: progress });
    expect(h.onProgress).toHaveBeenCalledWith(
      "Comparing algorithms · Cell 1 / 1",
    );
    h.built.onmessage!({ data: result(10) });
    h.remote.onmessage!({ data: result(20) });
    await vi.waitFor(() =>
      expect(h.chooser.choose).toHaveBeenCalledWith({
        request,
        existing: result(10).results,
        netlist2schematic: result(20).results,
      }),
    );
    expect(h.receive).toHaveBeenCalledTimes(1);
    h.choice.resolve(choice);
    await vi.waitFor(() =>
      expect(h.receive).toHaveBeenLastCalledWith({
        data:
          choice === null
            ? failed("Auto Layout cancelled")
            : result(choice === "existing" ? 10 : 20),
      }),
    );
  },
);
it("closes a pending chooser and ignores the answer after termination", async () => {
  const h = harness("both");
  await h.start();
  for (const worker of [h.built, h.remote])
    worker.onmessage!({ data: result(1) });
  await vi.waitFor(() => expect(h.chooser.choose).toHaveBeenCalledOnce());
  h.worker.terminate();
  expect(h.chooser.close).toHaveBeenCalledOnce();
  expect(h.built.terminate).toHaveBeenCalledOnce();
  expect(h.remote.terminate).toHaveBeenCalledOnce();
  await h.choice.promise;
  expect(h.receive).not.toHaveBeenCalled();
});
it("keeps the other plan if every Cell is refused", async () => {
  const h = harness("both");
  await h.start();
  h.remote.onmessage!({ data: result(2) });
  const row = result(1).results[0]!;
  h.built.onmessage!({
    data: {
      type: "result",
      runId: 9,
      results: [
        {
          ...row,
          result: {
            ...row.result,
            diagnostics: [
              {
                severity: "error",
                code: "REFUSED",
                rule: "test",
                message: "Cell refused",
              },
            ],
          },
        },
      ],
    },
  });
  await vi.waitFor(() =>
    expect(h.receive).toHaveBeenCalledExactlyOnceWith({ data: result(2) }),
  );
  expect(h.onNote).toHaveBeenCalledWith(
    "Algorithm A failed: Cell refused — used Algorithm B",
  );
  expect(h.chooser.choose).not.toHaveBeenCalled();
});
it("preserves both failures", async () => {
  const h = harness("both");
  await h.start();
  h.built.onerror!({ message: "load error" });
  h.remote.onmessage!({ data: failed("queue full") });
  await vi.waitFor(() =>
    expect(h.receive).toHaveBeenCalledExactlyOnceWith({
      data: failed("Algorithm A: load error; Algorithm B: queue full"),
    }),
  );
  expect(h.chooser.choose).not.toHaveBeenCalled();
});
