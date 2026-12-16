import { expect, it } from "vitest";
import { parseProject } from "@icm/project-protocol";
import { applyNativePlan } from "../src/apply.js";
import { buildNativePlan } from "../src/native-plan.js";
import { signalPortLeaf } from "../src/signal-port.js";
import { browserResult, verifyWebWinner } from "../src/web-result.js";
import { fixture } from "./apply-fixture.js";

function branch(): Parameters<typeof signalPortLeaf>[0] {
  return {
    source: { x: 0, y: 0 },
    direction: { x: 1, y: 0 },
    lines: [
      [
        [0, 0],
        [18, 0],
      ],
    ],
    others: [],
    bodies: [{ x: -30, y: -20, width: 34, height: 40 }],
    box: { x: -14, y: -7, width: 18, height: 14 },
    landing: { x: 0, y: 0 },
    rotation: 180,
    pitch: 2,
  };
}

it("continues an existing short stub without leaving an unused tail", () => {
  const seat = signalPortLeaf(branch());
  expect(seat.tap).toEqual({ x: 18, y: 0 });
  expect(seat.anchor.x).toBeGreaterThan(seat.tap.x);
  expect(seat.anchor.y).toBe(0);
});

it("exits an isolated host through its nearest pin face only", () => {
  const input = branch();
  input.lines = [];
  input.host = input.bodies[0];
  expect(signalPortLeaf(input).tap).toEqual(input.source);
  expect(() =>
    signalPortLeaf({ ...input, direction: { x: -1, y: 0 } }),
  ).toThrow("No clear");
  input.bodies.push({ x: 7, y: -1, width: 1, height: 2 });
  expect(() => signalPortLeaf(input)).toThrow("No clear");
});

it("checks the entire added lead against foreign wires, same-net returns and symbols", () => {
  const input = branch();
  input.others.push([
    [26, -10],
    [26, 10],
  ]);
  input.lines.push(
    [
      [0, 0],
      [0, 10],
    ],
    [
      [0, 10],
      [34, 10],
    ],
  );
  input.bodies.push({ x: 30, y: -6, width: 14, height: 14 });
  const original = structuredClone(input);
  const seat = signalPortLeaf(input);
  expect(seat.tap).toEqual({ x: 18, y: 0 });
  expect(seat.anchor.x).toBe(18);
  expect(seat.anchor.y).toBeLessThan(0);
  expect(input).toEqual(original);
});

it("rejects an enclosed signal without changing any engine route", () => {
  const input = branch();
  input.bodies.push({ x: 6, y: -50, width: 80, height: 100 });
  const before = structuredClone(input);
  expect(() => signalPortLeaf(input)).toThrow("No clear signal port lead");
  expect(input).toEqual(before);
});

it("replays port-only edits with unchanged device poses, pin order and core intervals", () => {
  const { snapshot, profile, wire, read } = fixture("formal-port");
  const original = JSON.stringify(wire);
  const bytes = Buffer.from(read("project.icproj.json"));
  const plan = buildNativePlan(snapshot, profile, wire, {
    reseatSignalPorts: true,
  });
  const options = {
    project: snapshot.project,
    bytes,
    documentId: snapshot.documentId,
    plan,
  };
  const applied = applyNativePlan({ ...options, svg: false });
  const expected = parseProject(applied.serialized);
  const result = browserResult({
    ...options,
    validation: applied.report,
    expected,
  });
  expect(result.validation.visibleSignals).toMatchObject({
    checked: true,
    remainingConnections: 0,
  });
  expect(
    result.validation.visibleSignals.nets?.every(
      (n) => n.coreCovered && n.cycles === 0,
    ),
  ).toBe(true);
  expect(JSON.stringify(wire)).toBe(original);
  const winner = {
    ...wire,
    selected_candidate: "4",
    result_kind: "complete",
    source_hash: plan.source.sha256,
  };
  const doc = expected.documents.find((d) => d.id === snapshot.documentId)!;
  const check = (id = "4") =>
    verifyWebWinner(winner, id, profile.net_names, plan, doc);
  expect(() => check()).not.toThrow();
  expect(() => check("2")).toThrow("WEB_ENGINE_WINNER_MISMATCH");
  const pose = doc.instances.find(
    (i) => i.id === wire.components[0]!.instance_id,
  )!.placement!;
  pose.position.x += 2;
  expect(() => check()).toThrow("WEB_ENGINE_PLACEMENT_MISMATCH");
  pose.position.x -= 2;
  Object.values(plan.signalGeometry)[0]!.coreSegments = [];
  expect(() => check()).toThrow("WEB_ENGINE_ROUTE_MISMATCH");
});
