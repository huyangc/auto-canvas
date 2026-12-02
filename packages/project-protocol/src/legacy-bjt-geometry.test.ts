import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { resolveRouteGeometry } from "@icm/derived";
import { createEmptyProject, type CircuitProject } from "@icm/model";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { parseProject, serializeProject } from "./index.js";

const source = readFileSync(
  "fixtures/gallery-redline/ycg43babwa.icproj.json",
  "utf8",
);

function baseWire(project: CircuitProject) {
  const document = project.documents[0]!;
  const route = document.routes.find((r) => r.id === "route-ui-7")!;
  return resolveRouteGeometry(
    document,
    createProjectSymbolResolver(project, builtInSymbols),
    route,
  )!.vertices.map((v) => v.point);
}

describe("legacy Razavi BJT wire geometry", () => {
  it("opens LTC3452 at the original Q1 landing and keeps its manual route through save/reopen", () => {
    const project = parseProject(source);
    const points = [
      { x: 210, y: 430 },
      { x: 210, y: 330 },
      { x: 220, y: 330 },
    ];
    expect(baseWire(project)).toEqual(points);
    const document = project.documents[0]!;
    expect(document.routes.find((r) => r.id === "route-ui-7")).toEqual(
      JSON.parse(source).documents[0].routes.find(
        (r: { id: string }) => r.id === "route-ui-7",
      ),
    );
    const reopened = parseProject(serializeProject(project));
    expect(baseWire(reopened)).toEqual(points);
    expect(reopened.documents[0]!.routes).toEqual(document.routes);
    expect(serializeProject(reopened)).toBe(serializeProject(project));
  });

  it("keeps a deliberate diagonal on a PNP and the historical collector/emitter order", () => {
    const raw = JSON.parse(source);
    const document = raw.documents[0];
    document.instances.find((i: { id: string }) => i.id === "Q1").symbolId =
      "pnp";
    document.routes.find(
      (r: { id: string }) => r.id === "route-ui-7",
    ).legs[0].to.position.x = 180;
    const project = parseProject(JSON.stringify(raw));
    expect(baseWire(project).slice(0, 2)).toEqual([
      { x: 210, y: 430 },
      { x: 180, y: 330 },
    ]);
    const pins = createProjectSymbolResolver(project, []).resolve("pnp")!
      .definition.pins;
    expect(pins.map((p) => [p.name, p.at])).toEqual([
      ["C", { x: 0, y: 30 }],
      ["B", { x: -40, y: 0 }],
      ["E", { x: 0, y: -30 }],
    ]);
  });

  it.each([
    [51, -40],
    [52, -30],
    [53, -30],
  ])("uses the recorded library epoch for schema %i", (version, x) => {
    const project = createEmptyProject("bjt", "BJT");
    project.documents[0]!.instances.push({
      id: "Q",
      reference: "Q1",
      symbolId: "npn",
      placement: { position: { x: 0, y: 0 }, rotation: 0, mirror: "none" },
    });
    const loaded = parseProject(
      JSON.stringify({ ...project, schemaVersion: version }),
    );
    expect(
      createProjectSymbolResolver(loaded, builtInSymbols)
        .resolve("npn")!
        .definition.pins.find((p) => p.name === "B")!.at.x,
    ).toBe(x);
  });

  it("respects a captured BJT even with a legacy file version", () => {
    const project = createEmptyProject("custom", "Custom");
    project.documents[0]!.instances.push({
      id: "Q",
      reference: "Q1",
      symbolId: "npn",
      placement: { position: { x: 0, y: 0 }, rotation: 0, mirror: "none" },
    });
    const symbol = structuredClone(builtInSymbols.find((s) => s.id === "npn")!);
    symbol.pins.find((p) => p.name === "B")!.at.x = -50;
    const loaded = parseProject(
      JSON.stringify({
        ...project,
        schemaVersion: 51,
        componentDefinitions: [{ symbol }],
      }),
    );
    expect(loaded.componentDefinitions![0]!.symbol).toEqual(symbol);
  });

  it("leaves other library locks and projects with unresolved references to their own catalog", () => {
    const raw = JSON.parse(source);
    raw.symbolLibrary.hash = "custom";
    expect(
      parseProject(JSON.stringify(raw)).componentDefinitions,
    ).toBeUndefined();
    raw.symbolLibrary.hash = "razavi-reference-v1";
    raw.documents[0].instances.find(
      (i: { id: string }) => i.id === "R1",
    ).symbolId = "custom-resistor";
    expect(
      parseProject(JSON.stringify(raw)).componentDefinitions,
    ).toBeUndefined();
  });
});
