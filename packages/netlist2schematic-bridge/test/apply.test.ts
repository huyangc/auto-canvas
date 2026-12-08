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
import { parseProject, serializeProject } from "@icm/project-protocol";
import {
  buildNativePlan,
  applyNativePlan,
  compileSnapshot,
  snapshotDocument,
} from "../src/index.js";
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
it.each(["complete", "editable_draft"] as const)(
  "rejects a %s plan that omitted an unplaced connected marker",
  (resultKind) => {
    const { read, wire } = fixture();
    const project = parseProject(read("project.icproj.json"));
    const doc = project.documents[0]!;
    const ground = doc.nets.find((net) =>
      net.terminals.some((t) => t.instanceId === "V1" && t.pinName === "-"),
    )!;
    doc.instances.push({
      id: "source-ground",
      symbolId: "ground",
      placement: null,
    });
    ground.terminals.push({ instanceId: "source-ground", pinName: "0" });
    doc.connectivityEvidence.push({
      id: "ground-claim",
      kind: "name-claim",
      name: "0",
      netId: ground.id,
      owner: { kind: "power-marker", objectId: "source-ground" },
      scope: "global",
      powerDomain: "ground",
    });
    const bytes = Buffer.from(serializeProject(project));
    const snapshot = snapshotDocument(project, doc.id, bytes);
    const profile = compileSnapshot(snapshot);
    const apply = (plan: ReturnType<typeof buildNativePlan>) =>
      applyNativePlan({
        bytes,
        project,
        documentId: doc.id,
        plan,
        svg: false,
        allowDraft: true,
      });
    if (resultKind === "complete") {
      const result = apply(buildNativePlan(snapshot, profile, wire));
      const saved = parseProject(result.serialized).documents[0]!;
      expect(
        saved.instances.find((i) => i.id === "source-ground")?.placement,
      ).toBeTruthy();
    }
    // Simulate a planner that lost the marker. It will generate an equivalent
    // ground symbol while the source marker is still in the tray.
    const plan = buildNativePlan(snapshot, { ...profile, markers: [] }, wire);
    expect(() => apply({ ...plan, resultKind })).toThrow(
      `Unplaced connected Cell Pin or power marker source-ground on net ${ground.id}`,
    );
  },
);

it.each([true, false])(
  "verifies a second Cell Pin on a separately drawn Vin conductor (placed %s)",
  (placed) => {
    const { read, wire } = fixture("formal-port");
    const project = parseProject(read("project.icproj.json"));
    const doc = project.documents[0]!;
    const vin = doc.netlist!.terminals.find((p) => p.name === "vin")!;
    const placement = placed
      ? {
          position: { x: 50, y: 200 },
          rotation: 0 as const,
          mirror: "none" as const,
        }
      : null;
    doc.instances.push({ id: "second-vin", symbolId: "port", placement });
    doc.nets.push({
      id: "second-vin-net",
      terminals: [{ instanceId: "second-vin", pinName: "P" }],
    });
    doc.netlist!.terminals.push({
      ...vin,
      id: "second-vin-terminal",
      netId: "second-vin-net",
      interfaceInstanceIds: ["second-vin"],
    });
    const bytes = Buffer.from(serializeProject(project));
    const snapshot = snapshotDocument(project, doc.id, bytes);
    const plan = buildNativePlan(snapshot, compileSnapshot(snapshot), wire);
    const apply = () =>
      applyNativePlan({ bytes, project, documentId: doc.id, plan, svg: false });
    if (!placed) {
      expect(apply).toThrow(
        "Unplaced connected Cell Pin or power marker second-vin on net second-vin-net",
      );
      return;
    }
    const result = apply();
    expect(result.report.complete).toBe(true);
    expect(
      parseProject(result.serialized).documents[0]!.instances.find(
        (i) => i.id === "second-vin",
      )?.placement,
    ).toEqual(placement);
  },
);

it("applies a layout with an unused, unplaced Cell Pin", () => {
  const { read, wire } = fixture();
  const project = parseProject(read("project.icproj.json"));
  const doc = project.documents[0]!;
  doc.instances.push({ id: "unused-pin", symbolId: "port", placement: null });
  doc.nets.push({
    id: "unused-net",
    terminals: [{ instanceId: "unused-pin", pinName: "P" }],
  });
  doc.netlist!.terminals.push({
    id: "unused-terminal",
    name: "unused",
    netId: "unused-net",
    direction: "input",
    interfaceInstanceIds: ["unused-pin"],
  });
  const bytes = Buffer.from(serializeProject(project));
  const snapshot = snapshotDocument(project, doc.id, bytes);
  const plan = buildNativePlan(snapshot, compileSnapshot(snapshot), wire);
  const result = applyNativePlan({
    bytes,
    project,
    documentId: doc.id,
    plan,
    svg: false,
  });
  expect(result.report).toMatchObject({
    complete: true,
    electricalEquivalent: true,
  });
  expect(
    parseProject(result.serialized).documents[0]!.netlist!.terminals,
  ).toContainEqual(doc.netlist!.terminals.at(-1));
});

it.each(["implicit", "explicit"] as const)(
  "compiles and verifies a Cell Pin used only by an %s hidden NMOS body",
  (membership) => {
    const { read, wire } = fixture("native-common-source");
    const project = parseProject(read("project.icproj.json"));
    const doc = project.documents[0]!;
    const ground = doc.nets.find(
      (n) => n.id === doc.mosBulkDefaults!.nmosNetId,
    )!;
    ground.terminals = ground.terminals.filter(
      (t) => !(t.instanceId === "XM1" && t.pinName === "B"),
    );
    doc.mosBulkDefaults!.nmosNetId = "body-net";
    doc.instances.push({ id: "body-pin", symbolId: "port", placement: null });
    doc.nets.push({
      id: "body-net",
      terminals: [
        { instanceId: "body-pin", pinName: "P" },
        ...(membership === "explicit"
          ? [{ instanceId: "XM1", pinName: "B" }]
          : []),
      ],
    });
    doc.netlist!.terminals.push({
      id: "body-terminal",
      name: "body",
      direction: "inout",
      netId: "body-net",
      interfaceInstanceIds: ["body-pin"],
    });
    const bytes = Buffer.from(serializeProject(project));
    const snapshot = snapshotDocument(project, doc.id, bytes);
    expect(snapshot.symbols.XM1!.pins.map((pin) => pin.name)).not.toContain(
      "B",
    );
    const profile = compileSnapshot(snapshot);
    expect(profile.ports).toContainEqual(
      expect.objectContaining({ instance_id: "body-pin", net_id: "body-net" }),
    );
    const plan = buildNativePlan(snapshot, profile, wire);
    const result = applyNativePlan({
      bytes,
      project,
      documentId: doc.id,
      plan,
      svg: false,
    });
    expect(result.report).toMatchObject({
      complete: true,
      electricalEquivalent: true,
    });
    const saved = parseProject(result.serialized).documents[0]!;
    expect(saved.mosBulkDefaults?.nmosNetId).toBe("body-net");
    expect(
      saved.instances.find((i) => i.id === "body-pin")?.placement,
    ).toBeNull();
    expect(saved.nets.find((n) => n.id === "body-net")?.terminals).toEqual(
      doc.nets.find((n) => n.id === "body-net")!.terminals,
    );
  },
);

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
