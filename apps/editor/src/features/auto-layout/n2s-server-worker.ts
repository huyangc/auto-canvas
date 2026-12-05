import { apiUrl } from "../../lib/app-url";
import type {
  AutoLayoutCellResult,
  AutoLayoutWorkerMessage,
  AutoLayoutWorkerRequest,
} from "./auto-layout-protocol";
import type { AutoLayoutWorker } from "./auto-layout-session";

// Mirrors apps/server/src/netlist2schematic-jobs.ts:52 and :671.
export const MAX_JOB_DOCUMENTS = 32;
export const MAX_JOB_BYTES = 8 * 1024 * 1024;

export function serializeJobRequest({
  type,
  runId,
  project,
  documentIds,
  presentation,
}: AutoLayoutWorkerRequest): string {
  return JSON.stringify({ type, runId, project, documentIds, presentation });
}

const diagnosticCodes = new Map([
  ["NETLIST2SCHEMATIC_REFUSED", "AUTO_LAYOUT_REFUSED"],
  ["NETLIST2SCHEMATIC_EDITABLE_DRAFT", "AUTO_LAYOUT_EDITABLE_DRAFT"],
]);

function algorithmMessage(message: string): string {
  return message.replace(
    /(?<![\w./-])netlist2schematic(?![\w/-]|\.\w)/gi,
    "Algorithm B",
  );
}

interface JobView {
  jobId: string;
  runId: number;
  status: string;
  message?: string;
  progress?: Pick<
    Extract<AutoLayoutWorkerMessage, { type: "progress" }>,
    "cell" | "cells" | "evaluations" | "budget"
  >;
  results?: AutoLayoutCellResult[];
}

class JobHttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** Fetch on the main thread, through the identity wrapper installed by the account gate. */
export function createN2sServerWorker({
  fetcher = (input, init) => fetch(input, init),
  url = apiUrl,
  schedule = setTimeout,
  unschedule = clearTimeout,
}: {
  fetcher?: typeof fetch;
  url?: typeof apiUrl;
  schedule?: typeof setTimeout;
  unschedule?: typeof clearTimeout;
} = {}): AutoLayoutWorker {
  let stopped = false;
  let jobUrl: string | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  function cancelJob() {
    if (!jobUrl) return;
    void fetcher(jobUrl, { method: "DELETE" }).catch(() => {});
    jobUrl = undefined;
  }
  async function read(path: string, init?: RequestInit): Promise<JobView> {
    // Bounded, body included, so a stalled request fails and cleans up: a
    // poll stays inside the 8 s lease; a submit may carry up to 8 MiB.
    const controller = new AbortController();
    const deadline = schedule(
      () => controller.abort(new Error("Algorithm B did not answer in time")),
      init?.method === "POST" ? 30_000 : 6_000,
    );
    try {
      return await answer(
        await fetcher(path, {
          cache: "no-store",
          signal: controller.signal,
          ...init,
        }),
      );
    } finally {
      unschedule(deadline);
    }
  }
  async function answer(response: Response): Promise<JobView> {
    if (!response.ok) {
      const body = await response.json().catch(() => null);
      const message =
        response.status === 429
          ? "Algorithm B is busy, try again shortly"
          : response.status === 507
            ? "Algorithm B job storage is full"
            : body?.message ||
              (body?.error === "netlist2schematic-unavailable"
                ? "Algorithm B is unavailable"
                : body?.error ||
                  `Algorithm B returned HTTP ${response.status}`);
      throw new JobHttpError(response.status, message);
    }
    return response.json();
  }
  const post = (data: AutoLayoutWorkerMessage) => {
    if (!stopped) worker.onmessage?.({ data });
  };
  async function run(request: AutoLayoutWorkerRequest) {
    const { runId, documentIds } = request;
    const collection = url("netlist2schematic/jobs");
    let submitting = true;
    try {
      let view = await read(collection, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: serializeJobRequest(request),
      });
      submitting = false;
      if (!view.jobId) throw new Error("Algorithm B returned no job ID");
      jobUrl = collection + "/" + encodeURIComponent(view.jobId);
      while (true) {
        const terminal = ["succeeded", "failed", "cancelled"].includes(
          view.status,
        );
        if (terminal) jobUrl = undefined;
        if (stopped) {
          cancelJob();
          return;
        }
        if (view.progress) post({ ...view.progress, type: "progress", runId });
        if (stopped) return;
        if (view.status === "succeeded") {
          const { results } = view;
          if (
            view.runId !== runId ||
            !Array.isArray(results) ||
            results.length !== documentIds.length ||
            documentIds.some((id, i) => results[i]?.documentId !== id)
          )
            throw new Error(
              "Algorithm B returned results for a different request",
            );
          post({
            type: "result",
            runId,
            results: results.map((row) => ({
              ...row,
              result: {
                ...row.result,
                diagnostics: row.result.diagnostics.map((diagnostic) => ({
                  ...diagnostic,
                  code: diagnosticCodes.get(diagnostic.code) ?? diagnostic.code,
                  message: algorithmMessage(diagnostic.message),
                })),
              },
            })),
          });
          return;
        }
        if (terminal)
          throw new Error(view.message || `Algorithm B job ${view.status}`);
        if (view.status !== "queued" && view.status !== "running")
          throw new Error("Unknown Algorithm B job status");
        await new Promise<void>((resolve) => {
          timer = schedule(resolve, 1000);
        });
        if (stopped || !jobUrl) return;
        view = await read(jobUrl);
      }
    } catch (error) {
      cancelJob();
      const failed = {
        type: "failed" as const,
        runId,
        message: algorithmMessage(
          error instanceof Error ? error.message : String(error),
        ),
        ...(submitting &&
          error instanceof JobHttpError &&
          error.status === 503 && { code: "submit-unavailable" }),
      };
      post(failed);
    }
  }
  const worker: AutoLayoutWorker = {
    onmessage: null,
    onerror: null,
    postMessage(request) {
      void Promise.resolve().then(() => {
        if (!stopped) return run(request);
      });
    },
    terminate() {
      stopped = true;
      unschedule(timer);
      cancelJob();
    },
  };
  return worker;
}
