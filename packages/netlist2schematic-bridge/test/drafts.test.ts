import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { resolveCommittedDocumentLogicalNets } from "@icm/derived";
import { parseProject } from "@icm/project-protocol";
import { projectElectricalGraph, compareElectricalGraphs } from "@icm/netlist";
import { applyFiles } from "../src/apply-worker.js";
import { chooseEditableWire, choosePayloads } from "../src/drafts.js";
import {
  applyNativePlan,
  buildNativePlan,
  compileSnapshot,
  parseWirePlan,
  type Snapshot,
} from "../src/index.js";
import { draftMembership } from "../src/native-plan.js";
import { key, type Segment } from "../src/native-geometry.js";
import { nativeRoutes, type Contacts } from "../src/native-routes.js";
import { pythonJsonDumps, sha256 } from "../src/python-json.js";

const fixtures = join(import.meta.dirname, "draft-fixtures");
const folder = join(fixtures, "native-rc-filters");
const read = (name: string, dir = folder) =>
  readFileSync(join(dir, name), "utf8");
const draft = () => parseWirePlan(read("draft-wire-plan.json"));
const dirs: string[] = [];
function temporary() {
  const dir = mkdtempSync(join(tmpdir(), "n2s-checkpoint-"));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

it("limits an interrupted web run to drafts until a saved selection locks the drawing", () => {
  const dir = temporary();
  const partial = draft();
  const digest = partial.source_hash!;
  const full = join(dir, "candidate-3-wire-plan.json");
  writeFileSync(
    full,
    JSON.stringify({
      ...partial,
      result_kind: "complete",
      selected_candidate: "3",
      metrics: { bends: 2, crossings: 0, wirelength: 180 },
      validation: { geometry_valid: true, valid: true, complete: true },
    }),
  );
  const web = () =>
    chooseEditableWire(dir, digest, { web: true, interrupted: true });
  expect(web).toThrow("No safe full-device layout");
  writeFileSync(
    join(dir, "candidate-2-wire-plan.json"),
    JSON.stringify(partial),
  );
  expect(chooseEditableWire(dir, digest).selected_candidate).toBe("3");
  expect(web().result_kind).toBe("editable_draft");
  const normal = () => chooseEditableWire(dir, digest, { web: true });
  expect(normal).toThrow("No engine-selected web drawing");
  writeFileSync(
    join(dir, "editable-engine-report.json"),
    JSON.stringify({
      status: "editable_draft",
      selected_candidate: partial.selected_candidate,
      wire_plan: join(dir, "candidate-2-wire-plan.json"),
    }),
  );
  expect(normal().result_kind).toBe("editable_draft");
  writeFileSync(
    join(dir, "editable-engine-report.json"),
    JSON.stringify({ wire_plan: full }),
  );
  expect(web().result_kind).toBe("editable_draft");
  writeFileSync(
    join(dir, "flow-selection.json"),
    JSON.stringify({ selected_candidate: "4", source_hash: digest }),
  );
  expect(web).toThrow("Missing published flow winner");
  rmSync(join(dir, "flow-selection.json"));
  writeFileSync(join(dir, "layout-input-placement.json"), "{}");
  expect(web).toThrow("Missing published flow winner");
});

it.each(["native-rc-filters", "wired-rc-filters"])(
  "round-trips the upstream %s draft with only the two signal flightlines",
  (name) => {
    const dir = join(fixtures, name);
    const wire = parseWirePlan(read("draft-wire-plan.json", dir)),
      snapshot: Snapshot = JSON.parse(read("snapshot.json", dir));
    const profile = compileSnapshot(snapshot);
    expect(() => buildNativePlan(snapshot, profile, wire)).toThrow(
      "Cannot export an unverified engine route",
    );
    const plan = buildNativePlan(snapshot, profile, wire, { allowDraft: true });
    const { draftConnections, ...upstreamPlan } = plan;
    expect(draftConnections).toEqual(
      [
        ["C1", "1", "R1", "2"],
        ["R1", "1", "V1", "+"],
      ].map(([a, p, b, q]) => ({
        kind: "connect_endpoints",
        from: { kind: "terminal", instanceId: a, pinName: p },
        to: { kind: "terminal", instanceId: b, pinName: q },
      })),
    );
    expect(upstreamPlan).toEqual(JSON.parse(read("native-plan.json", dir)));
    expect(
      sha256(
        pythonJsonDumps(upstreamPlan, { indent: 2, ensureAscii: false }) + "\n",
      ),
    ).toBe(read("native-plan.sha256", dir).trim());
    const bytes = Buffer.from(read("project.icproj.json", dir));
    const options = {
      bytes,
      project: parseProject(bytes.toString()),
      documentId: snapshot.documentId,
      plan,
      svg: false,
    };
    expect(() => applyNativePlan(options)).toThrow(
      "EDITABLE_DRAFT_POLICY_REQUIRED",
    );
    const input = options.project.documents.find(
      (d) => d.id === snapshot.documentId,
    )!;
    if (name === "wired-rc-filters") {
      expect(input.routes.length).toBeGreaterThan(0);
      expect(input.junctions.length).toBeGreaterThan(0);
    }
    const result = applyNativePlan({ ...options, allowDraft: true });
    expect(result.report).toMatchObject({
      status: "editable_draft",
      complete: false,
      geometryValid: true,
      electricalEquivalent: true,
      visibleSignals: {
        status: "incomplete",
        remainingConnections: 2,
        nets: Object.keys(plan.signalGeometry).map((netId) => ({
          netId,
          components: 2,
        })),
      },
    });

    const reopened = parseProject(result.serialized);
    const saved = reopened.documents.find((d) => d.id === snapshot.documentId)!;
    const ownerOf = (instanceId: string, pinName: string) =>
      saved.nets.find((net) =>
        net.terminals.some(
          (t) => t.instanceId === instanceId && t.pinName === pinName,
        ),
      )!.id;
    const logical = resolveCommittedDocumentLogicalNets(saved).byBaseNetId;
    // Like a complete layout, both marker-held ground pins keep their source
    // Base Net; the draft adds no join between the two ground markers.
    const ground = (
      t: NonNullable<typeof plan.draftConnections>[number]["from"],
    ) =>
      t.kind === "terminal" &&
      ["V1.-", "C1.2"].includes(`${t.instanceId}.${t.pinName}`);
    expect(
      plan.draftConnections!.some((j) => ground(j.from) || ground(j.to)),
    ).toBe(false);
    expect(ownerOf("C1", "2")).toBe(ownerOf("V1", "-"));
    for (const net of input.nets) {
      const logicalIds = net.terminals.map(
        (pin) => logical.get(ownerOf(pin.instanceId, pin.pinName))!.id,
      );
      expect(new Set(logicalIds).size).toBe(1);
    }
    const before = projectElectricalGraph(options.project),
      after = projectElectricalGraph(reopened);
    if (before.status !== "ready" || after.status !== "ready")
      throw new Error("Expected two resolved electrical graphs");
    expect(compareElectricalGraphs(before.graph, after.graph)).toBe("equal");
  },
);

it("joins a marker-less component to the first marked component", () => {
  const snapshot: Snapshot = JSON.parse(read("snapshot.json"));
  const plan = buildNativePlan(snapshot, compileSnapshot(snapshot), draft(), {
    allowDraft: true,
  });
  const document = snapshot.project.documents.find(
    (d) => d.id === snapshot.documentId,
  )!;
  // Leave C1.2 unrouted while V1.- keeps its ground marker.
  const edits = plan.edits.filter(
    (e) =>
      !(
        e.kind === "set_route_path" &&
        e.route.start.kind === "terminal" &&
        e.route.start.instanceId === "C1" &&
        e.route.start.pinName === "2"
      ),
  );
  const { joins } = draftMembership(document, edits, plan.powerMarkers);
  expect(joins).toEqual([
    ...plan.draftConnections!,
    {
      kind: "connect_endpoints",
      from: { kind: "terminal", instanceId: "V1", pinName: "-" },
      to: { kind: "terminal", instanceId: "C1", pinName: "2" },
    },
  ]);
});

it("applies a saved wired-source draft from before draftConnections was recorded", () => {
  const source = join(fixtures, "wired-rc-filters");
  const dest = temporary();
  const output = join(dest, "layout.icproj.json");
  applyFiles([
    join(source, "snapshot.json"),
    join(source, "native-plan.json"),
    join(source, "project.icproj.json"),
    dest,
    output,
    "--allow-draft",
  ]);
  expect(JSON.parse(read("native-validation.json", dest))).toMatchObject({
    status: "editable_draft",
    complete: false,
    electricalEquivalent: true,
    visibleSignals: { remainingConnections: 2 },
  });
  expect(parseProject(readFileSync(output, "utf8")).id).toBe(
    parseProject(read("project.icproj.json", source)).id,
  );
});

it("treats a junction-owned net label as naming its conductor", () => {
  const snapshot: Snapshot = JSON.parse(read("snapshot.json"));
  const document = structuredClone(
    snapshot.project.documents.find((d) => d.id === snapshot.documentId)!,
  );
  // One source net whose two pins each reach their own junction.
  const pins = [
    { instanceId: "C1", pinName: "2" },
    { instanceId: "V1", pinName: "-" },
  ];
  const netId = "ground";
  document.nets = [{ id: netId, terminals: pins }];
  const edits: Parameters<typeof draftMembership>[1] = pins.map((pin, i) => ({
    kind: "set_route_path",
    route: {
      id: `route-${i}`,
      netId,
      start: { kind: "terminal", ...pin },
      legs: [
        {
          id: `leg-${i}`,
          mode: "manual",
          to: {
            kind: "endpoint",
            endpoint: { kind: "junction", junctionId: `j${i}` },
          },
        },
      ],
    },
  }));
  expect(draftMembership(document, edits, []).joins).toHaveLength(1);
  const labels: Parameters<typeof draftMembership>[1] = pins.map((_, i) => ({
    kind: "upsert_schematic_annotation",
    annotation: {
      id: `label-${i}`,
      kind: "net-label",
      netId,
      binding: { kind: "net-name", netId },
      anchor: {
        kind: "object",
        objectId: `j${i}`,
        localOffset: { x: 0, y: 0 },
        fallbackPosition: { x: 0, y: 0 },
      },
      alignment: "start",
      rotation: 0,
      locked: false,
    },
  }));
  // Both conductors are named by their labels: no join between them.
  expect(draftMembership(document, [...edits, ...labels], []).joins).toEqual(
    [],
  );
});

it("lets only a draft signal net keep a pin off its wire tree", () => {
  type Entry = Contacts extends Map<string, infer V> ? V : never;
  const pin = (instanceId: string, x: number): [string, Entry] => [
    key({ x, y: 0 }),
    {
      point: { x, y: 0 },
      members: [
        {
          endpoint: { kind: "terminal", instanceId, pinName: "1" },
          position: { x, y: 0 },
        },
      ],
    },
  ];
  // R2 lies beyond the escape boundary, so no stub reaches it.
  const contacts: Contacts = new Map([
    pin("R1", 0),
    pin("C1", 20),
    pin("R2", 60),
  ]);
  const segments: Segment[] = [
    [
      [0, 0],
      [20, 0],
    ],
  ];
  expect(() => nativeRoutes("n", segments, contacts)).toThrow(
    "A native terminal is absent from its planned wire tree",
  );
  const edits = nativeRoutes("n", segments, contacts, { allowIsolated: true });
  expect(edits.some((e) => e.kind === "set_route_path")).toBe(true);
  expect(JSON.stringify(edits)).not.toContain('"R2"');
});

it.each(["signalGeometry", "powerGeometry"])(
  "requires %s at the plan file boundary",
  (field) => {
    const dir = temporary(),
      path = join(dir, "plan.json");
    const plan = JSON.parse(read("native-plan.json"));
    delete plan[field];
    writeFileSync(path, JSON.stringify(plan));
    expect(() =>
      applyFiles([
        join(folder, "snapshot.json"),
        path,
        join(folder, "project.icproj.json"),
        dir,
        "unused",
        "--allow-draft",
      ]),
    ).toThrow("NATIVE_PLAN_GEOMETRY_MISSING");
  },
);

it("ranks atomic checkpoints by completion, structure, terminal progress and candidate", () => {
  const dir = temporary(),
    second = draft(),
    third = draft();
  const digest = second.source_hash!;
  third.selected_candidate = "3";
  const save = (wire: typeof second) =>
    writeFileSync(
      join(dir, `candidate-${wire.selected_candidate}-wire-plan.json`),
      JSON.stringify(wire),
    );
  const selected = () => choosePayloads(dir, digest)?.selected_candidate;
  writeFileSync(join(dir, "candidate-3-wire-plan.json.tmp"), "{");
  expect(selected()).toBeUndefined();
  save(third);
  save(second);
  expect(selected()).toBe("2");
  third.draft!.connected_terminal_fraction = 1;
  save(third);
  expect(selected()).toBe("3");
  third.draft!.structure_rank[3] = 4;
  save(third);
  expect(selected()).toBe("3");
  third.draft!.structure_rank = [0, 0, 0, 4, 0, 1, 10, 50];
  save(third);
  expect(selected()).toBe("3");
  third.draft!.structure_rank = [0, 0, 0, 4, 1, 0, 0, 0];
  save(third);
  expect(selected()).toBe("2");
  third.draft!.structure_rank = [1, 0, 0, 0];
  save(third);
  expect(selected()).toBe("2");
  third.result_kind = "complete";
  save(third);
  expect(selected()).toBe("3");
});

it.each([
  [{ source_hash: "other" }, "Stale or foreign editable candidate artifact"],
  [{ selected_candidate: "1" }, "Stale or foreign editable candidate artifact"],
  [
    { validation: { geometry_valid: false } },
    "Unverified editable candidate artifact",
  ],
] as const)("refuses a candidate with %j", (change, message) => {
  const dir = temporary(),
    wire = draft();
  writeFileSync(
    join(dir, "candidate-2-wire-plan.json"),
    JSON.stringify({ ...wire, ...change }),
  );
  expect(() => choosePayloads(dir, wire.source_hash!)).toThrow(message);
});

it.each(["1", "2", "3", "4"])(
  "honors a verified final %s over a lower-cost checkpoint",
  (id) => {
    const dir = temporary(),
      wire = draft(),
      digest = wire.source_hash!;
    const winner = join(dir, "flow-winner.json");
    const complete = {
      ...wire,
      result_kind: "complete",
      validation: { valid: true, complete: true, geometry_valid: true },
    };
    writeFileSync(
      join(dir, "candidate-2-wire-plan.json"),
      JSON.stringify({
        ...complete,
        selected_candidate: "2",
        metrics: { bends: 0, crossings: 0, wirelength: 1 },
      }),
    );
    const pipeline = {
      candidate_order: ["2", "3", id],
      selected_candidate: id,
      candidates: [{ candidate_id: id, status: "valid" }],
      reference_fallback_used: id === "1",
      composition: { selected: id === "4" ? "4" : null },
    };
    const selected = {
      ...complete,
      selected_candidate: id,
      candidate_pipeline: pipeline,
      metrics: { bends: 5, crossings: 1, wirelength: 400 },
    };
    writeFileSync(winner, JSON.stringify(selected));
    expect(chooseEditableWire(dir, digest).metrics.wirelength).toBe(400);
    const decision = join(dir, "flow-selection.json");
    writeFileSync(
      decision,
      JSON.stringify({ source_hash: digest, selected_candidate: "other" }),
    );
    expect(() => chooseEditableWire(dir, digest, { web: true })).toThrow(
      "differs from the engine selection",
    );
    writeFileSync(
      decision,
      JSON.stringify({ source_hash: digest, selected_candidate: id }),
    );
    expect(
      chooseEditableWire(dir, digest, { web: true }).selected_candidate,
    ).toBe(id);
    writeFileSync(
      join(dir, "editable-engine-report.json"),
      JSON.stringify({ wire_plan: winner, selected_candidate: id }),
    );
    expect(chooseEditableWire(dir, digest).selected_candidate).toBe(id);
    for (const bad of [
      { source_hash: "stale" },
      { validation: { valid: true } },
      { result_kind: "editable_draft" },
      { candidate_pipeline: { ...pipeline, selected_candidate: "other" } },
      { candidate_pipeline: { ...pipeline, candidates: [] } },
      ...(id === "1"
        ? [
            {
              candidate_pipeline: {
                ...pipeline,
                reference_fallback_used: false,
              },
            },
          ]
        : []),
      ...(id === "4"
        ? [{ candidate_pipeline: { ...pipeline, composition: {} } }]
        : []),
    ]) {
      writeFileSync(winner, JSON.stringify({ ...selected, ...bad }));
      expect(() => chooseEditableWire(dir, digest)).toThrow(
        "Stale or unverified flow winner",
      );
    }
    rmSync(winner);
    expect(() => chooseEditableWire(dir, digest)).toThrow(
      "Missing published flow winner",
    );
  },
);

it("honors the sidecar selection and rejects escaped or stale overrides", () => {
  const dir = temporary(),
    wire = draft(),
    digest = wire.source_hash!;
  const selected = join(dir, "selected.json");
  const override = (file: string) =>
    writeFileSync(
      join(dir, "editable-engine-report.json"),
      JSON.stringify({ wire_plan: file }),
    );
  writeFileSync(
    join(dir, "candidate-2-wire-plan.json"),
    read("draft-wire-plan.json"),
  );
  override(selected);
  writeFileSync(selected, JSON.stringify({ ...wire, selected_candidate: "3" }));
  expect(chooseEditableWire(dir, digest).selected_candidate).toBe("3");
  writeFileSync(selected, JSON.stringify({ ...wire, source_hash: "other" }));
  expect(() => chooseEditableWire(dir, digest)).toThrow(
    "Stale candidate selection",
  );
  // The override passes the same checks as a checkpoint.
  writeFileSync(selected, JSON.stringify({ ...wire, selected_candidate: "1" }));
  expect(() => chooseEditableWire(dir, digest)).toThrow(
    "Stale or foreign editable candidate artifact",
  );
  writeFileSync(
    selected,
    JSON.stringify({ ...wire, validation: { geometry_valid: false } }),
  );
  expect(() => chooseEditableWire(dir, digest)).toThrow(
    "Unverified editable candidate artifact",
  );
  override(join(folder, "draft-wire-plan.json"));
  expect(() => chooseEditableWire(dir, digest)).toThrow(
    "Candidate output escaped its directory",
  );
});
