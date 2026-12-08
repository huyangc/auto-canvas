import { afterEach, expect, it, vi } from "vitest";
import { createLibraryExampleProject } from "../../examples/library-examples";
import { createN2sServerWorker } from "./n2s-server-worker";
import type { AutoLayoutWorkerRequest } from "./auto-layout-protocol";

const project = createLibraryExampleProject("two-stage-op-amp")!;
const request: AutoLayoutWorkerRequest = {
  type: "plan",
  runId: 7,
  project,
  documentIds: [project.topDocumentId],
  presentation: "netlist",
};
const progress = { cell: 1, cells: 1, evaluations: 0, budget: 0 };
const queued = { jobId: "abc", runId: 7, status: "queued", progress };
const row = {
  documentId: project.topDocumentId,
  result: { edits: [], groups: [], diagnostics: [] },
  milliseconds: 1,
};
const results = [row];
const success = { ...queued, status: "succeeded", results };
const url = "/canvas/api/netlist2schematic/jobs";
function harness() {
  vi.useFakeTimers();
  const fetcher = vi.fn<typeof fetch>();
  const worker = createN2sServerWorker({
    fetcher,
    url: (path) => "/canvas/api/" + path,
  });
  const receive = vi.fn();
  worker.onmessage = receive;
  return { fetcher, worker, receive };
}
afterEach(() => vi.useRealTimers());

it("posts the requested netlist presentation and renews the lease each second until success", async () => {
  const { worker, fetcher, receive } = harness();
  fetcher
    .mockResolvedValueOnce(Response.json(queued, { status: 202 }))
    .mockResolvedValueOnce(Response.json({ ...queued, status: "running" }))
    .mockResolvedValueOnce(Response.json(success));
  worker.postMessage(request);
  expect(receive).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(999);
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(fetcher.mock.calls[0]![0]).toBe(url);
  expect(JSON.parse(String(fetcher.mock.calls[0]![1]?.body))).toEqual({
    type: "plan",
    runId: 7,
    project,
    documentIds: request.documentIds,
    presentation: "netlist",
  });
  expect(receive).toHaveBeenCalledExactlyOnceWith({
    data: { type: "progress", runId: 7, ...progress },
  });
  await vi.advanceTimersByTimeAsync(1);
  expect(fetcher.mock.calls[1]![0]).toBe(url + "/abc");
  await vi.advanceTimersByTimeAsync(1000);
  expect(receive).toHaveBeenCalledTimes(4);
  expect(receive).toHaveBeenLastCalledWith({
    data: { type: "result", runId: 7, results },
  });
  worker.terminate();
  expect(fetcher).toHaveBeenCalledTimes(3);
});

it("maps server diagnostic codes and messages for the editor", async () => {
  const { worker, fetcher, receive } = harness();
  const diagnostics = [
    {
      severity: "error",
      code: "NETLIST2SCHEMATIC_REFUSED",
      rule: "netlist2schematic",
      message: "Netlist2schematic refused this Cell",
    },
    {
      severity: "warning",
      code: "NETLIST2SCHEMATIC_EDITABLE_DRAFT",
      rule: "draft",
      message: "NETLIST2SCHEMATIC delivered a draft",
    },
    {
      severity: "warning",
      code: "OTHER_WARNING",
      rule: "routing",
      message: "Review the routes",
    },
  ];
  fetcher.mockResolvedValue(
    Response.json({
      ...success,
      results: [{ ...row, result: { ...row.result, diagnostics } }],
    }),
  );
  worker.postMessage(request);
  await vi.advanceTimersByTimeAsync(0);
  expect(receive).toHaveBeenLastCalledWith({
    data: {
      type: "result",
      runId: 7,
      results: [
        {
          ...row,
          result: {
            ...row.result,
            diagnostics: [
              {
                ...diagnostics[0],
                code: "AUTO_LAYOUT_REFUSED",
                message: "Algorithm B refused this Cell",
              },
              {
                ...diagnostics[1],
                code: "AUTO_LAYOUT_EDITABLE_DRAFT",
                message: "Algorithm B delivered a draft",
              },
              diagnostics[2],
            ],
          },
        },
      ],
    },
  });
});

it.each(["failed", "cancelled"])(
  "delivers the server message for %s",
  async (status) => {
    const { worker, fetcher, receive } = harness();
    fetcher.mockResolvedValue(
      Response.json({
        ...queued,
        status,
        message:
          "Netlist2schematic stopped: cannot write .local/netlist2schematic-jobs",
      }),
    );
    worker.postMessage(request);
    await vi.advanceTimersByTimeAsync(0);
    expect(receive).toHaveBeenLastCalledWith({
      data: {
        type: "failed",
        runId: 7,
        message:
          "Algorithm B stopped: cannot write .local/netlist2schematic-jobs",
      },
    });
  },
);

it.each([
  [429, "Algorithm B is busy, try again shortly"],
  [507, "Algorithm B job storage is full"],
  [503, "Algorithm B returned HTTP 503"],
] as const)(
  "explains HTTP %i and distinguishes submit 503",
  async (status, message) => {
    const { worker, fetcher, receive } = harness();
    fetcher.mockResolvedValue(new Response(null, { status }));
    worker.postMessage(request);
    await vi.advanceTimersByTimeAsync(0);
    expect(receive.mock.calls[0]![0].data).toEqual({
      type: "failed",
      runId: 7,
      message,
      ...(status === 503 && { code: "submit-unavailable" }),
    });
  },
);

it.each([
  { runId: 8 },
  { results: [] },
  { results: [{ ...results[0], documentId: "other" }] },
])("rejects results for another request", async (change) => {
  const { worker, fetcher, receive } = harness();
  fetcher.mockResolvedValue(Response.json({ ...success, ...change }));
  worker.postMessage(request);
  await vi.advanceTimersByTimeAsync(0);
  expect(receive).toHaveBeenLastCalledWith({
    data: {
      type: "failed",
      runId: 7,
      message: "Algorithm B returned results for a different request",
    },
  });
});

it("explains an unavailable poll without marking it as a submit failure", async () => {
  const { worker, fetcher, receive } = harness();
  fetcher
    .mockResolvedValueOnce(Response.json(queued, { status: 202 }))
    .mockResolvedValueOnce(
      Response.json(
        { error: "netlist2schematic-unavailable" },
        { status: 503 },
      ),
    )
    .mockResolvedValueOnce(new Response(null, { status: 204 }));
  worker.postMessage(request);
  await vi.advanceTimersByTimeAsync(1000);
  expect(receive).toHaveBeenLastCalledWith({
    data: { type: "failed", runId: 7, message: "Algorithm B is unavailable" },
  });
  expect(fetcher).toHaveBeenLastCalledWith(url + "/abc", { method: "DELETE" });
});

it.each(["submit", "waiting", "poll"])(
  "cancels during %s, including a late job ID",
  async (phase) => {
    const { worker, fetcher, receive } = harness();
    const pending = Promise.withResolvers<Response>();
    if (phase !== "submit")
      fetcher.mockResolvedValueOnce(Response.json(queued));
    if (phase !== "waiting") fetcher.mockReturnValueOnce(pending.promise);
    fetcher.mockRejectedValue(new Error("DELETE lost"));
    worker.postMessage(request);
    await vi.advanceTimersByTimeAsync(phase === "poll" ? 1000 : 0);
    worker.terminate();
    receive.mockClear();
    pending.resolve(Response.json(phase === "submit" ? queued : success));
    await vi.advanceTimersByTimeAsync(9000);
    expect(receive).not.toHaveBeenCalled();
    expect(fetcher).toHaveBeenLastCalledWith(url + "/abc", {
      method: "DELETE",
    });
    expect(fetcher).toHaveBeenCalledTimes(phase === "poll" ? 3 : 2);
  },
);

it("deletes a nonterminal job after losing the polling connection", async () => {
  const { worker, fetcher, receive } = harness();
  fetcher
    .mockResolvedValueOnce(Response.json(queued))
    .mockRejectedValue(new Error("connection lost"));
  worker.postMessage(request);
  await vi.advanceTimersByTimeAsync(1000);
  expect(receive).toHaveBeenLastCalledWith({
    data: { type: "failed", runId: 7, message: "connection lost" },
  });
  expect(fetcher).toHaveBeenLastCalledWith(url + "/abc", { method: "DELETE" });
});

it("fails a stalled poll through the cleanup path instead of waiting forever", async () => {
  const { worker, fetcher, receive } = harness();
  fetcher
    .mockResolvedValueOnce(Response.json(queued, { status: 202 }))
    .mockImplementationOnce(
      (_input, init) =>
        new Promise((_resolve, reject) =>
          init?.signal?.addEventListener("abort", () =>
            reject(init.signal!.reason),
          ),
        ),
    )
    .mockResolvedValue(Response.json({ ...queued, status: "cancelled" }));
  worker.postMessage(request);
  await vi.advanceTimersByTimeAsync(1000);
  expect(fetcher.mock.calls[1]![1]?.signal).toBeInstanceOf(AbortSignal);
  await vi.advanceTimersByTimeAsync(6000);
  expect(receive).toHaveBeenLastCalledWith({
    data: {
      type: "failed",
      runId: 7,
      message: "Algorithm B did not answer in time",
    },
  });
  expect(fetcher).toHaveBeenLastCalledWith(url + "/abc", { method: "DELETE" });
});
