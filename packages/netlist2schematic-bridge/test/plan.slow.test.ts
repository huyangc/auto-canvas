import {
  resolveCommittedDocumentLogicalNets,
  resolveNetLabelBinding,
} from "@icm/derived";
import { parseProject } from "@icm/project-protocol";
import { createProjectSymbolResolver, builtInSymbols } from "@icm/symbols";
import type { Profile } from "../src/profile.js";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, expect, it } from "vitest";
import { layoutDocument, planDocument } from "../src/run.js";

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

it.skipIf(!available || process.platform === "win32")(
  "aborts the running engine group within one second",
  async () => {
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
    const result = planDocument({
      projectPath,
      outDir: join(dir, "out"),
      python: shim,
      iterations: 20000000,
      signal: controller.signal,
    }).catch((e: Error) => e);
    try {
      await expect.poll(() => existsSync(pidFile), { interval: 10 }).toBe(true);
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
      expect(readFileSync(report.native_project, "utf8")).toBe(
        readFileSync(
          join(
            import.meta.dirname,
            "fixtures/native-rc-filters/layout.icproj.json.golden",
          ),
          "utf8",
        ),
      );
      expect(readFileSync(report.native_svg, "utf8")).toBe(
        readFileSync(
          join(
            import.meta.dirname,
            "fixtures/native-rc-filters/layout.svg.golden",
          ),
          "utf8",
        ),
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
