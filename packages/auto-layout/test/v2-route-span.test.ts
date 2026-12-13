import {
  checkGate0Integrity,
  computeEnergyV2,
  planAutoLayoutV2,
} from "../src/index.js";
import { replayEdits } from "../src/transaction.js";
import { createEmptyProject } from "@icm/model";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { expect, it } from "vitest";
import { circuit } from "./document-fixture.js";
import { compileCircuitV2 } from "../src/v2/motif-compiler.js";
import { spanAlternativesV2 } from "../src/v2/route-span.js";
import type { PlacementCandidateV2 } from "../src/v2/types.js";

const resolver = createProjectSymbolResolver(
  createEmptyProject("span", "Span"),
  builtInSymbols,
);
const options = { search: { seed: 1, evaluations: 8 } };
function ladder() {
  const doc = circuit(
    { a: "resistor", b: "resistor", c: "resistor", d: "resistor" },
    {
      n1: ["a.2", "b.1"],
      n2: ["b.2", "c.1"],
      n3: ["c.2", "d.1"],
    },
  );
  const ir = compileCircuitV2(doc, resolver, options);
  if ("error" in ir) throw Error(ir.error.message);
  const candidate: PlacementCandidateV2 = {
    placements: new Map(
      doc.instances.map(({ id }, i) => [
        id,
        {
          rotation: 0,
          mirror: "none",
          position: { x: 300 * i, y: 100 * (i % 2) },
        },
      ]),
    ),
    addedMarkers: [],
    reservedLabelBoxes: [],
    proxyEnergy: 0,
    tag: "ladder",
  };
  return { ir, candidate };
}

it("pulls separated terminals together without mutating the routed seed", () => {
  const { ir, candidate } = ladder();
  const before = structuredClone(candidate);
  const choices = [...spanAlternativesV2(ir, candidate, 4, () => false)];
  expect(choices.length).toBeGreaterThan(0);
  expect(choices.length).toBeLessThanOrEqual(4);
  expect(
    choices.some((c) =>
      [...c.placements].some(
        ([id, p]) => p.position.x !== candidate.placements.get(id)?.position.x,
      ),
    ),
  ).toBe(true);
  expect(candidate).toEqual(before);
  expect([...spanAlternativesV2(ir, candidate, 4, () => false)]).toEqual(
    choices,
  );
});

it("does not search with an exhausted budget or after cancellation", () => {
  const { ir, candidate } = ladder();
  expect([...spanAlternativesV2(ir, candidate, 0, () => false)]).toEqual([]);
  expect([...spanAlternativesV2(ir, candidate, 4, () => true)]).toEqual([]);
});

it("shortens a series of inverter stages and preserves the replayed connections", () => {
  const symbols: Record<string, string> = {},
    nets: Record<string, string[]> = {};
  const wire = (name: string, ...pins: string[]) => {
    (nets[name] ??= []).push(...pins);
  };
  for (let i = 0; i < 6; i++) {
    const n = "n" + i,
      p = "p" + i;
    symbols[n] = "nmos";
    symbols[p] = "pmos";
    wire("GND", n + ".S");
    wire("VDD", p + ".S");
    wire("v" + i, n + ".G", p + ".G");
    wire("v" + (i + 1), n + ".D", p + ".D");
  }
  const doc = circuit(symbols, nets);
  const plan = planAutoLayoutV2(doc, resolver, options);
  const tx = replayEdits(doc, resolver, plan.edits);
  expect(plan.edits.length).toBeGreaterThan(0);
  if (!tx.ok) throw Error("preview failed");
  expect(checkGate0Integrity(doc, tx.document, resolver).reasons).toEqual([]);
  const { details } = computeEnergyV2(tx.document, resolver);
  expect(details.crossings).toBe(0);
  expect(details.visibleCorners).toBeLessThanOrEqual(24);
  expect(details.wireLength).toBeLessThan(1170);
});

it("stops between translation trials and leaves a fixed instance untouched", () => {
  const { ir, candidate } = ladder();
  const fixed = ir.instances.get("a");
  if (!fixed) throw Error("missing resistor");
  const instances = new Map(ir.instances);
  instances.set("a", { ...fixed, fixed: true });
  const input = { ...ir, instances };
  const abort = new AbortController();
  const stream = spanAlternativesV2(
    input,
    candidate,
    4,
    () => abort.signal.aborted,
  );
  function firstMove() {
    const step = stream.next();
    if (step.done) throw Error("missing alternative");
    return step.value;
  }
  const first = firstMove();
  expect(first.placements.get("a")).toEqual(candidate.placements.get("a"));
  abort.abort();
  expect(stream.next().done).toBe(true);
  expect([...spanAlternativesV2(input, candidate, 1, () => false)]).toEqual([
    first,
  ]);
});
