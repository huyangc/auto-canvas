import { test, expect } from "vitest";
import { readFileSync } from "node:fs";
import {
  resolveAnnotationPresentation,
  resolveDocumentStyleProfile,
} from "@icm/derived";
import type { Annotation, Point, DraftingObject } from "@icm/model";
import { builtInSymbols, createProjectSymbolResolver } from "@icm/symbols";
import type { Line, Segment, XY } from "../src/native-geometry.js";
import type { NativePlan } from "../src/native-plan.js";
import { parseProject } from "@icm/project-protocol";
import { fixture, ota } from "./apply-fixture.js";
import assert from "node:assert/strict";
import {
  verifySupplyConductors,
  verifySupplyPresentation,
  verifyVisibleSupplies,
} from "../src/visible-supplies.js";
const p = (x: number, y: number) => ({ x, y });
const lines: Segment[] = [
  [
    [0, 20],
    [0, 0],
  ],
  [
    [100, 20],
    [100, 0],
  ],
];
const terminals = [p(0, 20), p(100, 20)],
  owners = [p(0, 0), p(100, 0)];

test("separate supply stubs can be joined through their actual naming owners", () => {
  const result = verifySupplyConductors(lines, terminals, owners);
  assert.equal(result.connected, true);
  assert.equal(result.physicalComponents, 2);
});
test("a missing local supply lead remains an error even with correct names", () => {
  assert.throws(
    () => verifySupplyConductors(lines.slice(1), terminals, owners),
    /SUPPLY_CONNECTION_OPEN/,
  );
});
test("a wire group without a naming owner and a detached wire island are rejected", () => {
  assert.throws(
    () => verifySupplyConductors(lines, terminals, owners.slice(1)),
    /SUPPLY_CONNECTION_OPEN/,
  );
  assert.throws(
    () =>
      verifySupplyConductors(
        [
          ...lines,
          [
            [40, 40],
            [60, 40],
          ],
        ],
        terminals,
        owners,
      ),
    /SUPPLY_CONNECTION_OPEN/,
  );
});
test("naming-owner connectivity is invariant under translations and rotations", () => {
  for (let turns = 0; turns < 4; turns++) {
    const pose = (raw: Point | XY) => {
      let { x, y } = Array.isArray(raw) ? p(...raw) : raw;
      for (let n = 0; n < turns; n++) [x, y] = [-y, x];
      return p(x + 50, y - 90);
    };
    assert.equal(
      verifySupplyConductors(
        lines.map(([a, b]): Line => [pose(a), pose(b)]),
        terminals.map(pose),
        owners.map(pose),
      ).connected,
      true,
    );
  }
});

test.each(["net-label", "power-label"] as const)(
  "requires the sole %s owner's ink to be within 80 units of its split supply wire",
  (kind) => {
    const project = parseProject(
      readFileSync(
        new URL("./split-fixtures/two-filters.icproj.json", import.meta.url),
        "utf8",
      ),
    );
    const doc = project.documents[0]!;
    const source = structuredClone(doc);
    const resolver = createProjectSymbolResolver(project, builtInSymbols);
    const netId = "0-2";
    const plan = {
      powerGeometry: { [netId]: { name: "0", scope: "global", terminals: [] } },
      powerPresentation: { version: "native-supply-glyph-v1", glyphs: [] },
    } satisfies Pick<NativePlan, "powerGeometry" | "powerPresentation">;
    const claim = doc.connectivityEvidence.find((e) => e.id === "claim-0-2");
    if (claim?.kind !== "name-claim") throw new Error("Expected ground claim");
    const anchor = { kind: "free", position: p(200, 300) } as const;
    const label: Annotation = {
      id: "authored-ground",
      kind,
      netId,
      binding: { kind: "net-name", netId },
      anchor,
      alignment: "end",
      rotation: 0,
      locked: false,
    };
    doc.annotations.push(label);
    claim.owner =
      kind === "net-label"
        ? { kind: "net-label", annotationId: label.id }
        : { kind: "power-marker", objectId: label.id };
    const verify = () =>
      verifyVisibleSupplies(doc, resolver, plan, source, project);

    // The ground wire runs vertically at x=200. Only its interior is in
    // reach at the boundary, and the ink extends left of the anchor.
    doc.presentation.grid = 1;
    const { inkBounds } = resolveAnnotationPresentation(
      doc,
      resolver,
      label,
      resolveDocumentStyleProfile(doc.presentation),
    );
    anchor.position.x += 280 - inkBounds.x;
    expect(verify().nets).toContainEqual(
      expect.objectContaining({ netId, namingOwners: 1 }),
    );
    anchor.position.x += 1;
    expect(verify).toThrow("NATIVE_SUPPLY_CONNECTION_OPEN");
  },
);

function artwork() {
  const { read } = fixture(ota);
  const plan: NativePlan = JSON.parse(read("native-plan.json.golden"));
  const project = parseProject(read("layout.icproj.json.golden")),
    doc = project.documents.find((d) => d.id === plan.documentId)!;
  const resolver = createProjectSymbolResolver(project, builtInSymbols);
  const glyph = plan.powerPresentation.glyphs[0]!,
    owner = glyph.owner;
  if (owner.kind !== "terminal") throw new Error("Expected formal marker");
  const objects = doc.drafting!.objects;
  const arrow = objects.find(
    (o) => o.id === glyph.strokes[0]!.objectId,
  ) as Extract<DraftingObject, { kind: "arrow" }>;
  return {
    doc,
    resolver,
    plan,
    objects,
    arrow,
    glyph,
    owner,
    verify: () => verifySupplyPresentation(doc, resolver, plan),
  };
}
test("supply artwork follows the same-net naming owner", () => {
  const { doc, owner, verify } = artwork();
  expect(verify()).toMatchObject({ glyphs: 4, strokes: 8 });
  doc.instances.find((i) => i.id === owner.instanceId)!.placement!.position = {
    x: 100,
    y: -200,
  };
  expect(verify()).toMatchObject({ glyphs: 4, strokes: 8 });
});
test.each([
  "removed",
  "offset",
  "wrong net",
  "free anchor",
  "arrow head",
  "orphan",
])("rejects %s supply artwork", (kind) => {
  const { doc, glyph, objects, arrow, verify } = artwork();
  switch (kind) {
    case "removed":
      objects.splice(objects.indexOf(arrow), 1);
      break;
    case "offset":
      if (arrow.from.kind === "object") arrow.from.localOffset.x++;
      break;
    case "wrong net":
      doc.nets.find((n) => n.id === glyph.netId)!.terminals = [];
      break;
    case "free anchor":
      arrow.from = { kind: "free", position: p(0, 0) };
      break;
    case "arrow head":
      arrow.styleOverride!.arrowEnd = "small-arrow";
      break;
    case "orphan":
      objects.push({ ...arrow, id: "n2s-supply-ink-" + "a".repeat(18) });
      break;
  }
  expect(verify).toThrow(/NATIVE_SUPPLY_ARTWORK/u);
});
test("recognizes plans predating supply artwork", () => {
  const { doc, resolver } = artwork();
  expect(verifySupplyPresentation(doc, resolver, {}).checked).toBe(false);
});
