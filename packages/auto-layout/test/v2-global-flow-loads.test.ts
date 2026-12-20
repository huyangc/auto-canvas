import { createEmptyProject } from "@icm/model";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { expect, it } from "vitest";
import { compileCircuitV2 } from "../src/v2/motif-compiler.js";
import { generatePlacementCandidatesV2 } from "../src/v2/parametric-placer.js";
import { alignContacts } from "../src/v2/placer-flow-align.js";
import { contactPlan } from "../src/v2/placer-flow-contacts.js";
import {
  completeStrip,
  initialFlowLayouts,
} from "../src/v2/placer-flow-starts.js";
import { poseOf } from "../src/v2/placer-scoring.js";
import { circuit } from "./document-fixture.js";
import { namedPorts } from "./v2-search-fixtures.js";

const resolver = createProjectSymbolResolver(
  createEmptyProject("loads", "Separate supply markers"),
  builtInSymbols,
);

function stage(mode: string, supply = false) {
  const marker = supply ? "vdd-port" : "ground";
  const pin = supply ? ".P" : ".0";
  const kind = supply ? "pmos" : "nmos";
  const parts: Record<string, string> = {
    first: marker,
    second: marker,
    tap: "capacitor",
    device: kind,
    drive: "port",
    read: "port-filled",
    pull: "resistor",
    opposite: supply ? "ground" : "vdd-port",
  };
  const a = ["first" + pin, "device.S"];
  const b = ["second" + pin, "tap.2"];
  const input = ["drive.P", "device.G"];
  const out = ["read.P", "pull.1", "device.D"];
  const nets: Record<string, string[]> = {
    a,
    b,
    input,
    out,
    other: [supply ? "opposite.0" : "opposite.P", "pull.2"],
  };
  if (mode === "shared" || mode === "clusters") {
    delete nets.b;
    if (mode === "shared") {
      delete parts.second;
      a.push("tap.2");
    } else a.push(...b);
  }
  if (mode === "two") {
    parts.extra = kind;
    a.push("extra.S");
    input.push("extra.G");
    out.push("extra.D");
  }
  if (mode === "trunk") {
    parts.bleed = "resistor";
    input.push("bleed.1");
    b.push("bleed.2");
  }
  if (mode === "separate") {
    parts.peer = "buffer";
    nets.local = ["tap.1", "peer.A"];
    nets.last = ["peer.Y"];
  } else out.push("tap.1");
  const doc = namedPorts(circuit(parts, nets), [
    ["input", "input", "drive"],
    ["out", "output", "read"],
  ]);
  for (const objectId of parts.second ? ["first", "second"] : ["first"]) {
    const netId = objectId === "first" || mode === "clusters" ? "a" : "b";
    doc.connectivityEvidence.push({
      id: "name-" + objectId,
      kind: "name-claim",
      netId,
      name: supply
        ? mode === "other" && objectId === "second"
          ? "DVDD"
          : "AVDD"
        : "0",
      powerDomain: supply ? "vdd" : "ground",
      scope: "global",
      owner: { kind: "power-marker", objectId },
    });
  }
  const options = { search: { seed: 1, evaluations: 4 } };
  const ir = compileCircuitV2(doc, resolver, options);
  if ("error" in ir) throw Error(ir.error.message);
  const candidates = generatePlacementCandidatesV2(ir, options);
  const seed = candidates[0];
  if (!seed) throw Error("missing first placement");
  const plan = contactPlan(ir, seed, undefined);
  if (!plan) throw Error("missing contact plan");
  return { ir, plan, seed, candidates, options };
}

it.each([false, true])(
  "can keep a local shunt with its driver without locking it (high rail %s)",
  (high) => {
    const { ir, plan, seed, options, candidates } = stage("local", high);
    expect(
      plan.patterns.localLoads.map(([u, v]) => [u.device.id, v.device.id]),
    ).toEqual([["device", "tap"]]);
    expect(plan.groups.parallel).toEqual([]);
    expect(plan.byId.get("tap")?.paired).toBe(false);
    const result = alignContacts(
      plan,
      {
        gap: 1,
        scale: 0.7,
        vertical: true,
        compact: true,
        repeated: "local-loads",
      },
      () => false,
    );
    if (!result) throw Error("missing grouped placement");
    const vector = (p: typeof seed) => {
      const root = p.placements.get("device")?.position;
      const tip = p.placements.get("tap")?.position;
      if (!root || !tip) throw Error("missing load or host");
      return [tip.x - root.x, tip.y - root.y];
    };
    expect(vector(result)).toEqual(vector(seed));
    const trials = initialFlowLayouts(ir, options, candidates, seed, []);
    expect(trials.length).toBeGreaterThan(0);
    expect(trials.length).toBeLessThanOrEqual(options.search.evaluations);
  },
);

it("uses the actual marker clusters when the two supply symbols share a base net", () => {
  const { seed, plan } = stage("clusters", true);
  expect(seed.localRailClusters?.get("a")).toHaveLength(2);
  expect(plan.groups.parallel).toEqual([]);
  expect(
    plan.patterns.localLoads.map(([u, v]) => [u.device.id, v.device.id]),
  ).toEqual([["device", "tap"]]);
});

it.each(["other", "trunk", "two", "separate", "shared"])(
  "does not infer a separate load from an ambiguous or unrelated connection (%s)",
  (mode) => {
    const { plan } = stage(mode, true);
    expect(plan.patterns.localLoads).toEqual([]);
  },
);

it.each([false, true])(
  "faces the nearer input and keeps the other tap clear (reverse order %s)",
  (reverse) => {
    const ids = reverse ? ["driver", "far", "near"] : ["driver", "near", "far"];
    const doc = circuit(Object.fromEntries(ids.map((id) => [id, "buffer"])), {
      inlet: ["driver.A"],
      tap: ids.map((id) => id + (id === "driver" ? ".Y" : ".A")),
      one: ["near.Y"],
      two: ["far.Y"],
    });
    const options = { search: { seed: 1, evaluations: 8 } };
    const ir = compileCircuitV2(doc, resolver, options);
    if ("error" in ir) throw Error(ir.error.message);
    const seed = generatePlacementCandidatesV2(ir, options)[0];
    if (!seed) throw Error("missing seed");
    for (const [id, x, y] of [
      ["driver", 0, 0],
      ["near", 240, 160],
      ["far", 540, 450],
    ] as const) {
      const driver = id === "driver";
      const pose = ir.instances
        .get(id)
        ?.poses.find(
          (p) =>
            p.pinOffsets.get(driver ? "Y" : "A")?.outward.x ===
            (driver ? 1 : -1),
        );
      if (!pose) throw Error("missing horizontal buffer");
      seed.placements.set(id, {
        position: { x, y },
        rotation: pose.rotation,
        mirror: pose.mirror,
      });
    }
    const plan = contactPlan(ir, seed, undefined);
    if (!plan) throw Error("missing contact plan");
    const result = alignContacts(
      plan,
      { gap: 1, scale: 1, vertical: false, taps: true },
      () => false,
    );
    const pin = (id: string, name: string) => {
      const part = ir.instances.get(id),
        at = result?.placements.get(id);
      const point =
        part && at && poseOf(part, at)?.pinOffsets.get(name)?.contact;
      if (!point || !at) throw Error("missing contact");
      return { x: at.position.x + point.x, y: at.position.y + point.y };
    };
    const source = pin("driver", "Y"),
      near = pin("near", "A"),
      far = pin("far", "A");
    expect(source.x).toBeLessThan(near.x);
    expect(near.y).toBe(source.y);
    expect(near.x).toBe(far.x);
    expect(far.y).toBeGreaterThan(near.y);
  },
);

it("fills spare positions with short taps without displacing a primary or a shunt", () => {
  const base = Array.from({ length: 6 }, (_, i) => ({
    cost: 10 + i,
    wire: 100 + i,
  }));
  const alternatives = [
    { cost: 1, wire: 140 },
    { cost: 3, wire: 95 },
    { cost: 2, wire: 96 },
    { cost: 4, wire: 97 },
  ];
  expect(completeStrip(base, alternatives, 6)).toEqual(base);
  expect(completeStrip(base, alternatives, 7)).toEqual([
    ...base,
    alternatives[2],
  ]);
  expect(completeStrip(base, alternatives, 24)).toEqual([
    ...base,
    alternatives[2],
    alternatives[1],
  ]);
  const full = [...base, { cost: 25, wire: 90 }, { cost: 31, wire: 98 }];
  expect(completeStrip(full, alternatives, 24)).toEqual(full);
});
