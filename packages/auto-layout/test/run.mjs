import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../..", import.meta.url));
const args = process.argv.slice(2);
if (args[0] === "--") args.shift();
const filters = args.length ? args : ["packages/auto-layout/test"];
const result = spawnSync(
  process.execPath,
  [
    fileURLToPath(
      new URL("./vitest.mjs", import.meta.resolve("vitest/package.json")),
    ),
    "run",
    ...filters,
  ],
  { cwd: root, stdio: "inherit" },
);
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
