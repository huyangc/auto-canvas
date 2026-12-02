import { createRoutePath } from "@icm/model";
import { builtInSymbols, InMemorySymbolResolver } from "@icm/symbols";
import { describe, expect, it } from "vitest";
import { placement, withPlacements } from "../src/geometry.js";
import {
  preservesSeriesRcContext,
  seriesRcAlignment,
  seriesRcPlacements,
} from "../src/series-rc-layout.js";
import { circuit } from "./document-fixture.js";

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

it("moves both members of a protected passive pair together, preserving row and order", () => {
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
