import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { bundleNotebookEntry } from "./server-bundle.mjs";

const root = resolve(import.meta.dirname, "../..");
const bridge = "packages/netlist2schematic-bridge";
const engine = "engines/netlist2schematic";
const engineNotices = "THIRD_PARTY_NOTICES.md";
const analogCanvasLicence = "analog-canvas-main/LICENSE.md";
const networkxWheelName = "networkx-3.7-py3-none-any.whl";
const networkxWheelSha256 =
  "e3fd2c13a7814cee3746340d8d7f8598a67f16a58bf47fb7f8793fab6efca1b0";
const networkxLicence = "networkx-3.7.dist-info/licenses/LICENSE.txt";
export const networkxWheelPath = `wheels/${networkxWheelName}`;
const bridgeManifest = `${bridge}/package.json`;
const entries = [
  [`${bridge}/dist/notebook-web-job.js`, `${bridge}/src/web-job.ts`],
  [`${bridge}/dist/apply-worker.js`, `${bridge}/src/apply-worker.ts`],
];

function runtimeSources() {
  const vendor = JSON.parse(
    readFileSync(join(root, engine, "VENDOR.json"), "utf8"),
  );
  const engineFiles = Object.keys(vendor.files).filter(
    (path) =>
      /^[^/]+\.py$/u.test(path) ||
      /^netlist2schematic\/.+\.(py|json)$/u.test(path) ||
      /^analog-canvas-main\/packages\/components\/definitions\/.+\.json$/u.test(
        path,
      ),
  );
  engineFiles.push("symbol-geometry.json", engineNotices, analogCanvasLicence);
  const python = `${bridge}/python`;
  return [
    ...engineFiles.map((path) => `${engine}/${path}`),
    ...readdirSync(join(root, python), { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith(".py"))
      .map((entry) => `${python}/${entry.name}`),
  ];
}

export function algorithmBPackageFiles() {
  return [
    ...runtimeSources(),
    ...entries.map(([path]) => path),
    bridgeManifest,
    networkxWheelPath,
  ];
}

export async function packageAlgorithmB(
  pkg,
  wheel,
  expectedSha256 = networkxWheelSha256,
) {
  if (basename(wheel) !== networkxWheelName)
    throw new Error(
      `AUTO_CANVAS_PACKAGE_NETWORKX_WHEEL must point to ${networkxWheelName}`,
    );
  // PyPI's published digest: a damaged wheel must fail here, not at the site.
  const wheelBytes = readFileSync(wheel);
  const digest = createHash("sha256").update(wheelBytes).digest("hex");
  if (digest !== expectedSha256)
    throw new Error(
      `${wheel} has SHA-256 ${digest}; expected ${expectedSha256}`,
    );
  for (const path of runtimeSources()) {
    const dest = join(pkg, path);
    mkdirSync(dirname(dest), { recursive: true });
    copyFileSync(join(root, path), dest);
  }
  mkdirSync(join(pkg, "wheels"), { recursive: true });
  writeFileSync(join(pkg, networkxWheelPath), wheelBytes);
  writeFileSync(
    join(pkg, bridgeManifest),
    '{"type":"module","private":true}\n',
  );
  const moduleIds = [];
  for (const [path, source] of entries)
    moduleIds.push(...(await bundleNotebookEntry(join(pkg, path), source)));
  return moduleIds;
}

export function downloadNetworkxWheel(python, directory) {
  const result = spawnSync(
    python,
    [
      // -E ignores caller PYTHON* variables (PYTHONHOME, PYTHONPATH) but keeps
      // the user site, where pip may live; pip still reads its PIP_* settings.
      "-E",
      "-m",
      "pip",
      "download",
      "--only-binary=:all:",
      "--no-deps",
      "--no-input",
      "--disable-pip-version-check",
      "--dest",
      directory,
      "networkx==3.7",
    ],
    { cwd: directory, encoding: "utf8" },
  );
  if (result.status !== 0)
    throw new Error(
      `pip download failed: ${result.error?.message ?? result.stderr.trim()}\nSet AUTO_CANVAS_PACKAGE_NETWORKX_WHEEL to a local ${networkxWheelName} for offline builds.`,
    );
  return join(directory, networkxWheelName);
}

export function algorithmBNotices(python, pkg, env) {
  const licence = spawnSync(
    python,
    [
      "-c",
      "import sys, zipfile; sys.stdout.buffer.write(zipfile.ZipFile(sys.argv[1]).read(sys.argv[2]))",
      networkxWheelPath,
      networkxLicence,
    ],
    { cwd: pkg, encoding: "utf8", env },
  );
  if (licence.status !== 0 || !licence.stdout.trim())
    throw new Error(
      `could not read the networkx wheel licence: ${licence.error?.message ?? licence.stderr.trim()}`,
    );
  const vendor = [engineNotices, analogCanvasLicence].map((file) => ({
    file: `${engine}/${file}`,
    text: readFileSync(join(pkg, engine, file), "utf8"),
  }));
  return [
    {
      name: "networkx",
      version: "3.7",
      license: "BSD-3-Clause",
      files: [{ file: networkxLicence, text: licence.stdout }],
    },
    {
      name: "Netlist2schematic bundled resources",
      version: "",
      license: "AGPL-3.0-only (Analog Canvas resources)",
      files: vendor,
    },
  ];
}
