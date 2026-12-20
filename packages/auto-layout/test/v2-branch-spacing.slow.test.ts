import { createEmptyProject } from "@icm/model";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { expect, it } from "vitest";
import { compileCircuitV2 } from "../src/v2/motif-compiler.js";
import {
  checkGate0Integrity,
  computeEnergyV2,
  planAutoLayout,
} from "../src/index.js";
import { replayEdits } from "../src/transaction.js";
import { feedback } from "../src/v2/topology-graph.js";
import { circuit } from "./document-fixture.js";

const resolver = createProjectSymbolResolver(
  createEmptyProject("branch", "Branch"),
  builtInSymbols,
);

it("shortens a reference column in a cascoded bank and replays the complete V2 drawing", () => {
  const doc = circuit(
    {
      diode: "nmos",
      feed: "pmos",
      top: "voltage-source",
      bottom: "ground",
      ref: "pmos",
      sink: "nmos",
      resistor: "resistor",
      set: "nmos",
      leg0: "nmos",
      load0: "pmos",
      cas0: "nmos",
      leg1: "nmos",
      load1: "pmos",
      cas1: "nmos",
    },
    {
      bias: ["diode.G", "diode.D", "feed.D", "sink.G", "leg0.G", "cas1.G"],
      rail: ["top.+", "feed.S", "ref.S", "resistor.1", "load0.S", "load1.S"],
      zero: [
        "diode.S",
        "bottom.0",
        "sink.S",
        "top.-",
        "set.S",
        "leg0.S",
        "leg1.S",
      ],
      control: ["feed.G", "ref.D", "ref.G", "sink.D", "load0.G", "load1.G"],
      setting: ["resistor.2", "set.G", "set.D", "cas0.G", "leg1.G"],
      node0: ["load0.D", "cas0.D"],
      via0: ["leg0.D", "cas0.S"],
      node1: ["load1.D", "cas1.D"],
      via1: ["leg1.D", "cas1.S"],
    },
  );
  const options = {
    engine: "v2",
    presentation: "netlist",
    search: { seed: 1, evaluations: 2 },
  } as const;
  const ir = compileCircuitV2(doc, resolver, options);
  if ("error" in ir) throw Error(ir.error.message);
  const result = planAutoLayout(doc, resolver, options);
  expect(
    result.diagnostics.filter(
      (d) => d.severity === "error" || d.code === "AUTO_LAYOUT_V2_FALLBACK",
    ),
  ).toEqual([]);
  const tx = replayEdits(doc, resolver, result.edits);
  if (!tx.ok) throw Error("Cannot replay the bank layout");
  const final = tx.document;
  expect(checkGate0Integrity(ir.presentedSource, final, resolver).ok).toBe(
    true,
  );
  const drawing = feedback(
    ir,
    {
      tag: "replay",
      placements: new Map(),
      proxyEnergy: 0,
      reservedLabelBoxes: [],
      addedMarkers: [],
    },
    final,
    resolver,
    () => false,
  );
  const upper = drawing?.parts.get("feed")?.pins.get("D");
  const lower = drawing?.parts.get("diode")?.pins.get("D");
  if (!upper || !lower) throw Error("Missing drain contacts");
  expect(upper.x).toBe(lower.x);
  expect(lower.y - upper.y).toBeGreaterThanOrEqual(2 * ir.grid);
  expect(lower.y - upper.y).toBeLessThan(12 * ir.grid);
  const score = computeEnergyV2(final, resolver).details;
  expect(score.visibleCorners).toBeLessThanOrEqual(12);
  expect(score.crossings).toBeLessThanOrEqual(5);
}, 30_000);
