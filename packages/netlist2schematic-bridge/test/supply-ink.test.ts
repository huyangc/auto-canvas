import { expect, it } from "vitest";
import {
  clearFormalSeat,
  fitSupplyInk,
  type InkLine,
} from "../src/supply-ink.js";
import type { WirePlan } from "../src/run.js";
import type { Segment } from "../src/native-geometry.js";

const contact = { x: -46, y: 8 };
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
