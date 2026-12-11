# T261 — Algorithm B: keep every authored ground and supply symbol connected

- Branch: `task/T261-n2s-drafting-follow` (task-created worktree `.claude/worktrees/T261-n2s-drafting-follow`)
- Base: `main` at `d15fd3cc`
- Status: approved (owner confirmed 2026-12-11)
- Plan review: self-checked against the code

## Goal

When Algorithm B relays a drawing, every authored ground or supply symbol
(a `ground`, `vdd`, or `vdd-port` marker instance) ends up drawn next to a
pin of its original net and connected to it, just as Algorithm A keeps every
authored marker. Today B moves only the markers that the engine gives a
power slot; the others stay at their old positions. Those positions are far
from the relaid circuit. A marker that was joined by a route also loses its
connection, so B refuses the drawing (`NATIVE_ELECTRICAL_EQUIVALENCE_FAILED`).

The built-in example "Common-Source Amplifier" is the reference case. It has
four ground symbols, and only `GND5-copy-2` gets a slot. `GND5` (wired to the
drain by `route-ui-25`) forks off, which causes the refusal.
`GND5-copy-2-copy-3` (on CGS.2) and `GND5-copy-2-copy-3-copy-4` (on Vin.−)
keep their nets through pin contacts but are drawn far away.

This is the first of two tasks. T262 will make text notes and route- or
junction-anchored annotations follow the circuit.

## Context

- Investigation report:
  `/private/tmp/claude-501/s/260697633261/scratchpad/t261/investigation.md`.
  Its scratch reproductions are in the same folder, under `vt/`.
- How markers get a slot:
  - Profile markers are recorded for every ground/vdd/vdd-port instance on
    its base net (`packages/netlist2schematic-bridge/src/profile.ts:367-382`).
  - The plan pools them by base net (`native-plan.ts:562-563`) and reuses one
    per engine `wire.power` item (`pools.get(netId)?.shift()`, `native-plan.ts:621`).
  - A net gets power items only when its alias is a rail word
    (`profile.ts:7-9`, `97-122`).
  - The three copies carry no saved power-marker name claim.
    `withNetlistPowerMarkerClaims` (`packages/netlist/src/extract-nets.ts:75-129`)
    recovers such claims for the netlister. `snapshot.ts:175-176` does not use
    it, so the copies' nets reach the engine as plain signal nets.
  - Markers left in a pool after the power loop are never moved, re-wired or
    deleted.
- Every route and junction is removed at `native-plan.ts:429-432`.
- Owner decision (2026-12-11): keep the authored drawing. Each authored marker
  stays and is connected by a short line to a pin of its original net. B must
  NOT start treating such nets as rails, and must not add its own symbols at
  every pin. So do **not** change `snapshot.ts` net classification or
  `mapNets`; seat the leftover markers in the bridge instead. This is what
  A's `restorePinGroups` achieves (`packages/auto-layout/src/auto-layout.ts:4752`).
- Pipeline:
  - `applyOnGrid` in `apply.ts:183-312`: apply the plan transaction, then
    `markerSeats` (`marker-seats.ts:72`), then `restoreSeatedSplitLabels`,
    then the verifiers.
  - The editor replays exactly presentation edits + `plan.edits` + draft
    joins + `nativeMarkerSeats.transactions`
    (`web-result.ts:101-143`, `:107`).
  - Whatever seats a leftover marker must therefore be in `plan.edits`, or in
    a transaction appended to `nativeMarkerSeats.transactions`, as T258 did
    for restored split labels.
- B never publishes what the shared `auditRouting` rejects (owner rule from
  T245). The new routes must pass `auditRouting`, `verifyVisibleRouting` and
  `verifyVisibleSupplies` unchanged.
- Gallery (661 drawings): the investigation counted 14 drawings with an
  unclaimed marker on an unnamed base net, 12 of them route-connected. The
  ids are in `t261/corpus2.txt`. In no drawing does a net have more markers
  than pins.

## Scope

Owned paths:

- `packages/netlist2schematic-bridge/src/**` (a new module, e.g.
  `leftover-markers.ts`, is preferred over growing `native-plan.ts`)
- `packages/netlist2schematic-bridge/test/**`
- `packages/auto-layout/src/index.ts`, only to add `@internal` exports if a
  helper is reused
- `tasks/T261-n2s-seat-left-markers/**`

Out of scope:

- Text notes, other drafting ink, and annotations anchored to routes or
  junctions: these are T262.
- Engine code under `engines/netlist2schematic/`.
- Rail classification (`snapshot.ts` `logicalNets`/`netRoles`, `profile.ts`
  `mapNets`).
- Algorithm A.

## Steps

1. Investigate: reproduce the refusal on the example with the captured job.
   - Run `web-job.js` on a copy of
     `/private/tmp/claude-501/s/260697633261/scratchpad/job`, after
     `pnpm --filter @icm/netlist2schematic-bridge... build`.
   - Record the before/after electrical difference in the report.
2. After the power loop in `buildNativePlan`, collect every profile marker
   that is still in its pool (no slot). For each one, pick its home pin:
   - Of the pins its source conductor reached (by route or contact), take
     the instance pin nearest to the marker in the source drawing. Skip
     other markers.
   - If there is none, take the nearest pin of the same base net.
3. Seat each leftover marker beside its home pin's planned position.
   - Keep the marker's orientation where possible (a ground points down).
   - Search outward on the document grid for a free spot, then connect it
     with a short orthogonal route to that pin.
   - It must not overlap symbols, other routes or pins of other nets, and
     must pass `auditRouting`.
   - Prefer doing this after `markerSeats` in `applyOnGrid`, on the seated
     document, and append the edits as a transaction to
     `nativeMarkerSeats.transactions`. `browserResult` then replays them
     with no change. Record each seat in the validation output (marker,
     home pin, position) so the report can count them.
4. If no spot is found, refuse with a new code
   `NATIVE_MARKER_UNSEATED` that names the marker. Never publish a
   disconnected or far-away marker. Map the code in the editor adapter as
   for the other `NATIVE_*` codes (UI prose names "Algorithm B", never the
   engine).
5. Tests in `packages/netlist2schematic-bridge/test/`:
   - A constructed fixture with an unclaimed, route-connected ground on a
     signal net. It must be published, not refused, with the marker beside
     its home pin and connected.
   - A contact-only copy, seated beside its pin.
   - A case with no free spot, refused with `NATIVE_MARKER_UNSEATED`.
   - The Common-Source Amplifier end to end through `browserResult`, with a
     captured engine wire plan saved as a fixture so no Python is needed.
     Assert all four grounds are connected to their original nets, with no
     refusal.
6. Run the gallery (Acceptance). Report every drawing whose status or
   output changes, and look at the SVG of each newly complete drawing.

## Acceptance

Run from the repository root; all must pass.

```bash
export AUTO_CANVAS_N2S_PYTHON="$PWD/tmp/n2s-venv/bin/python"
pnpm engines:vendor:check            # expected: OK
pnpm format:check && pnpm docs:check && pnpm lint && pnpm deadcode && pnpm typecheck   # expected: 0
pnpm vitest run packages/netlist2schematic-bridge scripts apps/editor/src/features/auto-layout   # expected: all pass
pnpm vitest run --config vitest.config.ts --mode slow --project slow --maxWorkers=1 packages/netlist2schematic-bridge   # expected: only the known RC golden failure
pnpm n2s:corpus --result-policy editable --layout-budget adaptive --input-dir tmp/inputs/gallery/projects --catalog tmp/inputs/gallery/catalog.json --out-dir tmp/t261-after   # expected: exit 0
node tmp/compare-corpus.mjs tmp/t261-main tmp/t261-after   # expected: regressed 0; every changed drawing explained in the report
```

Known adaptive-search variance drawings, which may differ for reasons
unrelated to this task: p7mrh78gjj, m7jcwrpkex, 7aevq3rx4z, 4fb59zv76m,
8pvqfhsxqr, ray97q5c2j, 9r4prxnen5. Rerun one alone before attributing a
difference there to this task.

Behavioral checks:

- The Common-Source Amplifier is published by B with four connected
  grounds and no new ground symbols beyond the authored four.
- Drawings with no leftover marker are byte-identical to main.

## Notes for the implementer

- Do not weaken any verifier. If the electrical comparison still differs
  after seating, stop and report.
- Inputs are staged by the lead:
  - the gallery in `tmp/inputs/gallery/`
  - the Python in `tmp/n2s-venv/`
  - main's gallery run in `tmp/t261-main/`
  - the compare script in `tmp/compare-corpus.mjs`
- Commit nothing; the lead reviews and commits.
