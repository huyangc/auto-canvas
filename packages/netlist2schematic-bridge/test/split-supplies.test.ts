import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { parseProject, serializeProject } from "@icm/project-protocol";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { compileSnapshot, snapshotDocument } from "../src/index.js";
import { verifyAuthoredDivisions } from "../src/apply.js";
import { verifyVisibleSupplies } from "../src/visible-supplies.js";
import type { NativePlan } from "../src/native-plan.js";

function twoFilters() {
  const bytes = readFileSync(
    new URL("./split-fixtures/two-filters.icproj.json", import.meta.url),
  );
  return parseProject(bytes.toString("utf8"));
}

function supplySplit() {
  const project = twoFilters();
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
    project,
    verify: () => verifyVisibleSupplies(saved, resolver, plan, source, project),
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
  const { saved, resolver, plan, project } = supplySplit();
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
  expect(() =>
    verifyVisibleSupplies(saved, resolver, plan, source, project),
  ).toThrow("NATIVE_SUPPLY_IDENTITY_CHANGED");
});

it("rejects swapped capacitor pins on the two authored ground conductors", () => {
  const project = twoFilters();
  const source = project.documents[0]!;
  const saved = structuredClone(source);
  const powerGeometry: NativePlan["powerGeometry"] = {};
  for (const [id, capacitor] of [
    ["0-1", "C2"],
    ["0-2", "C1"],
  ] as const) {
    const net = saved.nets.find((n) => n.id === id)!;
    net.terminals.find((p) => p.pinName === "2")!.instanceId = capacitor;
    saved.routes.find((r) => r.netId === id)!.start = {
      kind: "terminal",
      instanceId: capacitor,
      pinName: "2",
    };
    // The submitted geometry also reports the swapped pins. Only the source
    // document records their original conductor membership.
    powerGeometry[id] = {
      name: "0",
      scope: "global",
      terminals: net.terminals.map((t) => ({ kind: "terminal", ...t })),
    };
  }
  const c1 = saved.instances.find((i) => i.id === "C1")!;
  const c2 = saved.instances.find((i) => i.id === "C2")!;
  [c1.placement, c2.placement] = [c2.placement!, c1.placement!];
  const resolver = createProjectSymbolResolver(project, builtInSymbols);
  expect(() =>
    verifyVisibleSupplies(
      saved,
      resolver,
      {
        powerGeometry,
        powerPresentation: { version: "native-supply-glyph-v1", glyphs: [] },
      },
      source,
      project,
    ),
  ).toThrow("NATIVE_SUPPLY_TERMINAL_WRONG_NET");
});

it("assigns separate low-rail aliases to a same-named group without a power domain", () => {
  const project = twoFilters();
  const doc = project.documents[0]!;
  for (const claim of doc.connectivityEvidence)
    if (claim.kind === "name-claim" && claim.name === "MID") claim.name = "gnd";
  const snapshot = snapshotDocument(
    project,
    doc.id,
    Buffer.from(serializeProject(project)),
  );
  expect(snapshot.logicalNets.find((g) => g.name === "gnd")).toMatchObject({
    scope: "global",
    powerDomain: "none",
    baseNetIds: ["MID-1", "MID-2"],
  });
  // The other ground group already occupies 0 and vss.
  expect(compileSnapshot(snapshot).net_names).toMatchObject({
    "MID-1": "gnd",
    "MID-2": "vss!",
  });
});

it("preserves draft membership across separate named ground conductors", () => {
  const { source, saved } = supplySplit();
  expect(() =>
    verifyAuthoredDivisions(source, saved, { preserveMembership: true }),
  ).not.toThrow();
});

it("keeps authored signal divisions: a split passes, a pin swap is refused", () => {
  const source = twoFilters().documents[0]!;
  expect(() =>
    verifyAuthoredDivisions(source, structuredClone(source)),
  ).not.toThrow();

  // One source conductor divided into two saved conductors is allowed.
  const split = structuredClone(source);
  const mid = split.nets.find((n) => n.id === "MID-1")!;
  split.nets.push({ ...mid, id: "MID-1b", terminals: mid.terminals.splice(1) });
  expect(() => verifyAuthoredDivisions(source, split)).not.toThrow();
  expect(() =>
    verifyAuthoredDivisions(source, split, { preserveMembership: true }),
  ).toThrow("NATIVE_AUTHORED_DIVISION_CHANGED");

  // Exchanging the capacitors' pin 1 keeps every Logical Net but mixes two
  // authored conductors on each saved one.
  const swapped = structuredClone(source);
  const pins = ["MID-1", "MID-2"].map((id) =>
    swapped.nets
      .find((n) => n.id === id)!
      .terminals.find((t) => /^C/u.test(t.instanceId))!,
  );
  [pins[0]!.instanceId, pins[1]!.instanceId] = [
    pins[1]!.instanceId,
    pins[0]!.instanceId,
  ];
  expect(() => verifyAuthoredDivisions(source, swapped)).toThrow(
    "NATIVE_AUTHORED_DIVISION_CHANGED",
  );
});
