# T266 — Algorithm B: annotation clearance follow-ups from PR 264

- Branch: `task/T266-n2s-annotation-clearance` (task-created worktree `.claude/worktrees/T266-n2s-annotation-clearance`)
- Base: `task/T264-n2s-drafting-annotations` at `30b50b6e` (PR 264, stacked on PR 259; neither is merged yet). Rebase on `main` once they are.
- Status: approved (owner chose to do the carried follow-ups, 2026-12-13)
- Plan review: self-checked against the code

## Goal

Fix the three non-blocking findings that codex review round 4 raised on
PR 264 and that the PR carried as follow-ups
(https://github.com/huyangc/auto-canvas/pull/264, round 4 comment and the
reply after it). All three are presentation defects in how Algorithm B
seats authored text after relaying a circuit. None changes connectivity or
refuses a drawing.

## Context

- T264 added the follow pass in `packages/netlist2schematic-bridge/src/`:
  - `drawing-follow.ts` orchestrates it: annotations, then free labels,
    then drafting.
  - `annotation-follow.ts` re-anchors labels and route markers.
  - `annotation-clearance.ts` builds the rendered-marker clearance model:
    `renderedInk`, `accept`, `conflictsAt`, `canSeat`.
  - `drafting-follow.ts` moves drafting groups.
- Finding 1 (`drafting-follow.ts:365-374`):
  - When a route-anchored `text` or `callout` is detached to a free
    anchor, the code saves `shape.rotation`. That value comes from
    `resolveDraftingObjectGeometry`.
  - For an anchor with `orientation: "follow"`, `shape.rotation` composes
    the route bearing with the object rotation (`composeRotation`,
    `packages/derived/src/drafting-geometry.ts:279`).
  - The renderer turns text glyphs by `draftTextTurn(object)`
    (`drafting-geometry.ts:268`). That function uses the object's own
    `rotation`: 90/270 turns a free text sideways, and polarity text
    stays upright.
  - So a text authored upright on a vertical route becomes sideways once
    it is freed.
  - No gallery drawing hits this case today: of 1,515 drafting objects,
    none is route-anchored. The fix needs a constructed fixture.
- Finding 2 (`drawing-follow.ts:139-155`):
  - Previously free net and power labels are moved by Algorithm A's
    `followNetLabels` (`packages/auto-layout/src/net-label-seat.ts:159`).
  - That function builds the generic `createLabelClearanceContext`
    (`:188`), which does not include the rendered marker ink that
    `annotationClearance` tracks: polarity signs, current arrowheads, and
    voltage captions at the conductor point.
  - A free label can therefore move onto a marker that was just seated.
  - Do not change `followNetLabels` (Algorithm A's behaviour). Instead,
    in the bridge, check each proposed free-label seat against
    `annotationClearance` built on the document as it stands, and drop
    the seats that conflict. A dropped label keeps its prior (displaced)
    position, as the fallback does elsewhere.
- Finding 3 (`annotation-clearance.ts:168-173`):
  - `canSeat` exempts every conflict whose ID is the current marker's
    `routeId`, which is the arrow shaft.
  - On a bent route, an arrowhead at a corner or near a short return leg
    can then overlap another leg of the same route and still be accepted.
  - `conflictsAt` reports route IDs, not leg IDs. Exempt only the
    supporting leg, the one the marker's anchor `legId` resolves to: test
    the glyph against the route's other legs' resolved segments, and let
    the existing station search try another `t` when they intersect.
- Owner decisions that still hold (from T264, 2026-12-11):
  - Never refuse a drawing for drafting or annotations.
  - A seat that cannot be found keeps the displaced position and adds a
    warning diagnostic.
- Baseline for this branch: `tmp/t264-lead4`, the T264 run at the base
  head.
  - Result: 529 valid, 2 editable drafts, 130 failed.
  - Known slow-suite failures:
    - the RC golden test in `plan.slow.test.ts`;
    - in `web-job.slow.test.ts`, "skips the rail attempt when the first of
      25 RC Cells needs the full plain budget". It depends on machine
      timing and fails on the base head too.

## Scope

Owned paths:

- `packages/netlist2schematic-bridge/src/{drafting-follow,drawing-follow,annotation-clearance,annotation-follow}.ts`
- Tests under `packages/netlist2schematic-bridge/test/`
- `tasks/T266-n2s-annotation-clearance/**`

Out of scope:

- `packages/auto-layout/**`, including `followNetLabels` semantics.
- The renderer and `packages/derived/**`.
- Engine code.
- Any other T264 behaviour.

## Steps

1. Finding 1:
   - Detaching a route-anchored `text` keeps the authored glyph rotation
     (`object.rotation`) for ordinary text.
   - Use the composed bearing only where the renderer draws with it:
     polarity (multipart) notation, and callouts if their renderer uses
     the resolved rotation. Investigate which, and report.
   - Test: a text with rotation 0 and `orientation: "follow"` on a
     vertical route is still drawn upright after following. Check the
     resolved geometry or `draftTextTurn`.
2. Finding 2:
   - After `followNetLabels` returns its edits, build
     `annotationClearance` on the current document, which already holds
     the seated markers.
   - Accept each proposed free-label edit only if the label's measured
     ink clears the rendered marker ink and junction dots, ignoring the
     label itself.
   - Otherwise drop that edit; the label keeps its prior position.
   - Test: a free label whose A-proposed seat lands on a voltage
     marker's polarity sign or on a current arrowhead is not moved there.
3. Finding 3:
   - Replace the route-wide shaft exemption with a leg-level check.
   - Test: on a bent route, a current marker whose station would put the
     arrowhead across another leg of the same route is moved to another
     station, or warned if none exists. A marker on a straight leg keeps
     its station.
4. Gallery run (Acceptance):
   - Render every drawing that differs from `tmp/t264-lead4` with
     `node tmp/t261-render.cjs <svg>`, and describe the change in the
     report.
   - Keep the PNGs under `tmp/t266-png/`.

## Acceptance

Run from the repository root; all must pass.

```bash
export AUTO_CANVAS_N2S_PYTHON="$PWD/tmp/n2s-venv/bin/python"
pnpm engines:vendor:check            # expected: OK
pnpm format:check && pnpm docs:check && pnpm lint && pnpm deadcode && pnpm typecheck   # expected: 0 (lint: 0 errors)
pnpm vitest run packages/netlist2schematic-bridge packages/auto-layout scripts apps/editor/src/features/auto-layout   # expected: all pass
pnpm vitest run --config vitest.config.ts --mode slow --project slow --maxWorkers=1 packages/netlist2schematic-bridge   # expected: only the two known failures named in Context
pnpm n2s:corpus --result-policy editable --layout-budget adaptive --input-dir tmp/inputs/gallery/projects --catalog tmp/inputs/gallery/catalog.json --out-dir tmp/t266-after   # expected: exit 0
node tmp/compare-corpus.mjs tmp/t264-lead4 tmp/t266-after   # expected: regressed 0; every changed drawing explained in the report
```

Known adaptive-search variance, unrelated to this task: p7mrh78gjj,
m7jcwrpkex, 7aevq3rx4z, 4fb59zv76m, 8pvqfhsxqr, ray97q5c2j, 9r4prxnen5,
q44rkdkb5b.

Behavioral checks:

- Each new test fails on the base head (`30b50b6e`) and passes with the
  fix. Show this in the report.
- Drawings without route markers, free net labels or route-anchored
  drafting stay byte-identical.

## Notes for the implementer

- The lead has staged these under `tmp/`:
  - gallery inputs: `tmp/inputs/gallery/`
  - Python: `tmp/n2s-venv/`
  - baseline run: `tmp/t264-lead4/`
  - scripts: `tmp/compare-corpus.mjs`, `tmp/t261-render.cjs`
- Do not weaken any verifier. Commit nothing; the lead reviews and
  commits.
