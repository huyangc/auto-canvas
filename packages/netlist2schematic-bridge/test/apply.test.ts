import { expect, it } from "vitest";
import {
  readdirSync,
  readFileSync,
  mkdtempSync,
  writeFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { applyFiles } from "../src/apply-worker.js";
import { join } from "node:path";
import { parseProject } from "@icm/project-protocol";
import { buildNativePlan, applyNativePlan } from "../src/index.js";
import { pythonJsonDumps } from "../src/python-json.js";
import { fixture } from "./apply-fixture.js";

it.each(
  readdirSync(join(import.meta.dirname, "fixtures")).filter(
    (f) => f !== "constrained-rc",
  ),
)("matches the upstream plan, project, SVG and validation for %s", (name) => {
  const { read, snapshot, profile, wire } = fixture(name);
  const plan = buildNativePlan(snapshot, profile, wire);
  expect(pythonJsonDumps(plan, { indent: 2, ensureAscii: false }) + "\n").toBe(
    read("native-plan.json.golden"),
  );
  const bytes = Buffer.from(read("project.icproj.json"));
  const applied = applyNativePlan({
    bytes,
    project: parseProject(bytes.toString()),
    plan,
    documentId: snapshot.documentId,
    svg: true,
  });
  expect(applied.serialized).toBe(read("layout.icproj.json.golden"));
  expect(applied.svg).toBe(read("layout.svg.golden"));
  const validation = JSON.parse(read("native-validation.json.golden"));
  delete validation.output;
  expect(applied.report).toEqual(validation);
});
it("rejects a project object that differs from the hashed source bytes", () => {
  const { read, snapshot, profile, wire } = fixture();
  const plan = buildNativePlan(snapshot, profile, wire);
  const bytes = Buffer.from(read("project.icproj.json"));
  const project = parseProject(bytes.toString());
  const instance = project.documents
    .find((d) => d.id === snapshot.documentId)
    ?.instances.find((i) => i.netlist);
  if (!instance?.netlist) throw new Error("Expected a netlisted instance");
  instance.netlist = {
    ...instance.netlist,
    parameters: { ...instance.netlist.parameters, changed: "1" },
  };
  expect(() =>
    applyNativePlan({
      bytes,
      project,
      plan,
      documentId: snapshot.documentId,
      svg: false,
    }),
  ).toThrow("STALE_INPUT");
});
it("refuses a draft that leaves no connection to route", () => {
  const { read, snapshot, profile, wire } = fixture();
  // A fully routed layout labelled as a draft, as a timed-out candidate
  // checkpoint can be when every signal net is already connected.
  const plan = {
    ...buildNativePlan(snapshot, profile, wire),
    resultKind: "editable_draft" as const,
  };
  const bytes = Buffer.from(read("project.icproj.json"));
  expect(() =>
    applyNativePlan({
      bytes,
      project: parseProject(bytes.toString()),
      plan,
      documentId: snapshot.documentId,
      svg: false,
      allowDraft: true,
    }),
  ).toThrow("NATIVE_DRAFT_WITHOUT_REMAINING_CONNECTIONS");
});
it("rejects drafts and unverified geometry before constructing edits", () => {
  const { snapshot, profile, wire } = fixture();
  expect(() =>
    buildNativePlan(snapshot, profile, {
      ...wire,
      result_kind: "editable_draft",
    }),
  ).toThrow("Editable drafts require");
  expect(() =>
    buildNativePlan(snapshot, profile, {
      ...wire,
      validation: { valid: false },
    }),
  ).toThrow("Cannot export an unverified engine route");
});
it.each(["stale revision", "changed conductor"])(
  "rejects %s without modifying the project",
  (kind) => {
    const { snapshot, profile, wire, read } = fixture();
    const plan = buildNativePlan(snapshot, profile, wire),
      before = read("project.icproj.json");
    if (kind === "stale revision") plan.expectedRevision++;
    else {
      const routes = plan.edits.filter((e) => e.kind === "set_route_path");
      routes[0]!.route.netId = routes[1]!.route.netId;
      routes[0]!.route.start = routes[1]!.route.start;
    }
    const output = mkdtempSync(join(tmpdir(), "n2s-rejected-"));
    const folder = join(import.meta.dirname, "fixtures/native-rc-filters");
    try {
      const planPath = join(output, "native-plan.json");
      writeFileSync(planPath, JSON.stringify(plan));
      const apply = () =>
        applyFiles([
          join(folder, "snapshot.json"),
          planPath,
          join(folder, "project.icproj.json"),
          output,
          join(output, "project-layout.icproj.json"),
        ]);
      if (kind === "stale revision") {
        expect(apply).toThrow("STALE_INPUT");
        expect(readdirSync(output)).toEqual(["native-plan.json"]);
      } else {
        expect(apply).toThrow("NATIVE_ELECTRICAL_EQUIVALENCE_FAILED");
        expect(readdirSync(output).sort()).toEqual([
          "native-plan.json",
          "native-validation.json",
        ]);
        expect(
          JSON.parse(
            readFileSync(join(output, "native-validation.json"), "utf8"),
          ),
        ).toMatchObject({
          status: "failed",
          code: "NATIVE_ELECTRICAL_EQUIVALENCE_FAILED",
          documentId: plan.documentId,
        });
      }
      expect(readFileSync(join(folder, "project.icproj.json"), "utf8")).toBe(
        before,
      );
    } finally {
      rmSync(output, { recursive: true, force: true });
    }
  },
);
