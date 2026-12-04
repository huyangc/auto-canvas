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
export const unavailableNote =
  "Netlist2schematic unavailable — used the built-in engine";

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
      run(existing, false),
      run(server, true),
    ]);
    if (stopped) return;
    const runId = request.runId;
    let results: AutoLayoutCellResult[];
    if (builtIn.status === "rejected") {
      if (n2s.status === "rejected")
        throw new Error(
          `Built-in: ${builtIn.reason.message}; Netlist2schematic: ${n2s.reason.message}`,
        );
      note(
        `Built-in failed: ${builtIn.reason.message} — used Netlist2schematic`,
      );
      results = n2s.value;
    } else if (n2s.status === "rejected") {
      note(
        n2s.reason.cause === "submit-unavailable"
          ? unavailableNote
          : `Netlist2schematic failed: ${n2s.reason.message} — used the built-in engine`,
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
