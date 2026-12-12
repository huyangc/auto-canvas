import { createRoutePath } from "@icm/model";
import { builtInSymbols, InMemorySymbolResolver } from "@icm/symbols";
import { expect, it } from "vitest";
import { signalTrackCandidates } from "../src/track-candidates.js";
import { circuit } from "./document-fixture.js";

it("bounds scoring before previewing a large set of disjoint doglegs", () => {
  const resolver = new InMemorySymbolResolver(builtInSymbols);
  const doc = circuit({}, {});
  doc.presentation.grid = 10;
  const count = 100;
  for (let i = 0; i < count; i++) {
    const x = i * 300,
      netId = "n" + i;
    doc.nets.push({ id: netId, terminals: [] });
    doc.junctions.push(
      { id: "a" + i, netId, position: { x, y: 0 } },
      { id: "b" + i, netId, position: { x: x + 30, y: 20 } },
    );
    doc.routes.push(
      createRoutePath({
        id: "w" + i,
        netId,
        start: { kind: "junction", junctionId: "a" + i },
        end: { kind: "junction", junctionId: "b" + i },
        bends: [
          { x: x + 100, y: 0 },
          { x: x + 100, y: 20 },
        ],
        modes: ["manual", "manual", "manual"],
      }),
    );
  }
  // Every trial scores three legs against three segments on each other net.
  // Count cancellation polls to detect unbounded enumeration, independent
  // of the speed of the test machine.
  let polls = 0;
  const plans = signalTrackCandidates(doc, doc, resolver, () => {
    polls++;
    return false;
  });
  expect(plans.length).toBeGreaterThan(0);
  expect(plans.length).toBeLessThan(count * 4);
  expect(polls).toBeLessThanOrEqual(
    count + 1 + Math.floor(4_000_000 / (9 * (count - 1))),
  );
  expect(plans).toEqual(signalTrackCandidates(doc, doc, resolver, () => false));
});
