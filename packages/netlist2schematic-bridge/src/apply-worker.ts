import { pathToFileURL } from "node:url";
// The supervisor owns cancellation, the 60-second native budget and publication.
// Only the private staging directory is writable from this apply step.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Snapshot } from "./snapshot.js";
import type { NativePlan } from "./native-plan.js";
import { applyNativePlan } from "./apply.js";

/** @internal File boundary exercised by the native apply subprocess and rejection tests. */
export function applyFiles(args: string[]) {
  const [snapshotPath, planPath, sourcePath, destination, output] = args;
  if (!snapshotPath || !planPath || !sourcePath || !destination || !output)
    throw new Error("Missing native apply paths");
  try {
    const { project, documentId }: Snapshot = JSON.parse(
      readFileSync(snapshotPath, "utf8"),
    );
    const plan: NativePlan = JSON.parse(readFileSync(planPath, "utf8"));
    const result = applyNativePlan({
      project,
      documentId,
      bytes: readFileSync(sourcePath),
      plan,
      svg: true,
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
      error.cause.code === "NATIVE_ELECTRICAL_EQUIVALENCE_FAILED"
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
    applyFiles(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
