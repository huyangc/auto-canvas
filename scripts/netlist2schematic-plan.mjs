import { parseArgs } from "node:util";
import { planDocument } from "../packages/netlist2schematic-bridge/dist/index.js";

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
      "Usage: pnpm n2s:plan --input <project.icproj.json> --out-dir <empty directory> [--cell <name> | --document-id <id>] [--engine-seconds <seconds>] [--iterations <count>] [--seed <integer>]",
    );
  const wire = await planDocument({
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
  });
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
