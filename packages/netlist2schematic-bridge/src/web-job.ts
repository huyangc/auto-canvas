import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { netlistPresentation, type AutoLayoutResult } from "@icm/auto-layout";
import { CURRENT_MODEL_SCHEMA_VERSION } from "@icm/model";
import {
  parseProject,
  serializeCompactProject,
  serializeProject,
  validateProjectReadSnapshot,
} from "@icm/project-protocol";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { layoutDocument } from "./run.js";
import { hasEngineSelection } from "./drafts.js";
import { browserResult, verifyWebWinner } from "./web-result.js";

/** One Document in a completed job. Refused Documents carry an error diagnostic. */
export interface WebJobCellResult {
  documentId: string;
  result: AutoLayoutResult;
  resultKind?: "complete" | "editable_draft";
  milliseconds: number;
}

const read = (file: string) => JSON.parse(readFileSync(file, "utf8"));

// The imported RC completed at 10.8 s and refused at 10.38 s, including
// finishing reserves. Leave 12 s for each side of the half-budget split.
const minimumPresentationBudgetMs = 24_000;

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
  const documents = ids.map((id: unknown) =>
    project.documents.find((d) => d.id === id),
  );
  if (!documents.every((d) => d !== undefined))
    throw new Error("Invalid requested Documents");
  const bytes = Buffer.from(serializeProject(project));
  const projectPath = join(folder, "source.icproj.json");
  writeFileSync(projectPath, bytes);
  const wantsPresentation = request.presentation === "netlist";
  let resolver: ReturnType<typeof createProjectSymbolResolver> | undefined;
  const liveGroups = new Set<number>();
  const saveGroups = () =>
    writeAtomic(join(folder, "process-groups.json"), [...liveGroups]);
  const results: WebJobCellResult[] = [];
  for (const [index, document] of documents.entries()) {
    const documentId = document.id;
    signal.throwIfAborted();
    const started = performance.now();
    const cell = index + 1;
    const prefix = "cell-" + cell;
    const seconds =
      Math.max(0, deadline - started) / 1000 / (ids.length - index);
    const cellDeadline =
      started + (seconds - Math.min(20, seconds * 0.1)) * 1000;
    const timeForPresentation = () =>
      cellDeadline - performance.now() >= minimumPresentationBudgetMs;
    const presentation =
      wantsPresentation && timeForPresentation()
        ? netlistPresentation(
            document,
            (resolver ??= createProjectSymbolResolver(project, builtInSymbols)),
          )
        : undefined;
    const diagnostics = [...(presentation?.diagnostics ?? [])];

    let refusedSelection = false;
    async function attempt(
      withSymbols?: ReturnType<typeof netlistPresentation>,
    ): Promise<Pick<WebJobCellResult, "result" | "resultKind">> {
      const name = withSymbols ? prefix + "-presented" : prefix;
      const outDir = join(folder, name);
      const source = withSymbols
        ? join(folder, name + ".icproj.json")
        : projectPath;
      try {
        let input = bytes;
        if (withSymbols) {
          input = Buffer.from(
            serializeCompactProject({
              ...project,
              documents: project.documents.map((d) =>
                d === document ? withSymbols.document : d,
              ),
            }),
          );
          if (
            request.presentationBytes !== undefined &&
            input.length > request.presentationBytes
          )
            throw new Error(
              "The rail-symbol copy exceeds its disk reservation",
            );
          writeFileSync(source, input);
        }
        progress(cell, name + "-python");
        const remaining = (cellDeadline - performance.now()) / 1000;
        if (remaining <= 0)
          throw new Error(
            "The web layout total budget is exhausted before " + name,
          );
        // The portable codec canonicalizes Base Net members. The editor
        // partitions conductors using the order in the live document.
        const { id, revision, nets } = withSymbols?.document ?? document;
        const report = await layoutDocument({
          projectPath: source,
          webTerminalOrder: { id, revision, nets },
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
          reservedEdits: withSymbols?.edits.length ?? 0,
          resultPolicy: "editable",
          layoutBudget: "adaptive",
          // Reserve half for a plain retry. A quick refusal returns unused time.
          totalSeconds: withSymbols ? remaining / 2 : remaining,
          signal,
        });
        signal.throwIfAborted();
        progress(cell, name + "-atomic-verify");
        const expected = parseProject(
          readFileSync(report.native_project, "utf8"),
        );
        const plan = read(join(outDir, "native-plan.json"));
        if (report.complete) {
          const saved = expected.documents.find((d) => d.id === documentId);
          if (!saved) throw new Error("WEB_ENGINE_DOCUMENT_MISSING");
          const profile = read(join(outDir, "private", "adapter-profile.json"));
          verifyWebWinner(
            read(join(outDir, "engine-result", "flow-winner.json")),
            report.selected_candidate,
            profile.net_names,
            plan,
            saved,
            profile.floating_nodes,
          );
        }
        const verified = browserResult({
          project,
          bytes: input,
          presentation: withSymbols,
          documentId,
          plan,
          validation: report.validation,
          expected,
          allowDraft: report.status === "editable_draft",
        });
        if (performance.now() > deadline)
          throw new Error(
            "Web layout total budget exhausted before the result could be returned",
          );
        verified.result.diagnostics.push(...diagnostics);
        writeFileSync(
          join(outDir, "browser-result.json"),
          JSON.stringify(verified),
        );
        return { result: verified.result, resultKind: verified.resultKind };
      } catch (error) {
        const message = refusalMessage(outDir, error);
        // Retrying the engine without rails is allowed only before it has
        // selected a drawing. A refused winner must leave the canvas intact.
        refusedSelection = hasEngineSelection(join(outDir, "engine-result"));
        if (withSymbols && !refusedSelection)
          rmSync(outDir, { recursive: true, force: true });
        signal.throwIfAborted();
        return {
          result: {
            edits: [],
            groups: [],
            diagnostics: [
              {
                severity: "error",
                code: "NETLIST2SCHEMATIC_REFUSED",
                rule: "python-adapter",
                message,
              },
              ...diagnostics,
            ],
          },
        };
      } finally {
        if (withSymbols) rmSync(source, { force: true });
        rmSync(join(outDir, "private", "engine"), {
          recursive: true,
          force: true,
        });
      }
    }
    let withSymbols = presentation?.edits.length ? presentation : undefined;
    // An unused supply Cell Pin has no device to host a cap. Retain the
    // original interface instead of inventing an electrical connection.
    if (
      withSymbols?.edits.some(
        (edit) =>
          edit.kind === "set_instance_symbol" &&
          document.nets.some(
            (net) =>
              net.terminals.length === 1 &&
              net.terminals[0]?.instanceId === edit.instanceId,
          ),
      )
    ) {
      withSymbols = undefined;
      diagnostics.push({
        severity: "warning",
        code: "AUTO_LAYOUT_NETLIST_PRESENTATION_DROPPED",
        rule: "R165",
        message:
          "An unused supply port has no device pin. Kept the original netlist symbols.",
      });
    }
    if (
      wantsPresentation &&
      (!presentation || (withSymbols && !timeForPresentation()))
    ) {
      withSymbols = undefined;
      diagnostics.push({
        severity: "warning",
        code: "AUTO_LAYOUT_NETLIST_PRESENTATION_DROPPED",
        rule: "R165",
        message:
          "There was not enough time to try rail symbols. Ran the layout without them.",
      });
    }
    let item = await attempt(withSymbols);
    const presentedDraft = item.resultKind === "editable_draft";
    if (
      withSymbols &&
      !refusedSelection &&
      (!item.resultKind || (presentedDraft && performance.now() < cellDeadline))
    ) {
      diagnostics.push({
        severity: "warning",
        code: "AUTO_LAYOUT_NETLIST_PRESENTATION_DROPPED",
        rule: "R165",
        message: presentedDraft
          ? "Routing with rail symbols was incomplete. Retried the layout without them."
          : "Rail symbols could not be placed. Retried the layout without them.",
      });
      try {
        const plain = await attempt();
        // Once the plain run has selected a drawing, even a refusal owns the
        // outcome. Never send an older draft in place of that selection.
        if (
          !presentedDraft ||
          plain.resultKind === "complete" ||
          refusedSelection
        )
          item = plain;
      } finally {
        if (presentedDraft) {
          const unused =
            item.resultKind === "editable_draft"
              ? prefix
              : prefix + "-presented";
          rmSync(join(folder, unused), { recursive: true, force: true });
        }
      }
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
