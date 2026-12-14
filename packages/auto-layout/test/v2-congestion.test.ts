import { createEmptyProject, createRoutePath, type Point } from "@icm/model";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { expect, it } from "vitest";
import { checkGate0Integrity, computeEnergyV2 } from "../src/index.js";
import { pinPoints } from "../src/geometry.js";
import { proposedTracks, tracksPreserved } from "../src/shared-track.js";
import { replayEdits } from "../src/transaction.js";
import { compileCircuitV2 } from "../src/v2/motif-compiler.js";
import { moduleFlowCandidatesV2 } from "../src/v2/module-flow.js";
import { filterLegalPosesV2 } from "../src/v2/motif-poses.js";
import { circuit } from "./document-fixture.js";

const resolver = createProjectSymbolResolver(
  createEmptyProject("test", "Test"),
  builtInSymbols,
);
const pin = (instanceId: string, pinName: string) => ({
  kind: "terminal" as const,
  instanceId,
  pinName,
});

function fixture(active: boolean) {
  const doc = active
    ? circuit(
        { m: "nmos", target: "port", load: "port" },
        { input: ["m.G", "target.P"], bias: ["load.P", "m.D"] },
      )
    : circuit(
        { m: "resistor", target: "port", load: "port" },
        { input: ["m.1", "target.P"], bias: ["load.P", "m.2"] },
      );
  doc.netlist = {
    name: "orient",
    formalParameters: [],
    terminals: doc.nets.flatMap(({ id, terminals }) =>
      terminals
        .filter((t) => t.instanceId !== "m")
        .map(({ instanceId }) => ({
          id: "cell-" + instanceId,
          name: instanceId,
          netId: id,
          direction: "input" as const,
          interfaceInstanceIds: [instanceId],
        })),
    ),
  };
  const ir = compileCircuitV2(doc, resolver, {
    engine: "v2",
    search: { seed: 1, evaluations: 8 },
  });
  if ("error" in ir) throw Error(ir.error.message);
  doc.presentation.grid = 10;
  function place(id: string, x: number, y: number, rotation: 0 | 90 | 180) {
    const i = doc.instances.find((i) => i.id === id)!;
    i.placement = { position: { x, y }, rotation, mirror: "none" };
  }
  place("m", 0, 0, 0);
  place("target", 120, 0, 180);
  if (active) place("load", 10, -100, 90);
  else place("load", -120, 0, 0);
  const input = active
    ? [
        { x: -50, y: 0 },
        { x: -50, y: 60 },
        { x: 80, y: 60 },
        { x: 80, y: 0 },
      ]
    : [
        { x: 0, y: -60 },
        { x: 80, y: -60 },
        { x: 80, y: 0 },
      ];
  const bias: Point[] = active
    ? []
    : [
        { x: -80, y: 0 },
        { x: -80, y: 60 },
        { x: 0, y: 60 },
      ];
  doc.routes.push(
    createRoutePath({
      id: "gate",
      netId: "input",
      start: pin("m", active ? "G" : "1"),
      end: pin("target", "P"),
      bends: input,
      modes: Array.from({ length: input.length + 1 }, () => "auto" as const),
    }),
    createRoutePath({
      id: "feed",
      netId: "bias",
      start: pin("load", "P"),
      end: pin("m", active ? "D" : "2"),
      bends: bias,
      modes: Array.from({ length: bias.length + 1 }, () => "auto" as const),
    }),
  );
  const search = (stop = () => false, deadline?: number) =>
    moduleFlowCandidatesV2(ir, doc, resolver, stop, "orient", deadline);
  const straight = () => {
    const candidate = search().find(
      (p) =>
        p.routes.length === 2 && p.routes.every((r) => r.legs.length === 1),
    );
    if (!candidate) throw Error("no straight path bundle");
    const { prefix, routes } = candidate;
    const preview = proposedTracks(doc, prefix, routes);
    const tx = replayEdits(doc, resolver, [
      ...prefix,
      ...routes.map((route) => ({ kind: "set_route_path" as const, route })),
    ]);
    if (!tx.ok) throw Error(JSON.stringify(tx.diagnostics));
    expect(tracksPreserved(preview, tx.document, resolver, routes)).toBe(true);
    expect(checkGate0Integrity(doc, tx.document, resolver).reasons).toEqual([]);
    expect(computeEnergyV2(tx.document, resolver).details.visibleCorners).toBe(
      0,
    );
    return tx.document;
  };
  return { doc, ir, search, straight };
}

it("reflects the gate across its channel while keeping both channel contacts fixed", () => {
  const { doc, search, straight } = fixture(true);
  const before = structuredClone(doc);
  const after = straight();
  const contacts = (d: typeof doc) =>
    pinPoints(d, resolver).filter(
      (p) => p.instanceId === "m" && ["D", "S"].includes(p.pinName),
    );
  expect(contacts(doc)).toHaveLength(2);
  expect(contacts(after)).toEqual(contacts(doc));
  expect(after.instances[0]?.placement).toMatchObject({
    position: { x: 20, y: 0 },
    mirror: "horizontal",
  });
  expect(search()).toEqual(search());
  expect(doc).toEqual(before);
});

it("turns a passive and reconnects both ends in one replay", () => {
  const { straight } = fixture(false);
  expect(straight().instances[0]?.placement).toMatchObject({
    rotation: 90,
    mirror: "none",
  });
});

it("skips a device if any lead is locked or the search is out of time", () => {
  const { doc, search } = fixture(true);
  expect(search()).not.toHaveLength(0);
  expect(search(() => true)).toEqual([]);
  expect(search(() => false, Date.now() + 100)).toEqual([]);
  doc.routes[1]!.legs[0]!.mode = "locked";
  expect(search()).toEqual([]);
});

it("does not keep a westbound shortcut through a mirrored gate", () => {
  const { doc, search } = fixture(true);
  expect(search().some((p) => p.routes.every((r) => r.legs.length === 1))).toBe(
    true,
  );
  doc.instances[1]!.placement!.position.x = -120;
  doc.instances[1]!.placement!.rotation = 0;
  for (const leg of doc.routes[0]!.legs)
    if (leg.to.kind === "bend" && leg.to.position.x === 80)
      leg.to.position.x = -90;
  for (const { routes } of search()) {
    const gate = routes.find((r) => r.id === "gate")!;
    const to = gate.legs[0]!.to;
    expect(to.kind).toBe("bend");
    if (to.kind === "bend") expect(to.position.x).toBeGreaterThan(40);
  }
});

it("keeps an existing sideways departure when reflection leaves it perpendicular", () => {
  const { doc, search } = fixture(true);
  doc.instances[1]!.placement = {
    position: { x: 40, y: 100 },
    rotation: 270,
    mirror: "none",
  };
  doc.routes[0] = createRoutePath({
    id: "gate",
    netId: "input",
    start: pin("m", "G"),
    end: pin("target", "P"),
    bends: [
      { x: -20, y: 50 },
      { x: 40, y: 50 },
    ],
    modes: ["auto", "auto", "auto"],
  });
  const change = search().find((p) =>
    p.routes.every((r) => r.legs.length === 1),
  );
  expect(change?.prefix).toContainEqual({
    kind: "mirror_instance",
    instanceId: "m",
    mirror: "horizontal",
  });
});

it("preserves a shared gate column across a turn", () => {
  const { doc, search } = fixture(true);
  doc.instances[1]!.placement = {
    position: { x: -20, y: 100 },
    rotation: 270,
    mirror: "none",
  };
  doc.routes[0] = createRoutePath({
    id: "gate",
    netId: "input",
    start: pin("m", "G"),
    end: pin("target", "P"),
    bends: [
      { x: -50, y: 0 },
      { x: -50, y: 60 },
      { x: -20, y: 60 },
    ],
    modes: ["auto", "auto", "auto", "auto"],
  });
  expect(search()).toEqual([]);
});

it("recognizes a tangential corner removed without changing wire heading or bend count", () => {
  const { doc, search } = fixture(false);
  doc.instances[1]!.placement!.position.y = -20;
  doc.routes = [
    createRoutePath({
      id: "gate",
      netId: "input",
      start: pin("m", "1"),
      end: pin("target", "P"),
      bends: [],
      modes: ["auto"],
    }),
  ];
  const candidate = search().find((p) => p.routes[0]?.legs.length === 1);
  if (!candidate) throw Error("missing passive pivot");
  const after = proposedTracks(doc, candidate.prefix, candidate.routes);
  expect(computeEnergyV2(doc, resolver).details.visibleCorners).toBe(1);
  expect(computeEnergyV2(after, resolver).details.visibleCorners).toBe(0);
});

it("reflects a horizontal switch across the source-drain axis using its equivalent legal pose", () => {
  const { ir, doc, straight } = fixture(true);
  const device = doc.instances[0]!;
  device.placement = { position: { x: 0, y: 0 }, rotation: 90, mirror: "none" };
  ir.instances.get("m")!.poses = filterLegalPosesV2(
    device,
    "mos",
    resolver,
    new Set(),
    false,
    10,
    undefined,
    undefined,
    undefined,
    true,
  );
  doc.instances[1]!.placement = {
    position: { x: 0, y: 120 },
    rotation: 270,
    mirror: "none",
  };
  doc.instances[2]!.placement = {
    position: { x: 100, y: 10 },
    rotation: 180,
    mirror: "none",
  };
  doc.routes[0] = createRoutePath({
    id: "gate",
    netId: "input",
    start: pin("m", "G"),
    end: pin("target", "P"),
    bends: [
      { x: 0, y: -50 },
      { x: -60, y: -50 },
      { x: -60, y: 80 },
      { x: 0, y: 80 },
    ],
    modes: ["auto", "auto", "auto", "auto", "auto"],
  });
  const after = straight();
  expect(after.instances[0]?.placement).toMatchObject({
    rotation: 270,
    mirror: "horizontal",
    position: { x: 0, y: 20 },
  });
  const contacts = (d: typeof doc) =>
    pinPoints(d, resolver).filter(
      (p) => p.instanceId === "m" && ["D", "S"].includes(p.pinName),
    );
  expect(contacts(after)).toEqual(contacts(doc));
});
