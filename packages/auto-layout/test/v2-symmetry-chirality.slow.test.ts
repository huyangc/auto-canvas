import { resolveEndpointConnection } from "@icm/derived";
import { routeEnd, type Point, type SchematicDocument } from "@icm/model";
import { describe, expect, it } from "vitest";
import {
  checkGate0Integrity,
  compareEnergyV2,
  computeEnergyV2,
  planAutoLayout,
} from "../src/index.js";
import { layOutAmplifier } from "./v2-amplifier-fixture.js";

function addSegment(
  doc: SchematicDocument,
  netId: string,
  start: Point,
  end: Point,
) {
  const endpoints = [start, end].map((position) => {
    const junctionId = `crossing-${doc.junctions.length}`;
    doc.junctions.push({ id: junctionId, position, netId, role: "branch" });
    return { kind: "junction" as const, junctionId };
  });
  const id = `segment-${netId}`;
  doc.routes.push({
    id,
    netId,
    start: endpoints[0]!,
    legs: [
      {
        id: `leg-${id}`,
        to: { kind: "endpoint", endpoint: endpoints[1]! },
        mode: "manual",
      },
    ],
  });
}

describe("v2 bilateral chirality", () => {
  it("lays out mirrored loads, two differential pairs and shunt capacitors deterministically", () => {
    const { doc, resolver, options, plan, layout } = layOutAmplifier();
    expect(checkGate0Integrity(doc, layout, resolver)).toMatchObject({
      ok: true,
      reasons: [],
    });
    expect(computeEnergyV2(layout, resolver).details).toMatchObject({
      symmetryViolations: 0,
      brokenStacks: 0,
      potentialInversions: 0,
    });
    expect(planAutoLayout(doc, resolver, options)).toEqual(plan);
  }, 60_000);

  it("ranks two symmetry violations above one signal crossing and exempts cross-half bridges", () => {
    const { doc, outputNets, shiftedIds, resolver, layout } = layOutAmplifier();
    const placements = new Map(
      layout.instances.map((i) => [i.id, i.placement]),
    );
    const symmetric = structuredClone(doc);
    for (const i of symmetric.instances) i.placement = placements.get(i.id)!;
    const asymmetric = structuredClone(symmetric);
    for (const i of asymmetric.instances) {
      if (shiftedIds.has(i.id)) i.placement!.position.y += 40;
    }
    const x =
      Math.max(...symmetric.instances.map((i) => i.placement!.position.x)) +
      100;
    // An unwired drawing skips the interior port penalty. Route both
    // outputs on each side and move just the horizontal segment clear
    // of the vertical segment for the asymmetric control.
    for (const [drawing, y] of [
      [symmetric, 10],
      [asymmetric, 40],
    ] as const) {
      addSegment(drawing, outputNets[0]!, { x, y }, { x: x + 40, y });
      addSegment(
        drawing,
        outputNets[1]!,
        { x: x + 20, y: 0 },
        { x: x + 20, y: 30 },
      );
    }

    const kept = computeEnergyV2(symmetric, resolver);
    const broken = computeEnergyV2(asymmetric, resolver);
    expect(kept.details).toMatchObject({
      signalCrossings: 1,
      wireLength: 70,
      symmetryViolations: 0,
      brokenStacks: 0,
    });
    expect(broken.details).toMatchObject({
      signalCrossings: 0,
      wireLength: kept.details.wireLength,
      interiorSignalPorts: kept.details.interiorSignalPorts,
      enclosedSignalPorts: kept.details.enclosedSignalPorts,
      tightGrazedPorts: kept.details.tightGrazedPorts,
      symmetryViolations: 2,
      brokenStacks: 0,
    });
    expect(broken.struct).toBe(kept.struct);
    expect(broken.topo).toBe(kept.topo);
    expect(broken.route).toBeGreaterThan(kept.route);
    expect(compareEnergyV2(kept, broken)).toBe(-1);
  }, 30_000);
  it("routes four claimed ground markers as separate stubs and keeps signals inside the power envelope", () => {
    const { doc, layout, resolver, outputNets } = layOutAmplifier(true);
    expect(checkGate0Integrity(doc, layout, resolver)).toMatchObject({
      ok: true,
      missingConnections: 0,
      floatingPins: 0,
      lostNameClaim: undefined,
    });
    const energy = computeEnergyV2(layout, resolver);
    expect(energy.details).toMatchObject({
      envelopeBreaches: 0,
      upsideDownLabels: 0,
      symmetryViolations: 0,
      brokenStacks: 0,
      railCrossings: 0,
    });
    const markers = layout.instances.filter((i) => i.symbolId === "ground");
    const ground = layout.nets.find((n) =>
      n.terminals.some((t) => t.instanceId === markers[0]!.id),
    )!;
    const stubs = layout.routes.filter((r) => r.netId === ground.id);
    expect(stubs).toHaveLength(markers.length);
    for (const stub of stubs) {
      const a = resolveEndpointConnection(
        layout,
        resolver,
        stub.start,
      )!.contactPoint;
      const b = resolveEndpointConnection(
        layout,
        resolver,
        routeEnd(stub),
      )!.contactPoint;
      expect(a.x).toBe(b.x);
      expect(Math.abs(a.y - b.y)).toBe(2 * layout.presentation.grid);
    }
    for (const sourceLabel of doc.annotations) {
      const label = layout.annotations.find((a) => a.id === sourceLabel.id);
      expect(label?.rotation).toBeLessThan(180);
      expect(label?.anchor.kind).toBe("object");
    }
    const pairs = stubs.map((r) =>
      [r.start, routeEnd(r)].map((ep) => {
        expect(ep.kind).toBe("terminal");
        return ep.kind === "terminal" ? ep.instanceId : undefined;
      }),
    );
    const ids = new Set(markers.map((m) => m.id));
    expect(
      pairs.map(
        (ends) => ends.filter((id) => id !== undefined && ids.has(id)).length,
      ),
    ).toEqual([1, 1, 1, 1]);
    expect(
      new Set(pairs.flat().filter((id) => id !== undefined && ids.has(id))),
    ).toEqual(ids);

    const locations = layout.instances.map((i) => i.placement!.position);
    const x = Math.max(...locations.map((p) => p.x)) + 200;
    const ys = [
      Math.min(...locations.map((p) => p.y)) - 200,
      Math.max(...locations.map((p) => p.y)) + 200,
    ];
    for (const y of ys) {
      const outside = structuredClone(layout);
      addSegment(
        outside,
        outputNets[0]!,
        { x, y },
        { x: x + 4 * layout.presentation.grid, y },
      );
      const worse = computeEnergyV2(outside, resolver);
      expect(worse.details.envelopeBreaches).toBe(1);
      expect(worse.topo).toBe(energy.topo);
      expect(worse.route).toBeGreaterThan(energy.route);
    }
  }, 30_000);
});
