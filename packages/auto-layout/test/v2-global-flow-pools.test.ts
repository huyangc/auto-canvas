import {
  createEmptyProject,
  SchematicDocumentSchema,
  type SchematicDocument,
} from "@icm/model";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import { expect, it } from "vitest";
import { compileCircuitV2 } from "../src/v2/motif-compiler.js";
import { parallelPassiveGroupsV2 } from "../src/v2/motif-passives.js";
import { generatePlacementCandidatesV2 } from "../src/v2/parametric-placer.js";
import { routeLayoutV2 } from "../src/v2/pathfinder-router.js";
import { signalStartsV2 } from "../src/v2/placer-flow.js";
import { contactPlan } from "../src/v2/placer-flow-contacts.js";
import { alignContacts } from "../src/v2/placer-flow-align.js";
import {
  crossesTap,
  signalOrdersV2,
  signalSpans,
} from "../src/v2/placer-flow-order.js";
import { explorePoses } from "../src/v2/placer-flow-poses.js";
import {
  flowFinalists,
  initialFlowLayouts,
  stripShortlist,
} from "../src/v2/placer-flow-starts.js";
import { placementSignatureV2 } from "../src/v2/placer-small-exact.js";
import { poseOf } from "../src/v2/placer-scoring.js";
import { circuit } from "./document-fixture.js";
import { cascade, namedPorts } from "./v2-search-fixtures.js";

const resolver = createProjectSymbolResolver(
  createEmptyProject("pools", "Flow choices"),
  builtInSymbols,
);
const options = { search: { seed: 1, evaluations: 24 } };

function prepare(doc: SchematicDocument) {
  SchematicDocumentSchema.parse(doc);
  const ir = compileCircuitV2(doc, resolver, options);
  if ("error" in ir) throw Error(ir.error.message);
  const primary = generatePlacementCandidatesV2(ir, options);
  const seed = primary[0];
  if (!seed) throw Error("missing primary");
  return { ir, primary, seed };
}

it.each(["ideal-switch", "closed-switch"])(
  "retains the primary pose during compact exploration (%s)",
  (symbol) => {
    const { ir, seed } = prepare(
      namedPorts(
        circuit(
          {
            drive: "port",
            sw: symbol,
            load: "capacitor",
            g: "ground",
            read: "port-filled",
          },
          {
            a: ["drive.P", "sw.1"],
            b: ["sw.2", "load.1", "read.P"],
            low: ["g.0", "load.2"],
          },
        ),
        [
          ["a", "input", "drive"],
          ["b", "output", "read"],
        ],
      ),
    );
    const plan = contactPlan(ir, seed, undefined);
    const sw = plan?.byId.get("sw");
    if (!plan || !sw) throw Error("missing contact plan");
    expect(sw.device.deviceClass).toBe("switch");
    expect(sw.paired).toBe(false);
    expect(sw.device.poses.length).toBeGreaterThan(1);
    const start = sw.pose;
    let attempts = 0;
    const seen = new Set<typeof start>();
    explorePoses(
      plan,
      () => {
        seen.add(sw.pose);
        attempts++;
        return 1;
      },
      () => false,
    );
    expect(attempts).toBeGreaterThan(1);
    expect(seen).toEqual(new Set([start]));
  },
);

it("keeps the original compact group boundary after unsuccessful attempts", () => {
  const { ir, seed } = prepare(cascade(2));
  const good = routeLayoutV2(ir, seed, resolver, options);
  expect(good.unroutedNets).toHaveLength(0);
  expect(good.envelopeBreaches).toBe(0);
  // Failed trials are cheapest. Both groups have their best complete
  // routes at the end, so simply taking the first four would be wrong.
  const trials = Array.from({ length: 24 }, (_, slot) => ({
    ...good,
    wireLength: slot < 8 ? 0 : (24 - slot) * ir.grid,
    unroutedNets: slot < 4 ? ["open"] : [],
    envelopeBreaches: slot >= 4 && slot < 8 ? 1 : 0,
  }));
  const slots = (attempts: readonly (typeof good | undefined)[]) =>
    flowFinalists(ir, attempts).map((t) => trials.indexOf(t));
  expect(slots(trials)).toEqual([15, 14, 13, 12, 23, 22, 21, 20]);
  const conflicts = trials.map((t, slot) => (slot < 14 ? undefined : t));
  expect(slots(conflicts).sort((a, b) => a - b)).toEqual([
    14, 15, 20, 21, 22, 23,
  ]);
  expect(flowFinalists(ir, trials.slice(0, 8))).toEqual([]);
  const { ir: large } = prepare(cascade(6));
  expect(flowFinalists(large, conflicts)).toEqual(trials.slice(14));
});

it("preserves both divider arms when a capacitor taps the control net", () => {
  const { ir, seed, primary } = prepare(
    namedPorts(
      circuit(
        {
          v: "vdd-port",
          g: "ground",
          drive: "port",
          read: "port-filled",
          top: "resistor",
          bottom: "resistor",
          tap: "capacitor",
          amp: "nmos",
          load: "resistor",
        },
        {
          high: ["v.P", "top.1", "load.1"],
          low: ["g.0", "bottom.2", "amp.S"],
          input: ["drive.P", "tap.1"],
          sense: ["top.2", "bottom.1", "amp.G", "tap.2"],
          output: ["amp.D", "load.2", "read.P"],
        },
      ),
      [
        ["input", "input", "drive"],
        ["output", "output", "read"],
      ],
    ),
  );
  const alternatives = initialFlowLayouts(ir, options, primary, seed, []);
  expect(alternatives.length).toBeGreaterThan(0);
  for (const { placements } of alternatives) {
    const top = placements.get("top")?.position;
    const bottom = placements.get("bottom")?.position;
    if (!top || !bottom) throw Error("missing divider arm");
    expect(top.x).toBe(bottom.x);
    expect(top.y).toBeLessThan(bottom.y);
  }
});

it.each(["channel", "passive", "stack"])(
  "aligns parallel contacts without breaking an intact column (%s)",
  (kind) => {
    const active = kind === "channel";
    const block = kind === "passive";
    const { ir, seed, primary } = prepare(
      namedPorts(
        circuit(
          {
            supply: "vdd-port",
            common: "ground",
            drive: "port",
            read: "port-filled",
            amp: block ? "opamp" : "nmos",
            feed: "resistor",
            first: active ? "pmos" : "resistor",
            second: active ? "pmos" : "inductor",
          },
          {
            power: [
              "supply.P",
              "feed.1",
              ...(active ? ["first.S", "second.S"] : ["first.1", "second.2"]),
            ],
            low: ["common.0", block ? "amp.IN-" : "amp.S"],
            input: [
              "drive.P",
              block ? "amp.IN+" : "amp.G",
              "feed.2",
              ...(active ? ["first.G"] : []),
            ],
            out: [
              block ? "amp.OUT" : "amp.D",
              "read.P",
              ...(active
                ? ["first.D", "second.D", "second.G"]
                : ["first.2", "second.1"]),
            ],
          },
        ),
        [
          ["input", "input", "drive"],
          ["out", "output", "read"],
        ],
      ),
    );
    const candidates = initialFlowLayouts(ir, options, primary, seed, []);
    expect(candidates.length).toBeGreaterThan(0);
    for (const { placements } of candidates) {
      const pin = (id: string, name: string) => {
        const device = ir.instances.get(id);
        const at = placements.get(id);
        if (!device || !at) throw Error("missing parallel device");
        const offset = poseOf(device, at)?.pinOffsets.get(name);
        if (!offset) throw Error("missing output contact");
        return {
          x: at.position.x + offset.contact.x,
          y: at.position.y + offset.contact.y,
          side: offset.outward.y,
        };
      };
      const a = pin("first", active ? "D" : "2");
      const b = pin("second", active ? "D" : "1");
      if (kind === "stack") {
        const drain = pin("amp", "D");
        expect([a.x, b.x]).toEqual([drain.x, drain.x]);
        expect(Math.max(a.y, b.y)).toBeLessThan(drain.y);
      } else {
        expect([a.y, a.side]).toEqual([b.y, b.side]);
        expect(a.x).not.toBe(b.x);
      }
    }
    // Neither a shared supply on its own nor a gate on the signal
    // tree turns the input resistor into a parallel load.
    const plan = contactPlan(ir, seed, undefined);
    expect(
      plan?.patterns.railLoads.map((row) =>
        row.map((e) => e.body.device.id).sort(),
      ),
    ).toEqual([["first", "second"]]);
  },
);

function loadRow(otherSide: number) {
  const { ir, seed } = prepare(
    circuit(
      {
        g: "ground",
        driver: "buffer",
        a: "resistor",
        b: "capacitor",
        c: "inductor",
      },
      {
        ground: ["g.0", "a.1", "b.1", "c.1"],
        signal: ["driver.Y", "a.2", "b.2", "c.2"],
        input: ["driver.A"],
      },
    ),
  );
  const placements = new Map(seed.placements);
  for (const id of ["a", "b", "c"]) {
    const side = id === "c" ? otherSide : 1;
    const pose = ir.instances
      .get(id)
      ?.poses.find((p) => p.pinOffsets.get("2")?.outward.y === side);
    const at = placements.get(id);
    if (!pose || !at) throw Error("missing legal load pose");
    placements.set(id, {
      ...at,
      rotation: pose.rotation,
      mirror: pose.mirror,
    });
  }
  const plan = contactPlan(ir, { ...seed, placements }, undefined);

  if (!plan) throw Error("missing load plan");
  const arm = plan.byId.get("c")!;
  expect(arm.paired).toBe(false);
  const turn = (side: number) => {
    const pose = arm.device.poses.find(
      (p) => p.pinOffsets.get("2")?.outward.y === side,
    );
    if (!pose) throw Error("missing legal trial pose");
    arm.pose = pose;
  };
  return { plan, turn };
}

it.each([0, -1])(
  "still aligns upright loads next to an arm facing %i",
  (otherSide) => {
    const { plan, turn } = loadRow(otherSide);
    expect(
      plan.patterns.railLoads.map((row) =>
        row.map((e) => e.body.device.id).sort(),
      ),
    ).toEqual([["a", "b"]]);
    turn(1);
    expect(plan.patterns.railLoads[0]).toHaveLength(3);
    turn(otherSide);
    expect(plan.patterns.railLoads[0]).toHaveLength(2);
  },
);

it.each([0, -1])(
  "keeps a legal pose trial when one load leaves the row (side %i)",
  (side) => {
    const { plan, turn } = loadRow(1);
    expect(plan.patterns.railLoads[0]).toHaveLength(3);
    expect(plan.patterns.splitLoadRows).toBe(0);
    turn(side);
    const trial = alignContacts(
      plan,
      { gap: 1, scale: 0.8, vertical: true, compact: true },
      () => false,
    );
    expect(trial).toBeDefined();
    expect(plan.patterns.railLoads[0]).toHaveLength(2);
    expect(plan.patterns.splitLoadRows).toBe(1);
    turn(1);
    expect(plan.patterns.splitLoadRows).toBe(0);
  },
);

it.each([2, 4])(
  "keeps %i parallel feedback arms together without a channel host",
  (count) => {
    const parts: Record<string, string> = {
      first: "voltage-amplifier",
      driver: "opamp",
      drive: "port",
      read: "port-filled",
      r: "resistor",
      c: "capacitor",
    };
    const out = ["driver.OUT", "read.P", "r.1", "c.2"];
    const sense = ["driver.IN-", "r.2", "c.1"];
    const arms = ["r", "c"];
    if (count === 4) {
      parts.l = "inductor";
      parts.d = "diode";
      out.push("l.1", "d.A");
      sense.push("l.2", "d.K");
      arms.push("l", "d");
    }
    const { ir, seed, primary } = prepare(
      namedPorts(
        circuit(parts, {
          input: ["drive.P", "first.IN"],
          link: ["first.OUT", "driver.IN+"],
          out,
          sense,
        }),
        [
          ["input", "input", "drive"],
          ["out", "output", "read"],
        ],
      ),
    );
    const groups = parallelPassiveGroupsV2(ir);
    expect(groups).toHaveLength(1);
    expect(new Set(groups[0])).toEqual(new Set(arms));
    const relative = (layout: typeof seed) => {
      const origin = layout.placements.get("r")?.position;
      if (!origin) throw Error("missing reference arm");
      return arms.map((id) => {
        const at = layout.placements.get(id);
        if (!at) throw Error("missing parallel member");
        return [
          at.position.x - origin.x,
          at.position.y - origin.y,
          at.rotation,
          at.mirror,
        ];
      });
    };
    const baseline = relative(seed);
    const alternatives = initialFlowLayouts(ir, options, primary, seed, []);
    expect(alternatives.length).toBeGreaterThan(0);
    for (const trial of alternatives) expect(relative(trial)).toEqual(baseline);
  },
);

function feedbackChain(size: number) {
  const parts: Record<string, string> = {
    drive: "port",
    g: "ground",
    read: "port-filled",
  };
  const nets: Record<string, string[]> = { input: ["drive.P"], low: ["g.0"] };
  let prior = "input";
  for (let i = 0; i < size; i++) {
    const block = "amp" + i,
      series = "r" + i,
      bridge = "fb" + i,
      shunt = "c" + i;
    parts[block] = "opamp";
    parts[series] = "resistor";
    parts[bridge] = "resistor";
    parts[shunt] = "capacitor";
    nets[prior]?.push(series + ".1");
    nets.low?.push(block + ".IN+", shunt + ".2");
    nets["sense" + i] = [block + ".IN-", series + ".2", bridge + ".1"];
    prior = "out" + i;
    nets[prior] = [block + ".OUT", bridge + ".2", shunt + ".1"];
  }
  nets[prior]?.push("read.P");
  return namedPorts(circuit(parts, nets), [
    ["input", "input", "drive"],
    [prior, "output", "read"],
  ]);
}

function namedReturns(
  extra: Record<string, string> = {},
  wiring: Record<string, string[]> = {},
) {
  const doc = circuit(
    {
      left: "opamp",
      right: "opamp",
      r: "resistor",
      c: "capacitor",
      one: "port",
      two: "port",
      ...extra,
    },
    {
      a0: ["left.IN-", "r.1"],
      b0: ["left.OUT", "r.2"],
      b1: ["right.IN-", "c.2"],
      a1: ["right.OUT", "c.1"],
      plus: ["left.IN+", "one.P"],
      minus: ["right.IN+", "two.P"],
      ...wiring,
    },
  );
  namedPorts(doc, [
    ["plus", "input", "one"],
    ["minus", "input", "two"],
  ]);
  // The same logical pair appears on the two separate local returns.
  for (const netId of [
    "a0",
    "a1",
    "b0",
    "b1",
    ...(wiring.m1 ? ["m0", "m1"] : []),
  ]) {
    const id = "label-" + netId;
    doc.annotations.push({
      id,
      kind: "net-label",
      netId,
      binding: { kind: "net-name", netId },
      anchor: { kind: "free", position: { x: 100, y: 50 } },
      alignment: "middle",
      rotation: 0,
      locked: false,
    });
    doc.connectivityEvidence.push({
      id: "claim-" + netId,
      kind: "name-claim",
      netId,
      name: netId.slice(0, 1),
      owner: { kind: "net-label", annotationId: id },
      scope: "local",
    });
  }
  const { ir, seed } = prepare(doc);
  // Place the arms and their possible owners on distinct rows so
  // a coincident row cannot mask an incorrect clearance constraint.
  let y = 0;
  for (const [id, at] of seed.placements) {
    seed.placements.set(id, { ...at, position: { x: at.position.x, y } });
    y += 18 * ir.grid;
  }
  const plan = contactPlan(ir, seed, undefined);
  if (!plan) throw Error("missing contact plan");
  const ids = ["left", "right", ...(extra.sink ? ["sink"] : [])];
  const spans = signalSpans(
    ir,
    ids.map((id) => signalColumn(id)),
    new Map(ids.map((id, i) => [id, i])),
    seed,
  );
  const pairs = (rows: typeof plan.groups.parallel) =>
    rows.map((row) => row.map((p) => p.device.id).sort()).sort();
  return {
    ir,
    plan,
    spans,
    parallel: pairs(plan.groups.parallel),
    outside: pairs(plan.groups.outside),
  };
}

it("keeps same-name returns on separate physical stages out of a joint turn", () => {
  const { ir, plan, parallel, outside } = namedReturns();
  expect(parallelPassiveGroupsV2(ir)).toHaveLength(1);
  expect(plan?.patterns.bridges).toHaveLength(0);
  expect(parallel).toEqual([]);
  for (const id of ["r", "c"]) expect(plan.byId.get(id)?.paired).toBe(false);
  expect(outside).toEqual([
    ["c", "right"],
    ["left", "r"],
  ]);
});

it.each([false, true])(
  "applies return clearance only to an input-output pair, excluding differential observers (reverse %s)",
  (reverse) => {
    const { outside } = namedReturns(
      { probe: "opamp" },
      {
        a0: ["left.IN-", "r.1", reverse ? "probe.IN-" : "probe.IN+"],
        b0: ["left.OUT", "r.2", reverse ? "probe.IN+" : "probe.IN-"],
        watch: ["probe.OUT"],
      },
    );
    expect(outside).toEqual([
      ["c", "right"],
      ["left", "r"],
    ]);
  },
);

it("counts a real interstage tap once, even when one end has a local namesake", () => {
  const { spans } = namedReturns();
  expect(spans.tracks).toEqual([]);
  expect(spans.returns).toEqual([]);
  expect(spans.taps).toEqual([]);
  // Both arms now start on the left. Only the capacitor reaches the right.
  const shared = namedReturns(
    {},
    {
      a0: ["left.IN-", "r.1", "c.1"],
      a1: ["right.OUT"],
    },
  );
  expect(shared.parallel).toEqual([]);
  expect(shared.outside).toEqual([["left", "r"]]);
  expect(shared.spans.taps.map((t) => t.local | t.peers)).toEqual([3]);
  expect(shared.spans.returns).toEqual([]);
});

it("keeps a remote namesake out of the contacts on an extended trunk", () => {
  const { spans } = namedReturns(
    { sink: "buffer" },
    { b0: ["left.OUT", "r.2", "sink.A"], read: ["sink.Y"] },
  );
  expect(spans.tracks).toEqual([0b101]);
  expect(spans.taps).toEqual([{ local: 1, peers: 0b101 }]);
  expect(spans.returns).toEqual([]);
});

it("anchors each physical parallel bank separately, including reversed arms", () => {
  const { ir, plan, parallel } = namedReturns(
    { r2: "resistor", c2: "capacitor" },
    {
      a0: ["left.IN-", "r.1", "c2.2"],
      b0: ["left.OUT", "r.2", "c2.1"],
      a1: ["right.OUT", "c.1", "r2.2"],
      b1: ["right.IN-", "c.2", "r2.1"],
    },
  );
  expect(parallelPassiveGroupsV2(ir)[0]).toHaveLength(4);
  expect(parallel).toEqual([
    ["c", "r2"],
    ["c2", "r"],
  ]);
  for (const id of ["r", "c", "r2", "c2"])
    expect(plan.byId.get(id)?.paired).toBe(true);
});

it("attaches only the arm on the channel's two physical trees", () => {
  const { parallel } = namedReturns(
    { host: "nmos" },
    {
      a0: ["left.IN-", "r.1", "host.D"],
      b0: ["left.OUT", "r.2", "host.S"],
      plus: ["left.IN+", "one.P", "host.G"],
    },
  );
  expect(parallel).toEqual([["host", "r"]]);
});

it("follows a series return through a wire but never across a name alone", () => {
  const chain = (middle: Record<string, string[]>) =>
    namedReturns({ mid: "resistor" }, { b0: ["left.OUT", "mid.2"], ...middle });
  const joined = chain({ m0: ["r.2", "mid.1"] });
  expect(joined.outside).toEqual([
    ["c", "right"],
    ["left", "mid"],
    ["left", "r"],
  ]);
  const split = chain({ m0: ["r.2"], m1: ["mid.1"] });
  expect(split.outside).toEqual([["c", "right"]]);
  for (const { spans } of [joined, split]) {
    expect(spans.returns).toEqual([]);
    expect(spans.taps).toEqual([]);
  }
});

it("does not turn part of a mixed bank into a repeated return", () => {
  const doc = feedbackChain(2);
  doc.instances.push({ id: "other", symbolId: "inductor", placement: null });
  for (const net of doc.nets) {
    const arm = net.terminals.find((t) => t.instanceId === "fb0");
    if (arm) net.terminals.push({ ...arm, instanceId: "other" });
  }
  const { ir, seed } = prepare(doc);
  const group = parallelPassiveGroupsV2(ir).find((ids) => ids.includes("fb0"));
  expect(group).toContain("other");
  const plan = contactPlan(ir, seed, undefined);
  expect(plan?.byId.get("other")?.paired).toBe(true);
  expect(plan?.byId.get("fb0")?.paired).toBe(true);
  expect(plan?.patterns.bridges).toHaveLength(0);
});

it("shortlists distinct shunt rows even with local feedback bridges", () => {
  const { ir, primary, seed } = prepare(feedbackChain(3));
  const plan = contactPlan(ir, seed, undefined);
  expect(plan?.patterns.bridges.length).toBeGreaterThanOrEqual(2);
  expect(plan?.patterns.shunts).toHaveLength(1);
  const choices = initialFlowLayouts(ir, options, primary, seed, []);
  const signatures = choices.map(placementSignatureV2);
  expect(choices).toHaveLength(8);
  expect(new Set(signatures).size).toBe(8);
  const aligned = choices.filter(({ placements }) => {
    const levels = ["c0", "c1", "c2"].map(
      (id) => placements.get(id)?.position.y,
    );
    return levels[0] !== undefined && new Set(levels).size === 1;
  });
  expect(aligned.length).toBeGreaterThanOrEqual(2);
  expect(
    initialFlowLayouts(
      ir,
      { search: { seed: 1, evaluations: 4 } },
      primary,
      seed,
      [],
    ).map(placementSignatureV2),
  ).toEqual(signatures.slice(0, 4));
});

it("fills spare general slots with short taps even when both shunt slots are occupied", () => {
  const { ir, primary, seed } = prepare(feedbackChain(3));
  // Account for earlier retries before entering the strip search.
  const tried = [...primary, ...signalStartsV2(ir, options, primary, seed)];
  const run = (evaluations: number) =>
    initialFlowLayouts(
      ir,
      { search: { seed: 1, evaluations } },
      tried,
      seed,
      [],
    );
  tried.push(...run(6));
  const base = run(6);
  expect(base).toHaveLength(6);
  const rows = base.filter(
    ({ placements }) =>
      new Set(["c0", "c1", "c2"].map((id) => placements.get(id)?.position.y))
        .size === 1,
  );
  expect(rows.length).toBeGreaterThanOrEqual(2);
  const choices = run(24).map(placementSignatureV2);
  expect(choices.slice(0, 6)).toEqual(base.map(placementSignatureV2));
  expect(choices).toHaveLength(8);
  expect(run(7).map(placementSignatureV2)).toEqual(choices.slice(0, 7));
  const seen = new Set(tried.map(placementSignatureV2));
  expect(new Set([...seen, ...choices]).size).toBe(seen.size + 8);
});

const spacing = { gap: 1, scale: 1, vertical: true, keepOrder: true };

it("guards both pin directions of a stack that was intact on the seed", () => {
  const { ir, seed } = prepare(
    namedPorts(
      circuit(
        {
          supply: "vdd-port",
          r: "resistor",
          m: "nmos",
          g: "ground",
          gate: "port",
        },
        {
          top: ["supply.P", "r.1"],
          node: ["r.2", "m.D"],
          low: ["m.S", "g.0"],
          in: ["gate.P", "m.G"],
        },
      ),
      [["in", "input", "gate"]],
    ),
  );
  expect(ir.columnAlignmentStacks.map((p) => p.net)).toContain("node");
  for (const [id, name, sign, y] of [
    ["r", "2", 1, 0],
    ["m", "D", -1, 120],
  ] as const) {
    const pose = ir.instances
      .get(id)
      ?.poses.find((q) => q.pinOffsets.get(name)?.outward.y === sign);
    const pin = pose?.pinOffsets.get(name);
    if (!pose || !pin) throw Error("missing stack pose");
    seed.placements.set(id, {
      position: { x: 100 - pin.contact.x, y },
      rotation: pose.rotation,
      mirror: pose.mirror,
    });
  }
  const plan = contactPlan(ir, seed, undefined);
  const load = plan?.byId.get("r");
  if (!plan || !load) throw Error("missing load");
  expect(alignContacts(plan, spacing, () => false)).toBeDefined();
  const alternate = load.device.poses.filter(
    (p) => p.pinOffsets.get("2")?.outward.y !== 1,
  );
  expect(alternate.length).toBeGreaterThan(0);
  for (const pose of alternate) {
    load.pose = pose;
    expect(alignContacts(plan, spacing, () => false)).toBeUndefined();
  }
});

it("rolls back the entire shunt row when the last member must stay lower", () => {
  const { ir, seed } = prepare(feedbackChain(3));
  const plan = contactPlan(ir, seed, undefined);
  const row = plan?.patterns.shunts[0];
  if (!plan || !row || row.length !== 3)
    throw Error("expected a row of three loads");
  // The first two can align, but the third has a mandatory lower bound.
  const [a, b, c] = row;
  if (!a || !b || !c) throw Error("missing members");
  plan.groups.outside.push([a.body, c.body]);
  b.body.home.y += 8;
  const without = alignContacts(plan, spacing, () => false);
  expect(without).toBeDefined();
  const partial = alignContacts(
    plan,
    { ...spacing, repeated: "shunts" },
    () => false,
  );
  expect(partial).toBeUndefined();
  const withoutRows = { ...plan, patterns: { ...plan.patterns, shunts: [] } };
  const bridgeOnly = alignContacts(
    withoutRows,
    { ...spacing, repeated: "all" },
    () => false,
  );
  expect(bridgeOnly).toBeDefined();
  expect(
    alignContacts(plan, { ...spacing, repeated: "all" }, () => false),
  ).toEqual(bridgeOnly);
});

it("only fills unused strip slots with alternate feedback orders", () => {
  const proposed = (...costs: number[]) => costs.map((cost) => ({ cost }));
  const choose = (n: number, budget: number) =>
    stripShortlist(
      proposed(3, 6, 9, 10, 11, 12).slice(0, n),
      proposed(7, 4),
      proposed(2, 1, 0),
      budget,
    ).map((p) => p.cost);
  // All three returns are cheaper than either group. Neither a small
  // budget nor sorting by cost should let them take a reserved slot.
  expect(choose(6, 24)).toEqual([3, 4, 6, 7, 9, 10, 11, 12]);
  expect(choose(3, 24)).toEqual([0, 1, 3, 4, 6, 7, 9]);
  expect(choose(3, 6)).toEqual([0, 3, 4, 6, 7, 9]);
  expect(choose(3, 4)).toEqual([3, 4, 6, 7]);
});

function signalColumn(id: string, width = 80) {
  return {
    members: [id],
    sections: [],
    width,
    fixed: false,
    bias: false,
    input: false,
    output: false,
  };
}

function wideReturn() {
  return prepare(
    namedPorts(
      circuit(
        {
          driver: "opamp",
          middle: "voltage-amplifier",
          buffer: "opamp",
          sink: "voltage-amplifier",
          drive: "port",
          readout: "port-filled",
          r: "resistor",
          c: "capacitor",
        },
        {
          input: ["drive.P", "driver.IN+"],
          left: ["driver.OUT", "middle.IN"],
          right: ["middle.OUT", "buffer.IN+"],
          out: ["buffer.OUT", "sink.IN", "r.1", "c.2"],
          back: ["driver.IN-", "r.2", "c.1"],
          read: ["sink.OUT", "readout.P"],
        },
      ),
      [
        ["input", "input", "drive"],
        ["read", "output", "readout"],
      ],
    ),
  );
}

it("charges an extension within the end column of a trunk", () => {
  const { ir, seed } = wideReturn();
  const loop = { ...ir, flowPairs: [], nets: new Map(ir.nets) };
  loop.nets.delete("input");
  loop.nets.delete("read");
  // The trunk contact lies at x=0, one step nearer the left edge
  // than the right. The feedback tap in the same column is at x=7.
  const position = (id: string, x: number) => {
    const at = seed.placements.get(id),
      device = ir.instances.get(id);
    const pin = at && device && poseOf(device, at)?.pinOffsets.get("OUT");
    if (!at || !pin) throw Error("missing contact");
    seed.placements.set(id, {
      ...at,
      position: { ...at.position, x: x * ir.grid - pin.contact.x },
    });
  };
  position("driver", 14);
  position("buffer", 0);
  position("middle", -6);
  const stack = {
    ...signalColumn("driver"),
    members: ["driver", "middle", "buffer"],
  };
  const units = [stack, signalColumn("sink"), signalColumn("drive")];
  const map = new Map(
    units.flatMap((u, i) => u.members.map((id) => [id, i] as const)),
  );
  const [trunk, shortReturn] = signalOrdersV2(
    loop,
    units,
    map,
    seed,
    () => false,
  );
  // With the sink to the right the tap needs no extension. Without
  // the tap the shorter trunk has the sink to the left.
  expect(trunk).toEqual([2, 1, 0]);
  expect(shortReturn).toEqual([2, 0, 1]);
});

it("faces the nearest contacts across a return between two wide columns", () => {
  const { ir, seed } = wideReturn();
  // Isolate the feedback cut. Both columns have identical width and
  // live demand. The driver input faces left, the buffer output right.
  const loop = { ...ir, flowPairs: [], nets: new Map(ir.nets) };
  loop.nets.delete("input");
  for (const ids of [
    ["driver", "buffer", "drive"],
    ["drive", "buffer", "driver"],
  ]) {
    const units = ids.map((id) => signalColumn(id, 13 * ir.grid));
    const map = new Map(ids.map((id, i) => [id, i]));
    expect(signalSpans(loop, units, map, seed).tracks).toEqual([]);
    const [order] = signalOrdersV2(loop, units, map, seed, () => false);
    if (!order) throw Error("missing return");
    const placed = order.map((i) => ids[i]);
    expect(placed.indexOf("buffer") + 1).toBe(placed.indexOf("driver"));
  }
});

it("counts a feedback endpoint local to one unit without inventing a track", () => {
  const { ir, seed } = prepare(
    namedPorts(
      circuit(
        {
          driver: "opamp",
          buffer: "voltage-amplifier",
          r: "resistor",
          c: "capacitor",
          drive: "port",
          sink: "port",
        },
        {
          input: ["drive.P", "driver.IN+"],
          out: ["buffer.OUT", "sink.P", "r.1", "c.2"],
          mid: ["driver.OUT", "buffer.IN"],
          back: ["driver.IN-", "r.2", "c.1"],
        },
      ),
      [
        ["input", "input", "drive"],
        ["out", "output", "sink"],
      ],
    ),
  );
  expect(ir.feedbackModules).toHaveLength(1);
  const unit = (id: string) => signalColumn(id);
  const units = ["driver", "buffer", "sink"].map(unit);
  const byId = new Map([
    ["driver", 0],
    ["buffer", 1],
    ["sink", 2],
  ]);
  const { returns, tracks, taps } = signalSpans(ir, units, byId, seed);
  expect(tracks.sort()).toEqual([3, 6]);
  expect(returns).toEqual([]);
  expect(taps).toEqual([{ local: 1, peers: 6 }]);
  const tap = taps[0];
  if (!tap) throw Error("missing tap");
  // Extending either outside end incurs a charge. When the tap
  // is between contacts, neither adjacent cut adds another track.
  expect(crossesTap(tap, 0b001)).toBe(true);
  expect(crossesTap(tap, 0b110)).toBe(true);
  expect(crossesTap(tap, 0b010)).toBe(false);
  expect(crossesTap(tap, 0b011)).toBe(false);
  // With both endpoints local the return still joins two units.
  byId.delete("sink");
  const local = signalSpans(ir, units, byId, seed);
  expect(local.tracks).toEqual([3]);
  expect(local.taps.map((t) => t.local | t.peers)).toEqual([3]);
  byId.set("buffer", 0);
  const internal = signalSpans(ir, units, byId, seed);
  expect(internal.returns).toEqual([]);
  expect(internal.taps).toEqual([]);
  expect(internal.tracks).toEqual([]);

  // Isolate the return in a three-column subproblem. It must still
  // trigger the ordering pass without another track to start it.
  const ends = new Set(ir.feedbackModules.flatMap((m) => [m.netA, m.netB]));
  const loop = {
    ...ir,
    flowPairs: [],
    nets: new Map([...ir.nets].filter(([, m]) => ends.has(m.logicalNetId))),
  };
  // Match the width of both one-contact columns so the ordinary
  // signal costs tie and a dropped return would leave 0, 1, 2.
  const isolated = [
    unit("driver"),
    { ...unit("drive"), width: 6 * ir.grid },
    unit("buffer"),
  ];
  byId.set("buffer", 2);
  byId.set("drive", 1);
  expect(signalSpans(loop, isolated, byId, seed).tracks).toHaveLength(0);
  const [order] = signalOrdersV2(loop, isolated, byId, seed, () => false);
  if (!order) throw Error("missing feedback order");
  expect(order.slice().sort()).toEqual([0, 1, 2]);
  expect(Math.abs(order.indexOf(2) - order.indexOf(0))).toBe(1);

  // Restoring the sink creates a normal trunk. Its first order must
  // survive the extra search that pulls the tap beside this trunk.
  byId.set("sink", 3);
  const columns = [...isolated, unit("sink")];
  const trunkOnly = signalOrdersV2(
    { ...loop, feedbackModules: [] },
    columns,
    byId,
    seed,
    () => false,
  );
  const orders = signalOrdersV2(loop, columns, byId, seed, () => false);
  expect(orders.slice(0, 1)).toEqual(trunkOnly);
  expect(orders).toHaveLength(2);
  const second = orders[1];
  if (!second) throw Error("missing alternative");
  const near = Math.min(
    ...[2, 3].map((i) => Math.abs(second.indexOf(0) - second.indexOf(i))),
  );
  expect(near).toBe(1);
});
