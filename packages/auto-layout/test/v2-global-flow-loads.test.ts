import { createEmptyProject, SchematicDocumentSchema } from "@icm/model";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { expect, it } from "vitest";
import { placement } from "../src/geometry.js";
import { initialBranchPaths, rowPitch } from "../src/v2/intent-spacing.js";
import { initialTracks } from "../src/v2/intent-tracks.js";
import { compileCircuitV2 } from "../src/v2/motif-compiler.js";
import { generatePlacementCandidatesV2 } from "../src/v2/parametric-placer.js";
import { alignContacts } from "../src/v2/placer-flow-align.js";
import { biasColumns } from "../src/v2/placer-flow-bias.js";
import { contactPlan } from "../src/v2/placer-flow-contacts.js";
import {
  completeStrip,
  initialFlowLayouts,
} from "../src/v2/placer-flow-starts.js";
import { poseOf } from "../src/v2/placer-scoring.js";
import type { PlacementCandidateV2 } from "../src/v2/types.js";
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
  if (mode === "two" || mode === "source") {
    parts.extra = kind;
    a.push(mode === "two" ? "extra.S" : "extra.D");
    input.push("extra.G");
    out.push(mode === "two" ? "extra.D" : "extra.S");
  }
  if (mode === "labelled") {
    nets.a = ["first" + pin];
    nets.remote = ["device.S"];
  }
  if (mode === "second-labelled") {
    parts.extra = kind;
    parts.feed = "resistor";
    nets.remote = ["extra.S", "feed.1"];
    input.push("extra.G", "feed.2");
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
  if (nets.remote) {
    const netId = "remote";
    doc.annotations.push({
      id: "source",
      kind: "net-label",
      netId,
      binding: { kind: "net-name", netId },
      anchor: { kind: "free", position: { x: 100, y: 50 } },
      alignment: "middle",
      rotation: 0,
      locked: false,
    });
    doc.connectivityEvidence.push({
      id: "name-source",
      kind: "name-claim",
      netId,
      name: supply ? "AVDD" : "0",
      scope: "global",
      owner: { kind: "net-label", annotationId: "source" },
    });
  }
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

it.each([false, true])(
  "counts only eligible drains before checking for a unique shunt driver (high rail %s)",
  (high) => {
    const { plan } = stage("source", high);
    expect(
      plan.patterns.localLoads.map(([u, v]) => [u.device.id, v.device.id]),
    ).toEqual([["device", "tap"]]);
  },
);

it.each([false, true])(
  "counts a driver powered by a label on a separate tree (high rail %s)",
  (high) => {
    const { ir, plan } = stage("second-labelled", high);
    expect(ir.roles.pinNet("extra", "S")).not.toBe(
      ir.roles.pinNet("device", "S"),
    );
    expect(ir.logicalRoles.pinNet("extra", "S")).toBe(
      ir.logicalRoles.pinNet("tap", "2"),
    );
    expect(plan.patterns.localLoads).toHaveLength(0);
  },
);

it.each([false, true])(
  "recognizes a single driver even when its supply label is on its source alone (high rail %s)",
  (high) => {
    const { plan } = stage("labelled", high);
    expect(
      plan.patterns.localLoads.map(([u, v]) => [u.device.id, v.device.id]),
    ).toEqual([["device", "tap"]]);
  },
);

it.each(["row", "staggered", "separate", "partial", "turned"])(
  "preserves a passive shunt row only on the same pair of physical trees (%s)",
  (mode) => {
    const split = mode === "separate";
    const extra = mode === "partial" || mode === "turned";
    const doc = circuit(
      {
        g: "ground",
        a: "capacitor",
        b: "capacitor",
        driver: "buffer",
        ...(extra ? { c: "capacitor" } : {}),
        ...(split ? { local: "ground" } : {}),
      },
      {
        input: ["driver.A"],
        output: ["driver.Y", "a.1", "b.2", ...(extra ? ["c.1"] : [])],
        low: [
          "g.0",
          "a.2",
          ...(split ? [] : ["b.1"]),
          ...(extra ? ["c.2"] : []),
        ],
        ...(split ? { separate: ["local.0", "b.1"] } : {}),
      },
    );
    SchematicDocumentSchema.parse(doc);
    const options = { search: { seed: 1, evaluations: 8 } };
    const ir = compileCircuitV2(doc, resolver, options);
    if ("error" in ir) throw Error(ir.error.message);
    const seed = generatePlacementCandidatesV2(ir, options)[0];
    if (!seed) throw Error("missing shunt seed");
    for (const [id, name, x] of [
      ["a", "1", 100],
      ["b", "2", 190],
    ] as const) {
      const pose = ir.instances
        .get(id)
        ?.poses.find((p) => p.pinOffsets.get(name)?.outward.y === -1);
      if (!pose) throw Error("missing vertical capacitor");
      seed.placements.set(id, {
        rotation: pose.rotation,
        mirror: pose.mirror,
        position: { x, y: id === "b" && mode === "staggered" ? 270 : 240 },
      });
    }
    if (extra) {
      const side = mode === "turned" ? 0 : -1;
      const pose = ir.instances
        .get("c")
        ?.poses.find((p) => p.pinOffsets.get("1")?.outward.y === side);
      if (!pose) throw Error("missing third arm");
      seed.placements.set("c", {
        rotation: pose.rotation,
        mirror: pose.mirror,
        position: { x: 310, y: 280 },
      });
    }
    const plan = contactPlan(ir, seed, undefined);
    if (!plan) throw Error("missing shunt plan");
    for (const id of ["a", "b"])
      expect(plan.byId.get(id)?.paired).toBe(mode === "row");
    if (mode !== "row") {
      expect(plan.groups.banks).toHaveLength(0);
      return;
    }
    expect(
      plan.groups.rows.map(([a, b]) => [a.device.id, b.device.id]),
    ).toContainEqual(["a", "b"]);
    const trials = initialFlowLayouts(ir, options, [seed], seed, []);
    expect(trials.length).toBeGreaterThan(0);
    const widths = [];
    for (const { placements } of trials) {
      const a = placements.get("a"),
        b = placements.get("b");
      if (!a || !b) throw Error("missing capacitor");
      expect(b.position.x).toBeGreaterThan(a.position.x);
      widths.push(b.position.x - a.position.x);
      expect(a.position.y).toBe(b.position.y);
      for (const id of ["a", "b"]) {
        expect(placements.get(id)?.rotation).toBe(
          seed.placements.get(id)?.rotation,
        );
        expect(placements.get(id)?.mirror).toBe(
          seed.placements.get(id)?.mirror,
        );
      }
    }
    expect(Math.min(...widths)).toBeLessThan(90);
  },
);

function referenceColumn(feedY: number, evaluations: number, contacts = 4) {
  const options = { search: { seed: 1, evaluations } };
  const taps = Array.from({ length: contacts - 4 }, (_, i) => "tap" + i);
  const doc = circuit(
    {
      ref: "pmos",
      copy: "pmos",
      feed: "nmos",
      v: "vdd-port",
      g: "ground",
      ...Object.fromEntries(taps.map((id) => [id, "capacitor"])),
    },
    {
      power: ["v.P", "ref.S", "copy.S"],
      reference: [
        "ref.D",
        "ref.G",
        "copy.G",
        "feed.D",
        ...taps.map((id) => id + ".1"),
      ],
      out: ["copy.D"],
      in: ["feed.G"],
      ground: ["g.0", "feed.S"],
      ...Object.fromEntries(taps.map((id) => ["sense-" + id, [id + ".2"]])),
    },
  );
  SchematicDocumentSchema.parse(doc);
  const ir = compileCircuitV2(doc, resolver, options);
  if ("error" in ir) throw Error(ir.error.message);
  const seed: PlacementCandidateV2 = {
    tag: "reference",
    addedMarkers: [],
    reservedLabelBoxes: [],
    proxyEnergy: 0,
    placements: new Map([
      ["ref", placement(100, 100)],
      ["copy", placement(300, 100, "horizontal")],
      ["feed", placement(100, feedY)],
      ["v", placement(110, 20)],
      ["g", placement(110, feedY + 80)],
    ]),
  };
  taps.forEach((id, i) =>
    seed.placements.set(id, placement(410 + 110 * i, 100)),
  );
  const tracks = initialTracks(ir, [seed], options);
  const paths = initialBranchPaths(ir, tracks, [seed]);
  const bias = biasColumns(ir, paths, seed);
  return { ir, seed, paths, bias, options, tracks };
}

it.each([
  [4, 4],
  [24, 4],
  [24, 14],
  [24, 15],
  [24, 32],
])(
  "keeps an aligned reference interval with %i evaluations and %i contacts",
  (evaluations, contacts) => {
    const { ir, seed, paths, bias, options, tracks } = referenceColumn(
      180,
      evaluations,
      contacts,
    );
    expect(tracks.some((t) => t.netId === "reference")).toBe(contacts <= 14);
    const span = bias?.references[0];
    if (!span) throw Error("missing reference interval");
    expect([span.min, span.max]).toEqual([2 * ir.grid, rowPitch * ir.grid]);
    const choices = initialFlowLayouts(ir, options, [seed], seed, paths);
    expect(choices.length).toBeGreaterThan(0);
    expect(choices.length).toBeLessThanOrEqual(evaluations);
    for (const { placements } of choices) {
      const pin = ({ id, name }: typeof span.a) => {
        const at = placements.get(id);
        const d = ir.instances.get(id);
        const p = at && d && poseOf(d, at)?.pinOffsets.get(name);
        if (!at || !p) throw Error("missing reference pin");
        return {
          x: at.position.x + p.contact.x,
          y: at.position.y + p.contact.y,
        };
      };
      const a = pin(span.a),
        b = pin(span.b);
      expect(b.x).toBe(a.x);
      expect(b.y - a.y).toBeGreaterThanOrEqual(span.min);
      expect(b.y - a.y).toBeLessThanOrEqual(span.max);
    }
  },
);

it("does not enlarge the contact search to cover oversized reference trees", () => {
  const { ir, seed, paths, options } = referenceColumn(180, 24, 33);
  expect(initialFlowLayouts(ir, options, [seed], seed, paths)).toEqual([]);
});

it("uses the seed's reference interval when a symbol needs more than one row", () => {
  const { ir, seed, bias } = referenceColumn(270, 8);
  const plan = contactPlan(ir, seed, bias);
  const upper = plan?.byId.get("ref");
  const span = bias?.references[0];
  if (!plan || !upper || !span || !bias)
    throw Error("missing reference column");
  const row = rowPitch * ir.grid;
  expect(span.max).toBeGreaterThan(row);
  // A taller keep-out at the reference needs more clearance than the
  // usual pitch. It can still fit inside the seed's pin-to-pin gap.
  const box = upper.pose.hitBounds;
  const tryBottom = (bottom: number) => {
    upper.pose = {
      ...upper.pose,
      hitBounds: { ...box, height: bottom - box.y },
    };
    return alignContacts(
      plan,
      { gap: 1, scale: 0.8, vertical: true },
      () => false,
    );
  };
  const next = tryBottom(row + 4 * ir.grid);
  if (!next) throw Error("rejected a feasible reference interval");
  expect(Number.isFinite(bias.cost(next))).toBe(true);
  const delta = (id: string) =>
    next.placements.get(id)!.position.y - seed.placements.get(id)!.position.y;
  const gap = span.max + delta("feed") - delta("ref");
  expect(gap).toBeGreaterThan(row);
  expect(gap).toBeLessThanOrEqual(span.max);
  expect(tryBottom(span.max + 8 * ir.grid)).toBeUndefined();
});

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
