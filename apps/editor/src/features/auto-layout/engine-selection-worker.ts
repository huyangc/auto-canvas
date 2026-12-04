import { layoutEngineSetting } from "../../accounts/layout-engine-setting";
import {
  createBothEnginesWorker,
  unavailableNote,
  type EngineChooser,
} from "./both-engines-worker";
import { createN2sServerWorker } from "./n2s-server-worker";
import type { AutoLayoutWorker } from "./auto-layout-session";
import type { AutoLayoutWorkerRequest } from "./auto-layout-protocol";

export function createEngineSelectionWorker({
  existing,
  chooser,
  onNote,
  onProgress,
  server = createN2sServerWorker,
  setting = layoutEngineSetting,
}: {
  existing(): AutoLayoutWorker | null;
  chooser: EngineChooser;
  onNote(text: string): void;
  onProgress(text: string): void;
  server?: () => AutoLayoutWorker;
  setting?: typeof layoutEngineSetting;
}): AutoLayoutWorker {
  let stopped = false;
  let delegate: AutoLayoutWorker | null = null;
  let note = "";
  async function select(request: AutoLayoutWorkerRequest) {
    const configured = await setting().catch(() => null);
    if (stopped) return;
    let engine = configured?.engine ?? "existing";
    if (engine !== "existing" && !configured?.netlist2schematic.available) {
      note = unavailableNote;
      engine = "existing";
    }
    function launch() {
      delegate =
        engine === "existing"
          ? existing()
          : engine === "netlist2schematic"
            ? server()
            : createBothEnginesWorker(existing, server, chooser, (text) => {
                note = text;
              });
      if (!delegate) {
        worker.onerror?.({ missingWebWorker: true });
        return;
      }
      delegate.onmessage = ({ data }) => {
        if (stopped || data.runId !== request.runId) return;
        if (
          engine === "netlist2schematic" &&
          data.type === "failed" &&
          "code" in data &&
          data.code === "submit-unavailable"
        ) {
          delegate?.terminate();
          note = unavailableNote;
          engine = "existing";
          onProgress("");
          try {
            launch();
          } catch (error) {
            worker.onerror?.({ message: String(error) });
          }
          return;
        }
        if (data.type === "progress" && engine !== "existing")
          onProgress(
            `${engine === "both" ? "Comparing engines" : "Netlist2schematic"} · Cell ${data.cell} / ${data.cells}`,
          );
        worker.onmessage?.({ data });
        // The session writes its normal fenced outcome synchronously first.
        if (data.type !== "progress" && note) onNote(note);
      };
      delegate.onerror = (event) => {
        if (!stopped) {
          worker.onerror?.(event);
          if (note) onNote(note);
        }
      };
      delegate.postMessage(request);
    }
    launch();
  }
  const worker: AutoLayoutWorker = {
    onmessage: null,
    onerror: null,
    postMessage(request) {
      void select(request).catch((error: Error) => {
        if (!stopped) worker.onerror?.({ message: error.message });
      });
    },
    terminate() {
      stopped = true;
      delegate?.terminate();
    },
  };
  return worker;
}
