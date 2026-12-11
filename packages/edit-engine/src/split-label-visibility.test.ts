import { endpointKey, isVisibleEndpoint } from "@icm/derived";
import { createEmptyDocument, createRoutePath } from "@icm/model";
import { builtInSymbols, InMemorySymbolResolver } from "@icm/symbols";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { executeTransaction } from "./transaction.js";

vi.mock("@icm/derived", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@icm/derived")>();
  return { ...actual, isVisibleEndpoint: vi.fn(actual.isVisibleEndpoint) };
});

const resolver = new InMemorySymbolResolver(builtInSymbols);
const visibility = vi.mocked(isVisibleEndpoint);

function splitBiasRail(hosts: string[], includeBodies: boolean) {
  const document = createEmptyDocument("main", "Main");
  for (const [index, id] of ["M1", "M2"].entries()) {
    document.instances.push({
      id,
      symbolId: "nmos",
      symbolVariantId: "textbook-3terminal",
      placement: {
        position: { x: index * 100, y: 0 },
        rotation: 0,
        mirror: "none",
      },
    });
  }
  const start = { kind: "terminal", instanceId: "M1", pinName: "D" } as const;
  const end = { kind: "terminal", instanceId: "M2", pinName: "D" } as const;
  document.nets.push({
    id: "rail",
    terminals: [
      { instanceId: start.instanceId, pinName: start.pinName },
      { instanceId: end.instanceId, pinName: end.pinName },
      ...(includeBodies
        ? hosts.map((instanceId) => ({ instanceId, pinName: "B" }))
        : []),
    ],
  });
  document.routes.push(
    createRoutePath({
      id: "drain-wire",
      netId: "rail",
      start,
      end,
      bends: [],
      modes: ["manual"],
    }),
  );
  for (const objectId of hosts) {
    const annotationId = `label-${objectId}`;
    document.annotations.push({
      id: annotationId,
      kind: "net-label",
      netId: "rail",
      binding: { kind: "net-name", netId: "rail" },
      anchor: {
        kind: "object",
        objectId,
        localOffset: { x: 0, y: -30 },
        fallbackPosition: { x: 0, y: -30 },
      },
      alignment: "start",
      rotation: 0,
      locked: false,
    });
    document.connectivityEvidence.push({
      id: `claim-${objectId}`,
      kind: "name-claim",
      netId: "rail",
      name: "BIAS",
      scope: "local",
      owner: { kind: "net-label", annotationId },
    });
  }

  const result = executeTransaction(
    document,
    {
      transactionId: "split",
      documentId: document.id,
      expectedRevision: document.revision,
      actor: { kind: "human", id: "test" },
      edits: [{ kind: "cut_connection", routeId: "drain-wire" }],
    },
    { symbolResolver: resolver },
  );
  if (!result.ok) throw new Error(result.error.message);
  const drainNet = (instanceId: string) =>
    result.document.nets.find((net) =>
      net.terminals.some(
        (t) => t.instanceId === instanceId && t.pinName === "D",
      ),
    )?.id;
  const endNet = drainNet("M2");
  expect(drainNet("M1")).toBe("rail");
  expect(endNet).toBeDefined();
  expect(endNet).not.toBe("rail");
}

describe("split-label visibility scan", () => {
  beforeEach(() => {
    visibility.mockClear();
  });

  it("shares the pre-split Logical Nets across visibility checks", () => {
    splitBiasRail(["M1", "M2"], true);

    const calls = visibility.mock.calls;
    expect(calls.map(([, , endpoint]) => endpointKey(endpoint)).sort()).toEqual(
      ["terminal:M1:B", "terminal:M1:D", "terminal:M2:B", "terminal:M2:D"],
    );
    const lookup = calls[0]?.[3];
    expect(lookup?.logicalNetResolution?.byBaseNetId.has("rail")).toBe(true);
    for (const [, , , callLookup] of calls) expect(callLookup).toBe(lookup);
  });

  it("skips visibility checks for a single-pin label host", () => {
    splitBiasRail(["M1"], false);

    expect(visibility).not.toHaveBeenCalled();
  });
});
