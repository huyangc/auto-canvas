# T264 — Algorithm B: text notes and annotations follow the relaid circuit

- Branch: `task/T264-n2s-drafting-annotations` (task-created worktree `.claude/worktrees/T264-n2s-drafting-annotations`)
- Base: `task/T261-n2s-drafting-follow` at `21ed5696` (PR 259, not merged yet; rebase on `main` once it is)
- Status: approved (owner confirmed 2026-12-11)
- Plan review: self-checked against the code

## Goal

When Algorithm B relays a drawing, the authored drafting and annotations stay
with the circuit they describe, as in Algorithm A. Today B moves the circuit
to a new frame, and the authored text, arrows and notes stay at their old
positions, far from it.

Example: in the built-in "Common-Source Amplifier", B's output (T261) shows
`V_DD`, `I_out = 0` and `+ V₁ −` stranded at the right of the drawing.

Done means three things:

- Drafting text and ink follow their owner device or wire.
- Power and net labels, and current arrows, that were anchored on routes or
  junctions B removes are re-anchored on the new geometry of the same net.
- A named marker alone on its own base net (left in place by T261) follows
  the circuit too.

The task also clears three follow-ups from T261's PR review (PR 259 rounds 7
and 8).

## Context

- Investigation: `/private/tmp/claude-501/s/260697633261/scratchpad/t261/investigation.md`.
  Its sections 2–3 describe how B and A treat each kind today.
- B today:
  - Free text and drafting are never touched. `supply-glyphs.ts:66-68`
    deletes only B's own supply arrows.
  - Route- and junction-anchored annotations become free at their
    `fallbackPosition`, before the routes are removed
    (`packages/netlist2schematic-bridge/src/native-plan.ts`, the loop after
    `const removed = new Set(...)`, about lines 409–431). They must stay
    freed before route removal: the edit engine refuses to delete an
    anchored route (`packages/edit-engine/src/transaction-route-geometry.ts:262-276`).
  - B adds its own net label on every new vdd-port it creates
    (`native-plan.ts` near the `labelEdit(id, "net-label", …)` call, about
    lines 803–819). Together with a freed authored VDD label, this shows two
    VDD texts.
- A:
  - `draftingGroups` (`packages/auto-layout/src/drafting-groups.ts:71`)
    clusters touching ink. Each cluster's owner is the nearest instance,
    junction or route segment.
  - `draftingDisplacements` (`:233`) computes each group's move from its
    owner's move.
  - `movedObject` (`packages/auto-layout/src/follow-drafting-groups.ts:47`)
    moves one drafting object.
  - `reanchorLabels` (`packages/auto-layout/src/labels.ts:54`) re-anchors
    `net-label` and `power-label` on the longest horizontal leg of the same
    net, else on the nearest pin of that net. It does not handle
    `route-marker` annotations (current arrows).
  - None of these is exported from `packages/auto-layout/src/index.ts`. Add
    `@internal` exports. The bridge already depends on `@icm/auto-layout`.
  - `followDraftingGroups` itself is a poor fit for B: its pin-partition
    guard and A-specific scoring returned nothing on B's plan. Reuse the
    primitives, not that function.
- The editor replays exactly presentation edits + `plan.edits` + draft
  joins + `nativeMarkerSeats.transactions` (`web-result.ts`, `browserResult`).
  Every new edit must be in one of these, so the editor saves what the
  bridge verified. T261 appends its seats as transactions after
  `markerSeats`, in `apply.ts` `applyOnGrid`.
- Owner decisions (2026-12-11):
  1. Text notes and drafting follow the nearest device, as in A.
  2. Power and net labels re-anchor to the new geometry of the same net.
     Current arrows (`route-marker`) attach to the nearest new route
     segment of the same net.
  3. When a note or label cannot find a clear spot, still publish. Move it
     by its owner's displacement and add a warning diagnostic. Never refuse
     the drawing for drafting alone.
- Lead decision (from T261 review): a named marker that is the only
  terminal of its own base net is kept and moved like drafting. Use its
  owner's displacement, or the frame shift when it has no owner. It is not
  wired.
- T261 follow-ups to fix here, all in `marker-clearance.ts` and
  `leftover-markers.ts` on the base branch:
  1. Lead segments are not checked against visible label ink, so a new
     marker lead can strike through a label (PR 259 round 7 item 1, round 8
     item 1).
  2. When the plan has used up the atomic edit budget, every seat
     candidate fails schema validation, yet the search keeps replaying
     (round 7 item 2).
  3. Every candidate that survives the cheap checks triggers a full
     replay. Reject leads that cross symbol bodies, respecting pin escapes,
     before replaying, and bound the detour pass. The constructed
     two-ground fixture on a 1-unit grid needs about 29.5k attempts, 13.5 s
     (round 8 item 2).
- Gallery baseline for this branch: `tmp/t264-base`, the T261 run at
  672473b8. 528 valid, 2 editable drafts, 131 failed. The comparison
  script is `tmp/compare-corpus.mjs`.

## Scope

Owned paths:

- `packages/netlist2schematic-bridge/src/**`
- `packages/netlist2schematic-bridge/test/**`
- `packages/auto-layout/src/index.ts` (only `@internal` exports of existing
  functions)
- `apps/editor/src/features/auto-layout/**` (only if a new warning code
  needs a user-facing message; UI prose names "Algorithm B", never the
  engine)
- `tasks/T264-n2s-drafting-annotations/**`

Out of scope:

- Engine code under `engines/netlist2schematic/`.
- Algorithm A behaviour; do not change the reused functions' semantics.
- T261's seating rules, except the three follow-ups above.

## Steps

1. Investigate and record in the report:
   - On the Common-Source Amplifier (captured job in
     `/private/tmp/claude-501/s/260697633261/scratchpad/job`) and on 3 gallery
     drawings with free text, list each drafting object and annotation, its
     kind and anchor, and what `draftingGroups` /
     `draftingDisplacements` give for it on B's planned document.
   - Find whether free-anchored annotations (not drafting objects) exist
     there and how A treats them. Follow A.
2. Drafting follow:
   - In the bridge, after the plan is built, compute drafting groups on the
     source and displacements on the planned document.
   - Move each object with `movedObject`, then seat it with a small
     clearance search: keep it clear of symbols, wires and other labels,
     preferring the pure displacement.
   - Emit `upsert_drafting_object` (or the existing drafting edit kind)
     edits in `plan.edits`, or as an appended transaction if they need the
     seated document.
   - Objects without an owner follow the whole-frame shift.
   - If no clear spot exists, keep the displaced position and add a warning
     diagnostic (decision 3).
3. Annotation re-anchoring:
   - Keep freeing route- and junction-anchored annotations before route
     removal.
   - After routing and seating, re-anchor `net-label` and `power-label` as
     `reanchorLabels` does.
   - Attach each `route-marker` (current arrow) to the nearest new route
     segment of the same net, keeping its authored marker kind and
     direction relative to the segment.
   - If B created its own net label for the same supply next to an
     authored label that is now re-anchored, do not emit B's duplicate.
   - A failed re-anchor keeps the displaced free position and adds a
     warning.
4. Named standalone markers (the lead decision above) follow like drafting.
5. T261 follow-ups 1–3 in `marker-clearance.ts` / `leftover-markers.ts`.
   Each needs a test that fails without its fix. Follow-up 3 must keep
   the existing seats byte-identical on the gallery.
6. Verify, in both `apply.ts` and `web-result.ts`:
   - No annotation that was route- or junction-anchored in the source ends
     up free, unless it carries a warning.
   - No drafting object is left outside the new drawing's frame, unless it
     carries a warning.
7. Tests:
   - Constructed fixtures for a note near a device, a note near a wire, a
     power label on a removed junction, a current arrow on a removed route,
     a B-created vdd label next to an authored one, and a named standalone
     marker.
   - The Common-Source Amplifier end to end through `browserResult` with
     the captured wire plan: `V_DD`, `I_out = 0` and `+ V₁ −` end near
     their owners.
8. Gallery run (Acceptance). For every changed drawing, render the SVG
   (`node tmp/t261-render.cjs <svg>`) and describe in the report whether
   the text now sits with its owner. Keep the rendered PNGs under
   `tmp/t264-png/` for the lead.

## Acceptance

Run from the repository root; all must pass.

```bash
export AUTO_CANVAS_N2S_PYTHON="$PWD/tmp/n2s-venv/bin/python"
pnpm engines:vendor:check            # expected: OK
pnpm format:check && pnpm docs:check && pnpm lint && pnpm deadcode && pnpm typecheck   # expected: 0
pnpm vitest run packages/netlist2schematic-bridge packages/auto-layout scripts apps/editor/src/features/auto-layout   # expected: all pass
pnpm vitest run --config vitest.config.ts --mode slow --project slow --maxWorkers=1 packages/netlist2schematic-bridge   # expected: only the known RC golden failure
pnpm n2s:corpus --result-policy editable --layout-budget adaptive --input-dir tmp/inputs/gallery/projects --catalog tmp/inputs/gallery/catalog.json --out-dir tmp/t264-after   # expected: exit 0
node tmp/compare-corpus.mjs tmp/t264-base tmp/t264-after   # expected: regressed 0; every changed drawing explained in the report
```

Known adaptive-search variance drawings, which may differ for reasons
unrelated to this task: p7mrh78gjj, m7jcwrpkex, 7aevq3rx4z, 4fb59zv76m,
8pvqfhsxqr, ray97q5c2j, 9r4prxnen5.

Behavioral checks:

- The Common-Source Amplifier shows `V_DD`, `I_out = 0` and `+ V₁ −` next
  to the parts they annotate, and only one VDD text.
- No drawing goes from complete to refused because of drafting or
  annotations.
- Drawings with no drafting objects and no route- or junction-anchored
  annotations stay byte-identical.

## Notes for the implementer

- Do not weaken any verifier. If electrical equivalence or the routing
  audit fails because of a drafting or annotation edit, drop that edit,
  keep the displaced position and warn. Never refuse for drafting.
- Inputs are staged by the lead:
  - the gallery in `tmp/inputs/gallery/`
  - the Python in `tmp/n2s-venv/`
  - the baseline in `tmp/t264-base/`
  - the scripts in `tmp/`
- Commit nothing; the lead reviews and commits.
