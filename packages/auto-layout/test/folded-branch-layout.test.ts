import { expect, it } from "vitest";
import { builtInSymbols, InMemorySymbolResolver } from "@icm/symbols";
import { placement, withPlacements } from "../src/geometry.js";
import {
  foldedBranchLayouts,
  preservesFoldedBranchContext,
} from "../src/folded-branch-layout.js";
import { circuit } from "./document-fixture.js";

const resolver = new InMemorySymbolResolver(builtInSymbols);

function placedFold() {
  const source = circuit(
    {
      leftLoad: "pmos",
      rightLoad: "pmos",
      leftFold: "pmos",
      rightFold: "pmos",
      leftReturn: "nmos",
      rightReturn: "nmos",
      plus: "pmos",
      minus: "pmos",
      tail: "pmos",
      inputPort: "port",
    },
    {
      positive: ["inputPort.P", "plus.G"],
      negative: ["minus.G"],
      shared: ["tail.D", "plus.S", "minus.S"],
      leftSense: ["plus.D", "leftReturn.S"],
      rightSense: ["minus.D", "rightReturn.S"],
      leftOut: ["leftFold.D", "leftReturn.D"],
      rightOut: ["rightFold.D", "rightReturn.D"],
      leftSupply: ["leftLoad.D", "leftFold.S"],
      rightSupply: ["rightLoad.D", "rightFold.S"],
      topBias: ["leftLoad.G", "rightLoad.G"],
      foldBias: ["leftFold.G", "rightFold.G"],
      returnBias: ["leftReturn.G", "rightReturn.G"],
    },
  );
  return withPlacements(
    source,
    new Map([
      ["leftLoad", placement(80, 140, "horizontal")],
      ["rightLoad", placement(180, 140)],
      ["leftFold", placement(80, 240, "horizontal")],
      ["rightFold", placement(180, 240)],
      ["leftReturn", placement(280, 340, "horizontal")],
      ["rightReturn", placement(380, 340)],
      ["plus", placement(260, 240)],
      ["minus", placement(400, 240, "horizontal")],
      ["tail", placement(320, 140)],
      ["inputPort", placement(220, 240)],
    ]),
  );
}

it("exchanges matched branch columns with the complete input stage, including its attached gate port", () => {
  const before = placedFold(),
    drafts = foldedBranchLayouts(before, resolver);
  expect(drafts).toHaveLength(1);
  const seats = drafts[0]!,
    after = withPlacements(before, seats);
  for (const i of before.instances) {
    const dx = ["plus", "minus", "tail", "inputPort"].includes(i.id)
      ? -200
      : i.id.includes("Return")
        ? 0
        : 200;
    const old = i.placement!;
    expect(seats.get(i.id)).toEqual({
      ...old,
      position: { x: old.position.x + dx, y: old.position.y },
    });
  }
  expect(preservesFoldedBranchContext(before, after, resolver, seats)).toBe(
    true,
  );
  expect(foldedBranchLayouts(after, resolver)).toEqual([]);
  const loosePort = withPlacements(
    after,
    new Map([["inputPort", placement(50, 250)]]),
  );
  expect(preservesFoldedBranchContext(before, loosePort, resolver, seats)).toBe(
    false,
  );
});

it("does not close unrelated parallel paths or exchange a displaced input pair", () => {
  const parallel = placedFold();
  parallel.nets
    .find((n) => n.id === "leftOut")!
    .terminals.push({ instanceId: "tail", pinName: "S" });
  expect(foldedBranchLayouts(parallel, resolver)).toEqual([]);
  const offCentre = withPlacements(
    placedFold(),
    new Map([["minus", placement(450, 240, "horizontal")]]),
  );
  expect(foldedBranchLayouts(offCentre, resolver)).toEqual([]);
});

it("skips a folded drain with another conduction terminal on a named fragment", () => {
  const doc = placedFold();
  doc.nets.push({
    id: "extension",
    terminals: [{ instanceId: "tail", pinName: "S" }],
  });
  for (const netId of ["leftOut", "extension"])
    doc.connectivityEvidence.push({
      id: "claim-" + netId,
      kind: "name-claim",
      netId,
      name: "output",
      scope: "local",
      owner: { kind: "net-label", annotationId: "label-" + netId },
    });
  expect(foldedBranchLayouts(doc, resolver)).toEqual([]);
});
