import { executeTransaction, type SchematicEdit } from "@icm/edit-engine";
import { createRoutePath, type SchematicDocument } from "@icm/model";
import { builtInSymbols, InMemorySymbolResolver } from "@icm/symbols";
import { expect, it } from "vitest";
import { placement } from "../src/geometry.js";
import { auditRouting } from "../src/routing-audit.js";
import { circuit } from "./document-fixture.js";

const resolver = new InMemorySymbolResolver(builtInSymbols);
type Wire = {
  id: string;
  netId: string;
  points: [number, number][];
  connectTo?: { instanceId: string; pinName: string };
};

function draw(document: SchematicDocument, ...wires: Wire[]) {
  const edits: SchematicEdit[] = [];
  const junctions = new Set<string>();
  for (const { id, netId, points, connectTo } of wires) {
    const junction = ([x, y]: [number, number]) => {
      const junctionId = `${netId}-${x}-${y}`;
      if (!junctions.has(junctionId)) {
        edits.push({
          kind: "add_junction",
          netId,
          junctionId,
          position: { x, y },
          createNet: true,
        });
        junctions.add(junctionId);
      }
      return { kind: "junction", junctionId } as const;
    };
    const start = junction(points[0]!);
    const end = junction(points.at(-1)!);
    if (connectTo)
      edits.push({
        kind: "connect_endpoints",
        from: start,
        to: { kind: "terminal", ...connectTo },
      });
    edits.push({
      kind: "set_route_path",
      route: createRoutePath({
        id,
        netId,
        start,
        end,
        bends: points.slice(1, -1).map(([x, y]) => ({ x, y })),
        modes: points.slice(1).map(() => "manual"),
      }),
    });
  }
  const committed = executeTransaction(
    document,
    {
      transactionId: "audit-wire-contacts",
      documentId: document.id,
      expectedRevision: document.revision,
      actor: { kind: "agent", id: "test" },
      edits,
    },
    { symbolResolver: resolver },
  );
  if (!committed.ok) throw Error(JSON.stringify(committed.diagnostics));
  return auditRouting(committed.document, resolver);
}

const horizontal: Wire = {
  id: "horizontal",
  netId: "A",
  points: [
    [-40, 0],
    [40, 0],
  ],
};

it("reports a different-Net bend inside a segment once for the two Routes", () => {
  const audit = draw(circuit({}, {}), horizontal, {
    id: "bent",
    netId: "B",
    points: [
      [-20, -20],
      [0, 0],
      [0, 20],
    ],
  });
  expect(audit.unsafeProblems).toEqual([
    "Routes horizontal/bent of different Nets touch",
  ]);
});

it("reports two Routes on different Nets whose bends share a position", () => {
  // Both segments end at Bends so the coincident vertex has no electrical Junction.
  const audit = draw(
    circuit({}, {}),
    {
      ...horizontal,
      points: [
        [-40, 0],
        [40, 0],
        [40, 20],
      ],
    },
    {
      id: "extension",
      netId: "B",
      points: [
        [40, -20],
        [40, 0],
        [80, 0],
      ],
    },
  );
  expect(audit.unsafeProblems).toEqual([
    "Routes horizontal/extension of different Nets touch",
  ]);
});

it("counts a proper orthogonal crossing", () => {
  const audit = draw(circuit({}, {}), horizontal, {
    id: "vertical",
    netId: "B",
    points: [
      [0, -20],
      [0, 20],
    ],
  });
  expect(audit.crossings).toBe(1);
  expect(audit.unsafeProblems).toEqual([]);
});

it("accepts three same-Net Routes meeting at a T junction", () => {
  const audit = draw(
    circuit({}, {}),
    horizontal,
    {
      id: "extension",
      netId: "A",
      points: [
        [40, 0],
        [80, 0],
      ],
    },
    {
      id: "branch",
      netId: "A",
      points: [
        [40, 0],
        [40, 40],
      ],
    },
  );
  expect(audit.unsafeProblems).toEqual([]);
});

function pinContact(netId: string, variant: string) {
  const document = circuit({ amp: "opamp" }, { A: ["amp.VDD"] });
  document.instances[0]!.placement = placement(0, 30);
  document.instances[0]!.symbolVariantId = variant;
  return draw(document, {
    ...horizontal,
    netId,
    ...(netId === "A"
      ? { connectTo: { instanceId: "amp", pinName: "VDD" } }
      : {}),
  });
}

it("reports a Route passing through another Net's visible pin", () => {
  expect(pinContact("B", "supply-pins").unsafeProblems).toEqual([
    "Route horizontal touches pin amp.VDD of another Net",
  ]);
});

it("accepts a Route passing through a visible pin of its own Net", () => {
  expect(pinContact("A", "supply-pins").unsafeProblems).toEqual([]);
});

it("accepts a Route passing over another Net's variant-hidden pin", () => {
  expect(pinContact("B", "signal-pins").unsafeProblems).toEqual([]);
});
