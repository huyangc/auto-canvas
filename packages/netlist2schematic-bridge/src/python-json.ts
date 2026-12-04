import { createHash } from "node:crypto";

export function sha256(bytes: Uint8Array | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

// Python orders Unicode scalar values. JS's default sort compares UTF-16 units.
export function compareText(a: string, b: string): number {
  let offset = 0;
  while (offset < a.length && offset < b.length) {
    const left = a.codePointAt(offset) ?? 0;
    const right = b.codePointAt(offset) ?? 0;
    if (left !== right) return left - right;
    offset += left > 0xffff ? 2 : 1;
  }
  return a.length - b.length;
}

/** Explicit float for callers that know the Python numeric type (JS 1 === 1.0). */
export class PythonFloat {
  constructor(readonly value: number) {}
}

// Native snapshots pass through JS JSON first. An integer written in
// exponent notation is read back by Python as a float.
export function isPythonFloat(n: number): boolean {
  return !Number.isInteger(n) || Math.abs(n) >= 1e21;
}

function numberText(n: number, float: boolean): string {
  if (!Number.isFinite(n)) throw new Error("Expected a finite JSON number");
  if (!float) return n.toString();
  if (Object.is(n, -0)) return "-0.0";
  const [mantissa, exponent] = n.toExponential().split("e");
  const power = Number(exponent);
  if (power < -4 || power >= 16)
    return (
      mantissa +
      "e" +
      (power < 0 ? "-" : "+") +
      String(Math.abs(power)).padStart(2, "0")
    );
  return Number.isInteger(n) ? n.toString() + ".0" : n.toString();
}

export function pythonJsonDumps(
  value: unknown,
  options: {
    sortKeys?: boolean;
    separators?: readonly [string, string];
    ensureAscii?: boolean;
    indent?: number;
  } = {},
): string {
  const { sortKeys, ensureAscii = true, indent } = options;
  const [item, key] = options.separators ?? [
    indent === undefined ? ", " : ",",
    ": ",
  ];
  function encode(v: unknown, depth: number): string {
    const join = (left: string, items: string[], right: string) => {
      if (indent === undefined || !items.length)
        return left + items.join(item) + right;
      const padding = "\n" + " ".repeat(indent * depth);
      const child = padding + " ".repeat(indent);
      return left + child + items.join(item + child) + padding + right;
    };
    if (typeof v === "string") {
      const s = JSON.stringify(v);
      return ensureAscii
        ? s.replace(
            /[\u007f-\uffff]/g,
            (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"),
          )
        : s;
    }
    if (typeof v === "number") return numberText(v, isPythonFloat(v));
    if (v instanceof PythonFloat) return numberText(v.value, true);
    if (v === null || typeof v === "boolean") return String(v);
    if (Array.isArray(v))
      return join(
        "[",
        v.map((x) => encode(x, depth + 1)),
        "]",
      );
    if (typeof v !== "object") throw new Error("Expected a JSON value");
    const entries = Object.entries(v).filter(([, x]) => x !== undefined);
    if (sortKeys) entries.sort(([a], [b]) => compareText(a, b));
    return join(
      "{",
      entries.map(
        ([k, x]) => encode(k, depth + 1) + key + encode(x, depth + 1),
      ),
      "}",
    );
  }
  return encode(value, 0);
}

export function digest(value: unknown): string {
  return sha256(
    pythonJsonDumps(value, { sortKeys: true, separators: [",", ":"] }),
  );
}

/** @public The wire-plan consumer uses upstream's default-spaced stable IDs. */
export function stableId(kind: string, value: unknown): string {
  return (
    "n2s-" +
    kind +
    "-" +
    sha256(pythonJsonDumps(value, { sortKeys: true })).slice(0, 18)
  );
}
