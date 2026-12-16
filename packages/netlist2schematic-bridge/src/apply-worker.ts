import { pathToFileURL } from "node:url";
// The supervisor owns cancellation, the 60-second native budget and publication.
// Only the private staging directory is writable from this apply step.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { snapshotDocument, type Snapshot } from "./snapshot.js";
import type { CircuitProject } from "@icm/model";
import type { NativePlanCandidates } from "./native-plan.js";
import { applyNativePlan, sourceProject } from "./apply.js";

export function takeSnapshot(
  bytes: Uint8Array,
  selection: { cell?: string; documentId?: string },
  path?: string,
  supplied?: CircuitProject,
) {
  const project = sourceProject(bytes, supplied);
  const cell = selection.cell?.toLowerCase();
  const matches =
    cell === undefined
      ? []
      : project.documents.filter(
          (d) =>
            d.name.toLowerCase() === cell ||
            d.netlist?.name.toLowerCase() === cell,
        );
  if (cell !== undefined && matches.length !== 1)
    throw new Error("Cell name is absent or ambiguous");
  return snapshotDocument(
    project,
    selection.documentId ?? matches[0]?.id ?? project.topDocumentId,
    bytes,
    path,
  );
}

/** @internal File boundary exercised by the native apply subprocess and rejection tests. */
export function applyFiles(args: string[]) {
  const [snapshotPath, planPath, sourcePath, destination, output, ...flags] =
    args;
  if (!snapshotPath || !planPath || !sourcePath || !destination || !output)
    throw new Error("Missing native apply paths");
  try {
    const { project, documentId }: Snapshot = JSON.parse(
      readFileSync(snapshotPath, "utf8"),
    );
    const plan: NativePlanCandidates = JSON.parse(
      readFileSync(planPath, "utf8"),
    );
    for (const candidate of [
      plan,
      ...(plan?.junctionGridFallback ? [plan.junctionGridFallback] : []),
    ])
      for (const geometry of [
        candidate?.signalGeometry,
        candidate?.powerGeometry,
      ])
        if (
          !geometry ||
          typeof geometry !== "object" ||
          Array.isArray(geometry)
        )
          throw new Error("NATIVE_PLAN_GEOMETRY_MISSING");
    const result = applyNativePlan({
      project,
      documentId,
      bytes: readFileSync(sourcePath),
      plan,
      svg: true,
      ...(flags.includes("--web-terminal-order") && {
        webTerminalOrder: JSON.parse(
          readFileSync(
            join(dirname(snapshotPath), "web-terminal-order.json"),
            "utf8",
          ),
        ),
      }),
      allowDraft: flags.includes("--allow-draft"),
      reservedEdits: Number(
        flags
          .find((f) => f.startsWith("--reserved-edits="))
          ?.slice("--reserved-edits=".length) ?? 0,
      ),
    });
    if (result.svg === undefined) throw new Error("Missing rendered SVG");
    writeFileSync(join(destination, "layout.icproj.json"), result.serialized);
    writeFileSync(join(destination, "layout.svg"), result.svg);
    const report = { ...result.report, output };
    writeFileSync(
      join(destination, "native-validation.json"),
      JSON.stringify(report, null, 2) + "\n",
    );
  } catch (error) {
    if (
      error instanceof Error &&
      error.cause &&
      typeof error.cause === "object" &&
      "code" in error.cause &&
      (error.cause.code === "NATIVE_ELECTRICAL_EQUIVALENCE_FAILED" ||
        error.cause.code === "NATIVE_MARKER_UNSEATED")
    )
      writeFileSync(
        join(destination, "native-validation.json"),
        JSON.stringify(error.cause, null, 2) + "\n",
      );
    throw error;
  }
}
if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  try {
    const args = process.argv.slice(2);
    if (args[0] === "--snapshot") {
      const [, source, output, request, supplied] = args;
      if (!source || !output || !request)
        throw new Error("Missing native snapshot paths");
      const selection = JSON.parse(request);
      const snapshot = takeSnapshot(
        readFileSync(source),
        selection,
        selection.path,
        supplied ? JSON.parse(readFileSync(supplied, "utf8")) : undefined,
      );
      writeFileSync(output, JSON.stringify(snapshot, null, 2) + "\n");
      console.log(
        JSON.stringify({ status: "valid", documentId: snapshot.documentId }),
      );
    } else applyFiles(args);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
