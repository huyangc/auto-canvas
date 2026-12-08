import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import type { Profile } from "./profile.js";
import {
  compareText,
  digest,
  isPythonFloat,
  PythonFloat,
  pythonJsonDumps,
  sha256,
} from "./python-json.js";
import { compass, directions } from "./snapshot.js";

interface Pose {
  rotation: number;
  mirror: string;
}
interface Geometry {
  hiddenPins?: { name: string }[];
  orientations: Pose[];
}
type Definition = Profile["definitions"][string];
type PythonNumber = number | PythonFloat;

function fromJsonNumber(value: number): PythonNumber {
  return isPythonFloat(value) ? new PythonFloat(value) : value || 0;
}

function numericValue(value: PythonNumber): number {
  return value instanceof PythonFloat ? value.value : value;
}

function arithmeticResult(value: number, ...operands: PythonNumber[]) {
  return operands.some((operand) => operand instanceof PythonFloat)
    ? new PythonFloat(value)
    : value || 0;
}

function negate(value: PythonNumber) {
  return arithmeticResult(-numericValue(value), value);
}

function transform(
  x: PythonNumber,
  y: PythonNumber,
  { rotation, mirror }: Pose,
) {
  for (let i = 0; i < Math.floor(rotation / 90); i++) [x, y] = [negate(y), x];
  return {
    x: mirror === "both" || mirror === "horizontal" ? negate(x) : x,
    y: mirror === "both" || mirror === "vertical" ? negate(y) : y,
  };
}

function axisBounds(start: number, size: number) {
  return [
    fromJsonNumber(start),
    arithmeticResult(start + size, fromJsonNumber(start), fromJsonNumber(size)),
  ];
}

function extrema(values: PythonNumber[]) {
  // Python's min and max keep the first matching number, including its type.
  return {
    min: values.reduce((a, b) => (numericValue(b) < numericValue(a) ? b : a)),
    max: values.reduce((a, b) => (numericValue(b) > numericValue(a) ? b : a)),
  };
}

function extent({ min, max }: ReturnType<typeof extrema>) {
  return arithmeticResult(numericValue(max) - numericValue(min), max, min);
}

function canonicalGeometry(
  original: Geometry | undefined,
  { symbol }: Definition,
) {
  const geometry = original ?? {
    id: symbol.id,
    name: symbol.name,
    defaultVariantId: symbol.defaultVariantId,
    variantIds: symbol.variants.map((variant) => variant.id),
    hiddenPins: [],
    orientationPolicy: "rotate-only",
    orientations: [0, 90, 180, 270].map((rotation) => ({
      rotation,
      mirror: "none",
    })),
  };
  const variant = symbol.variants?.find(
    (v) => v.id === symbol.defaultVariantId,
  );
  const visible = symbol.pins.filter(
    (p) => !variant?.hiddenPinNames?.includes(p.name),
  );
  const box = symbol.viewBox;
  const xs = axisBounds(box.x, box.width);
  const ys = axisBounds(box.y, box.height);
  const orientations = geometry.orientations.map((pose) => {
    const pins = visible.map((p) => {
      const [dx, dy] = directions[p.direction];
      const dir = transform(dx, dy, pose);
      const direction = compass(numericValue(dir.x), numericValue(dir.y));
      if (!direction) throw new Error("Nonorthogonal engine orientation");
      return {
        name: p.name,
        at: transform(fromJsonNumber(p.at.x), fromJsonNumber(p.at.y), pose),
        direction,
      };
    });
    const corners = xs.flatMap((x) => ys.map((y) => transform(x, y, pose)));
    const x = extrema(corners.map((p) => p.x));
    const y = extrema(corners.map((p) => p.y));
    const px = extrema(pins.map((p) => p.at.x));
    const py = extrema(pins.map((p) => p.at.y));
    return {
      ...pose,
      pins,
      viewBoxAABB: {
        x: x.min,
        y: y.min,
        width: extent(x),
        height: extent(y),
      },
      pinSpread: {
        minX: px.min,
        maxX: px.max,
        minY: py.min,
        maxY: py.max,
      },
    };
  });
  return {
    ...geometry,
    ...(geometry.hiddenPins && {
      hiddenPins: geometry.hiddenPins.filter(
        (hidden) => !visible.some((pin) => pin.name === hidden.name),
      ),
    }),
    viewBox: box,
    pins: visible,
    orientations,
  };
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
  const ids = new Set([
    ...Object.keys(geometry.symbols),
    ...Object.keys(profile.definitions).filter((id) => {
      const family = /^([a-z-]+)_([a-f0-9]{64})$/u.exec(id)?.[1];
      return (
        family &&
        (family === "footprint" || Object.hasOwn(geometry.symbols, family))
      );
    }),
  ]);
  for (const id of ids) {
    const original = geometry.symbols[id];
    const path = join(definitions, id + ".json");
    const def: Definition =
      profile.definitions[id] ??
      JSON.parse(readFileSync(join(root, path), "utf8"));
    writeJson(join(folder, path), def);
    // Keep the family’s orientation indices (including mirrored MOS poses)
    // for every geometry. The engine uses those indices for pose policies.
    const family = geometry.symbols[def.symbol.name];
    const template = original ?? (family && { ...family, id, hiddenPins: [] });
    geometry.symbols[id] = canonicalGeometry(template, def);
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
