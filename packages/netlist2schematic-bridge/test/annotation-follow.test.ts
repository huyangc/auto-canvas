import { expect, it } from "vitest";
import {
  createLabelClearanceContext,
  resolveEndpointPoint,
  resolveVisualAnchor,
} from "@icm/derived";
import {
  createRoutePath,
  type Annotation,
  type SchematicDocument,
} from "@icm/model";
import { serializeProject } from "@icm/project-protocol";
import {
  builtInSymbols,
  createProjectSymbolResolver,
  type SymbolResolver,
} from "@icm/symbols";
import {
  applyNativePlan,
  browserResult,
  buildNativePlan,
  compileSnapshot,
  snapshotDocument,
} from "../src/index.js";
import { fixture } from "./apply-fixture.js";

function oldStub(
  document: SchematicDocument,
  resolver: SymbolResolver,
  instanceId: string,
  pinName: string,
) {
  const endpoint = { kind: "terminal", instanceId, pinName } as const;
  const net = document.nets.find((n) =>
    n.terminals.some(
      (p) => p.instanceId === instanceId && p.pinName === pinName,
    ),
  )!;
  const tip = resolveEndpointPoint(document, resolver, endpoint)!;
  const junction = {
    id: "old-" + instanceId,
    netId: net.id,
    position: { x: tip.x, y: tip.y - 40 },
    role: "route-anchor" as const,
  };
  document.junctions.push(junction);
  const route = createRoutePath({
    id: "wire-" + instanceId,
    netId: net.id,
    start: endpoint,
    end: { kind: "junction", junctionId: junction.id },
    bends: [],
    modes: ["manual"],
  });
  document.routes.push(route);
  return { tip, net, junction, route };
}

function amplifierWithSupplyLabel() {
  const { snapshot: fixtureSnapshot, wire } = fixture("native-common-source");
  const project = fixtureSnapshot.project;
  const source = project.documents[0]!;
  const resolver = createProjectSymbolResolver(project, builtInSymbols);
  const { junction, net } = oldStub(source, resolver, "RD", "1");
  const label: Annotation = {
    id: "authored-VDD",
    kind: "power-label",
    content: { runs: [{ kind: "text", value: "vdd" }] },
    anchor: {
      kind: "object",
      objectId: junction.id,
      localOffset: { x: 10, y: 0 },
      fallbackPosition: { x: junction.position.x + 10, y: junction.position.y },
    },
    netId: net.id,
    alignment: "start",
    rotation: 0,
    locked: false,
  };
  function publish() {
    const bytes = Buffer.from(serializeProject(project));
    const snapshot = snapshotDocument(project, source.id, bytes);
    const plan = buildNativePlan(snapshot, compileSnapshot(snapshot), wire);
    const options = { project, bytes, documentId: source.id, plan, svg: false };
    const applied = applyNativePlan(options);
    return { options, plan, applied };
  }
  return { source, resolver, label, publish };
}

it.each(["value first", "label first"])(
  "keeps a re-anchored supply label clear of a displaced value with the %s",
  (order) => {
    const { source, resolver, label, publish } = amplifierWithSupplyLabel();
    const value: Annotation = {
      id: "authored-value",
      kind: "instance-value",
      content: { runs: [{ kind: "text", value: "Gain" }] },
      anchor: label.anchor,
      alignment: "start",
      rotation: 0,
      locked: false,
    };
    source.annotations.push(
      ...(order === "value first" ? [value, label] : [label, value]),
    );
    const { applied } = publish();
    const saved = applied.project.documents[0]!;
    expect(applied.report.drawingWarnings).toContainEqual(
      expect.objectContaining({ objectId: value.id }),
    );
    expect(saved.annotations.find((a) => a.id === value.id)?.anchor.kind).toBe(
      "free",
    );
    const attached = saved.annotations.find((a) => a.id === label.id)!;
    expect(resolveVisualAnchor(saved, resolver, attached.anchor).resolved).toBe(
      true,
    );
    expect(attached.anchor.kind).not.toBe("free");
    const clearance = createLabelClearanceContext(saved, resolver);
    expect(clearance.conflicts(attached)).not.toContain(value.id);
  },
);

it("retains the supply label's preferred seat when the displaced value has no displayed parameter", () => {
  const { source, label, publish } = amplifierWithSupplyLabel();
  source.annotations.push(label);
  const savedLabel = () =>
    publish().applied.project.documents[0]?.annotations.find(
      (annotation) => annotation.id === label.id,
    );
  const preferred = savedLabel()?.anchor;
  expect(preferred?.kind).toBe("object");
  source.annotations.unshift({
    id: "absent-parameter",
    kind: "instance-value",
    binding: {
      kind: "instance-value",
      instanceId: "RD",
      parameter: "unassigned",
    },
    anchor: label.anchor,
    alignment: "start",
    rotation: 0,
    locked: false,
  });
  expect(savedLabel()?.anchor).toEqual(preferred);
});

it("publishes a junction power label, a route current marker and only the remaining supply cap labels", () => {
  const { source, resolver, label, publish } = amplifierWithSupplyLabel();
  const { route, tip } = oldStub(source, resolver, "CL", "1");
  const current: Annotation = {
    id: "authored-arrow",
    kind: "route-marker",
    markerKind: "current",
    content: { runs: [{ kind: "text", value: "I" }] },
    anchor: {
      kind: "route",
      routeId: route.id,
      legId: route.legs[0]!.id,
      t: 0.5,
      normalOffset: -20,
      direction: "reverse",
      orientation: "follow",
      fallbackPosition: { x: tip.x - 20, y: tip.y - 20 },
    },
    alignment: "start",
    rotation: 0,
    locked: false,
  };
  source.annotations.push(label, current);
  const { options, plan, applied } = publish();
  const browser = browserResult({
    ...options,
    validation: applied.report,
    expected: applied.project,
  });
  expect(browser.resultKind).toBe("complete");
  const saved = applied.project.documents[0]!;
  const seatedLabel = saved.annotations.find((a) => a.id === label.id)!;
  expect(seatedLabel.anchor.kind).not.toBe("free");
  expect(seatedLabel.content).toEqual(label.content);
  expect(
    resolveVisualAnchor(saved, resolver, seatedLabel.anchor).resolved,
  ).toBe(true);
  const powerCaps = plan.powerMarkers.filter((p) => p.style === "positive-cap");
  expect(powerCaps).toHaveLength(2);
  const capIds = new Set(powerCaps.map((p) => p.instanceId));
  expect(
    saved.annotations.filter(
      (a) =>
        a.kind === "net-label" &&
        a.anchor.kind === "object" &&
        capIds.has(a.anchor.objectId),
    ),
  ).toHaveLength(1);
  const arrow = saved.annotations.find((a) => a.id === current.id)!;
  expect(arrow).toMatchObject({
    markerKind: "current",
    content: current.content,
    anchor: { kind: "route", direction: "reverse", orientation: "follow" },
  });
  if (arrow.anchor.kind !== "route") throw Error("missing current route");
  const anchor = arrow.anchor;
  const output = saved.nets.find((n) =>
    n.terminals.some((p) => p.instanceId === "CL" && p.pinName === "1"),
  )!;
  expect(saved.routes.find((r) => r.id === anchor.routeId)?.netId).toBe(
    output.id,
  );
  expect(resolveVisualAnchor(saved, resolver, anchor).resolved).toBe(true);
});
