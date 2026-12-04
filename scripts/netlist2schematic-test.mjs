import { spawnSync } from "node:child_process";
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(
  new URL("../engines/netlist2schematic", import.meta.url),
);
const known = JSON.parse(
  readFileSync(
    new URL("./netlist2schematic-known-failures.json", import.meta.url),
    "utf8",
  ),
);

function run() {
  const output = join(root, "output");
  mkdirSync(output, { recursive: true });
  if (!lstatSync(output).isDirectory())
    throw new Error(`Expected a directory: ${output}`);
  const scratch = mkdtempSync(join(output, "unittest-"));
  const python = process.env.AUTO_CANVAS_N2S_PYTHON || "python3";
  try {
    const result = spawnSync(
      python,
      ["-B", "-m", "unittest", "discover", "-s", "tests", "-v"],
      {
        cwd: root,
        encoding: "utf8",
        env: {
          ...process.env,
          TMPDIR: scratch,
          TEMP: scratch,
          TMP: scratch,
          PYTHONDONTWRITEBYTECODE: "1",
        },
        maxBuffer: 32 * 1024 * 1024,
      },
    );
    process.stdout.write(result.stdout ?? "");
    process.stderr.write(result.stderr ?? "");
    if (result.error) throw result.error;
    if (result.signal) throw new Error(`Python terminated by ${result.signal}`);

    const results = result.stderr;
    const failures = [...results.matchAll(/^(?:FAIL|ERROR): (.+)$/gmu)].map(
      (match) => match[1],
    );
    const summary =
      /^Ran [1-9]\d* tests? in [\d.]+s\r?\n\s*(OK(?: \([^\r\n]*\))?|FAILED \([^\r\n]*\))\s*$/mu.exec(
        results,
      );
    const status = result.status;
    if (
      !summary ||
      (status === 0 && (!summary[1].startsWith("OK") || failures.length)) ||
      (status === 1 &&
        (!summary[1].startsWith("FAILED") || !failures.length)) ||
      (status !== 0 && status !== 1)
    ) {
      throw new Error(`Unexpected unittest result (Python exit ${status})`);
    }

    const passed = new Set(
      [...results.matchAll(/^(.+) \.\.\. ok$/gmu)].map((match) => match[1]),
    );
    const failing = new Set(failures);
    for (const id of Object.keys(known)) {
      if (passed.has(id) && !failing.has(id))
        console.log(`Known failure now passes: ${id}`);
    }
    const unexpected = [...failing].filter((id) => !Object.hasOwn(known, id));
    if (unexpected.length)
      throw new Error(`New unittest failures:\n${unexpected.join("\n")}`);
    console.log(
      `Netlist2schematic unittest completed with ${failures.length} known failures/errors.`,
    );
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

try {
  run();
  const bridge = fileURLToPath(
    new URL("../packages/netlist2schematic-bridge/python", import.meta.url),
  );
  const result = spawnSync(
    process.env.AUTO_CANVAS_N2S_PYTHON || "python3",
    ["-B", "-m", "unittest", "discover", "-s", join(bridge, "tests")],
    {
      // Resolve a relative interpreter as the engine suite does.
      cwd: root,
      env: {
        ...process.env,
        PYTHONPATH: [bridge, root, process.env.PYTHONPATH]
          .filter(Boolean)
          .join(delimiter),
      },
      stdio: "inherit",
    },
  );
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error("Bridge Python tests failed");
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
