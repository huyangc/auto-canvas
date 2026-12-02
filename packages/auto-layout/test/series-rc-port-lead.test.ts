import { diagnoseVisualQuality, resolveEndpointConnection } from "@icm/derived";
import { createRoutePath, routeEnd } from "@icm/model";
import { builtInSymbols, InMemorySymbolResolver } from "@icm/symbols";
import { expect, it } from "vitest";
import { placement } from "../src/geometry.js";
import { repairSeriesRcPortLead } from "../src/series-rc-port-lead.js";
import type { AutoLayoutResult } from "../src/types.js";
import { circuit } from "./document-fixture.js";

const resolver = new InMemorySymbolResolver(builtInSymbols);
function sideways(reverse = false) {
  const doc = circuit({ port: "port" }, { signal: ["port.P"] });
  doc.instances[0]!.placement = placement(100, 100);
  doc.netlist = {
    name: "test",
    formalParameters: [],
    terminals: [
      {
        id: "out",
        name: "out",
        netId: "signal",
        direction: "output",
        interfaceInstanceIds: ["port"],
      },
    ],
  };
  const port = { kind: "terminal", instanceId: "port", pinName: "P" } as const;
  const { contactPoint: p, outward } = resolveEndpointConnection(
    doc,
    resolver,
    port,
  )!;
  const u = outward!,
    grid = doc.presentation.grid;
  const point = (along: number, across: number) => ({
    x: p.x + grid * (along * u.x - across * u.y),
    y: p.y + grid * (along * u.y + across * u.x),
  });
  const j = { kind: "junction", junctionId: "far" } as const;
  doc.junctions.push({
    id: "far",
    netId: "signal",
    role: "branch",
    position: point(-6, 4),
  });
  const route = createRoutePath({
    id: "pending",
    netId: "signal",
    start: reverse ? j : port,
    end: reverse ? port : j,
    bends: [point(0, 4)],
    modes: ["manual", "manual"],
  });
  // Finishing may give the port branch a new ID before the router hands it
  // to the checker. The original batch still addresses the source Route.
  doc.routes.push({ ...route, id: "normalized" });
  const result: AutoLayoutResult = {
    edits: [{ kind: "set_route_path", route }],
    groups: [],
    diagnostics: [],
  };
  return { doc, result, point, route };
}

it.each([false, true])(
  "repairs the normalized port at either end and retains its original edit (%s)",
  (reverse) => {
    const { doc, result, point, route } = sideways(reverse);
    const repaired = repairSeriesRcPortLead(doc, resolver, result);
    const edit = repaired?.edits[0];
    expect(edit?.kind).toBe("set_route_path");
    if (edit?.kind !== "set_route_path")
      throw new Error("expected a repaired scalar route");
    expect(edit.route.id).toBe(route.id);
    expect(edit.route.start).toEqual(route.start);
    const bends = edit.route.legs.flatMap((l) =>
      l.to.kind === "bend" ? [l.to.position] : [],
    );
    expect(bends).toEqual(
      reverse ? [point(1, 4), point(1, 0)] : [point(1, 0), point(1, 4)],
    );
    expect(
      diagnoseVisualQuality({ ...doc, routes: [edit.route] }, resolver).map(
        (d) => d.code,
      ),
    ).not.toContain("VISUAL_TERMINAL_DEPARTURE");
  },
);
it.each(["foreign", "signal"])(
  "declines a %s crossing in the shifted approach corridor",
  (netId) => {
    const { doc, result, point } = sideways();
    if (netId === "foreign") doc.nets.push({ id: netId, terminals: [] });
    doc.junctions.push(
      ...[0.5, 2].map((along) => ({
        id: "j" + along,
        netId,
        role: "branch" as const,
        position: point(along, 2),
      })),
    );
    doc.routes.push(
      createRoutePath({
        id: "other",
        netId,
        start: { kind: "junction", junctionId: "j0.5" },
        end: { kind: "junction", junctionId: "j2" },
        bends: [],
        modes: ["manual"],
      }),
    );
    expect(repairSeriesRcPortLead(doc, resolver, result)).toBeUndefined();
  },
);
it("declines a diagonal return whose shifted diagonal would intersect another branch", () => {
  const { doc, result, point } = sideways();
  doc.junctions[0]!.position = point(-6, 11);
  const ends = [-2.2, -1.9].map((along, index) => ({
    id: "stub" + index,
    netId: "signal",
    position: point(along, 7),
  }));
  doc.junctions.push(...ends);
  doc.routes.push(
    createRoutePath({
      id: "stub",
      netId: "signal",
      start: { kind: "junction", junctionId: ends[0]!.id },
      end: { kind: "junction", junctionId: ends[1]!.id },
      bends: [],
      modes: ["manual"],
    }),
  );
  expect(
    diagnoseVisualQuality(doc, resolver).filter(
      (d) => d.code === "VISUAL_TERMINAL_DEPARTURE",
    ),
  ).toHaveLength(1);
  expect(repairSeriesRcPortLead(doc, resolver, result)).toBeUndefined();
});

it.each([false, true])(
  "checks the pending return leg even if normalization split the route (%s)",
  (reverse) => {
    const { doc, result, route, point } = sideways(reverse);
    const far = { kind: "junction", junctionId: "raw-end" } as const;
    doc.junctions.push({
      id: far.junctionId,
      netId: "signal",
      position: point(-12, 4),
    });
    const raw = (offset: number) =>
      createRoutePath({
        id: route.id,
        netId: route.netId,
        start: reverse ? far : route.start,
        end: reverse ? routeEnd(route) : far,
        bends: reverse
          ? [point(-8, 4 + offset), point(0, 4)]
          : [point(0, 4), point(-8, 4 + offset)],
        modes: ["manual", "manual", "manual"],
      });
    result.edits = [{ kind: "set_route_path", route: raw(1) }];
    expect(repairSeriesRcPortLead(doc, resolver, result)).toBeUndefined();
    result.edits = [{ kind: "set_route_path", route: raw(0) }];
    expect(repairSeriesRcPortLead(doc, resolver, result)).toBeDefined();
  },
);

it("checks the unchanged tail of the very route being repaired", () => {
  const { doc, result, point, route } = sideways();
  const bends = [point(0, 4), point(-2, 4), point(-2, 2), point(2, 2)];
  const path = createRoutePath({
    id: route.id,
    netId: route.netId,
    start: route.start,
    end: { kind: "junction", junctionId: "far" },
    bends,
    modes: bends.map(() => "manual" as const).concat("manual"),
  });
  doc.routes = [{ ...path, id: "normalized" }];
  result.edits = [{ kind: "set_route_path", route: path }];
  expect(
    diagnoseVisualQuality(doc, resolver).filter(
      (d) => d.code === "VISUAL_TERMINAL_DEPARTURE",
    ),
  ).toHaveLength(1);
  expect(repairSeriesRcPortLead(doc, resolver, result)).toBeUndefined();
});

it("declines an occupied approach and a route with multiple pending owners", () => {
  const { doc, result, point } = sideways();
  expect(
    repairSeriesRcPortLead(doc, resolver, {
      ...result,
      edits: [...result.edits, ...result.edits],
    }),
  ).toBeUndefined();
  const at = point(1, 2);
  doc.instances.push({
    id: "load",
    symbolId: "resistor",
    placement: placement(at.x, at.y),
  });
  expect(repairSeriesRcPortLead(doc, resolver, result)).toBeUndefined();
});
