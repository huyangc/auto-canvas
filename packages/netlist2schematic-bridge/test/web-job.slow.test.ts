import { execFileSync, spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { expect, it } from "vitest";
import { netlistPresentation } from "@icm/auto-layout";
import { executeTransaction } from "@icm/edit-engine";
import { createEmptyProject } from "@icm/model";
import { parseProject } from "@icm/project-protocol";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";

const available = Boolean(process.env.AUTO_CANVAS_N2S_PYTHON);
const entry = join(import.meta.dirname, "../dist/web-job.js");
function start(
  folder: string,
  {
    mixed,
    presentation,
    copies = 1,
    presentationBytes,
    python = process.env.AUTO_CANVAS_N2S_PYTHON,
  }: {
    mixed?: boolean;
    presentation?: "netlist";
    copies?: number;
    presentationBytes?: number;
    python?: string;
  } = {},
) {
  const project = parseProject(
    readFileSync(
      join(
        import.meta.dirname,
        "fixtures/native-rc-filters/project.icproj.json",
      ),
      "utf8",
    ),
  );
  const original = project.documents[0]!;
  if (!original.netlist) throw new Error("Expected the imported RC netlist");
  for (let i = 1; i < copies; i++) {
    const name = "rc-" + i;
    project.documents.push({
      ...original,
      id: name,
      name,
      netlist: { ...original.netlist, name },
    });
  }
  if (mixed)
    project.documents.unshift({
      ...createEmptyProject("empty", "Empty").documents[0]!,
      id: "empty",
      name: "Empty",
    });
  writeFileSync(
    join(folder, "worker-request.json"),
    JSON.stringify({
      type: "plan",
      runId: 1,
      presentation,
      presentationBytes,
      project,
      documentIds: project.documents.map((d) => d.id),
    }),
  );
  const child = spawn(process.execPath, [entry, folder], {
    detached: true,
    stdio: "inherit",
    env: { ...process.env, AUTO_CANVAS_N2S_PYTHON: python },
  });
  const done = new Promise<number | null>((ok, fail) => {
    child.once("error", fail);
    child.once("close", ok);
  });
  return { project, original, child, done };
}

it.skipIf(!available)(
  "returns a refusal and a verified RC transaction from the same worker",
  async () => {
    const folder = mkdtempSync(join(tmpdir(), "n2s-web-mixed-"));
    const { project, original, child, done } = start(folder, { mixed: true });
    try {
      expect(await done).toBe(0);
      const [refused, good] = JSON.parse(
        readFileSync(join(folder, "results.json"), "utf8"),
      );
      expect(refused).toMatchObject({
        documentId: "empty",
        result: {
          edits: [],
          groups: [],
          diagnostics: [
            {
              code: "NETLIST2SCHEMATIC_REFUSED",
              severity: "error",
              rule: "python-adapter",
            },
          ],
        },
      });
      expect(good).toMatchObject({
        documentId: original.id,
        resultKind: "complete",
      });
      expect(good.result.edits.length).toBeGreaterThan(0);
      const tx = executeTransaction(
        original,
        {
          transactionId: "apply",
          documentId: original.id,
          expectedRevision: original.revision,
          actor: { kind: "agent", id: "editor" },
          edits: good.result.edits,
        },
        {
          symbolResolver: createProjectSymbolResolver(project, builtInSymbols),
          externalSubcircuitDefinitions: project.externalSubcircuitDefinitions,
        },
      );
      expect(tx.ok).toBe(true);
      const adapter = JSON.parse(
        readFileSync(join(folder, "cell-2/adapter-report.json"), "utf8"),
      );
      expect(adapter.source).toBe(
        realpathSync(join(folder, "source.icproj.json")),
      );
      for (const cell of ["cell-1", "cell-2"])
        for (const copy of [
          "source.icproj.json",
          "supplied-project.json",
          "engine",
        ])
          expect(existsSync(join(folder, cell, "private", copy))).toBe(false);
      expect(
        JSON.parse(readFileSync(join(folder, "process-groups.json"), "utf8")),
      ).toEqual([]);
      expect(adapter.budget.total_seconds).toBeLessThan(280);
      expect(adapter.layout_budget_policy).toBe("adaptive");
    } finally {
      child.kill("SIGTERM");
      await done;
      rmSync(folder, { recursive: true, force: true });
    }
  },
  340000,
);

it.skipIf(!available || process.platform === "win32")(
  "does not replace a refused winner with a checkpoint or a second plain layout",
  async () => {
    const folder = mkdtempSync(join(tmpdir(), "n2s-web-winner-"));
    const shim = join(folder, "winner");
    const fixture = join(
      import.meta.dirname,
      "fixtures/native-rc-filters/engine-wire-plan.json",
    );
    // The engine boundary supplies an invalid winner and an undamaged
    // checkpoint. Exercise the actual adapter, worker and rejection path.
    writeFileSync(
      shim,
      `#!/usr/bin/env python3
import json, pathlib, sys
out = pathlib.Path(sys.argv[sys.argv.index('--out-dir') + 1])
out.mkdir()
profile = json.loads(pathlib.Path(sys.argv[sys.argv.index('--profile') + 1]).read_text())
wire = json.loads(pathlib.Path(${JSON.stringify(fixture)}).read_text())
wire.update(source_hash=profile["source"]["sha256"], selected_candidate="3", result_kind="complete")
wire["validation"].update(complete=True, geometry_valid=True, valid=True)
(out / 'candidate-3-wire-plan.json').write_text(json.dumps(wire))
wire.update(selected_candidate="4", candidate_pipeline=dict(selected_candidate="4",
    candidate_order=["2","3","4"],composition=dict(selected="4"),
    candidates=[dict(candidate_id="4",status="valid")]))
wire["components"][0]["position"]["x"] += 100
(out / 'flow-winner.json').write_text(json.dumps(wire))
`,
      { mode: 0o755 },
    );
    const { child, done } = start(folder, {
      presentation: "netlist",
      python: shim,
    });
    try {
      expect(await done).toBe(0);
      const [result] = JSON.parse(
        readFileSync(join(folder, "results.json"), "utf8"),
      );
      expect(result.result.edits).toEqual([]);
      expect(result.result.diagnostics[0].code).toBe(
        "NETLIST2SCHEMATIC_REFUSED",
      );
      const first = join(folder, "cell-1-presented");
      const report = JSON.parse(
        readFileSync(join(first, "adapter-report.json"), "utf8"),
      );
      expect(report.engine_selection.candidate).toBe("4");
      expect(
        existsSync(join(first, "logs/native-apply-and-verify-alternate.log")),
      ).toBe(false);
      expect(existsSync(join(folder, "cell-1"))).toBe(false);
    } finally {
      child.kill("SIGTERM");
      await done;
      rmSync(folder, { recursive: true, force: true });
    }
  },
  60000,
);

it.skipIf(!available).each(["placed", "refused", "over reservation"])(
  "applies one verified RC transaction (rail symbols %s)",
  async (outcome) => {
    const folder = mkdtempSync(join(tmpdir(), "n2s-web-rails-"));
    const forceRefusal = outcome !== "placed";
    if (outcome === "refused") {
      // The native adapter refuses a nonempty output directory. Only the
      // presented attempt sees it, so the plain retry still runs the engine.
      const out = join(folder, "cell-1-presented");
      mkdirSync(out);
      writeFileSync(join(out, "existing-result"), "");
    }
    const { project, original, child, done } = start(folder, {
      presentation: "netlist",
      ...(outcome === "over reservation" && { presentationBytes: 1 }),
    });
    try {
      expect(original.importReference).toBeDefined();
      expect(original.routes).toEqual([]);
      expect(await done).toBe(0);
      const [row] = JSON.parse(
        readFileSync(join(folder, "results.json"), "utf8"),
      );
      expect(row.resultKind).toBe("complete");
      expect(existsSync(join(folder, "cell-1-presented.icproj.json"))).toBe(
        false,
      );
      const resolver = createProjectSymbolResolver(project, builtInSymbols);
      const rails = netlistPresentation(original, resolver);
      expect(rails.grounds).toBeGreaterThan(0);
      if (forceRefusal) {
        expect(existsSync(join(folder, "cell-1-presented"))).toBe(false);
        expect(row.result.diagnostics).toContainEqual({
          severity: "warning",
          code: "AUTO_LAYOUT_NETLIST_PRESENTATION_DROPPED",
          rule: "R165",
          message: expect.not.stringMatching(/netlist2schematic/i),
        });
      } else {
        expect(row.result.edits.slice(0, rails.edits.length)).toEqual(
          rails.edits,
        );
        expect(row.result.diagnostics).toEqual([]);
        expect(existsSync(join(folder, "cell-1"))).toBe(false);
      }
      const applied = executeTransaction(
        original,
        {
          transactionId: "apply-layout",
          documentId: original.id,
          expectedRevision: original.revision,
          actor: { kind: "agent", id: "editor" },
          edits: row.result.edits,
        },
        {
          symbolResolver: resolver,
          externalSubcircuitDefinitions: project.externalSubcircuitDefinitions,
        },
      );
      if (!applied.ok) throw new Error(applied.error.message);
      const doc = applied.document;
      expect(doc.revision).toBe(original.revision + 1);
      // The plain native engine can draw its own power markers. Check the
      // identities created by R165 to distinguish those from the pre-pass.
      const railIds = new Set(
        rails.document.instances
          .filter((i) => i.symbolId === "ground")
          .map((i) => i.id),
      );
      expect(doc.instances.filter((i) => railIds.has(i.id))).toHaveLength(
        forceRefusal ? 0 : rails.grounds,
      );
      expect(doc.routes.length).toBeGreaterThan(0);
      const out = join(folder, forceRefusal ? "cell-1" : "cell-1-presented");
      const selection = JSON.parse(
        readFileSync(join(out, "adapter-report.json"), "utf8"),
      );
      const winner = JSON.parse(
        readFileSync(join(out, "engine-result/flow-winner.json"), "utf8"),
      );
      expect(selection.engine_selection.candidate).toBe(
        winner.selected_candidate,
      );
      expect(selection.selected_candidate).toBe(winner.selected_candidate);
      const report = JSON.parse(
        readFileSync(join(out, "browser-result.json"), "utf8"),
      );
      expect(report.validation).toMatchObject({
        electricalEquivalent: true,
        atomicTransaction: true,
      });
      expect(report.result.edits).toEqual(row.result.edits);
    } finally {
      child.kill("SIGTERM");
      await done;
      rmSync(folder, { recursive: true, force: true });
    }
  },
  340000,
);

it
  .skipIf(!available || process.platform === "win32")
  .each(["complete", "draft", "refused", "interrupted-export"])(
  "retries a presented RC draft and keeps the selected output (plain %s)",
  async (plainOutcome) => {
    const folder = mkdtempSync(join(tmpdir(), "n2s-web-draft-retry-"));
    const fixture = join(
      import.meta.dirname,
      "draft-fixtures/native-rc-filters/draft-wire-plan.json",
    );
    // The RC devices and signal nets fit the same sidecar checkpoint with or
    // without Ground markers. The native and browser verifiers run both times.
    const shim = join(folder, "checkpoint");
    writeFileSync(
      shim,
      `#!/usr/bin/env python3
import json, os, pathlib, sys
out = pathlib.Path(sys.argv[sys.argv.index('--out-dir') + 1])
if out.parent.name == 'cell-1':
    (out.parent.parent / 'plain-started').touch()
    if ${JSON.stringify(plainOutcome)} == 'complete':
        python = ${JSON.stringify(process.env.AUTO_CANVAS_N2S_PYTHON)}
        os.execvp(python, [python, *sys.argv[1:]])
    if ${JSON.stringify(plainOutcome)} == 'refused':
        sys.exit(1)
    if ${JSON.stringify(plainOutcome)} == 'interrupted-export':
        out.mkdir()
        (out / 'layout-input-placement.json').write_text('{}')
        sys.exit(124)
profile = pathlib.Path(sys.argv[sys.argv.index('--profile') + 1])
wire = json.loads(pathlib.Path(${JSON.stringify(fixture)}).read_text())
wire['source_hash'] = json.loads(profile.read_text())['source']['sha256']
out.mkdir()
(out / 'candidate-2-wire-plan.json').write_text(json.dumps(wire))
sys.exit(124)
`,
      { mode: 0o755 },
    );
    const { done, project, original } = start(folder, {
      presentation: "netlist",
      python: shim,
    });
    try {
      expect(await done).toBe(0);
      const [row] = JSON.parse(
        readFileSync(join(folder, "results.json"), "utf8"),
      );
      const complete = plainOutcome === "complete";
      expect(existsSync(join(folder, "plain-started"))).toBe(true);
      if (plainOutcome === "interrupted-export") {
        expect(row.resultKind).toBeUndefined();
        expect(row.result.edits).toEqual([]);
        expect(row.result.diagnostics[0].code).toBe(
          "NETLIST2SCHEMATIC_REFUSED",
        );
        expect(existsSync(join(folder, "cell-1-presented"))).toBe(false);
        expect(
          existsSync(
            join(folder, "cell-1/engine-result/layout-input-placement.json"),
          ),
        ).toBe(true);
        return;
      }
      expect(row.resultKind).toBe(complete ? "complete" : "editable_draft");
      expect(row.result.diagnostics).toEqual([
        complete
          ? expect.objectContaining({
              code: "AUTO_LAYOUT_NETLIST_PRESENTATION_DROPPED",
              message: expect.stringMatching(
                /routing with rail symbols was incomplete/i,
              ),
            })
          : expect.objectContaining({
              code: "NETLIST2SCHEMATIC_EDITABLE_DRAFT",
            }),
      ]);
      const rails = netlistPresentation(
        original,
        createProjectSymbolResolver(project, builtInSymbols),
      );
      expect(rails.edits.length).toBeGreaterThan(0);
      expect(row.result.edits.slice(0, rails.edits.length)).toEqual(
        complete ? expect.not.arrayContaining(rails.edits) : rails.edits,
      );
      const winner = complete ? "cell-1" : "cell-1-presented";
      const verified = JSON.parse(
        readFileSync(join(folder, winner, "browser-result.json"), "utf8"),
      );
      expect(verified.result).toEqual(row.result);
      expect(
        existsSync(join(folder, complete ? "cell-1-presented" : "cell-1")),
      ).toBe(false);
      expect(existsSync(join(folder, "cell-1-presented.icproj.json"))).toBe(
        false,
      );
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  },
  340000,
);

it.skipIf(!available)(
  "skips the rail attempt when the first of 25 RC Cells needs the full plain budget",
  async () => {
    const folder = mkdtempSync(join(tmpdir(), "n2s-web-short-budget-"));
    const { done, child } = start(folder, {
      copies: 25,
      presentation: "netlist",
    });
    try {
      expect(await done).toBe(0);
      const [first] = JSON.parse(
        readFileSync(join(folder, "results.json"), "utf8"),
      );
      expect(first.resultKind).toBe("complete");
      expect(first.result.diagnostics).toContainEqual({
        severity: "warning",
        code: "AUTO_LAYOUT_NETLIST_PRESENTATION_DROPPED",
        rule: "R165",
        message: expect.stringMatching(/not enough time/i),
      });
      expect(existsSync(join(folder, "cell-1/adapter-report.json"))).toBe(true);
      expect(existsSync(join(folder, "cell-1-presented"))).toBe(false);
    } finally {
      child.kill("SIGTERM");
      await done;
      rmSync(folder, { recursive: true, force: true });
    }
  },
  340000,
);

it.skipIf(!available || process.platform === "win32")(
  "SIGTERM reaps the worker and the separate live engine process group",
  async () => {
    const folder = mkdtempSync(join(tmpdir(), "n2s-web-stop-"));
    const { child, done } = start(folder);
    try {
      let engineGroup: number | undefined;
      const end = Date.now() + 20000;
      while (Date.now() < end && !engineGroup) {
        const row = execFileSync("ps", ["-axo", "pgid=,command="], {
          encoding: "utf8",
        })
          .split("\n")
          .find(
            (line) =>
              line.includes(folder) && line.includes("engine_runner.py"),
          );
        if (row) {
          const pgid = Number(row.trim().split(/\s+/u)[0]);
          const registry = join(folder, "process-groups.json");
          if (
            existsSync(registry) &&
            JSON.parse(readFileSync(registry, "utf8")).includes(pgid)
          )
            engineGroup = pgid;
        }
        if (!engineGroup) await delay(30);
      }
      expect(engineGroup).toBeGreaterThan(0);
      process.kill(-child.pid!, "SIGTERM");
      expect(await done).toBe(130);
      for (const group of [child.pid!, engineGroup!]) {
        await expect
          .poll(() => {
            try {
              process.kill(-group, 0);
              return true;
            } catch (error) {
              if ((error as NodeJS.ErrnoException).code !== "ESRCH")
                throw error;
              return false;
            }
          })
          .toBe(false);
      }
    } finally {
      child.kill("SIGTERM");
      await done;
      rmSync(folder, { recursive: true, force: true });
    }
  },
  40000,
);
