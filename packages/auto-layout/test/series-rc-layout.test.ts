import { executeTransaction } from "@icm/edit-engine";
import { parseProject, serializeProject } from "@icm/project-protocol";
import {
  createEmptyProject,
  createRoutePath,
  equalJsonValue,
} from "@icm/model";
import { builtInSymbols, InMemorySymbolResolver } from "@icm/symbols";
import { describe, expect, it } from "vitest";
import { placement, withPlacements } from "../src/geometry.js";
import {
  hasMatchedRcReference,
  preservesReadableRcBranches,
  preservesSeriesRcContext,
  seriesRcAlignment,
  seriesRcPlacements,
} from "../src/series-rc-layout.js";
import { defaultLayoutSearch, planAutoLayout } from "../src/index.js";
import { seriesRcReading } from "../src/series-rc-reading.js";
import { equivalentTerminals } from "../src/transaction.js";
import { circuit } from "./document-fixture.js";
import { classifyNets } from "../src/net-roles.js";
import { resolvedSymmetry } from "../src/symmetry.js";

const resolver = new InMemorySymbolResolver(builtInSymbols);
function amplifierBranch() {
  const doc = circuit(
    { a: "nmos", r: "resistor", c: "capacitor", b: "nmos" },
    { left: ["a.D", "r.1"], junction: ["r.2", "c.1"], right: ["c.2", "b.D"] },
  );
  for (const [index, i] of doc.instances.entries())
    i.placement = placement(120 * index, 100);
  return doc;
}
const end = (instanceId: string, pinName: string) => ({
  kind: "terminal" as const,
  instanceId,
  pinName,
});
describe("series RC placement", () => {
  it("reserves neighboring seats, and counts the pair only when its inner wire runs straight", () => {
    const source = amplifierBranch();
    source.instances.push({
      id: "port",
      symbolId: "port",
      placement: placement(80, -200),
    });
    const candidates = seriesRcPlacements(source, resolver);
    expect(candidates.length).toBeGreaterThan(0);
    expect(candidates.length).toBeLessThanOrEqual(3);
    expect(seriesRcAlignment(source, resolver)).toEqual({
      opportunities: 1,
      aligned: 0,
    });
    for (const poses of candidates) {
      expect(poses.get("port")).toEqual(placement(80, -200));
      expect(poses.get("a")).toEqual(source.instances[0]!.placement);
      expect(poses.get("b")).toEqual(source.instances[3]!.placement);
      const doc = withPlacements(source, poses);
      expect(seriesRcAlignment(doc, resolver).aligned).toBe(0);
      const route = {
        id: "wire",
        netId: "junction",
        start: end("r", "2"),
        end: end("c", "1"),
      };
      doc.routes = [
        createRoutePath({ ...route, bends: [], modes: ["manual"] }),
      ];
      expect(seriesRcAlignment(doc, resolver).aligned).toBe(1);
      expect(seriesRcPlacements(doc, resolver)).toEqual([]);
      const r = poses.get("r")!.position,
        c = poses.get("c")!.position;
      doc.routes = [
        createRoutePath({
          ...route,
          bends: [
            { x: r.x, y: r.y - 60 },
            { x: c.x, y: c.y - 60 },
          ],
          modes: ["manual", "manual", "manual"],
        }),
      ];
      expect(seriesRcAlignment(doc, resolver).aligned).toBe(0);
      expect(seriesRcPlacements(doc, resolver).length).toBeGreaterThan(0);
    }
  });

  it.each(["distinct nets", "shared outer net", "bus member"] as const)(
    "finds external hosts on named fragments with %s",
    (scenario) => {
      const source = amplifierBranch();
      const unsplit = seriesRcPlacements(source, resolver);
      for (const side of ["left", "right"]) {
        const net = source.nets.find((n) => n.id === side)!;
        const hostId = side === "left" ? "a" : "b";
        const host = net.terminals.find((t) => t.instanceId === hostId)!;
        net.terminals = net.terminals.filter((t) => t !== host);
        if (scenario === "bus member" && side === "left") host.memberId = "bit";
        const remote = side + "-host";
        source.nets.push({ id: remote, terminals: [host] });
        for (const netId of [side, remote])
          source.connectivityEvidence.push({
            id: "claim-" + netId,
            kind: "name-claim",
            netId,
            name: scenario === "shared outer net" ? "shared" : side,
            scope: "local",
            owner: { kind: "net-label", annotationId: "label-" + netId },
          });
      }
      if (scenario === "distinct nets") {
        expect(unsplit.length).toBeGreaterThan(0);
        expect(seriesRcAlignment(source, resolver)).toEqual({
          opportunities: 1,
          aligned: 0,
        });
        expect(seriesRcPlacements(source, resolver)).toEqual(unsplit);
      } else {
        expect(seriesRcAlignment(source, resolver).opportunities).toBe(0);
        expect(seriesRcPlacements(source, resolver)).toEqual([]);
      }
    },
  );
  it.each([
    "load",
    "port",
    "formal port",
    "named alias",
    "named bus lane",
    "parallel",
    "competing branch",
    "bus member",
  ] as const)("leaves the junction alone for a %s", (scenario) => {
    const doc = amplifierBranch(),
      junction = doc.nets[1]!;
    if (scenario === "load")
      junction.terminals.push({ instanceId: "a", pinName: "G" });
    if (scenario === "port") {
      doc.instances.push({
        id: "port",
        symbolId: "vdd-port",
        placement: placement(30, 30),
      });
      junction.terminals.push({ instanceId: "port", pinName: "P" });
    }
    if (scenario === "formal port")
      doc.netlist = {
        name: "amplifier",
        formalParameters: [],
        terminals: [
          {
            id: "ifc",
            name: "feedback",
            netId: junction.id,
            direction: "input",
            interfaceInstanceIds: [],
            interfaceAnnotationId: "pin",
          },
        ],
      };
    if (scenario === "named alias") {
      doc.nets.push({
        id: "labelled",
        terminals: [{ instanceId: "b", pinName: "S" }],
      });
      for (const netId of [junction.id, "labelled"])
        doc.connectivityEvidence.push({
          id: netId,
          kind: "name-claim",
          netId,
          name: "feedback",
          scope: "local",
          owner: { kind: "net-label", annotationId: "label-" + netId },
        });
    }
    if (scenario === "named bus lane")
      doc.connectivityEvidence.push({
        id: "bus-label",
        kind: "name-claim",
        netId: "left",
        name: "sense[1:0]",
        scope: "local",
        owner: { kind: "net-label", annotationId: "label" },
        signal: {
          expression: "sense[1:0]",
          members: [
            { id: "one", name: "sense[1]", netId: "left" },
            { id: "zero", name: "sense[0]", netId: junction.id },
          ],
        },
      });
    if (scenario === "parallel")
      doc.nets[0]!.terminals.push(...doc.nets.pop()!.terminals);
    if (scenario === "competing branch") {
      doc.instances.push({
        id: "extraR",
        symbolId: "resistor",
        placement: placement(210, 300),
      });
      doc.nets[2]!.terminals = [
        { instanceId: "c", pinName: "2" },
        { instanceId: "extraR", pinName: "1" },
      ];
      doc.nets.push({
        id: "extra",
        terminals: [
          { instanceId: "extraR", pinName: "2" },
          { instanceId: "b", pinName: "D" },
        ],
      });
    }
    if (scenario === "bus member") junction.terminals[0]!.memberId = "bit";
    expect(seriesRcAlignment(doc, resolver)).toEqual({
      opportunities: 0,
      aligned: 0,
    });
    expect(seriesRcPlacements(doc, resolver)).toEqual([]);
  });
});

it("permits a translated drawing but preserves the neighboring transistor seats", () => {
  const source = amplifierBranch();
  source.instances.push({
    id: "p",
    symbolId: "port",
    placement: placement(300, -300),
  });
  const target = seriesRcPlacements(source, resolver)[0]!;
  const after = withPlacements(
    source,
    new Map(
      [...target].map(([id, p]) => [
        id,
        { ...p, position: { x: p.position.x + 70, y: p.position.y - 30 } },
      ]),
    ),
  );
  expect(preservesSeriesRcContext(source, after, resolver, target)).toBe(true);
  const marker = after.instances.find((i) => i.id === "p")!;
  marker.placement!.rotation = 180;
  expect(preservesSeriesRcContext(source, after, resolver, target)).toBe(false);
  marker.placement!.rotation = 0;
  marker.placement!.position.y += 10;
  expect(preservesSeriesRcContext(source, after, resolver, target)).toBe(false);
  marker.placement!.position.y -= 10;
  after.instances.find((i) => i.id === "b")!.placement!.position.x += 10;
  expect(preservesSeriesRcContext(source, after, resolver, target)).toBe(false);
  target.set(
    "b",
    placement(source.instances[3]!.placement!.position.x + 10, 100),
  );
  expect(preservesSeriesRcContext(source, after, resolver, target)).toBe(false);
});

function differentialCompensation() {
  const source = circuit(
    {
      a: "nmos",
      b: "nmos",
      t: "current-source",
      rl: "resistor",
      rr: "resistor",
      cl: "capacitor",
      cr: "capacitor",
      g: "ground",
    },
    {
      tail: ["a.S", "b.S", "t.+"],
      ga: ["a.G", "cl.2"],
      gb: ["b.G", "cr.2"],
      da: ["a.D", "rl.1"],
      db: ["b.D", "rr.1"],
      left: ["rl.2", "cl.1"],
      right: ["rr.2", "cr.1"],
      gnd: ["t.-", "g.0"],
    },
  );
  for (const [i, device] of source.instances.entries())
    device.placement = placement(i * 100, 100);
  return source;
}

it("places two poor matched RCs about the transistor reflection, with a clear shelf for both", () => {
  const before = withPlacements(
    differentialCompensation(),
    new Map([
      ["a", placement(50, 300)],
      ["b", placement(250, 300, "horizontal")],
      ["t", placement(150, 450)],
      ["g", placement(150, 600)],
      ["rl", placement(50, 100)],
      ["rr", placement(250, 100)],
      ["cl", placement(-20, 100)],
      ["cr", placement(320, 100)],
    ]),
  );
  const blocker = {
    id: "block",
    symbolId: "resistor",
    placement: placement(10, 100),
  };
  before.instances.push(blocker);
  // With the obstacle moved off the shelf, all three alternative rows fit.
  const clear = withPlacements(
    before,
    new Map([["block", placement(10, 500)]]),
  );
  const rows = (budget: number) =>
    seriesRcPlacements(clear, resolver, budget).map((poses) =>
      ["rl", "rr", "cl", "cr"].map((id) => poses.get(id)!.position),
    );
  const shelves = [100, 50, 150].map((y) =>
    [50, 250, -10, 310].map((x) => ({ x, y })),
  );
  expect(rows(3)).toEqual(shelves);
  expect(rows(2)).toEqual(shelves.slice(0, 2));

  const seats = seriesRcPlacements(before, resolver);
  expect(seats.length).toBeLessThanOrEqual(3);
  const reflected = seats[0]!;
  for (const part of before.instances.filter(
    (i) => !["rl", "rr", "cl", "cr"].includes(i.id),
  ))
    expect(reflected.get(part.id)).toEqual(part.placement);
  const left = reflected.get("rl")!.position,
    right = reflected.get("rr")!.position;
  const capLeft = reflected.get("cl")!.position,
    capRight = reflected.get("cr")!.position;
  expect([left.x + right.x, capLeft.x + capRight.x]).toEqual([300, 300]);
  expect(right.x - left.x).toBe(200);
  expect(capLeft.x).toBeLessThan(left.x);
  expect(capRight.x).toBeGreaterThan(right.x);
  expect([left.y, right.y, capLeft.y, capRight.y]).toEqual([50, 50, 50, 50]);
  expect(seriesRcPlacements(before, resolver, 1)).toEqual([reflected]);
  const finished = withPlacements(before, reflected);
  finished.routes = [
    innerWire("left", "rl", "cl"),
    innerWire("right", "rr", "cr"),
  ];
  expect(seriesRcAlignment(before, resolver).aligned).toBe(0);
  expect(seriesRcAlignment(finished, resolver).aligned).toBe(2);
  expect(preservesSeriesRcContext(before, finished, resolver, reflected)).toBe(
    true,
  );

  // The NMOS drawing extends farther left than right. With both devices in
  // the same orientation its visible reflection snaps to x=145, a half grid.
  const asymmetric = structuredClone(before);
  asymmetric.instances.find((i) => i.id === "b")!.placement!.mirror = "none";
  const shifted = seriesRcPlacements(asymmetric, resolver)[0]!;
  expect([
    shifted.get("rl")!.position.x,
    shifted.get("rr")!.position.x,
  ]).toEqual([50, 240]);

  // When at least one ordinary band preserves the reflection, retain the
  // complete old list. An otherwise valid shelf can lose on outer wiring.
  const viable = withPlacements(
    before,
    new Map([
      ["rl", placement(40, 100)],
      ["rr", placement(140, 100)],
      ["cl", placement(300, 100)],
      ["cr", placement(430, 100)],
      ["block", placement(50, 100)],
    ]),
  );
  const legacyOnly = structuredClone(viable);
  legacyOnly.instances.find((i) => i.id === "cl")!.netlist = {
    parameters: { value: "3p" },
  };
  const candidates = seriesRcPlacements(viable, resolver).map((poses) => [
    ...poses,
  ]);
  expect(candidates).toHaveLength(3);
  expect(candidates).toEqual(
    seriesRcPlacements(legacyOnly, resolver).map((poses) => [...poses]),
  );

  const unequal = structuredClone(before);
  unequal.instances.find((i) => i.id === "cl")!.netlist = {
    parameters: { value: "3p" },
  };
  const unmatched = seriesRcPlacements(unequal, resolver);

  expect(unmatched.map((seat) => [...seat])).not.toContainEqual([...reflected]);
});

it("moves both members of a protected passive pair together, preserving row and order", () => {
  const source = differentialCompensation();
  const targets = new Map(source.instances.map((i) => [i.id, i.placement!]));
  const retained = () =>
    preservesSeriesRcContext(
      source,
      withPlacements(source, targets),
      resolver,
      targets,
    );
  targets.set("rl", placement(20, 200));
  targets.set("cl", placement(80, 200));
  expect(retained()).toBe(false);
  targets.set("rr", placement(420, 200));
  targets.set("cr", placement(480, 200));
  expect(retained()).toBe(true);
  targets.set("rr", placement(420, 210));
  expect(retained()).toBe(false);
  targets.set("rr", placement(-100, 200));
  expect(retained()).toBe(false);
});

function innerWire(
  netId: string,
  resistor: string,
  capacitor: string,
  bends: { x: number; y: number }[] = [],
) {
  return createRoutePath({
    id: netId + "-wire",
    netId,
    start: end(resistor, "2"),
    end: end(capacitor, "1"),
    bends,
    modes: [...bends.map(() => "manual" as const), "manual"],
  });
}
function checkWireOnlyRepair(spacing: number) {
  const capacitorY = 100 + 10 * spacing;
  const seats = new Map([
    ["rl", placement(100, 100)],
    ["cl", placement(100, 170)],
    ["rr", placement(300, 100)],
    ["cr", placement(300, capacitorY)],
  ]);
  const before = withPlacements(
    circuit(
      { rl: "resistor", cl: "capacitor", rr: "resistor", cr: "capacitor" },
      {
        top: ["rl.1", "rr.1"],
        bottom: ["cl.2", "cr.2"],
        left: ["rl.2", "cl.1"],
        right: ["rr.2", "cr.1"],
      },
    ),
    seats,
  );
  const good = innerWire("left", "rl", "cl");
  before.routes = [
    good,
    innerWire("right", "rr", "cr", [
      { x: 320, y: 120 },
      { x: 320, y: capacitorY - 20 },
    ]),
    ...(
      [
        ["top", "rl", "rr", "1"],
        ["bottom", "cl", "cr", "2"],
      ] as const
    ).map(([id, a, b, pin]) =>
      createRoutePath({
        id: id + "-wire",
        netId: id,
        start: end(a, pin),
        end: end(b, pin),
        bends: id === "bottom" && spacing !== 7 ? [{ x: 300, y: 190 }] : [],
        modes:
          id === "bottom" && spacing !== 7 ? ["manual", "manual"] : ["manual"],
      }),
    ),
  ];
  expect(seriesRcAlignment(before, resolver)).toEqual({
    opportunities: 2,
    aligned: 1,
  });
  const candidates = seriesRcPlacements(before, resolver);
  expect(
    [...seats].every(([id, pose]) =>
      equalJsonValue(candidates[0]?.get(id), pose),
    ),
  ).toBe(true);
  const unique = new Set(
    candidates.map((candidate) => JSON.stringify([...candidate])),
  );
  expect(unique.size).toBe(candidates.length);
  expect(candidates.length).toBeLessThanOrEqual(4);
  const repaired = {
    ...before,
    routes: before.routes.map((route) =>
      route.netId === "right" ? innerWire("right", "rr", "cr") : route,
    ),
  };
  expect(preservesSeriesRcContext(before, before, resolver, seats)).toBe(false);
  expect(preservesSeriesRcContext(before, repaired, resolver, seats)).toBe(
    true,
  );
  const unmatched = structuredClone(before);
  unmatched.instances.find((i) => i.id === "rr")!.netlist = {
    parameters: { value: "5k" },
  };
  expect(
    preservesSeriesRcContext(
      unmatched,
      { ...unmatched, routes: repaired.routes },
      resolver,
      seats,
    ),
  ).toBe(false);
  const plan = planAutoLayout(before, resolver, {
    search: defaultLayoutSearch(before),
  });
  expect(plan.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
  const project = createEmptyProject(
    "wire-only",
    "Wire-only repair",
    before.id,
  );
  const reopen = (doc: typeof before) =>
    parseProject(serializeProject({ ...project, documents: [doc] }))
      .documents[0]!;
  const original = reopen(before);
  const applied = executeTransaction(
    original,
    {
      documentId: original.id,
      expectedRevision: original.revision,
      transactionId: "wire-only",
      actor: { kind: "agent", id: "auto-layout" },
      edits: plan.edits,
    },
    { symbolResolver: resolver },
  );
  if (!applied.ok || !applied.applied)
    throw Error(JSON.stringify(applied.diagnostics));
  const final = reopen(applied.document);
  expect(seriesRcAlignment(final, resolver)).toEqual({
    opportunities: 2,
    aligned: 2,
  });
  expect(final.instances.map((i) => i.placement)).toEqual(
    before.instances.map((i) => i.placement),
  );
  const traces = (doc: typeof before) =>
    seriesRcReading(doc, resolver).branches.map((b) => [
      b.resistor,
      b.bends,
      b.spacingGrid,
    ]);
  expect(traces(before)).toEqual([
    ["rl", 0, 7],
    ["rr", 2, spacing],
  ]);
  expect(traces(final)).toEqual([
    ["rl", 0, 7],
    ["rr", 0, spacing],
  ]);
  expect(equivalentTerminals(before, final, resolver)).toBe(true);
}
it.each([7, 6])(
  "repairs an RC wire at its original %i-grid spacing",
  checkWireOnlyRepair,
);
it.each(["parallel", "differential"] as const)(
  "seats just the poor branch of %s RC twins and checks the original finished trace",
  (kind) => {
    const source =
      kind === "parallel"
        ? circuit(
            {
              rl: "resistor",
              rr: "resistor",
              cl: "capacitor",
              cr: "capacitor",
            },
            {
              input: ["rl.1", "rr.1"],
              output: ["cl.2", "cr.2"],
              left: ["rl.2", "cl.1"],
              right: ["rr.2", "cr.1"],
            },
          )
        : differentialCompensation();
    source.instances.push({
      id: "sheet-port",
      symbolId: "port",
      placement: placement(30, -120),
    });
    const capacitorRow = kind === "parallel" ? 170 : 180; // Include an odd three-grid inner gap.
    const initial = new Map([
      ["rl", placement(100, 100)],
      ["cl", placement(100, capacitorRow)],
      ["rr", placement(300, kind === "parallel" ? 80 : 100)],
      ["cr", placement(kind === "parallel" ? 300 : 340, capacitorRow)],
    ]);
    const before = withPlacements(source, initial);
    before.routes.push(
      innerWire("left", "rl", "cl"),
      innerWire(
        "right",
        "rr",
        "cr",
        kind === "parallel"
          ? []
          : [
              { x: 300, y: 150 },
              { x: 340, y: 150 },
            ],
      ),
    );
    expect(seriesRcAlignment(before, resolver)).toEqual({
      opportunities: 2,
      aligned: 1,
    });
    expect(hasMatchedRcReference(before, resolver)).toBe(true);
    const swapInner = (symbol: string, swap: boolean, model = false) => {
      const copy = structuredClone(before);
      const isResistor = symbol === "resistor";
      const pair = isResistor ? ["rl", "rr"] : ["cl", "cr"];
      for (const i of copy.instances.filter((i) => pair.includes(i.id))) {
        i.symbolId = symbol;
        if (model)
          i.netlist = {
            parameters: {},
            binding: {
              kind: "model",
              deviceClass: isResistor ? "resistor" : "capacitor",
              name: "custom",
            },
          };
      }
      if (swap)
        for (const net of copy.nets) {
          for (const t of net.terminals)
            if (t.instanceId === pair[1]) {
              t.pinName = t.pinName === "1" ? "2" : "1";
            }
        }
      // Keep only the successful trace. The pending side still has the
      // same external nets or reflected hosts, regardless of pin numbering.
      copy.routes = [innerWire("left", "rl", "cl")];
      expect(seriesRcAlignment(copy, resolver)).toEqual({
        opportunities: 2,
        aligned: 1,
      });
      return hasMatchedRcReference(copy, resolver);
    };
    expect(swapInner("polarized-capacitor", false)).toBe(true);
    expect(swapInner("polarized-capacitor", true)).toBe(false);
    for (const symbol of ["resistor", "capacitor"]) {
      expect(swapInner(symbol, true)).toBe(true);
      expect(swapInner(symbol, false, true)).toBe(true);
      expect(swapInner(symbol, true, true)).toBe(false);
    }
    if (kind === "differential") {
      const stages = resolvedSymmetry(
        before,
        resolver,
        classifyNets(before, resolver),
      ).components;
      expect(stages.map((s) => s.pairs)).toContainEqual(
        expect.arrayContaining([
          ["rl", "rr"],
          ["cl", "cr"],
        ]),
      );
    } else {
      // The peer relationship is electrical and does not depend on names.
      const unmatched = structuredClone(before);
      unmatched.instances.find((i) => i.id === "rr")!.netlist = {
        parameters: { value: "10k" },
      };
      expect(hasMatchedRcReference(unmatched, resolver)).toBe(false);
      unmatched.instances.find((i) => i.id === "rr")!.netlist = {
        binding: { kind: "model", deviceClass: "resistor", name: "trimmed" },
        parameters: {},
      };
      expect(hasMatchedRcReference(unmatched, resolver)).toBe(false);
      // Every parameter participates. Expressions retain their exact text;
      // numeric literals retain arbitrary precision across suffix spellings.
      const parametersMatch = (left: string, right: string, extra = "2") => {
        const pair = structuredClone(before);
        const resistor = (id: string) =>
          pair.instances.find((i) => i.id === id)!;
        resistor("rl").netlist = { parameters: { value: left, m: "2" } };
        resistor("rr").netlist = { parameters: { value: right, m: extra } };
        return hasMatchedRcReference(pair, resolver);
      };
      expect(parametersMatch("1k", "1000")).toBe(true);
      expect(parametersMatch("1k", "1000", "3")).toBe(false);
      expect(parametersMatch("10000000000000000", "10000000000000001")).toBe(
        false,
      );
      expect(parametersMatch("{rnom}", "{rnom}")).toBe(true);
      expect(parametersMatch("{rnom}", "{RNOM}")).toBe(false);
      expect(parametersMatch("{1000}", "1k")).toBe(false);
      const unresolved = structuredClone(before);
      unresolved.instances.find((i) => i.id === "rr")!.netlist = {
        parameters: {},
        binding: { kind: "unresolved-subcircuit", name: "UNKNOWN" },
      };
      expect(hasMatchedRcReference(unresolved, resolver)).toBe(false);
      const ambiguous = structuredClone(before);
      ambiguous.instances.push(
        { id: "thirdR", symbolId: "resistor", placement: placement(500, 110) },
        { id: "thirdC", symbolId: "capacitor", placement: placement(500, 240) },
      );
      ambiguous.nets
        .find((n) => n.id === "input")!
        .terminals.push({ instanceId: "thirdR", pinName: "1" });
      ambiguous.nets
        .find((n) => n.id === "output")!
        .terminals.push({ instanceId: "thirdC", pinName: "2" });
      ambiguous.nets.push({
        id: "thirdJunction",
        terminals: [
          { instanceId: "thirdR", pinName: "2" },
          { instanceId: "thirdC", pinName: "1" },
        ],
      });
      expect(hasMatchedRcReference(ambiguous, resolver)).toBe(false);
    }
    // Keeping the good capacitor-to-resistor separation lets the poor side
    // match its sister without disturbing its outside host.
    const proposed = seriesRcPlacements(before, resolver).find((poses) => {
      const r = poses.get("rr")!.position,
        c = poses.get("cr")!.position;
      return r.x === c.x && r.y === 100 && c.y === capacitorRow;
    });
    expect(proposed).toBeDefined();
    const target = proposed!;
    expect(target.get("rl")).toEqual(initial.get("rl"));
    expect(target.get("cl")).toEqual(initial.get("cl"));
    const after = withPlacements(before, target);
    after.routes = [
      innerWire("left", "rl", "cl"),
      innerWire("right", "rr", "cr"),
    ];
    expect(seriesRcAlignment(after, resolver)).toEqual({
      opportunities: 2,
      aligned: 2,
    });
    expect(preservesSeriesRcContext(before, after, resolver, target)).toBe(
      true,
    );
    const displaced = withPlacements(
      after,
      new Map(
        ["rl", "cl"].map((id) => {
          const p = target.get(id)!;
          return [
            id,
            { ...p, position: { x: p.position.x + 20, y: p.position.y } },
          ];
        }),
      ),
    );
    expect(preservesReadableRcBranches(before, displaced, resolver)).toBe(
      false,
    );
    if (kind === "differential") {
      const shiftPort = withPlacements(
        displaced,
        new Map([["sheet-port", placement(50, -120)]]),
      );
      expect(preservesReadableRcBranches(before, shiftPort, resolver)).toBe(
        false,
      );
    }
    const translated = withPlacements(
      after,
      new Map(
        [...target].map(([id, p]) => [
          id,
          { ...p, position: { x: p.position.x + 20, y: p.position.y } },
        ]),
      ),
    );
    expect(preservesReadableRcBranches(before, translated, resolver)).toBe(
      true,
    );
    if (kind === "differential") {
      const rotatedPort = withPlacements(
        translated,
        new Map([["sheet-port", placement(50, -120, "none", 90)]]),
      );
      expect(preservesReadableRcBranches(before, rotatedPort, resolver)).toBe(
        false,
      );
      const mirroredTail = structuredClone(translated);
      mirroredTail.instances.find((i) => i.id === "t")!.placement!.mirror =
        "horizontal";
      expect(preservesReadableRcBranches(before, mirroredTail, resolver)).toBe(
        false,
      );
      // If the protected branch stayed exactly in place, this guard needs
      // no page translation to explain it.
      const stationary = withPlacements(
        after,
        new Map([["sheet-port", placement(30, -120, "none", 90)]]),
      );
      expect(preservesReadableRcBranches(before, stationary, resolver)).toBe(
        true,
      );
      // Both outer nets of the readable branch end on transistor a. Keep
      // those terminals and every port translated but leave the tail source
      // at its original position: this moved a cluster, not the entire page.
      const fixedTail = withPlacements(
        translated,
        new Map([["t", target.get("t")!]]),
      );
      expect(preservesReadableRcBranches(before, fixedTail, resolver)).toBe(
        false,
      );
    }
    after.routes[0] = innerWire("left", "rl", "cl", [
      { x: 110, y: 120 },
      { x: 110, y: 160 },
    ]);
    expect(seriesRcAlignment(after, resolver)).toEqual({
      opportunities: 2,
      aligned: 1,
    });
    expect(preservesReadableRcBranches(before, after, resolver)).toBe(false);
    expect(preservesSeriesRcContext(before, after, resolver, target)).toBe(
      false,
    );
  },
);

it("offers an ordinary repair alongside a matched repair within the mixed trial budget", () => {
  const doc = circuit(
    {
      rl: "resistor",
      cl: "capacitor",
      rr: "resistor",
      cr: "capacitor",
      rx: "resistor",
      cx: "capacitor",
      a: "nmos",
      b: "nmos",
    },
    {
      input: ["rl.1", "rr.1"],
      output: ["cl.2", "cr.2"],
      left: ["rl.2", "cl.1"],
      right: ["rr.2", "cr.1"],
      separate: ["rx.2", "cx.1"],
      inX: ["a.D", "rx.1"],
      outX: ["b.D", "cx.2"],
    },
  );
  const original = new Map([
    ["rl", placement(100, 100)],
    ["cl", placement(100, 170)],
    ["rr", placement(300, 80)],
    ["cr", placement(300, 170)],
    ["rx", placement(700, 80)],
    ["cx", placement(800, 200)],
    ["a", placement(600, 100)],
    ["b", placement(900, 200)],
  ]);
  const before = withPlacements(doc, original);
  before.routes.push(
    innerWire("left", "rl", "cl"),
    innerWire("right", "rr", "cr"),
  );
  expect(hasMatchedRcReference(before, resolver)).toBe(true);
  const seats = seriesRcPlacements(before, resolver);
  expect(seats.length).toBeLessThanOrEqual(4);
  for (const seat of seats) {
    expect(seat.get("rl")).toEqual(original.get("rl"));
    expect(seat.get("cl")).toEqual(original.get("cl"));
  }
  const moved = (seat: (typeof seats)[number], id: string) =>
    !equalJsonValue(seat.get(id), original.get(id));
  expect(
    seats.some(
      (s) =>
        (moved(s, "rr") || moved(s, "cr")) &&
        !moved(s, "rx") &&
        !moved(s, "cx"),
    ),
  ).toBe(true);
  expect(
    seats.some(
      (s) =>
        (moved(s, "rx") || moved(s, "cx")) &&
        !moved(s, "rr") &&
        !moved(s, "cr"),
    ),
  ).toBe(true);
  // An earlier accepted trial may leave just one reroute before the shared
  // limit. The regenerated list must spend that slot on the ordinary branch.
  const last = seriesRcPlacements(before, resolver, 1);
  expect(last).toHaveLength(1);
  expect(moved(last[0]!, "rx") || moved(last[0]!, "cx")).toBe(true);
  expect(moved(last[0]!, "rr") || moved(last[0]!, "cr")).toBe(false);
});

it("offers each matched group's poor branch its own trial when one corridor is obstructed", () => {
  const doc = circuit(
    {
      aR: "resistor",
      aC: "capacitor",
      aPoorR: "resistor",
      aPoorC: "capacitor",
      bR: "resistor",
      bC: "capacitor",
      bPoorR: "resistor",
      bPoorC: "capacitor",
      obstacle: "resistor",
    },
    {
      aIn: ["aR.1", "aPoorR.1"],
      aOut: ["aC.2", "aPoorC.2"],
      a: ["aR.2", "aC.1"],
      aPoor: ["aPoorR.2", "aPoorC.1"],
      bIn: ["bR.1", "bPoorR.1"],
      bOut: ["bC.2", "bPoorC.2"],
      b: ["bR.2", "bC.1"],
      bPoor: ["bPoorR.2", "bPoorC.1"],
    },
  );
  const original = new Map([["obstacle", placement(300, 130, "none", 90)]]);
  for (const [group, x] of [
    ["a", 100],
    ["b", 700],
  ] as const) {
    original.set(group + "R", placement(x, 100));
    original.set(group + "C", placement(x, 170));
    original.set(group + "PoorR", placement(x + 200, 80));
    original.set(group + "PoorC", placement(x + 200, 170));
    doc.routes.push(innerWire(group, group + "R", group + "C"));
    doc.routes.push(
      innerWire(group + "Poor", group + "PoorR", group + "PoorC", [
        { x: x + 240, y: 100 },
        { x: x + 240, y: 150 },
      ]),
    );
  }
  const before = withPlacements(doc, original);
  expect(seriesRcAlignment(before, resolver)).toEqual({
    opportunities: 4,
    aligned: 2,
  });
  const targets = (seat: Map<string, ReturnType<typeof placement>>) =>
    ["a", "b"].filter((group) =>
      ["PoorR", "PoorC"].some(
        (s) => !equalJsonValue(seat.get(group + s), original.get(group + s)),
      ),
    );
  const candidates = seriesRcPlacements(before, resolver);
  expect(candidates.length).toBeLessThanOrEqual(4);
  for (const candidate of candidates) {
    expect(targets(candidate)).toHaveLength(1);
    for (const id of ["aR", "aC", "bR", "bC", "obstacle"])
      expect(candidate.get(id)).toEqual(original.get(id));
  }
  // Both families get their own first turn when the corridor is clear.
  // Placing the resistor across A's corridor must not consume B's turn.
  const clear = withPlacements(
    before,
    new Map([["obstacle", placement(300, 400, "none", 90)]]),
  );
  const firstRound = seriesRcPlacements(clear, resolver, 2);
  expect(firstRound.map(targets)).toEqual([["a"], ["b"]]);
  expect(candidates.map(targets)).toEqual([["b"]]);
  const onlyB = candidates.find((seat) => equalJsonValue(targets(seat), ["b"]));
  if (!onlyB) throw Error("Missing an independent repair of b");
  const repaired = withPlacements(before, onlyB);
  repaired.routes = before.routes.map((route) =>
    route.netId === "bPoor" ? innerWire("bPoor", "bPoorR", "bPoorC") : route,
  );
  expect(seriesRcAlignment(repaired, resolver)).toEqual({
    opportunities: 4,
    aligned: 3,
  });
  expect(preservesSeriesRcContext(before, repaired, resolver, onlyB)).toBe(
    true,
  );
  expect(seriesRcPlacements(repaired, resolver, 2)).toEqual([]);
  const nextRound = seriesRcPlacements(
    withPlacements(
      repaired,
      new Map([["obstacle", placement(300, 400, "none", 90)]]),
    ),
    resolver,
    2,
  );
  expect(nextRound.length).toBeGreaterThan(0);
  for (const next of nextRound) {
    for (const id of ["aR", "aC", "bR", "bC", "bPoorR", "bPoorC"])
      expect(next.get(id)).toEqual(onlyB.get(id));
  }
});
