import { describe, expect, it } from "vitest";
import { createEmptyDocument } from "@icm/model";
import { builtInSymbols, InMemorySymbolResolver } from "@icm/symbols";
import { executeTransaction } from "./transaction.js";

const resolver = new InMemorySymbolResolver(builtInSymbols);

describe("drawingOrder transaction reconciliation", () => {
  it("appends added instances and prunes deleted instances when drawingOrder is explicit", () => {
    const doc = createEmptyDocument("doc-order", "Order");
    doc.drawingOrder = [{ kind: "electrical" }, { kind: "circuit-marks" }];

    const added = executeTransaction(
      doc,
      {
        transactionId: "tx-add",
        documentId: doc.id,
        expectedRevision: doc.revision,
        actor: { kind: "human", id: "test" },
        edits: [
          {
            kind: "add_instance",
            instance: {
              id: "r1",
              symbolId: "resistor",
              reference: "R1",
              placement: {
                position: { x: 100, y: 100 },
                rotation: 0,
                mirror: "none",
              },
            },
          },
        ],
      },
      { symbolResolver: resolver },
    );
    expect(added.ok).toBe(true);
    if (!added.ok) return;
    expect(added.document.drawingOrder).toEqual([
      { kind: "electrical" },
      { kind: "circuit-marks" },
      { kind: "instance", id: "r1" },
    ]);

    const removed = executeTransaction(
      added.document,
      {
        transactionId: "tx-del",
        documentId: added.document.id,
        expectedRevision: added.document.revision,
        actor: { kind: "human", id: "test" },
        edits: [{ kind: "remove_instance", instanceId: "r1" }],
      },
      { symbolResolver: resolver },
    );
    expect(removed.ok).toBe(true);
    if (!removed.ok) return;
    expect(removed.document.drawingOrder).toEqual([
      { kind: "electrical" },
      { kind: "circuit-marks" },
    ]);
  });
});
