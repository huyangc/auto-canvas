import { expect, it } from "vitest";
import {
  clearFormalSeat,
  clearsPowerPorts,
  librarySupplyInk,
  fitSupplyInk,
  type InkLine,
} from "../src/supply-ink.js";
import type { WirePlan } from "../src/run.js";
import type { Segment } from "../src/native-geometry.js";
import { matchesSupplyTap, SupplyGlyphs } from "../src/supply-glyphs.js";
import { fixture } from "./apply-fixture.js";

const contact = { x: -46, y: 8 };

it.each([0, 180] as const)(
  "keeps a signal extension clear of the physical %i° cap and stem",
  (angle) => {
    const { snapshot } = fixture();
    const shape = snapshot.markerSymbols["vdd-port"]!.definition;
    const ink = librarySupplyInk(shape, { x: 100, y: 60 }, angle);
    const side = angle === 0 ? 1 : -1;
    const y = 60 + 10 * side;
    expect(
      clearsPowerPorts(ink, [
        [
          [108, 55],
          [108, 66],
        ],
      ]),
    ).toBe(false);
    expect(
      clearsPowerPorts(ink, [
        [
          [80, y],
          [120, y],
        ],
      ]),
    ).toBe(false);
    expect(
      clearsPowerPorts(ink, [
        [
          [104, y],
          [120, y],
        ],
      ]),
    ).toBe(true);
    expect(
      clearsPowerPorts(ink, [
        [
          [80, 60 - 10 * side],
          [120, 60 - 10 * side],
        ],
      ]),
    ).toBe(true);
  },
);

it("protects an authored power circle from final horizontal and vertical port extensions", () => {
  const circles = [{ center: contact, radius: 4 }];
  expect(clearsPowerPorts(circles, [])).toBe(true);
  expect(
    clearsPowerPorts(circles, [
      [
        [-93, 8],
        [-14, 8],
      ],
    ]),
  ).toBe(false);
  expect(
    clearsPowerPorts(circles, [
      [
        [-49, 2],
        [-49, 30],
      ],
    ]),
  ).toBe(false);
  expect(
    clearsPowerPorts(circles, [
      [
        [-40, 2],
        [-40, 30],
      ],
    ]),
  ).toBe(true);
});

const common: WirePlan["power"][number] = {
  component_id: "first",
  pin: "S",
  net: "vss",
  symbol: "ground",
  anchor: [-46, 8],
  origin: [-46, 28],
  segments: [],
  rail_taps: [
    { component_id: "first", pin: "S" },
    { component_id: "last", pin: "S" },
  ],
};

it("keeps both the routed primary and contact seats on a non-leading member of a shared rail", () => {
  const devices = {
    first: { instance_id: "N1" },
    last: { instance_id: "N2", native_pin_names: { S: "source" } },
  } as unknown as Parameters<typeof matchesSupplyTap>[1];
  const primary = (id: string, pin: string) => id === "N2" && pin === "source";
  expect(matchesSupplyTap(common, devices, primary)).toBe(true);
  const single = { ...common };
  delete single.rail_taps;
  expect(matchesSupplyTap(single, devices, primary)).toBe(false);
  expect(
    matchesSupplyTap(single, devices, (id, pin) => id === "N1" && pin === "S"),
  ).toBe(true);
});

it("fits the shared cap only after the native port extension has been routed", () => {
  const definition = {
    pins: [{ at: { x: 0, y: 20 } }],
    primitives: [
      { kind: "line", from: { x: 0, y: 20 }, to: { x: 0, y: 2 } },
      {
        kind: "polygon",
        points: [
          { x: -10, y: 0 },
          { x: 10, y: 0 },
          { x: 10, y: 2 },
          { x: -10, y: 2 },
        ],
      },
    ],
  };
  const snapshot = { markerSymbols: { "vdd-port": { definition } } };
  type Args = ConstructorParameters<typeof SupplyGlyphs>;
  const edits: Args[2] = [];
  const glyphs = new SupplyGlyphs(
    snapshot as unknown as Args[0],
    { annotations: [] } as unknown as Args[1],
    edits,
    new Set(["low"]),
  );
  glyphs.add(
    common,
    "low",
    false,
    { kind: "terminal", instanceId: "low", pinName: "P" },
    contact,
  );
  expect(edits).toEqual([]);
  expect(() => glyphs.report()).toThrow("await native port routes");
  const current: Segment[] = [];
  const guards = glyphs.guards(() => current);
  const lead = (y: number): Segment => [
    [-86, y],
    [15, y],
  ];
  expect(clearsPowerPorts(guards, [lead(16)])).toBe(false);
  expect(clearsPowerPorts(guards, [lead(18)])).toBe(true);
  expect(clearsPowerPorts(guards, [lead(40)])).toBe(true);
  expect(edits).toEqual([]);
  glyphs.draw([
    [
      [-86, 18],
      [15, 18],
    ],
  ]);
  expect(glyphs.report().glyphs[0]!.strokes[1]!.fromOffset.y).toBe(4);
  expect(edits).toHaveLength(2);
});
it("uses only an existing same-net port seat when its circle would touch a signal", () => {
  const tap = (x: number, net = "vss"): WirePlan["power"][number] => ({
    net,
    symbol: "ground",
    pin: "S",
    component_id: "tap" + x,
    anchor: [x, 20],
    origin: [x, 30],
    segments: [
      [
        [x, 0],
        [x, 20],
      ],
    ],
  });
  const first = tap(0),
    alt = tap(60),
    other = tap(45, "gnd");
  const signal: Segment[] = [
    [
      [-10, 30],
      [30, 30],
    ],
  ];
  expect(clearFormalSeat([first, other, alt], signal, 9.5)).toBe(alt);
  expect(clearFormalSeat([first, other], signal, 9.5)).toBeUndefined();
  expect(clearFormalSeat([first, alt], [], 9.5)).toBeUndefined();
});
const stem = { a: contact, b: { x: -46, y: 26 }, scale: 1 };
const bar = (y: number, r: number, scale = 1) => ({
  a: { x: contact.x - r, y },
  b: { x: contact.x + r, y },
  scale,
});
const negative = [stem, bar(27, 10, 2)];

it.each([
  [
    "outside",
    [
      [-86, 51],
      [4, 51],
    ],
    19,
  ],
  [
    "under the cap",
    [
      [-83, 28],
      [66, 28],
    ],
    10,
  ],
  [
    "short directional exit",
    [
      [-86, 18],
      [15, 18],
    ],
    4,
  ],
  [
    "beside the cap",
    [
      [-36, 20],
      [-36, 34],
    ],
    4,
  ],
] as const)(
  "fits the downward cap %s while preserving its anchor",
  (_, segment, depth) => {
    const ref = structuredClone(negative);
    const line: Segment = [[...segment[0]], [...segment[1]]];
    const fit = fitSupplyInk(contact, negative, [line]);
    expect(fit[0]!.a).toEqual(contact);
    expect(fit[1]!.a.y).toBe(contact.y + depth);
    expect(fit[1]!.scale).toBe(2);
    expect(negative).toEqual(ref);
  },
);
it("retains all three ground bars at a tight directional exit", () => {
  const ground: InkLine[] = [
    { ...stem, b: { x: -46, y: 18 } },
    bar(18, 6),
    bar(24, 4),
    bar(29, 2),
  ];
  const fit = fitSupplyInk(contact, ground, [
    [
      [-100, 18],
      [60, 18],
    ],
  ]);
  expect(fit[0]!.a).toEqual(contact);
  expect(fit[0]!.b.y).toBe(fit[1]!.a.y);
  expect(fit.slice(1).map((p) => p.a.y)).toEqual([9, 12, 15]);
});
it("does not move a clear positive supply or reinterpret unknown artwork", () => {
  const up = [{ ...stem, b: { x: -46, y: -10 } }, bar(-11, 10)];
  const wires: Segment[] = [
    [
      [-200, 28],
      [210, 28],
    ],
  ];
  expect(fitSupplyInk(contact, up, wires)).toBe(up);
  expect(fitSupplyInk(contact, negative, [])).toBe(negative);
});
