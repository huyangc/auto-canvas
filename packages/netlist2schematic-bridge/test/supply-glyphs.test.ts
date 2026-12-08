import { expect, it } from "vitest";
import { buildNativePlan } from "../src/native-plan.js";
import { fixture, ota } from "./apply-fixture.js";

it.each([
  ["vdd", "vdd-port", "positive-cap", 2],
  ["vee", "vee-port", "negative-cap", 2],
  ["vss", "ground", "negative-cap", 2],
  ["gnd", "ground", "ground", 4],
  ["0", "ground", "ground", 4],
] as const)(
  "keeps %s artwork on each local naming owner without changing the formal interface",
  (alias, symbol, style, count) => {
    const { snapshot, profile, wire } = fixture(ota);
    const id = Object.keys(profile.net_names).find(
      (id) => profile.net_names[id] === "vdd",
    )!;
    // Use a single supply domain, including the repeated local junction owner.
    for (const p of wire.power.filter((p) => p.net === "vss")) p.net = "other";
    const low = Object.keys(profile.net_names).find(
      (id) => profile.net_names[id] === "vss",
    )!;
    profile.net_names[low] = "other";
    profile.net_names[id] = alias;
    for (const c of wire.components)
      for (const p of c.pins) {
        if (p.net === "vss") p.net = "other";
        else if (p.net === "vdd") p.net = alias;
      }
    for (const item of wire.power)
      if (item.net === "vdd") {
        item.net = alias;
        item.symbol = symbol;
      }
    const before = structuredClone(snapshot),
      plan = buildNativePlan(snapshot, profile, wire);
    expect(snapshot).toEqual(before);
    expect(plan.symbolOverrides).toEqual([]);
    expect(plan.edits.some((e) => e.kind === "add_instance")).toBe(false);
    const glyphs = plan.powerPresentation.glyphs.filter((g) => g.netId === id);
    expect(glyphs.map((g) => g.owner.kind)).toEqual(["terminal", "junction"]);
    for (const g of glyphs) {
      expect(g.style).toBe(style);
      expect(g.strokes.length).toBe(count);
      expect(g.strokes[0]?.fromOffset).toEqual(g.anchorOffset);
    }
    const claims = plan.edits
      .filter((e) => e.kind === "upsert_connectivity_evidence")
      .map((e) => e.evidence)
      .filter((e) => e.netId === id);
    expect(claims).toHaveLength(1);
    expect(claims[0]).toMatchObject({ owner: { kind: "net-label" } });
    expect(claims[0]).not.toHaveProperty("powerDomain");
  },
);
it("replaces its managed labels and strokes while retaining authored typography", () => {
  const { snapshot, profile, wire } = fixture(ota);
  const doc = snapshot.project.documents.find(
    (d) => d.id === snapshot.documentId,
  )!;
  const plan = buildNativePlan(snapshot, profile, wire);
  const arrow = plan.edits.find(
    (e) => e.kind === "upsert_drafting_object",
  )!.object;
  (doc.drafting ??= { objects: [] }).objects.push(arrow, {
    ...arrow,
    id: "user-arrow",
  });
  const label = plan.edits
    .filter((e) => e.kind === "upsert_schematic_annotation")
    .map((e) => e.annotation)
    .find(
      (a) =>
        a.kind === "net-label" &&
        a.anchor.kind === "object" &&
        a.anchor.objectId.startsWith("n2s-junction"),
    )!;
  doc.annotations.push(label, { ...label, id: "user-label" });
  const formal = doc.annotations.find(
    (a) =>
      a.binding?.kind === "cell-terminal-name" &&
      a.anchor.kind === "object" &&
      profile.markers.some(
        (m) =>
          a.anchor.kind === "object" && m.instance_id === a.anchor.objectId,
      ),
  )!;
  formal.formatOverride = { runs: [{ kind: "text", value: "VDD" }] };
  const next = buildNativePlan(snapshot, profile, wire);
  expect(
    next.edits
      .filter((e) => e.kind === "remove_drafting_object")
      .map((e) => e.objectId),
  ).toEqual([arrow.id]);
  expect(
    next.edits
      .filter((e) => e.kind === "remove_schematic_annotation")
      .map((e) => e.annotationId),
  ).toEqual([label.id]);
  expect(next.edits).toContainEqual({
    kind: "upsert_schematic_annotation",
    annotation: expect.objectContaining({
      id: formal.id,
      binding: formal.binding,
      formatOverride: formal.formatOverride,
    }),
  });
});
it("produces translation-invariant glyph offsets and rounds half units to even", () => {
  const { snapshot, profile, wire } = fixture(ota);
  const cap = snapshot.markerSymbols["vdd-port"]!.definition;
  const bar = cap.primitives.find((p) => p.kind === "polygon")!;
  for (const p of bar.points) p.y = p.y > 0 ? 1 : 0;
  const before = buildNativePlan(snapshot, profile, wire).powerPresentation;
  const shift = (xy: [number, number]) => {
    xy[0] += 300;
    xy[1] -= 200;
  };
  for (const c of wire.components) {
    c.position.x += 300;
    c.position.y -= 200;
    for (const p of c.pins) {
      shift(p.at);
      if (p.escape) shift(p.escape);
    }
  }
  for (const p of wire.power) {
    shift(p.anchor);
    shift(p.origin);
    for (const [a, b] of p.segments) {
      shift(a);
      shift(b);
    }
  }
  for (const segments of Object.values(wire.routes))
    for (const [a, b] of segments) {
      shift(a);
      shift(b);
    }
  const after = buildNativePlan(snapshot, profile, wire).powerPresentation;
  for (const [index, g] of before.glyphs.entries()) {
    const moved = after.glyphs[index]!;
    // Generated junction IDs include their page position.
    expect(moved).toEqual({
      ...g,
      owner:
        g.owner.kind === "terminal"
          ? g.owner
          : { kind: "junction", junctionId: expect.any(String) },
    });
  }
  for (const g of before.glyphs)
    expect(Math.abs(g.strokes[1]!.fromOffset.y) % 2).toBe(0);
});
it("rejects an empty supply artwork resource", () => {
  const { snapshot, profile, wire } = fixture(ota);
  snapshot.markerSymbols["vdd-port"]!.definition.primitives = [];
  expect(() => buildNativePlan(snapshot, profile, wire)).toThrow(
    "no drawable artwork",
  );
});
