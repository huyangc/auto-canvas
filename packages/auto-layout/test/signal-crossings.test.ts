import { createRoutePath } from "@icm/model";
import { builtInSymbols, InMemorySymbolResolver } from "@icm/symbols";
import { expect, it } from "vitest";
import { compareReadingProfiles } from "../src/reading-profile.js";
import { signalCrossings } from "../src/signal-crossings.js";
import { circuit } from "./document-fixture.js";

const resolver = new InMemorySymbolResolver(builtInSymbols);
it("measures the visible through-crossing across a split, ignores endpoint touches and flags oblique signal geometry", () => {
  const d = circuit({}, { A: [], B: [], C: [] });
  function wire(
    net: string,
    id: string,
    from: [number, number],
    to: [number, number],
  ) {
    const ends = [from, to].map(([x, y]) => {
      const junctionId = JSON.stringify([net, x, y]);
      if (!d.junctions.some((j) => j.id === junctionId))
        d.junctions.push({ id: junctionId, netId: net, position: { x, y } });
      return { kind: "junction" as const, junctionId };
    });
    d.routes.push(
      createRoutePath({
        id,
        netId: net,
        start: ends[0]!,
        end: ends[1]!,
        bends: [],
        modes: ["manual"],
      }),
    );
  }
  wire("A", "left", [-40, 0], [0, 0]);
  wire("B", "vertical", [0, -40], [0, 40]);
  expect(signalCrossings(d, resolver)).toBe(0);
  wire("A", "right", [0, 0], [40, 0]);
  wire("A", "overlap", [-20, 0], [20, 0]);
  expect(signalCrossings(d, resolver)).toBe(1);
  d.connectivityEvidence.push({
    id: "supply",
    kind: "name-claim",
    netId: "B",
    name: "VDD",
    scope: "global",
    powerDomain: "vdd",
    owner: { kind: "global-declaration", sourceNetId: "external-vdd" },
  });
  expect(signalCrossings(d, resolver)).toBe(0);
  wire("C", "oblique", [-20, -20], [10, 10]);
  expect(signalCrossings(d, resolver)).toBeNull();
  d.routes.pop();
  const bus = d.routes.find((route) => route.netId === "B")!;
  bus.members = ["B", "C"].map((netId) => ({
    id: netId,
    netId,
    startMemberId: netId,
    endMemberId: netId,
  }));
  expect(signalCrossings(d, resolver)).toBeNull();
});

it("leaves conflicting signals and structural tasks for the reader", () => {
  const baseline = {
    pairGrouping: { opportunities: 1, violations: 1 },
    branchTracing: { opportunities: 0, violations: 0 },
    signalCrossings: 2,
  };
  const grouped = {
    ...baseline,
    pairGrouping: { opportunities: 1, violations: 0 },
  };
  expect(compareReadingProfiles(baseline, grouped)).toBe("better");
  expect(compareReadingProfiles(grouped, baseline)).toBe("worse");
  expect(compareReadingProfiles(baseline, baseline)).toBe("equal");
  expect(
    compareReadingProfiles(baseline, { ...grouped, signalCrossings: 3 }),
  ).toBe("trade-off");
  expect(
    compareReadingProfiles(baseline, { ...grouped, signalCrossings: null }),
  ).toBe("insufficient");
  expect(
    compareReadingProfiles(baseline, {
      ...grouped,
      pairGrouping: { opportunities: 0, violations: 0 },
    }),
  ).toBe("insufficient");
});
