import { createEmptyProject } from "@icm/model";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { expect, it } from "vitest";
import {
  planAutoLayout,
  computeEnergyV2,
  checkGate0Integrity,
} from "../src/index.js";
import { replayEdits } from "../src/transaction.js";
import { circuit } from "./document-fixture.js";

const resolver = createProjectSymbolResolver(
  createEmptyProject("branches", "Branches"),
  builtInSymbols,
);
function ring(stages: number) {
  const symbols: Record<string, string> = {},
    nets: Record<string, string[]> = {};
  function wire(name: string, ...pins: string[]) {
    (nets[name] ??= []).push(...pins);
  }
  for (let i = 0; i < stages; i++) {
    const n = "n" + i,
      p = "p" + i;
    symbols[n] = "nmos";
    symbols[p] = "pmos";
    wire("GND", n + ".S");
    wire("VDD", p + ".S");
    wire("v" + i, n + ".G", p + ".G");
    wire("v" + ((i + 1) % stages), n + ".D", p + ".D");
  }
  return circuit(symbols, nets);
}

function packed(doc: ReturnType<typeof circuit>) {
  const plan = planAutoLayout(doc, resolver, {
    engine: "v2",
    search: { seed: 1, evaluations: 8 },
  });
  expect(
    plan.diagnostics.filter(
      (d) => d.severity === "error" || d.code === "AUTO_LAYOUT_V2_FALLBACK",
    ),
  ).toEqual([]);
  const tx = replayEdits(doc, resolver, plan.edits);
  if (!tx.ok) throw Error("invalid plan");
  expect(checkGate0Integrity(doc, tx.document, resolver).reasons).toEqual([]);
  return tx.document;
}

it("packs inverter branches without adding bends to the feedback loop", () => {
  const doc = ring(5);
  const before = structuredClone(doc);
  const drawing = packed(doc);
  const { details } = computeEnergyV2(drawing, resolver);
  expect(details.crossings).toBe(0);
  expect(details.visibleCorners).toBeLessThanOrEqual(20);
  expect(details.wireLength).toBeLessThan(1700);
  expect(doc).toEqual(before);
}, 15_000);
function annotatedRing(locked: boolean) {
  const d = ring(5);
  d.instances.forEach((part, i) => {
    part.placement = {
      position: { x: 50 + Math.floor(i / 2) * 65, y: i % 2 === 0 ? 100 : 40 },
      rotation: 0,
      mirror: "none",
    };
  });
  d.drafting = {
    objects: [
      {
        id: "note",
        kind: "text",
        anchor: { kind: "free", position: { x: 360, y: 110 } },
        locked,
        zIndex: 0,
        alignment: "middle",
        rotation: 0,
        content: { runs: [{ kind: "text", value: "Q" }] },
      },
    ],
  };
  return d;
}

it("carries a free note by the exact displacement of its branch", () => {
  const drawing = packed(annotatedRing(false));
  const owner = drawing.instances.find((i) => i.id === "n4")?.placement
    ?.position;
  if (!owner) throw Error("missing branch");
  expect(drawing.drafting?.objects[0]).toMatchObject({
    anchor: { kind: "free", position: { x: owner.x + 20, y: owner.y - 10 } },
    content: { runs: [{ kind: "text", value: "Q" }] },
  });
  expect(computeEnergyV2(drawing, resolver).details.wireLength).toBeLessThan(
    1700,
  );
}, 15_000);
it("keeps locked drafting stationary", () => {
  const doc = annotatedRing(true);
  const drawing = packed(doc);
  expect(drawing.drafting).toEqual(doc.drafting);
});
it("keeps the shunts of an RC ladder together when packing from the opposite end", () => {
  const d = circuit(
    {
      r0: "resistor",
      c0: "capacitor",
      r1: "resistor",
      c1: "capacitor",
      r2: "resistor",
      c2: "capacitor",
    },
    {
      v0: ["r0.1"],
      v1: ["r0.2", "c0.1", "r1.1"],
      ground: ["c0.2", "c1.2", "c2.2"],
      v2: ["r1.2", "c1.1", "r2.1"],
      v3: ["r2.2", "c2.1"],
    },
  );
  const final = packed(d);
  const { details } = computeEnergyV2(final, resolver);
  expect(details.crossings).toBe(0);
  expect(details.visibleCorners).toBeLessThanOrEqual(5);
  expect(details.wireLength).toBeLessThan(590);
}, 15_000);
it("carries a note attached between the two ends of a moving wire", () => {
  const d = ring(5);
  d.drafting = {
    objects: [
      {
        id: "note",
        kind: "text",
        anchor: { kind: "free", position: { x: 131, y: 95 } },
        locked: false,
        zIndex: 0,
        alignment: "middle",
        rotation: 0,
        content: { runs: [{ kind: "text", value: "Q" }] },
      },
    ],
  };
  const final = packed(d);
  expect(final.drafting?.objects[0]?.anchor).toEqual({
    kind: "free",
    position: { x: 121, y: 95 },
  });
  expect(computeEnergyV2(final, resolver).details.wireLength).toBeLessThan(
    1700,
  );
}, 15_000);
