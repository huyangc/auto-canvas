import { diagnoseVisualQuality, resolveEndpointConnection } from "@icm/derived";
import { createRoutePath } from "@icm/model";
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
it("declines a foreign crossing in the approach corridor", () => {
  const { doc, result, point } = sideways();
  doc.nets.push({ id: "foreign", terminals: [] });
  doc.junctions.push(
    ...[0, 2].map((along) => ({
      id: "j" + along,
      netId: "foreign",
      role: "branch" as const,
      position: point(along, 2),
    })),
  );
  doc.routes.push(
    createRoutePath({
      id: "other",
      netId: "foreign",
      start: { kind: "junction", junctionId: "j0" },
      end: { kind: "junction", junctionId: "j2" },
      bends: [],
      modes: ["manual"],
    }),
  );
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
