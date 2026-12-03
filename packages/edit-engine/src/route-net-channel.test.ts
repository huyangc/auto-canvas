import { expect, it } from "vitest";
import { assignChannelTrack } from "./route-net-channel.js";
import type { ClearPath } from "./route-clearance.js";

it("checks a reserved track against the tree at the instant its edge is joined", () => {
  const a = { x: 0, y: 0 },
    b = { x: 100, y: 0 };
  const from = { kind: "terminal" as const, instanceId: "left", pinName: "p" };
  const to = { kind: "terminal" as const, instanceId: "right", pinName: "p" };
  const path: ClearPath = {
    points: [a, { x: 0, y: -10 }, { x: 100, y: -10 }, b],
    waypoints: [
      { x: 0, y: -10 },
      { x: 100, y: -10 },
    ],
    cornerOrder: "vertical-first",
    cost: 160,
  };
  const assign = (segments: Parameters<typeof assignChannelTrack>[5]) =>
    assignChannelTrack(
      path,
      { from: to, to: from, track: -30 },
      from,
      to,
      10,
      segments,
      { path: () => path, conflict: () => null },
      () => false,
    );
  // The earlier branch joins the same tip and leaves it on an independent leg.
  expect(assign([[a, { x: -10, y: 0 }]])).toMatchObject({
    points: [a, { x: 0, y: -30 }, { x: 100, y: -30 }, b],
  });
  // A new tap or a positive collinear overlap on the seed would change the tree.
  expect(
    assign([
      [
        { x: 50, y: -30 },
        { x: 50, y: -20 },
      ],
    ]),
  ).toBe(path);
  expect(assign([[a, { x: 0, y: -5 }]])).toBe(path);
});
