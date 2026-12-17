import { boxesIntersect, draftingBounds } from "@icm/auto-layout";
import { annotationClearance } from "../src/annotation-clearance.js";
import {
  hasExplicitMosBulkRoute,
  isVisibleEndpoint,
  resolveCommittedDocumentLogicalNets,
  resolveEndpointConnection,
  resolveNetLabelBinding,
} from "@icm/derived";
import { createRoutePath, routeEndpoints } from "@icm/model";
import { parseProject, serializeProject } from "@icm/project-protocol";
import { createProjectSymbolResolver, builtInSymbols } from "@icm/symbols";
import { mixedMosProject } from "./mos-fixture.js";
import { applyNativePlan } from "../src/apply.js";
import { verifyVisibleSupplies } from "../src/visible-supplies.js";
import type { NativePlan } from "../src/native-plan.js";
import type { Profile } from "../src/profile.js";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, expect, it } from "vitest";
import { layoutDocument, planDocument } from "../src/run.js";
import { browserResult } from "../src/web-result.js";
import { sha256 } from "../src/python-json.js";

const python = process.env.AUTO_CANVAS_N2S_PYTHON || "python3";
const available =
  spawnSync(python, ["-B", "-c", "import networkx"]).status === 0;

// layoutDocument spawns the built dist/apply-worker.js; build it (and the
// workspace packages it imports) so a fresh checkout exercises the real worker.
beforeAll(() => {
  if (!available) return;
  const build = spawnSync(
    "pnpm",
    ["--filter", "@icm/netlist2schematic-bridge...", "build"],
    {
      cwd: join(import.meta.dirname, "../../.."),
      stdio: "inherit",
      // pnpm is a .cmd shim on many Windows installs.
      shell: process.platform === "win32",
    },
  );
  if (build.status !== 0) throw new Error("Bridge build failed");
}, 600000);
const projectPath = join(
  import.meta.dirname,
  "fixtures/native-rc-filters/project.icproj.json",
);

it
  .skipIf(!available)
  .each([
    "two-stage-op-amp",
    "current-mirror-loaded-differential-pair",
    "simulation-rc",
    "simulation-rlc",
    "fully-differential-two-stage-op-amp",
    "five-transistor-ota-sky130",
  ])(
  "applies the engine winner as real editable objects in %s",
  async (name) => {
    const outDir = mkdtempSync(join(tmpdir(), "n2s-native-flow-"));
    const input = join(
      import.meta.dirname,
      "../../../apps/editor/src/examples",
      name + ".icproj.json",
    );
    const bytes = readFileSync(input);
    const project = parseProject(bytes.toString());
    const documentId =
      name === "five-transistor-ota-sky130"
        ? project.documents.find((d) => d.name === "ota_5t")!.id
        : project.topDocumentId;
    const json = (name: string) =>
      JSON.parse(readFileSync(join(outDir, name), "utf8"));
    try {
      const report = await layoutDocument({
        projectPath: input,
        documentId,
        outDir,
        python,
        resultPolicy: "editable",
        layoutBudget: "adaptive",
      });
      const winning = json("engine-result/layout-input-placement.json");
      expect(report).toMatchObject({
        status: "valid",
        complete: true,
        selected_candidate: winning.candidate_pipeline.selected_candidate,
        validation: { electricalEquivalent: true },
      });
      const expected = parseProject(
        readFileSync(report.native_project, "utf8"),
      );
      const result = browserResult({
        project,
        bytes,
        documentId,
        plan: json("native-plan.json"),
        validation: report.validation,
        expected,
      });
      expect(result.resultKind).toBe("complete");
      expect(result.result.edits.length).toBeGreaterThan(0);
      const saved = expected.documents.find((d) => d.id === documentId)!;
      if (name === "five-transistor-ota-sky130") {
        const original = project.documents.find((d) => d.id === documentId)!;
        const resolver = createProjectSymbolResolver(expected, builtInSymbols);
        const ink = annotationClearance(saved, resolver);
        const caps = draftingBounds(saved, resolver);
        expect(caps.length).toBeGreaterThan(0);
        const plan: NativePlan = json("native-plan.json");
        const signalPorts = new Set(
          plan.powerMarkers
            .filter((marker) => marker.style === "signal-port")
            .map((marker) => marker.instanceId),
        );
        expect(signalPorts.size).toBeGreaterThan(0);
        for (const label of saved.annotations) {
          if (
            label.binding?.kind !== "cell-terminal-name" ||
            label.anchor.kind !== "object" ||
            !signalPorts.has(label.anchor.objectId)
          )
            continue;
          const box = ink.measure(label).inkBounds;
          expect(
            caps.some((c) => boxesIntersect(c.bounds, box)),
            label.id,
          ).toBe(false);
        }
        const groups = resolveCommittedDocumentLogicalNets(saved).byBaseNetId;
        for (const device of original.instances) {
          if (device.mosBulkBinding?.origin !== "cell-default") continue;
          const old = device.mosBulkBinding.netId;
          const next = saved.instances.find(
            (i) => i.id === device.id,
          )!.mosBulkBinding!;
          expect(next.origin).toBe("cell-default");
          expect(groups.get(next.netId)?.baseNetIds).toContain(old);
          expect(groups.get(next.netId)?.conflicts).toEqual([]);
        }
      }
      // The simulation worksheets also contain free explanatory paragraphs.
      // Those can retain their own warning. No port or rail label may fail.
      for (const d of result.result.diagnostics) {
        if (d.code === "AUTO_LAYOUT_DRAWING_FOLLOW")
          expect(
            saved.drafting?.objects.some((o) =>
              d.message.endsWith("(" + o.id + ")"),
            ),
          ).toBe(true);
      }
      for (const port of saved.instances.filter((i) => i.symbolId === "port")) {
        const labels = saved.annotations.filter(
          (a) =>
            a.anchor.kind === "object" &&
            a.anchor.objectId === port.id &&
            a.visible !== false,
        );
        expect(labels).toMatchObject([{ rotation: 0 }]);
      }
      expect(readFileSync(input)).toEqual(bytes);
      if (name === "current-mirror-loaded-differential-pair") {
        const cap = saved.instances.find((i) => i.symbolId === "vdd-port")!;
        const supply = saved.annotations.filter(
          (a) =>
            a.binding?.kind === "net-name" &&
            a.binding.netId ===
              saved.nets.find((n) =>
                n.terminals.some((t) => t.instanceId === cap.id),
              )?.id,
        );
        expect(supply).toMatchObject([
          { kind: "power-label", anchor: { kind: "object", objectId: cap.id } },
        ]);
        const wire = json("engine-result/flow-winner.json");
        expect(wire.selected_candidate).toBe("4");
        expect(
          wire.power.filter(
            (item: { symbol: string }) => item.symbol === "vdd-port",
          ),
        ).toMatchObject([{ segments: expect.any(Array) }]);
        const engine = join(outDir, "private/engine");
        const cli = spawnSync(
          python,
          [
            "-B",
            join(engine, "run_flow.py"),
            join(engine, "layout-input.cir"),
            "--out-dir",
            join(outDir, "reference"),
            "--iterations",
            "20000",
            "--seed",
            "20261029",
            "--time-seconds",
            "240",
          ],
          {
            encoding: "utf8",
            env: {
              ...process.env,
              ANALOG_CANVAS_ROOT: join(engine, "analog-canvas-main"),
            },
          },
        );
        expect(cli.status, cli.stderr).toBe(0);
        const reference = json("reference/layout-input-placement.json");
        expect(winning.candidate_id).toBe(reference.candidate_id);
        expect(winning.placement).toEqual(reference.placement);
        expect(winning.routes).toEqual(reference.routes);
        expect(winning.metrics).toEqual(reference.metrics);
      }
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
  },
  600000,
);
it.skipIf(!available)(
  "returns the verified RC wire plan and preserves the source bytes",
  async () => {
    const outDir = mkdtempSync(join(tmpdir(), "n2s-plan-")),
      bytes = readFileSync(projectPath);
    // A stale caller setting must not redirect the engine's resources.
    const inherited = process.env.ANALOG_CANVAS_ROOT;
    process.env.ANALOG_CANVAS_ROOT = join(outDir, "missing-resources");
    try {
      const wire = await planDocument({
        projectPath,
        outDir,
        python,
        iterations: 2000,
      });
      expect(wire.validation.valid).toBe(true);
      expect(wire.components).toHaveLength(3);
      expect(wire).toEqual(
        JSON.parse(
          readFileSync(join(outDir, "private/engine-wire-plan.json"), "utf8"),
        ),
      );
      expect(readFileSync(projectPath)).toEqual(bytes);
    } finally {
      if (inherited === undefined) delete process.env.ANALOG_CANVAS_ROOT;
      else process.env.ANALOG_CANVAS_ROOT = inherited;
      rmSync(outDir, { recursive: true, force: true });
    }
  },
  750000,
);

it
  .skipIf(!available || process.platform === "win32")
  .each(["complete", "editable"] as const)(
  "aborts the running %s engine group within one second",
  async (resultPolicy) => {
    const dir = mkdtempSync(join(tmpdir(), "n2s-abort-")),
      pidFile = join(dir, "pid"),
      shim = join(dir, "python");
    // Observe the actual worker PID across exec. The shim runs the selected
    // interpreter with exactly the arguments and environment supplied by the bridge.
    writeFileSync(
      shim,
      `#!/bin/sh\necho $$ > '${pidFile.replaceAll("'", "'\\''")}'\nexec '${python.replaceAll("'", "'\\''")}' "$@"\n`,
      { mode: 0o755 },
    );
    const controller = new AbortController();
    const result = (
      resultPolicy === "complete" ? planDocument : layoutDocument
    )({
      resultPolicy,
      projectPath,
      outDir: join(dir, "out"),
      python: shim,
      iterations: 20000000,
      signal: controller.signal,
    }).catch((e: Error) => e);
    try {
      // A busy host can take over a second to start the worker. The one-second
      // abort budget below starts only once the process is running.
      await expect
        .poll(() => existsSync(pidFile), { interval: 10, timeout: 3000 })
        .toBe(true);
      const pid = Number(readFileSync(pidFile, "utf8"));
      await new Promise((resolve) => setTimeout(resolve, 150));
      const before = performance.now();
      controller.abort();
      expect(await result).toMatchObject({
        message: expect.stringContaining("exit 130"),
      });
      expect(() => process.kill(-pid, 0)).toThrowError(
        expect.objectContaining({ code: "ESRCH" }),
      );
      expect(performance.now() - before).toBeLessThan(1000);
    } finally {
      controller.abort();
      await result;
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

it.skipIf(!available)(
  "writes a verified editable RC drawing and preserves its source",
  async () => {
    const outDir = mkdtempSync(join(tmpdir(), "n2s-layout-")),
      before = readFileSync(projectPath);
    try {
      const report = await layoutDocument({
        outDir,
        projectPath,
        python,
        iterations: 2000,
      });
      expect(report.status).toBe("valid");
      expect(report.validation.electricalEquivalent).toBe(true);
      // The recorded T229 wire plan is still checked byte-for-byte by apply.test.ts.
      // A live CLI run produces a different placement. Pin its two artifacts
      // independently to the unmodified main checkout at b1531221.
      expect(sha256(readFileSync(report.native_project))).toBe(
        "086278e6475c2a30c707776ae15ec860a5789f9a8698d831698f2a8d996075b3",
      );
      expect(sha256(readFileSync(report.native_svg))).toBe(
        "57bd19578e4b298b97667b61b006f4a12590a696e3437d62f9023cc0232a594f",
      );
      expect(
        JSON.parse(
          readFileSync(join(outDir, "adapter-report.json"), "utf8"),
        ).steps.at(-1),
      ).toMatchObject({ stage: "native-apply-and-verify", returncode: 0 });
      expect(readFileSync(projectPath)).toEqual(before);
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
  },
  750000,
);

it.skipIf(!available)(
  "lands a drawn adder on all three native pins and preserves VCCS control nets",
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "n2s-footprint-"));
    try {
      const project = parseProject(readFileSync(projectPath, "utf8"));
      const doc = project.documents[0]!;
      const source = doc.instances.find((i) => i.id === "V1")!;
      source.symbolId = "vccs";
      source.reference = "G1";
      for (const label of doc.annotations) {
        if (
          label.kind === "instance-label" &&
          label.binding?.kind === "instance-reference" &&
          label.binding.instanceId === source.id
        )
          delete label.formatOverride;
      }
      delete source.importProvenance;
      source.netlist = {
        binding: { kind: "primitive", deviceClass: "vccs" },
        control: {
          kind: "voltage",
          positiveNetId: doc.nets[2]!.id,
          negativeNetId: doc.nets[1]!.id,
        },
        parameters: { transconductance: "2m" },
      };
      doc.instances.push({ id: "X1", symbolId: "adder", placement: null });
      doc.nets.forEach((net, index) =>
        net.terminals.push({
          instanceId: "X1",
          pinName: ["A", "B", "Y"][index]!,
        }),
      );
      const input = join(dir, "footprint.icproj.json");
      writeFileSync(input, serializeProject(project));
      const report = await layoutDocument({
        projectPath: input,
        outDir: join(dir, "result"),
        python,
        iterations: 2000,
        resultPolicy: "editable",
        layoutBudget: "adaptive",
      });
      expect(report.validation).toMatchObject({
        complete: true,
        electricalEquivalent: true,
        exactPinGeometry: true,
      });
      const output = parseProject(readFileSync(report.native_project, "utf8"))
        .documents[0]!;
      expect(output.instances.find((i) => i.id === source.id)?.netlist).toEqual(
        source.netlist,
      );
      for (const net of doc.nets)
        expect(output.nets.find((n) => n.id === net.id)?.terminals).toEqual(
          expect.arrayContaining(net.terminals),
        );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
  750000,
);

it.skipIf(!available)(
  "preserves the two conductors of each named ground, VDD and signal group",
  async () => {
    const input = join(
      import.meta.dirname,
      "split-fixtures/two-filters.icproj.json",
    );
    const outDir = mkdtempSync(join(tmpdir(), "n2s-separate-"));
    try {
      const bytes = readFileSync(input, "utf8");
      const report = await layoutDocument({
        projectPath: input,
        outDir,
        python,
        iterations: 2000,
      });
      expect(report.status).toBe("valid");
      const project = parseProject(readFileSync(report.native_project, "utf8"));
      const doc = project.documents[0]!;
      const groups = (document: typeof doc) =>
        resolveCommittedDocumentLogicalNets(document).groups.map(
          ({ name, scope, baseNetIds }) => ({ name, scope, baseNetIds }),
        );
      expect(groups(doc)).toEqual(groups(parseProject(bytes).documents[0]!));
      const profile: Profile = JSON.parse(
        readFileSync(join(outDir, "private/adapter-profile.json"), "utf8"),
      );
      expect(profile.net_names).toEqual({
        "0-1": "0",
        "0-2": "vss",
        "VDD-1": "vdd",
        "VDD-2": "vcc",
        "MID-1": "mid",
        "MID-2": expect.stringMatching(/^n_[0-9a-f]{12}$/u),
      });
      const resolver = createProjectSymbolResolver(project, builtInSymbols);
      const labels = doc.annotations.filter(
        (a) => a.kind === "net-label" && a.id.startsWith("n2s-split-label-"),
      );
      expect(labels.map((a) => a.netId).sort()).toEqual(["MID-1", "MID-2"]);
      for (const label of labels) {
        expect(resolveNetLabelBinding(doc, resolver, label)?.netId).toBe(
          label.netId,
        );
        expect(doc.connectivityEvidence).toContainEqual(
          expect.objectContaining({
            kind: "name-claim",
            netId: label.netId,
            name: "MID",
            scope: "global",
            owner: { kind: "net-label", annotationId: label.id },
          }),
        );
      }
      expect(readFileSync(input, "utf8")).toBe(bytes);
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
  },
  750000,
);

it.skipIf(!available)(
  "verifies the formal ground glyph on its new junction-owned conductor",
  async () => {
    const projectPath = join(
      import.meta.dirname,
      "split-fixtures/formal-ground.icproj.json",
    );
    const outDir = mkdtempSync(join(tmpdir(), "n2s-formal-split-"));
    try {
      const report = await layoutDocument({
        projectPath,
        outDir,
        python,
        iterations: 2000,
      });
      const plan: NativePlan = JSON.parse(
        readFileSync(join(outDir, "native-plan.json"), "utf8"),
      );
      const project = parseProject(readFileSync(report.native_project, "utf8"));
      const doc = project.documents[0]!;
      const glyph = plan.powerPresentation.glyphs.find(
        (g) => g.owner.kind === "junction",
      )!;
      const owner = glyph.owner;
      if (owner.kind !== "junction")
        throw new Error("Expected a junction-owned glyph");
      const fragment = doc.junctions.find(
        (j) => j.id === owner.junctionId,
      )!.netId;
      expect(fragment).not.toBe(glyph.netId);
      expect(
        resolveCommittedDocumentLogicalNets(doc).byBaseNetId.get(glyph.netId)
          ?.baseNetIds,
      ).toContain(fragment);
      expect(report.validation.visibleSupplies.presentation).toMatchObject({
        status: "valid",
        glyphs: 2,
        strokes: 8,
      });

      // On a subsequent layout these are two authored conductors. Geometry
      // matches both, but the old glyph still claims the other conductor.
      const ground = plan.powerGeometry[glyph.netId]!;
      for (const id of [glyph.netId, fragment]) {
        const net = doc.nets.find((n) => n.id === id)!;
        plan.powerGeometry[id] = {
          ...ground,
          terminals: net.terminals.map((t) => ({ kind: "terminal", ...t })),
        };
      }
      const resolver = createProjectSymbolResolver(project, builtInSymbols);
      expect(() =>
        verifyVisibleSupplies(doc, resolver, plan, doc, project),
      ).toThrow("NATIVE_SUPPLY_ARTWORK_WRONG_OWNER");
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
  },
  750000,
);

function namedGroundFilters(formal: boolean) {
  const project = parseProject(
    readFileSync(
      new URL("./split-fixtures/two-filters.icproj.json", import.meta.url),
      "utf8",
    ),
  );
  const doc = project.documents[0]!;
  for (const branch of [1, 2]) {
    if (formal && branch === 1) continue;
    const netId = `0-${branch}`;
    const markerId = `G${branch}`;
    const net = doc.nets.find((n) => n.id === netId)!;
    doc.connectivityEvidence = doc.connectivityEvidence.filter(
      (e) => e.netId !== netId,
    );
    if (formal && branch === 2) {
      doc.instances.find((i) => i.id === markerId)!.symbolId = "port";
      net.terminals.find((t) => t.instanceId === markerId)!.pinName = "P";
      doc.routes.find((r) => r.netId === netId)!.legs[0]!.to = {
        kind: "endpoint",
        endpoint: { kind: "terminal", instanceId: markerId, pinName: "P" },
      };
      doc.netlist!.terminals.push({
        id: "formal-ground",
        name: "0",
        netId,
        direction: "passive",
        interfaceInstanceIds: [markerId],
      });
    } else {
      doc.instances = doc.instances.filter((i) => i.id !== markerId);
      doc.routes = doc.routes.filter((r) => r.netId !== netId);
      net.terminals = net.terminals.filter((t) => t.instanceId !== markerId);
    }
    const labelId = `label-${netId}`;
    doc.annotations.push({
      id: labelId,
      kind: "net-label",
      netId,
      binding: { kind: "net-name", netId },
      anchor: {
        kind: "object",
        objectId: `C${branch}`,
        localOffset: { x: 0, y: 20 },
        fallbackPosition: { x: (branch - 1) * 200, y: 260 },
      },
      alignment: "start",
      rotation: 0,
      locked: false,
    });
    doc.connectivityEvidence.push({
      id: `claim-${netId}`,
      kind: "name-claim",
      name: "0",
      netId,
      owner: { kind: "net-label", annotationId: labelId },
      scope: "global",
    });
  }
  return project;
}

// Known limit: a split 0 named only by labels exports as global node 0, but
// the generated ground markers export it as a formal VSS pin. Electrical
// equivalence refuses that interface change, and no layout is published.
it.skipIf(!available)(
  "refuses a label-only split 0 net whose ground markers change its interface",
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "n2s-ground-label-"));
    const outDir = join(dir, "out");
    try {
      const input = join(dir, "input.icproj.json");
      writeFileSync(input, serializeProject(namedGroundFilters(false)));
      await expect(
        layoutDocument({
          projectPath: input,
          outDir,
          python,
          iterations: 2000,
        }),
      ).rejects.toThrow("NATIVE_ELECTRICAL_EQUIVALENCE_FAILED");
      expect(
        readdirSync(outDir).filter((f) => f.endsWith("-layout.icproj.json")),
      ).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
  750000,
);

it.skipIf(!available).each(["formal"] as const)(
  "draws ground on both conductors of a %s split 0 net",
  async (variant) => {
    const formal = variant === "formal";
    const project = namedGroundFilters(formal);
    const group = resolveCommittedDocumentLogicalNets(
      project.documents[0]!,
    ).byBaseNetId.get("0-2");
    expect(group).toMatchObject({
      name: "0",
      baseNetIds: ["0-1", "0-2"],
      powerDomain: formal ? "ground" : "none",
    });
    const dir = mkdtempSync(join(tmpdir(), "n2s-ground-alias-"));
    const outDir = join(dir, "out");
    try {
      const input = join(dir, "input.icproj.json");
      writeFileSync(input, serializeProject(project));
      const report = await layoutDocument({
        projectPath: input,
        outDir,
        python,
        iterations: 2000,
      });
      expect(report.status).toBe("valid");
      const plan: NativePlan = JSON.parse(
        readFileSync(join(outDir, "native-plan.json"), "utf8"),
      );
      const markers = plan.powerMarkers.filter((m) =>
        ["0-1", "0-2"].includes(m.netId),
      );
      expect(markers.map((m) => [m.netId, m.style]).sort()).toEqual([
        ["0-1", "ground"],
        ["0-2", formal ? "formal-power-port" : "ground"],
      ]);
      if (formal) {
        expect(plan.powerPresentation.glyphs).toMatchObject([
          {
            netId: "0-2",
            owner: { kind: "terminal", instanceId: "G2" },
            style: "ground",
            sourceSymbol: "ground",
          },
        ]);
      }
      const saved = parseProject(readFileSync(report.native_project, "utf8"))
        .documents[0]!;
      for (const marker of markers.filter((m) => m.style === "ground")) {
        expect(
          saved.instances.find((i) => i.id === marker.instanceId)?.symbolId,
        ).toBe("ground");
        expect(saved.connectivityEvidence).toContainEqual(
          expect.objectContaining({
            kind: "name-claim",
            netId: marker.netId,
            name: "0",
            powerDomain: "ground",
            owner: { kind: "power-marker", objectId: marker.instanceId },
          }),
        );
      }
      expect(
        resolveCommittedDocumentLogicalNets(saved).byBaseNetId.get("0-2"),
      ).toMatchObject({
        name: "0",
        baseNetIds: ["0-1", "0-2"],
        powerDomain: "ground",
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
  750000,
);

it.skipIf(!available)(
  "completes the editable candidate schedule within the shared RC budget",
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "n2s-editable-"));
    try {
      const report = await layoutDocument({
        projectPath,
        outDir: dir,
        resultPolicy: "editable",
        layoutBudget: "adaptive",
        python,
        iterations: 2000,
      });
      const expected = {
        status: "valid",
        complete: true,
        result_policy: "editable",
        budget: { total_seconds: 300 },
        draft: null,
        draft_metrics: null,
        layout_budget_policy: "adaptive",
      };
      expect(report).toMatchObject(expected);
      expect(
        JSON.parse(readFileSync(join(dir, "adapter-report.json"), "utf8")),
      ).toMatchObject(expected);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
  310000,
);

it.skipIf(!available || process.platform === "win32")(
  "publishes the last checked draft after sidecar exit 124, including its remaining connections",
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "n2s-editable-checkpoint-"));
    try {
      const shim = join(dir, "checkpoint");
      const fixture = join(
        import.meta.dirname,
        "draft-fixtures/native-rc-filters/draft-wire-plan.json",
      );
      // Simulate the sidecar boundary only. The supervisor, saved plan,
      // editable apply worker and project publication all run normally.
      writeFileSync(
        shim,
        `#!${process.execPath}
const fs = require('node:fs'), path = require('node:path');
const core = process.argv[process.argv.indexOf('--out-dir') + 1];
fs.mkdirSync(core);
fs.copyFileSync(${JSON.stringify(fixture)}, path.join(core, 'candidate-2-wire-plan.json'));
process.exit(124);
`,
        { mode: 0o755 },
      );
      const bytes = readFileSync(projectPath);
      const outDir = join(dir, "out");
      const report = await layoutDocument({
        bytes,
        project: parseProject(bytes.toString()),
        outDir,
        python: shim,
        resultPolicy: "editable",
      });
      expect(report).toMatchObject({
        status: "editable_draft",
        complete: false,
        engine_metrics: null,
        draft: { remaining_connections: 2 },
        validation: {
          geometryValid: true,
          electricalEquivalent: true,
          visibleSignals: { status: "incomplete", remainingConnections: 2 },
        },
      });
      expect(
        JSON.parse(readFileSync(join(outDir, "adapter-report.json"), "utf8")),
      ).toMatchObject({
        draft_metrics: report.draft_metrics,
        steps: expect.arrayContaining([
          expect.objectContaining({ stage: "core-flow", returncode: 124 }),
        ]),
      });
      expect(existsSync(report.native_project)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

it
  .skipIf(!available || process.platform === "win32")
  .each(["complete", "editable_draft", "refused"] as const)(
  "tries the other saved RC candidate when native verification refuses the selection (%s)",
  async (outcome) => {
    const dir = mkdtempSync(join(tmpdir(), "n2s-alternate-"));
    try {
      const outDir = join(dir, "out");
      const bytes = readFileSync(projectPath);
      const full = JSON.parse(
        readFileSync(
          join(
            import.meta.dirname,
            "fixtures/native-rc-filters/engine-wire-plan.json",
          ),
          "utf8",
        ),
      );
      const draft = JSON.parse(
        readFileSync(
          join(
            import.meta.dirname,
            "draft-fixtures/native-rc-filters/draft-wire-plan.json",
          ),
          "utf8",
        ),
      );
      full.result_kind = "complete";
      full.source_hash = draft.source_hash;
      full.validation.geometry_valid = true;
      const alternate =
        outcome === "editable_draft" ? draft : structuredClone(full);
      alternate.selected_candidate = "3";
      // Displace the device but retain the engine's reported pins and routes.
      full.components[0].position.x += 100;
      if (outcome === "refused") alternate.components[1].position.x += 100;
      writeFileSync(
        join(dir, "candidate-2-wire-plan.json"),
        JSON.stringify(full),
      );
      writeFileSync(
        join(dir, "candidate-3-wire-plan.json"),
        JSON.stringify(alternate),
      );
      const shim = join(dir, "sidecar");
      writeFileSync(
        shim,
        `#!${process.execPath}
const fs = require('node:fs'), path = require('node:path');
const core = process.argv[process.argv.indexOf('--out-dir') + 1];
fs.mkdirSync(core);
for (const id of [2, 3]) {
  const file = 'candidate-' + id + '-wire-plan.json';
  fs.copyFileSync(path.join(__dirname, file), path.join(core, file));
}
fs.writeFileSync(path.join(core, 'editable-engine-report.json'), JSON.stringify({wire_plan: path.join(core, 'candidate-2-wire-plan.json')}));
`,
        { mode: 0o755 },
      );
      const result = layoutDocument({
        projectPath,
        outDir,
        python: shim,
        resultPolicy: "editable",
        totalSeconds: 30,
      });
      if (outcome === "refused") {
        const refusal = await result.catch((error: Error) => error);
        const log = (suffix: string) =>
          readFileSync(
            join(outDir, "logs/native-apply-and-verify" + suffix + ".log"),
            "utf8",
          );
        expect(log("")).not.toEqual(log("-alternate"));
        const adapter = JSON.parse(
          readFileSync(join(outDir, "adapter-report.json"), "utf8"),
        );
        const original = "native-apply-and-verify failed (exit 1); " + log("");
        expect(refusal).toBeInstanceOf(Error);
        expect(refusal).toMatchObject({ message: original });
        expect(adapter.message).toBe(original);
        expect(
          readdirSync(outDir).filter(
            (f) =>
              f.endsWith("-layout.icproj.json") || f.endsWith("-layout.svg"),
          ),
        ).toEqual([]);
      } else {
        const report = await result;
        const expected = {
          selected_candidate: "3",
          status: outcome === "complete" ? "valid" : "editable_draft",
          complete: outcome === "complete",
          validation: {
            electricalEquivalent: true,
            exactPinGeometry: true,
            roundtripVerified: true,
          },
        };
        expect(report).toMatchObject(expected);
        expect(
          JSON.parse(readFileSync(join(outDir, "adapter-report.json"), "utf8")),
        ).toMatchObject(expected);
        expect(
          JSON.parse(
            readFileSync(join(outDir, "private/engine-wire-plan.json"), "utf8"),
          ).selected_candidate,
        ).toBe("3");
        expect(existsSync(report.native_project)).toBe(true);
        expect(existsSync(report.native_svg)).toBe(true);
        expect(
          JSON.parse(readFileSync(join(outDir, "native-plan.json"), "utf8"))
            .resultKind,
        ).toBe(outcome);
      }
      expect(readFileSync(projectPath)).toEqual(bytes);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

it.skipIf(!available)(
  "verifies off-grid MOS contacts and preserves authored body leads on a default rail",
  async () => {
    const project = await mixedMosProject();
    const source = project.documents[0]!;
    const body = (instanceId: string) =>
      ({ kind: "terminal", instanceId, pinName: "B" }) as const;
    const well = source.nets.find((net) =>
      net.terminals.some((t) => t.instanceId === "M3" && t.pinName === "B"),
    )!;
    source.mosBulkDefaults!.nmosNetId = well.id;
    source.routes.push(
      createRoutePath({
        id: "authored-body",
        netId: well.id,
        start: body("M3"),
        end: { kind: "terminal", instanceId: "R1", pinName: "1" },
        bends: [],
        modes: ["auto"],
        presentation: "bulk-dashed",
      }),
    );
    const bytes = Buffer.from(serializeProject(project));
    const dir = mkdtempSync(join(tmpdir(), "n2s-body-bias-"));
    try {
      const result = await layoutDocument({
        project,
        bytes,
        outDir: dir,
        python,
        iterations: 2000,
        resultPolicy: "editable",
        layoutBudget: "adaptive",
      });
      expect(result.validation).toMatchObject({
        complete: true,
        electricalEquivalent: true,
        exactPinGeometry: true,
        roundtripVerified: true,
        nativeAudit: { unsafeProblems: [] },
      });
      const saved = parseProject(readFileSync(result.native_project, "utf8"));
      const doc = saved.documents[0]!;
      const resolver = createProjectSymbolResolver(saved, builtInSymbols);
      const plan: NativePlan = JSON.parse(
        readFileSync(join(dir, "native-plan.json"), "utf8"),
      );
      for (const instanceId of ["M1", "M3"]) {
        const endpoint = body(instanceId);
        expect(isVisibleEndpoint(doc, resolver, endpoint)).toBe(true);
        const connection = resolveEndpointConnection(doc, resolver, endpoint)!;
        expect(connection.escapePath).toEqual([
          connection.contactPoint,
          connection.gridLanding,
        ]);
        expect(plan.expectedPins).toContainEqual({
          endpoint,
          position: connection.contactPoint,
        });
      }
      expect(isVisibleEndpoint(doc, resolver, body("M2"))).toBe(false);
      expect(hasExplicitMosBulkRoute(doc, "M1")).toBe(false);
      const bodyLeads = doc.routes.filter((route) =>
        routeEndpoints(route).some(
          (e) =>
            e.kind === "terminal" && e.instanceId === "M3" && e.pinName === "B",
        ),
      );
      expect(bodyLeads.length).toBeGreaterThan(0);
      for (const route of bodyLeads)
        expect(route.presentation).toBe("bulk-dashed");

      for (const edit of plan.edits)
        if (edit.kind === "set_route_path") delete edit.route.presentation;
      expect(() =>
        applyNativePlan({
          bytes,
          project,
          documentId: source.id,
          plan,
          svg: false,
        }),
      ).toThrow("NATIVE_MOS_BODY_HIDDEN: M3.B");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
  750000,
);

it.skipIf(!available)(
  "keeps an authored body lead dashed when it joins a default-bound four-contact MOS",
  async () => {
    const project = await mixedMosProject();
    const source = project.documents[0]!;
    const binding = {
      origin: "cell-default",
      netId: source.nets.find((net) =>
        net.terminals.some((t) => t.instanceId === "M1" && t.pinName === "B"),
      )!.id,
    } as const;
    source.mosBulkDefaults!.pmosNetId = binding.netId;
    const pmos = project.componentDefinitions!.find(
      (d) => d.symbol.id === "pmos",
    )!.symbol;
    pmos.variants.push({ id: "four-terminal", hiddenPinNames: [] });
    const follower = source.instances.find((i) => i.id === "M1")!;
    follower.symbolVariantId = "four-terminal";
    follower.mosBulkBinding = binding;
    // Only M1.B and M3.B remain on this bias net after removing the shunt.
    source.instances = source.instances.filter((i) => i.id !== "R1");
    for (const net of source.nets)
      net.terminals = net.terminals.filter((t) => t.instanceId !== "R1");
    const body = (instanceId: string) =>
      ({ kind: "terminal", instanceId, pinName: "B" }) as const;
    source.junctions.push({
      id: "bias-junction",
      netId: binding.netId,
      position: { x: 0, y: 0 },
    });
    source.routes.push(
      createRoutePath({
        id: "authored-body",
        netId: binding.netId,
        start: body("M3"),
        end: { kind: "junction", junctionId: "bias-junction" },
        bends: [],
        modes: ["auto"],
        presentation: "bulk-dashed",
      }),
    );
    const bytes = Buffer.from(serializeProject(project));
    const dir = mkdtempSync(join(tmpdir(), "n2s-body-binding-"));
    try {
      const result = await layoutDocument({
        project,
        bytes,
        outDir: dir,
        python,
        iterations: 2000,
      });
      expect(result.validation.complete).toBe(true);
      const saved = parseProject(readFileSync(result.native_project, "utf8"))
        .documents[0]!;
      expect(
        saved.instances.find((i) => i.id === "M1")!.mosBulkBinding,
      ).toEqual(binding);
      expect(hasExplicitMosBulkRoute(saved, "M3")).toBe(true);
      expect(hasExplicitMosBulkRoute(saved, "M1")).toBe(false);
      const plan: NativePlan = JSON.parse(
        readFileSync(join(dir, "native-plan.json"), "utf8"),
      );
      const ordinary = plan.edits.find(
        (e) =>
          e.kind === "set_route_path" &&
          routeEndpoints(e.route).some(
            (p) =>
              p.kind === "terminal" &&
              p.instanceId === "M1" &&
              p.pinName === "B",
          ),
      );
      if (ordinary?.kind !== "set_route_path")
        throw new Error("Missing M1.B branch");
      ordinary.route.presentation = "bulk-dashed";
      expect(() =>
        applyNativePlan({
          project,
          bytes,
          documentId: source.id,
          plan,
          svg: false,
        }),
      ).toThrow("NATIVE_MOS_BULK_BINDING_CHANGED: M1.B");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
  750000,
);
