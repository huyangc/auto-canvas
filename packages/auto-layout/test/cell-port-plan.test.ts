import { createRoutePath } from "@icm/model";
import { builtInSymbols, InMemorySymbolResolver } from "@icm/symbols";
import { expect, it } from "vitest";
import {
  cellPortLabelSeats,
  planFacingCellPorts,
  preservesCellPortCaptions,
} from "../src/cell-port-plan.js";
import { placement, withPlacements } from "../src/geometry.js";
import { circuit } from "./document-fixture.js";

const resolver = new InMemorySymbolResolver(builtInSymbols);
const terminal = (instanceId: string, pinName: string) => ({
  kind: "terminal" as const,
  instanceId,
  pinName,
});
function facingHosts(vertical = false) {
  const at = (x: number, y: number) =>
    vertical ? { x: 400 - y, y: x } : { x, y };
  const pose = (x: number, y: number, rotation: 0 | 90 | 180 | 270) => ({
    ...placement(
      0,
      0,
      "none",
      vertical
        ? ({ 0: 90, 90: 180, 180: 270, 270: 0 } as const)[rotation]
        : rotation,
    ),
    position: at(x, y),
  });
  const doc = withPlacements(
    circuit(
      {
        load: "resistor",
        sense: "capacitor",
        alpha: "port",
        omega: "port-filled",
      },
      { bias: ["load.2", "alpha.P"], sample: ["sense.2", "omega.P"] },
    ),
    new Map([
      ["load", pose(100, 100, 270)],
      ["sense", pose(230, 100, 90)],
      // Old port locations are deliberately remote and do not cross.
      ["alpha", pose(-100, 0, 90)],
      ["omega", pose(360, 0, 270)],
    ]),
  );
  doc.netlist = {
    name: "controller",
    formalParameters: [],
    terminals: [
      {
        id: "control",
        name: "integrate",
        netId: "bias",
        direction: "input",
        interfaceInstanceIds: ["alpha"],
      },
      {
        id: "phase",
        name: "sample_clk",
        netId: "sample",
        direction: "input",
        interfaceInstanceIds: ["omega"],
      },
    ],
  };
  return { doc, at };
}
const poses = (doc: ReturnType<typeof facingHosts>["doc"]) =>
  new Map(doc.instances.map((i) => [i.id, i.placement!]));
const hosts = new Set(["load", "sense"]);

it.each([false, true])(
  "reserves two disjoint leads from the proposed host tips before routing (vertical %s)",
  (vertical) => {
    const { doc, at } = facingHosts(vertical);
    const old = poses(doc);
    const plan = planFacingCellPorts(doc, resolver, old, hosts);
    expect(plan).toBeDefined();
    expect(doc.routes).toEqual([]);
    expect(plan!.ports.get("alpha")!.position).toEqual(at(130, 100));
    expect(plan!.ports.get("omega")!.position).toEqual(at(200, 100));
    expect(plan!.placements.get("load")).toEqual(old.get("load"));
    expect(plan!.placements.get("sense")).toEqual(old.get("sense"));
    const finished = withPlacements(doc, plan!.placements);
    expect(plan!.accepts(finished)).toBe(false);
    finished.routes = [
      createRoutePath({
        id: "direct-a",
        netId: "bias",
        start: terminal("alpha", "P"),
        end: terminal("load", "2"),
        bends: [],
        modes: ["auto"],
      }),
      createRoutePath({
        id: "direct-b",
        netId: "sample",
        start: terminal("sense", "2"),
        end: terminal("omega", "P"),
        bends: [],
        modes: ["auto"],
      }),
    ];
    expect(plan!.accepts(finished)).toBe(true);
    // A freely placed caption still names its bound terminal, regardless
    // of which symbol it is painted beside.
    const label = {
      id: "control-caption",
      kind: "instance-label" as const,
      binding: { kind: "cell-terminal-name" as const, terminalId: "control" },
      alignment: "middle" as const,
      rotation: 0 as const,
      locked: false,
      anchor: { kind: "free" as const, position: at(125, 75) },
    };
    expect(plan!.accepts({ ...finished, annotations: [label] })).toBe(true);
    expect(
      plan!.accepts({
        ...finished,
        annotations: [
          {
            ...label,
            anchor: { kind: "free", position: at(210, 75) },
          },
        ],
      }),
    ).toBe(false);
    const detour = structuredClone(finished);
    detour.routes[0] = createRoutePath({
      id: "bent",
      netId: "bias",
      start: terminal("alpha", "P"),
      end: terminal("load", "2"),
      bends: [at(130, 90), at(120, 90)],
      modes: ["auto", "auto", "auto"],
    });
    expect(plan!.accepts(detour)).toBe(false);
  },
);

it.each([
  "fixed group",
  "different role",
  "third terminal",
  "occupied lane",
  "separate lanes",
  "only one host moves",
  "not a cell port",
] as const)("retains existing port targets with %s", (reason) => {
  const { doc } = facingHosts();
  const movers = new Set(hosts);
  switch (reason) {
    case "fixed group":
      doc.layoutGroups.push({
        id: "group",
        kind: "custom",
        objectIds: ["alpha", "omega"],
        locked: true,
      });
      break;
    case "different role":
      doc.netlist!.terminals[0]!.direction = "output";
      break;
    case "third terminal":
      doc.instances.push({
        id: "extra",
        symbolId: "resistor",
        placement: placement(400, 100),
      });
      doc.nets[0]!.terminals.push({ instanceId: "extra", pinName: "1" });
      break;
    case "occupied lane":
      doc.instances.push({
        id: "obstacle",
        symbolId: "resistor",
        placement: placement(130, 100),
      });
      break;
    case "separate lanes":
      doc.instances.find((i) => i.id === "sense")!.placement!.position.x = 400;
      break;
    case "only one host moves":
      movers.delete("sense");
      break;
    case "not a cell port":
      doc.netlist!.terminals.pop();
      break;
  }
  expect(
    planFacingCellPorts(doc, resolver, poses(doc), movers),
  ).toBeUndefined();
});

it("scores the planned port's complete name at its own end of the corridor", () => {
  const { doc } = facingHosts();
  const plan = planFacingCellPorts(doc, resolver, poses(doc), hosts)!;
  const painted = withPlacements(doc, plan.placements);
  const a = {
    id: "label",
    kind: "instance-label" as const,
    binding: { kind: "cell-terminal-name" as const, terminalId: "control" },
    rotation: 0 as const,
    locked: false,
    alignment: "start" as const,
    anchor: {
      kind: "object" as const,
      objectId: "alpha",
      localOffset: { x: 0, y: -18 },
      fallbackPosition: { x: 130, y: 82 },
    },
  };
  expect(cellPortLabelSeats(painted, resolver)).toBeUndefined();
  const accepts = cellPortLabelSeats(
    painted,
    resolver,
    new Set(plan.ports.keys()),
  )!;
  expect(accepts(a, { x: 125, y: 75, width: 20, height: 10 })).toBe(true);
  expect(accepts(a, { x: 144, y: 75, width: 48, height: 10 })).toBe(false);
});

it("preserves visible captions and rejects a moved port taking another port's caption", () => {
  const { doc } = facingHosts();
  const caption = (terminalId: string, x: number) => ({
    id: terminalId + "-name",
    kind: "instance-label" as const,
    binding: { kind: "cell-terminal-name" as const, terminalId },
    alignment: "middle" as const,
    rotation: 0 as const,
    locked: false,
    anchor: { kind: "free" as const, position: { x, y: 0 } },
  });
  doc.annotations = [caption("control", -100), caption("phase", 250)];
  const moved = withPlacements(doc, new Map([["alpha", placement(200, 0)]]));
  const acceptable = (annotations: typeof doc.annotations) =>
    preservesCellPortCaptions(
      doc,
      { ...moved, annotations },
      resolver,
      new Set(["alpha"]),
    );
  expect(acceptable([caption("control", 195), caption("phase", 350)])).toBe(
    true,
  );
  // The moved port's own caption is clear, but the unchanged peer caption
  // now lies beside that port instead of the terminal it still names.
  expect(acceptable([caption("control", 195), caption("phase", 250)])).toBe(
    false,
  );
  expect(acceptable([caption("control", 350), caption("phase", 350)])).toBe(
    false,
  );
  expect(acceptable([caption("phase", 350)])).toBe(false);
});
