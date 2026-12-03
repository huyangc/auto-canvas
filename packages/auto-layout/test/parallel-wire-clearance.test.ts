import { createRoutePath, type Point } from "@icm/model";
import { builtInSymbols, InMemorySymbolResolver } from "@icm/symbols";
import { expect, it } from "vitest";
import { parallelWireClearance } from "../src/parallel-wire-clearance.js";
import { circuit } from "./document-fixture.js";

const resolver = new InMemorySymbolResolver(builtInSymbols);
function sheet(vertical = false) {
  const doc = circuit({}, { drive: [], sense: [] });
  const point = (x: number, y: number): Point =>
    vertical ? { x: -y, y: x } : { x, y };
  const junction = (id: string, netId: string, x: number, y: number) => {
    doc.junctions.push({ id, netId, position: point(x, y) });
    return { kind: "junction" as const, junctionId: id };
  };
  const trunk = createRoutePath({
    id: "bypass",
    netId: "drive",
    start: junction("u", "drive", 0, 40),
    end: junction("v", "drive", 80, 40),
    bends: [point(0, 0), point(80, 0)],
    modes: ["manual", "manual", "manual"],
  });
  const near = createRoutePath({
    id: "measurement",
    netId: "sense",
    start: junction("w", "sense", 20, 10),
    end: junction("z", "sense", 60, 10),
    bends: [],
    modes: ["manual"],
  });
  doc.routes = [trunk, near];
  return { doc, near, point, junction };
}

it("merges split and overlapping runs of a logical net and measures fractional spacing", () => {
  const { doc, near, point, junction } = sheet();
  doc.junctions.find((j) => j.id === "w")!.position = point(20, 5);
  doc.junctions.find((j) => j.id === "z")!.position = point(60, 5);
  doc.routes[1] = createRoutePath({
    id: near.id,
    netId: "sense",
    start: near.start,
    end: { kind: "junction", junctionId: "z" },
    bends: [point(40, 5)],
    modes: ["manual", "manual"],
  });
  doc.nets.push({ id: "alias", terminals: [] });
  for (const netId of ["sense", "alias"])
    doc.connectivityEvidence.push({
      kind: "name-claim",
      id: "claim-" + netId,
      netId,
      name: "one-signal",
      scope: "local",
      owner: { kind: "net-label", annotationId: "caption-" + netId },
    });
  doc.routes.push(
    createRoutePath({
      id: "overlap",
      netId: "alias",
      start: junction("m", "alias", 30, 5),
      end: junction("n", "alias", 50, 5),
      bends: [],
      modes: ["manual"],
    }),
  );
  expect(parallelWireClearance(doc, resolver)).toEqual({
    minimumGapGrid: 0.5,
    closeOverlapGrid: 4,
    shortfallGrid2: 6,
  });
});
