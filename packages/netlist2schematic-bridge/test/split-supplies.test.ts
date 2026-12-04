import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { parseProject } from "@icm/project-protocol";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { verifyVisibleSupplies } from "../src/visible-supplies.js";
import type { NativePlan } from "../src/native-plan.js";

function supplySplit() {
  const project = parseProject(
    readFileSync(
      new URL("./split-fixtures/two-filters.icproj.json", import.meta.url),
      "utf8",
    ),
  );
  const saved = project.documents[0]!;
  const source = structuredClone(saved);
  const first = source.nets.find((n) => n.id === "0-1")!;
  const second = source.nets.find((n) => n.id === "0-2")!;
  first.terminals.push(...second.terminals);
  source.nets = source.nets.filter((n) => n !== second);
  for (const item of [...source.routes, ...source.connectivityEvidence])
    if (item.netId === second.id) item.netId = first.id;
  const plan: Pick<NativePlan, "powerGeometry" | "powerPresentation"> = {
    powerGeometry: {
      [first.id]: {
        name: "0",
        scope: "global",
        terminals: first.terminals.map((t) => ({ kind: "terminal", ...t })),
      },
    },
    powerPresentation: { version: "native-supply-glyph-v1", glyphs: [] },
  };
  const resolver = createProjectSymbolResolver(project, builtInSymbols);
  return {
    saved,
    source,
    resolver,
    plan,
    verify: () => verifyVisibleSupplies(saved, resolver, plan, source),
  };
}

it("follows planned device and marker pins onto both ground conductors", () => {
  expect(supplySplit().verify().nets).toEqual(
    ["0-1", "0-2"].map((netId) => ({
      netId,
      name: "0",
      connected: true,
      physicalComponents: 1,
      namingOwners: 1,
    })),
  );
});

it.each(["foreign", "duplicate"])(
  "rejects %s membership of a planned terminal",
  (mode) => {
    const { saved, verify } = supplySplit();
    const ground = saved.nets.find((n) => n.id === "0-2")!;
    const pin = ground.terminals[0]!;
    if (mode === "foreign") ground.terminals.shift();
    saved.nets.find((n) => n.id === "MID-2")!.terminals.push(pin);
    expect(verify).toThrow("NATIVE_SUPPLY_TERMINAL_WRONG_NET");
  },
);

it("rejects a scope change on the conductor with a new ID", () => {
  const { saved, verify } = supplySplit();
  const claim = saved.connectivityEvidence.find((e) => e.netId === "0-2");
  if (claim?.kind !== "name-claim") throw new Error("Missing ground claim");
  claim.scope = "local";
  expect(verify).toThrow("NATIVE_SUPPLY_IDENTITY_CHANGED");
});

it("rejects an unwired supply marker on the second conductor", () => {
  const { saved, verify } = supplySplit();
  saved.routes = saved.routes.filter((r) => r.netId !== "0-2");
  expect(verify).toThrow("NATIVE_SUPPLY_CONNECTION_OPEN");
});

it("requires a visible owner on each split conductor even with one physical component", () => {
  const { saved, verify } = supplySplit();
  const claim = saved.connectivityEvidence.find((e) => e.netId === "0-2");
  if (claim?.kind !== "name-claim") throw new Error("Missing ground claim");
  claim.owner = { kind: "global-declaration", sourceNetId: "0-2" };
  saved.connectivityEvidence.push({
    id: "source-0-2",
    kind: "spice-source",
    netId: "0-2",
    sourceNetId: "0-2",
  });
  expect(verify).toThrow("NATIVE_SUPPLY_CONNECTION_OPEN");
});

it("refuses to pool separate source Logical Nets into one saved supply", () => {
  const { saved, resolver, plan } = supplySplit();
  const source = structuredClone(saved);
  const claim = source.connectivityEvidence.find((e) => e.netId === "0-2");
  if (claim?.kind !== "name-claim") throw new Error("Missing ground claim");
  claim.name = "AGND";
  for (const id of ["0-1", "0-2"]) {
    const net = saved.nets.find((n) => n.id === id)!;
    plan.powerGeometry[id] = {
      name: "0",
      scope: "global",
      terminals: net.terminals.map((t) => ({ kind: "terminal", ...t })),
    };
  }
  expect(() => verifyVisibleSupplies(saved, resolver, plan, source)).toThrow(
    "NATIVE_SUPPLY_IDENTITY_CHANGED",
  );
});
