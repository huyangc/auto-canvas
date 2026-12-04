import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { AutoLayoutResult } from "@icm/auto-layout";
import { CURRENT_MODEL_SCHEMA_VERSION } from "@icm/model";
import {
  parseProject,
  serializeProject,
  validateProjectReadSnapshot,
} from "@icm/project-protocol";
import { layoutDocument } from "./run.js";
import { browserResult } from "./web-result.js";

/** One Document in a completed job. Refused Documents carry an error diagnostic. */
export interface WebJobCellResult {
  documentId: string;
  result: AutoLayoutResult;
  resultKind?: "complete" | "editable_draft";
  milliseconds: number;
}

const read = (file: string) => JSON.parse(readFileSync(file, "utf8"));

function refusalMessage(folder: string, error: unknown) {
  for (const file of [
    "native-validation.json",
    "adapter-report.json",
    "engine-result/editable-engine-report.json",
  ]) {
    try {
      const report = read(join(folder, file));
      if (report.status === "failed" && report.message)
        return String(report.message).slice(0, 1000);
    } catch {
      // An earlier stage may have failed before writing its report.
    }
  }
  const lines = (error instanceof Error ? error.message : String(error)).split(
    /\r?\n/u,
  );
  const message =
    lines
      .find((line) => /^(Adapter error|Error): /u.test(line))
      ?.replace(/^[^:]+: /u, "") ?? lines[0];
  return (
    message || "Layout verification failed; the drawing was preserved."
  ).slice(0, 1000);
}

function writeAtomic(path: string, data: unknown) {
  writeFileSync(path + ".tmp", JSON.stringify(data));
  renameSync(path + ".tmp", path);
}

async function run(folder: string, signal: AbortSignal) {
  const deadline = 300_000; // performance.now() starts at child startup, after dequeue.
  const request = read(join(folder, "worker-request.json"));
  const ids: unknown = request.documentIds;
  if (
    !Array.isArray(ids) ||
    !ids.length ||
    ids.length > 32 ||
    new Set(ids).size !== ids.length
  )
    throw new Error("Invalid requested Documents");
  const progress = (cell: number, stage: string) => {
    writeAtomic(join(folder, "progress.json"), {
      cell,
      cells: ids.length,
      stage,
    });
  };
  progress(1, "native-input");
  if (
    request.type !== "plan" ||
    request.project?.schemaVersion !== CURRENT_MODEL_SCHEMA_VERSION
  )
    throw new Error(
      "BROWSER_MODEL_VERSION_MISMATCH: refresh the compatible editor build",
    );
  const project = validateProjectReadSnapshot(request.project);
  if (
    !ids.every(
      (id) =>
        typeof id === "string" && project.documents.some((d) => d.id === id),
    )
  )
    throw new Error("Invalid requested Documents");
  const bytes = Buffer.from(serializeProject(project));
  const projectPath = join(folder, "source.icproj.json");
  writeFileSync(projectPath, bytes);
  const liveGroups = new Set<number>();
  const saveGroups = () =>
    writeAtomic(join(folder, "process-groups.json"), [...liveGroups]);
  const results: WebJobCellResult[] = [];
  for (const [index, documentId] of ids.entries()) {
    signal.throwIfAborted();
    const started = performance.now();
    const cell = index + 1;
    const prefix = "cell-" + cell;
    const outDir = join(folder, prefix);
    const seconds =
      Math.max(0, deadline - started) / 1000 / (ids.length - index);
    const totalSeconds = seconds - Math.min(20, seconds * 0.1);
    let item: Pick<WebJobCellResult, "result" | "resultKind">;
    try {
      progress(cell, prefix + "-python");
      if (totalSeconds <= 0)
        throw new Error(
          "The web layout total budget is exhausted before " + prefix,
        );
      const report = await layoutDocument({
        projectPath,
        onSpawn(pid) {
          liveGroups.add(pid);
          saveGroups();
        },
        onExit(pid) {
          liveGroups.delete(pid);
          saveGroups();
        },
        documentId,
        outDir,
        resultPolicy: "editable",
        layoutBudget: "adaptive",
        totalSeconds,
        signal,
      });
      signal.throwIfAborted();
      progress(cell, prefix + "-atomic-verify");
      const verified = browserResult({
        project,
        bytes,
        documentId,
        plan: read(join(outDir, "native-plan.json")),
        validation: report.validation,
        expected: parseProject(readFileSync(report.native_project, "utf8")),
        allowDraft: report.status === "editable_draft",
      });
      if (performance.now() > deadline)
        throw new Error(
          "Web layout total budget exhausted before the result could be returned",
        );
      writeFileSync(
        join(outDir, "browser-result.json"),
        JSON.stringify(verified),
      );
      item = { result: verified.result, resultKind: verified.resultKind };
    } catch (error) {
      signal.throwIfAborted();
      item = {
        result: {
          edits: [],
          groups: [],
          diagnostics: [
            {
              severity: "error",
              code: "NETLIST2SCHEMATIC_REFUSED",
              rule: "python-adapter",
              message: refusalMessage(outDir, error),
            },
          ],
        },
      };
    } finally {
      rmSync(join(outDir, "private", "engine"), {
        recursive: true,
        force: true,
      });
    }
    results.push({
      documentId,
      ...item,
      milliseconds: Math.round((performance.now() - started) * 1000) / 1000,
    });
  }
  writeFileSync(join(folder, "results.json"), JSON.stringify(results));
}

const controller = new AbortController();
if (process.send) {
  process.on("message", (message) => {
    if (message === "abort") controller.abort();
  });
  process.on("disconnect", () => controller.abort());
}
process.on("SIGTERM", () => controller.abort());
process.on("SIGINT", () => controller.abort());
try {
  if (process.argv.length !== 3) throw new Error("Expected the job directory");
  await run(resolve(process.argv[2]!), controller.signal);
  process.exitCode = controller.signal.aborted ? 130 : 0;
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = controller.signal.aborted ? 130 : 2;
} finally {
  if (process.connected) process.disconnect();
}
