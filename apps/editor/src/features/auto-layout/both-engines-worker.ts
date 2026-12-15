import type {
  AutoLayoutCellResult,
  AutoLayoutWorkerRequest,
} from "./auto-layout-protocol";
import type { AutoLayoutWorker } from "./auto-layout-session";

export type EngineChoice = "existing" | "netlist2schematic" | null;
export interface Comparison {
  request: AutoLayoutWorkerRequest;
  existing: AutoLayoutCellResult[];
  netlist2schematic: AutoLayoutCellResult[];
}
export interface EngineChooser {
  choose(comparison: Comparison): Promise<EngineChoice>;
  close(): void;
}
export const unavailableNote = "Algorithm B unavailable — used Algorithm A";

/** R3 instance limit for Algorithm A in the editor (mirrors v1's refusal). */
const ALGORITHM_A_MAX_INSTANCES = 120;

/**
 * Wraps the local Algorithm A worker so every run (single-engine, Compare
 * A-side, and fallbacks) executes on the `v2` planner while preserving R3's
 * 120-instance refusal boundary per Cell inside the worker loop.
 */
export function createAlgorithmAWorker(
  create: () => AutoLayoutWorker | null,
): AutoLayoutWorker | null {
  const delegate = create();
  if (!delegate) return null;
  let stopped = false;
  const wrapper: AutoLayoutWorker = {
    onmessage: null,
    onerror: null,
    postMessage(request) {
      delegate.onmessage = (event) => {
        if (!stopped) wrapper.onmessage?.(event);
      };
      delegate.onerror = (event) => {
        if (!stopped) wrapper.onerror?.(event);
      };
      delegate.postMessage({
        ...request,
        engine: request.engine ?? "v2",
        maxInstances: request.maxInstances ?? ALGORITHM_A_MAX_INSTANCES,
      });
    },
    terminate() {
      stopped = true;
      delegate.terminate();
    },
  };
  return wrapper;
}

export function createBothEnginesWorker(
  existing: () => AutoLayoutWorker | null,
  server: () => AutoLayoutWorker,
  chooser: EngineChooser,
  note: (text: string) => void,
): AutoLayoutWorker {
  const delegates: AutoLayoutWorker[] = [];
  let stopped = false;

  async function compare(request: AutoLayoutWorkerRequest) {
    const run = (create: () => AutoLayoutWorker | null, remote: boolean) =>
      new Promise<AutoLayoutCellResult[]>((resolve, reject) => {
        const delegate = create();
        if (!delegate) throw new Error("Web Workers are unavailable");
        delegates.push(delegate);
        delegate.onerror = (event) =>
          reject(new Error(event.message || "The planner did not load"));
        delegate.onmessage = ({ data }) => {
          if (stopped || data.runId !== request.runId) return;
          switch (data.type) {
            case "progress":
              if (remote) worker.onmessage?.({ data });
              return;
            case "failed":
              reject(
                new Error(data.message, {
                  cause: "code" in data ? data.code : undefined,
                }),
              );
              return;
            case "result": {
              const errors = data.results.map((row) =>
                row.result.diagnostics.find((d) => d.severity === "error"),
              );
              if (!data.results.length || errors.every(Boolean))
                reject(
                  new Error(
                    errors.map((d) => d?.message).join(", ") ||
                      "No Cells returned",
                  ),
                );
              else resolve(data.results);
            }
          }
        };
        delegate.postMessage(request);
      });
    const [builtIn, n2s] = await Promise.allSettled([
      run(() => createAlgorithmAWorker(existing), false),
      run(server, true),
    ]);
    if (stopped) return;
    const runId = request.runId;
    let results: AutoLayoutCellResult[];
    if (builtIn.status === "rejected") {
      if (n2s.status === "rejected")
        throw new Error(
          `Algorithm A: ${builtIn.reason.message}; Algorithm B: ${n2s.reason.message}`,
        );
      note(`Algorithm A failed: ${builtIn.reason.message} — used Algorithm B`);
      results = n2s.value;
    } else if (n2s.status === "rejected") {
      note(
        n2s.reason.cause === "submit-unavailable"
          ? unavailableNote
          : `Algorithm B failed: ${n2s.reason.message} — used Algorithm A`,
      );
      results = builtIn.value;
    } else {
      const comparison = {
        request,
        existing: builtIn.value,
        netlist2schematic: n2s.value,
      };
      const choice = await chooser.choose(comparison);
      if (stopped) return;
      if (!choice) throw new Error("Auto Layout cancelled");
      results = comparison[choice];
    }
    worker.onmessage?.({ data: { type: "result", runId, results } });
  }
  const worker: AutoLayoutWorker = {
    onmessage: null,
    onerror: null,
    postMessage(request) {
      void compare(request).catch((error: Error) => {
        if (!stopped)
          worker.onmessage?.({
            data: {
              type: "failed",
              runId: request.runId,
              message: error.message,
            },
          });
      });
    },
    terminate() {
      stopped = true;
      for (const delegate of delegates) delegate.terminate();
      chooser.close();
    },
  };
  return worker;
}
