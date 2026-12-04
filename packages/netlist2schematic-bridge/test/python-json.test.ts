import { expect, it } from "vitest";
import {
  pythonJsonDumps,
  pythonDict,
  PythonFloat,
  digest,
  stableId,
} from "../src/python-json.js";

// Expected text and hashes from CPython json.dumps and hashlib.sha256.
it("matches CPython ASCII escaping, scalar-value key order and float spelling", () => {
  const value = {
    "𐀀": 1,
    "\ue000": 2,
    µ中: [
      new PythonFloat(1),
      1,
      new PythonFloat(-0),
      1.234e-5,
      new PythonFloat(1e20),
      false,
      null,
      '\u007f\n\\"',
    ],
  };
  expect(
    pythonJsonDumps(value, { sortKeys: true, separators: [",", ":"] }),
  ).toBe(
    String.raw`{"\u00b5\u4e2d":[1.0,1,-0.0,1.234e-05,1e+20,false,null,"\u007f\n\\\""],"\ue000":2,"\ud800\udc00":1}`,
  );
  expect(digest(value)).toBe(
    "fc74c73eee660609461aa1dae379cee34d8921c53d4e4875a1c959787fefcec0",
  );
  expect(stableId("pin", value)).toBe("n2s-pin-0bc21fa0cf00aea480");
});
it("uses Python default separators and emits nested numeric-string keys in sorted order", () => {
  expect(pythonJsonDumps([{ 2: "b", 10: "a" }], { sortKeys: true })).toBe(
    '[{"10": "a", "2": "b"}]',
  );
});

it("keeps numeric-looking native net IDs in Python dictionary insertion order", () => {
  const dict = pythonDict([
    ["10", "a"],
    ["2", "b"],
    ["__proto__", "c"],
  ]);
  expect(pythonJsonDumps(dict)).toBe('{"10": "a", "2": "b", "__proto__": "c"}');
  expect(pythonJsonDumps(dict, { sortKeys: true })).toBe(
    '{"10": "a", "2": "b", "__proto__": "c"}',
  );
  expect(JSON.parse(JSON.stringify(dict))).toEqual(dict);
});
