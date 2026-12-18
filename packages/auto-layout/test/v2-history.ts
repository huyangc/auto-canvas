import { DocumentHistory } from "@icm/edit-engine";
import { expect } from "vitest";
import { planAutoLayout } from "../src/index.js";
import { loadDifferentialPairFixture } from "./corpus-fixture.js";

export function checkHistoryRoundTrip(evaluations: number) {
  const { document, resolver } = loadDifferentialPairFixture();
  const run1 = planAutoLayout(document, resolver, {
    engine: "v2",
    search: { seed: 42, evaluations },
  });
  const run2 = planAutoLayout(document, resolver, {
    engine: "v2",
    search: { seed: 42, evaluations },
  });
  expect(run1.edits).toEqual(run2.edits);

  const history = new DocumentHistory(document, { symbolResolver: resolver });
  const commit = history.transact({
    transactionId: "v2-history-test",
    documentId: document.id,
    expectedRevision: document.revision,
    actor: { kind: "agent", id: "v2-test" },
    edits: run1.edits,
  });
  expect(commit.ok).toBe(true);
  expect(history.canUndo).toBe(true);
  const afterApply = history.document;

  expect(
    history.transact({
      transactionId: "v2-history-undo",
      documentId: document.id,
      expectedRevision: history.document.revision,
      actor: { kind: "agent", id: "v2-test" },
      edits: [{ kind: "undo" }],
    }).ok,
  ).toBe(true);
  expect(history.document.instances).toEqual(document.instances);
  expect(history.document.routes).toEqual(document.routes);

  expect(
    history.transact({
      transactionId: "v2-history-redo",
      documentId: document.id,
      expectedRevision: history.document.revision,
      actor: { kind: "agent", id: "v2-test" },
      edits: [{ kind: "redo" }],
    }).ok,
  ).toBe(true);
  expect(history.document.instances).toEqual(afterApply.instances);
  expect(history.document.routes).toEqual(afterApply.routes);
}
