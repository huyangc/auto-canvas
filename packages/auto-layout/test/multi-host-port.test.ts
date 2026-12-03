import { builtInSymbols, InMemorySymbolResolver } from "@icm/symbols";
import { expect, it } from "vitest";
import type { Placement } from "../src/types.js";
import { placement, withPlacements } from "../src/geometry.js";
import {
  multiHostPortSeats,
  placeMultiHostPort,
} from "../src/multi-host-port.js";
import { circuit } from "./document-fixture.js";

const resolver = new InMemorySymbolResolver(builtInSymbols);
function candidatePorts(
  quarterTurn = false,
  obstructed = false,
  facingAway = true,
) {
  const names = quarterTurn
    ? (["bias", "reference", "sense", "rail", "observer"] as const)
    : (["load", "branch", "node", "tap", "free"] as const);
  const [a, b, net, port, obstacle] = names;
  const source = circuit(
    {
      [a]: "resistor",
      [b]: "capacitor",
      [port]: "port-filled",
      [obstacle]: "resistor",
    },
    { [net]: [a + ".2", b + ".2", port + ".P"] },
  );
  source.netlist = {
    name: "amplifier",
    formalParameters: [],
    terminals: [
      {
        id: "external",
        direction: "passive",
        name: "measurement",
        interfaceInstanceIds: [port],
        netId: net,
      },
    ],
  };
  const at = (x: number, y: number) =>
    quarterTurn ? { x: 400 - y, y: x } : { x, y };
  const pose = (x: number, y: number, rotation: 0 | 90 | 180 | 270) => ({
    ...placement(
      x,
      y,
      "none",
      quarterTurn
        ? ({ 0: 90, 90: 180, 180: 270, 270: 0 } as const)[rotation]
        : rotation,
    ),
    position: at(x, y),
  });
  const poses = new Map<string, Placement>([
    [a, pose(100, 100, 270)],
    [b, pose(60, 170, 0)],
    [port, pose(180, 240, facingAway ? 90 : 180)],
    [obstacle, obstructed ? pose(150, 100, 0) : pose(20, 20, 0)],
  ]);
  const trials = [...multiHostPortSeats(source, resolver, poses)];
  expect(source.routes).toHaveLength(0);
  for (const trial of trials)
    for (const part of [a, b, obstacle])
      expect(trial.seats.get(part)).toEqual(poses.get(part));
  return {
    source,
    poses,
    at,
    positions: trials.map((t) => t.seats.get(port)!.position),
  };
}
it.each([false, true])(
  "uses the declared hosts for both the direct lead and the shared row on an unrouted net (rotated and renamed %s)",
  (turn) => {
    const { positions, at } = candidatePorts(turn);
    expect(positions.slice(0, 2)).toEqual([at(60, 210), at(60, 220)]);
    expect(positions).toContainEqual(at(140, 100));
    expect(positions).toContainEqual(at(140, 190));
  },
);
it("keeps a foreign body out of a proposed seat and leaves a port already facing its hosts alone", () => {
  const { positions, at } = candidatePorts(false, true);
  expect(positions).not.toContainEqual(at(140, 100));
  expect(positions).toContainEqual(at(140, 190));
  expect(candidatePorts(false, false, false).positions).toEqual([]);
});

it("stops checking sites before yielding a second position", () => {
  const { source, poses } = candidatePorts(false, true);
  let cancelled = false;
  const trials = multiHostPortSeats(source, resolver, poses, () => cancelled);
  expect(trials.next().done).toBe(false);
  cancelled = true;
  expect(trials.next().done).toBe(true);
});
it("tries at most two complete routes on a page with more than forty instances", () => {
  const { source, poses } = candidatePorts();
  for (let n = 0; n < 40; n++) {
    const id = "remote-" + n;
    const p = placement(500 + 100 * n, 500);
    source.instances.push({ id, symbolId: "resistor", placement: p });
    poses.set(id, p);
  }
  const final = withPlacements(source, poses);
  const candidate = { edits: [], groups: [], diagnostics: [] };
  let attempts = 0;
  expect(
    placeMultiHostPort(
      source,
      resolver,
      { final, candidate },
      () => false,
      () => {
        attempts++;
        return undefined;
      },
    ),
  ).toBe(candidate);
  expect(attempts).toBe(2);
});

it("uses the opposite open edge and breaks equal distances by host ID after terminal reordering", () => {
  const source = circuit(
    { a: "resistor", Z: "resistor", tap: "port" },
    { sample: ["a.2", "Z.2", "tap.P"] },
  );
  source.netlist = {
    name: "sensor",
    formalParameters: [],
    terminals: [
      {
        id: "measurement",
        name: "sample",
        direction: "passive",
        interfaceInstanceIds: ["tap"],
        netId: "sample",
      },
    ],
  };
  // The marker faces right and both equally distant hosts exit left.
  const poses = new Map([
    ["a", placement(100, 100, "none", 90)],
    ["Z", placement(100, 200, "none", 90)],
    ["tap", placement(200, 150)],
  ]);
  const positions = () =>
    [...multiHostPortSeats(source, resolver, poses)].map(
      (s) => s.seats.get("tap")!.position,
    );
  const before = positions();
  expect(before[0]).toEqual({ x: 60, y: 200 });
  expect(before).toContainEqual({ x: 60, y: 100 });
  source.nets[0]!.terminals.reverse();
  expect(positions()).toEqual(before);
});
