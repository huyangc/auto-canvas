import { createRoutePath, type Point } from "@icm/model";
import { builtInSymbols, InMemorySymbolResolver } from "@icm/symbols";
import { expect, it } from "vitest";
import { placement, withPlacements } from "../src/geometry.js";
import { placeMultiHostPort } from "../src/multi-host-port.js";
import { portLeadReading } from "../src/port-lead-reading.js";
import { auditRouting } from "../src/routing-audit.js";
import { circuit } from "./document-fixture.js";

const resolver = new InMemorySymbolResolver(builtInSymbols);
function path(from: string, to: string, bends: Point[]) {
  const terminal = (id: string) => ({
    kind: "terminal" as const,
    instanceId: id,
    pinName: id === "tap" ? "P" : "2",
  });
  return createRoutePath({
    id: from + "-" + to,
    netId: "sample",
    start: terminal(from),
    end: terminal(to),
    bends,
    modes: Array.from({ length: bends.length + 1 }, () => "auto" as const),
  });
}

const farPort = { x: 250, y: 150 };
const nearPort = { x: 130, y: 110 };
// b-to-c keeps two elbows on either channel. Moving it inward can shorten
// the sheet independently of the lead under test.
const channel = (x: number) =>
  path("b", "c", [
    { x, y: 190 },
    { x, y: 300 },
  ]);
it.each([
  {
    port: farPort,
    x: 140,
    row: 140,
    channelX: -100,
    oldLength: 710,
    length: 550,
    oldLead: 180,
    lead: 20,
    accept: true,
  },
  {
    port: farPort,
    x: 140,
    row: 20,
    channelX: -100,
    oldLength: 710,
    length: 710,
    oldLead: 180,
    lead: 20,
    accept: false,
  },
  {
    port: nearPort,
    x: 150,
    row: 140,
    channelX: 0,
    oldLength: 550,
    length: 360,
    oldLead: 20,
    lead: 30,
    accept: false,
  },
])(
  "selects the straight lead on an equal-bend page with wire length $length (accept $accept)",
  ({ port, x, row, channelX, oldLength, length, oldLead, lead, accept }) => {
    const source = circuit(
      { a: "resistor", b: "capacitor", c: "resistor", tap: "port" },
      { sample: ["a.2", "b.2", "c.2", "tap.P"] },
    );
    source.netlist = {
      name: "sensor",
      formalParameters: [],
      terminals: [
        {
          id: "measurement",
          name: "read",
          netId: "sample",
          direction: "passive",
          interfaceInstanceIds: ["tap"],
        },
      ],
    };
    const incumbent = withPlacements(
      source,
      new Map([
        ["a", placement(100, 100, "none", 270)],
        ["b", placement(60, 210, "none", 180)],
        ["c", placement(10, 320, "none", 180)],
        ["tap", placement(port.x, port.y)],
      ]),
    );
    incumbent.routes = [
      path("tap", "a", [{ x: port.x, y: 100 }]),
      path("a", "b", [{ x: 120, y: 190 }]),
      channel(-100),
    ];
    expect(auditRouting(incumbent, resolver)).toMatchObject({
      bends: 4,
      wireLength: oldLength,
      crossings: 0,
    });
    expect(portLeadReading(incumbent, resolver, "sample", "tap")).toMatchObject(
      { bends: 1, length: oldLead },
    );
    const prior = { edits: [], groups: [], diagnostics: [] },
      candidate = { ...prior };
    let tested = false;
    const result = placeMultiHostPort(
      source,
      resolver,
      { candidate: prior, final: incumbent },
      () => false,
      (seats) => {
        const at = seats.get("tap")!.position;
        if (at.x !== x || at.y !== 100) return;
        const final = withPlacements(source, seats);
        final.routes = [
          path("tap", "a", []),
          path("a", "b", [
            { x: 120, y: row },
            { x: 60, y: row },
          ]),
          channel(channelX),
        ];
        expect(auditRouting(final, resolver)).toMatchObject({
          bends: 4,
          wireLength: length,
          crossings: 0,
          unsafeProblems: [],
        });
        expect(portLeadReading(final, resolver, "sample", "tap")).toMatchObject(
          { bends: 0, length: lead, facing: true },
        );
        tested = true;
        return { candidate, final };
      },
    );
    expect(tested).toBe(true);
    expect(result).toBe(accept ? candidate : prior);
  },
);
