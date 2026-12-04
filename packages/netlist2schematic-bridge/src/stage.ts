import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import type { Profile } from "./profile.js";
import { compareText, digest, pythonJsonDumps, sha256 } from "./python-json.js";
import { compass, directions } from "./snapshot.js";

interface Pose {
  rotation: number;
  mirror: string;
}
interface Geometry {
  orientations: Pose[];
}
type Definition = Profile["definitions"][string];

function transform(x: number, y: number, { rotation, mirror }: Pose) {
  for (let i = 0; i < Math.floor(rotation / 90); i++) [x, y] = [-y, x];
  return {
    x: (mirror === "both" || mirror === "horizontal" ? -x : x) || 0,
    y: (mirror === "both" || mirror === "vertical" ? -y : y) || 0,
  };
}

function canonicalGeometry(original: Geometry, { symbol }: Definition) {
  const variant = symbol.variants?.find(
    (v) => v.id === symbol.defaultVariantId,
  );
  const visible = symbol.pins.filter(
    (p) => !variant?.hiddenPinNames?.includes(p.name),
  );
  const box = symbol.viewBox;
  const orientations = original.orientations.map((pose) => {
    const pins = visible.map((p) => {
      const [dx, dy] = directions[p.direction];
      const dir = transform(dx, dy, pose);
      const direction = compass(dir.x, dir.y);
      if (!direction) throw new Error("Nonorthogonal engine orientation");
      return {
        name: p.name,
        at: transform(p.at.x, p.at.y, pose),
        direction,
      };
    });
    const corners = [box.x, box.x + box.width].flatMap((x) =>
      [box.y, box.y + box.height].map((y) => transform(x, y, pose)),
    );
    const xs = corners.map((p) => p.x),
      ys = corners.map((p) => p.y);
    const x = Math.min(...xs),
      y = Math.min(...ys);
    const px = pins.map((p) => p.at.x),
      py = pins.map((p) => p.at.y);
    return {
      ...pose,
      pins,
      viewBoxAABB: {
        x,
        y,
        width: Math.max(...xs) - x,
        height: Math.max(...ys) - y,
      },
      pinSpread: {
        minX: Math.min(...px),
        maxX: Math.max(...px),
        minY: Math.min(...py),
        maxY: Math.max(...py),
      },
    };
  });
  return { ...original, viewBox: box, pins: visible, orientations };
}

export function writeJson(path: string, value: unknown) {
  writeFileSync(
    path,
    pythonJsonDumps(value, { indent: 2, ensureAscii: false }) + "\n",
  );
}

function sourceFiles(root: string) {
  function walk(dir: string): string[] {
    return readdirSync(join(root, dir), { withFileTypes: true })
      .sort((a, b) => compareText(a.name, b.name))
      .flatMap((file) => {
        const relative = join(dir, file.name);
        if (file.isDirectory())
          return file.name === "__pycache__" ? [] : walk(relative);
        return file.isFile() && [".py", ".json"].includes(extname(relative))
          ? [relative]
          : [];
      });
  }
  return [
    ...walk("netlist2schematic"),
    ...readdirSync(root, { withFileTypes: true })
      .filter((f) => f.isFile() && f.name.endsWith(".py"))
      .map((f) => f.name)
      .sort(compareText),
  ];
}

export function stageEngine(
  engineRoot: string,
  folder: string,
  profile: Profile,
) {
  const root = resolve(engineRoot);
  mkdirSync(dirname(resolve(folder)), { recursive: true });
  try {
    mkdirSync(folder);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EEXIST")
      throw new Error("Engine staging directory must be new");
    throw e;
  }
  const hashes: Record<string, string> = {};
  for (const relative of sourceFiles(root)) {
    const bytes = readFileSync(join(root, relative));
    mkdirSync(dirname(join(folder, relative)), { recursive: true });
    writeFileSync(join(folder, relative), bytes);
    hashes[relative] = sha256(bytes);
  }
  const geometry: { symbols: Record<string, Geometry> } = JSON.parse(
    readFileSync(join(root, "symbol-geometry.json"), "utf8"),
  );
  const definitions = "analog-canvas-main/packages/components/definitions";
  mkdirSync(join(folder, definitions), { recursive: true });
  for (const [id, original] of Object.entries(geometry.symbols)) {
    const path = join(definitions, id + ".json");
    const def: Definition =
      profile.definitions[id] ??
      JSON.parse(readFileSync(join(root, path), "utf8"));
    writeJson(join(folder, path), def);
    geometry.symbols[id] = canonicalGeometry(original, def);
  }
  writeJson(join(folder, "symbol-geometry.json"), geometry);
  writeFileSync(join(folder, "layout-input.cir"), profile.netlist);
  const report = {
    source_root: root,
    source_sha256: hashes,
    geometry_sha256: digest(geometry),
    source_code_modified: false,
  };
  writeFileSync(
    join(folder, "engine-snapshot.json"),
    pythonJsonDumps(report, { indent: 2 }) + "\n",
  );
  return report;
}
