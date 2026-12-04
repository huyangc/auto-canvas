import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import {
  layoutDocument,
  planDocument,
} from "../packages/netlist2schematic-bridge/dist/index.js";

export async function runCli(layout = false) {
  const controller = new AbortController();
  process.once("SIGINT", () => controller.abort());
  process.once("SIGTERM", () => controller.abort());
  try {
    const { values } = parseArgs({
      options: Object.fromEntries(
        [
          "input",
          "out-dir",
          "cell",
          "document-id",
          "engine-seconds",
          "iterations",
          "seed",
        ].map((name) => [name, { type: "string" }]),
      ),
    });
    if (!values.input || !values["out-dir"])
      throw new Error(
        `Usage: pnpm n2s:${layout ? "layout" : "plan"} --input <project.icproj.json> --out-dir <empty directory> [--cell <name> | --document-id <id>] [--engine-seconds <seconds>] [--iterations <count>] [--seed <integer>]`,
      );
    const options = {
      projectPath: values.input,
      outDir: values["out-dir"],
      cell: values.cell,
      documentId: values["document-id"],
      engineSeconds:
        values["engine-seconds"] === undefined
          ? undefined
          : Number(values["engine-seconds"]),
      iterations:
        values.iterations === undefined ? undefined : Number(values.iterations),
      seed: values.seed === undefined ? undefined : Number(values.seed),
      signal: controller.signal,
    };
    if (layout) {
      const {
        status,
        native_project,
        native_svg,
        selected_candidate,
        routing_stage,
        engine_metrics,
        seconds,
      } = await layoutDocument(options);
      console.log(
        JSON.stringify({
          status,
          native_project,
          native_svg,
          selected_candidate,
          routing_stage,
          engine_metrics,
          seconds,
        }),
      );
      return;
    }
    const wire = await planDocument(options);
    console.log(
      JSON.stringify({
        status: "valid",
        selected_candidate: wire.selected_candidate,
        routing_stage: wire.routing_stage,
        engine_metrics: wire.metrics,
      }),
    );
  } catch (e) {
    console.error(e.message);
    process.exitCode = controller.signal.aborted ? 130 : 2;
  }
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url)
  await runCli();
