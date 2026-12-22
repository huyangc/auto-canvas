import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const panels = JSON.parse(
  readFileSync(new URL("../v2-gallery-v1.json", import.meta.url), "utf8"),
);

export function galleryPanel(name = "daily") {
  if (!Object.hasOwn(panels, name))
    throw new Error("Unknown Gallery panel: " + name);
  const entries = panels[name];
  return {
    fingerprint: sha(JSON.stringify(entries)),
    rows: entries.map(([id, size, strict, digest]) => ({
      id,
      size,
      strict,
      digest,
    })),
  };
}

function sha(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

// The lock covers all four artifacts. A matching file name alone cannot
// prove that the netlist was imported without the reference positions.
export function readGalleryPair(root, { id, digest }) {
  const read = (folder, ext) =>
    readFileSync(join(root, folder, id + "." + ext));
  const original = read("projects", "json");
  const svg = read("originals", "svg");
  const spice = read("netlists", "sp");
  const input = read("inputs", "json");
  assert.equal(
    sha(JSON.stringify([original, svg, spice, input].map(sha))),
    digest,
    "Gallery source changed: " + id,
  );
  return {
    original: original.toString(),
    input: input.toString(),
    spice: spice.toString(),
  };
}

// Exceptions (including output I/O errors) give no reference verdict.
// The panel separately rejects any failed evaluation.
export function referenceDrift(cases) {
  return cases
    .filter(
      (t) => typeof t.referenceOK === "boolean" && t.strict !== t.referenceOK,
    )
    .map((t) => t.id);
}
