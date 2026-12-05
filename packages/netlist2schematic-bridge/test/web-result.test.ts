import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { executeTransaction } from "@icm/edit-engine";
import { parseProject, serializeProject } from "@icm/project-protocol";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import {
  applyNativePlan,
  browserResult,
  type NativePlan,
} from "../src/index.js";

function fixture(draft: boolean) {
  const dir = join(
    import.meta.dirname,
    draft ? "draft-fixtures" : "fixtures",
    "native-rc-filters",
  );
  const read = (file: string) => readFileSync(join(dir, file), "utf8");
  const bytes = Buffer.from(read("project.icproj.json"));
  const project = parseProject(bytes.toString());
  const plan: NativePlan = JSON.parse(
    read(draft ? "native-plan.json" : "native-plan.json.golden"),
  );
  const options = {
    project,
    bytes,
    documentId: plan.documentId,
    plan,
    allowDraft: draft,
  };
  if (!draft)
    return {
      ...options,
      validation: JSON.parse(read("native-validation.json.golden")),
      expected: parseProject(read("layout.icproj.json.golden")),
    };
  const applied = applyNativePlan({ ...options, svg: false });
  return { ...options, validation: applied.report, expected: applied.project };
}

it.each([false, true])(
  "applies the exact combined RC drawing in one browser transaction (draft=%s)",
  (draft) => {
    const input = fixture(draft);
    const item = browserResult(input);
    const doc = input.project.documents.find((d) => d.id === item.documentId)!;
    const tx = executeTransaction(
      doc,
      {
        transactionId: "editor",
        documentId: doc.id,
        expectedRevision: doc.revision,
        actor: { kind: "agent", id: "test" },
        edits: item.result.edits,
      },
      {
        symbolResolver: createProjectSymbolResolver(
          input.project,
          builtInSymbols,
        ),
        externalSubcircuitDefinitions:
          input.project.externalSubcircuitDefinitions,
      },
    );
    expect(tx.ok).toBe(true);
    if (!tx.ok) throw Error(tx.error.message);
    // Native marker seating can use further revisions. The editor commits once.
    const expected = input.expected.documents.find((d) => d.id === doc.id)!;
    const saved = parseProject(
      serializeProject({
        ...input.project,
        documents: input.project.documents.map((d) =>
          d.id === doc.id ? tx.document : d,
        ),
      }),
    );
    expect(saved.documents.find((d) => d.id === doc.id)).toEqual({
      ...expected,
      revision: doc.revision + 1,
    });
    expect(item.resultKind).toBe(draft ? "editable_draft" : "complete");
    if (draft) {
      expect(item.result.diagnostics).toMatchObject([
        {
          severity: "warning",
          code: "NETLIST2SCHEMATIC_EDITABLE_DRAFT",
          rule: "manual-routing",
          message: expect.stringContaining("2 joins remain"),
        },
      ]);
      expect(() => browserResult({ ...input, allowDraft: false })).toThrow(
        "EDITABLE_DRAFT_POLICY_REQUIRED",
      );
    } else expect(item.result.diagnostics).toEqual([]);
  },
);

it("refuses stale input, changed instances and oversized combined transactions", () => {
  const input = fixture(false);
  const changed = structuredClone(input.project);
  changed.documents[0]!.revision++;
  expect(() => browserResult({ ...input, project: changed })).toThrow(
    "STALE_OR_UNVERIFIED_WEB_PLAN",
  );
  // A presented plan still belongs to the browser revision that produced
  // its pre-pass. Its own hash and native revision can both remain valid.
  expect(() =>
    browserResult({
      ...input,
      project: changed,
      presentation: { document: input.project.documents[0]!, edits: [] },
    }),
  ).toThrow("STALE_OR_UNVERIFIED_WEB_PLAN");
  const expected = structuredClone(input.expected);
  expected.documents[0]!.instances.pop();
  expect(() => browserResult({ ...input, expected })).toThrow(
    "WEB_INSTANCE_SET_CHANGED",
  );
  expect(() =>
    browserResult({
      ...input,
      plan: { ...input.plan, edits: Array(1025).fill(input.plan.edits[0]) },
    }),
  ).toThrow("exceeds 1024");
});
