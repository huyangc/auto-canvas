# T225 — Remove layout rules the ablation audit found inert

- Branch: `task/T225-remove-inert-rules`
- Base: `task/T224-rule-ablation-audit` at `0b6d1450` (PR 210, not merged yet;
  rebase onto `main` once it merges)
- Status: approved
- Plan review: self-checked against the code at `0b6d1450`; owner approved
  2026-12-04 (R180 removed, Tier B kept); revised after round 1 with
  the owner: R72 stays (see Context)

## Goal

Delete auto-layout units that T224's leave-one-out ablation measured as never
(or almost never) changing the delivered drawing, together with their
ablation switches, tests and spec text. The planner gets smaller and faster;
delivered drawings stay the same except for a small number of cases, each of
which must be a tie or an improvement under T224's verdict.

## Context

Evidence: `tmp/t224/summary.md` in the T224 worktree (git-ignored; the
numbers below are copied from it). Sample: 200 drawing + 167 netlist cases,
dev/val split. "Changed" counts cases whose ablated output differs from the
default; Δ time is the summed planning-time change when ablated.

Tier A — remove in this task:

| Unit | Measured cases | Changed | Δ time when removed | Code |
|---|---|---|---|---|
| R44 routing alternative | 367 (all) | 2 drawing, both ties | −153 s / −193 s drawing dev/val, −4 s / −29 s netlist | `auto-layout.ts:3313` finishFinalist, `:3874` seat trials, `finish()` `alternative` parameter `:2705–2780`, `search.ts:277–292` annealLayout tail |
| R156 local-loop finalist | 16 | 0 | small | `auto-layout.ts:3209–3227`, `:4302`; `localLoopDraft` option `:265`, `:4636`; `place.ts:263,289,305,814–830`; `placeLocalLoopAmplifiers` `local-loop-amplifier.ts:119` |
| R160 half-order finalist | 12 | 1 netlist, tie | −6 s / −32 s drawing | `auto-layout.ts:3280–3300`, finalist map `:4245`, `:4276–4280` |
| R170-drawing | 2 | 0 | small | `preserveDrawnSymmetry` `auto-layout.ts:1741–1824`, call `:549` |
| R180-channels | 167 netlist, 29 171 visits | 0 | noise | `route.ts:1259,1290–1300` (`planWireChannels`), `chooseChannelRoute`, `:1397–1440` channel bypass; `planned-wire-channels.ts` (225 lines); option set at `auto-layout.ts:4882` |
| R180-ports | 5 | 0 | small | `consider()` port branch `auto-layout.ts:770–800`, `portPlan` threading in `trySeats` `:675–735`; `planSeriesRcPorts` `series-rc-layout.ts:883–896`; `cell-port-plan.ts` (348 lines: `planFacingCellPorts`, `cellPortLabelSeats` returns `undefined` without planned ports); `plannedCellPorts` in `separate-labels.ts:22,36`, `seat-labels.ts:24–27,165`, `auto-layout.ts:257,683,4950` |

When both R180 parts are gone, `planNetlistLeads` (`auto-layout.ts:256,424`)
has no reader left and goes too.

R72 blocker repair stays. Round 1 found that
`packages/auto-layout/test/rail-marker-hosts.test.ts` (T189) needs it: with R72
ablated on the unmodified T224 base, a valid three-edit plan becomes a refusal
with two floating pins. The audit sample never exercised that case. Keep
`blocker-repair.ts`, `fanout-repair.ts`, `place-markers.ts`
`nextMarkerPlacements`, the `repair` call in `finish()`, `repairBounds`,
`blocker-repair.test.ts` and every test spy on `repairBlockers` exactly as at
the base.

`finish()`'s `alternative` parameter stays. R173 (APR detail placement,
`auto-layout.ts` around `:3577–3600` at the base) passes its own `rawAlt`
through it, and that comparison (collapse test, `repair(alternative)`,
`otherWins`, `selectRoutingAlternative`) must stay byte-for-byte. R44
removal only stops the three R44 sources from producing an alternative.

Shared code that stays (other live importers):

- `local-loop-amplifier.ts` `localLoopAmplifiers` — `amp-gate-row.ts:11` (R159).
  Only `placeLocalLoopAmplifiers` and its private helpers go, if nothing else
  calls them.
- `symmetric-half-order.ts` and the `symmetricHalfOrder` option — R145
  symmetry drafts `auto-layout.ts:3126–3170`, `layered.ts:538`,
  `skeleton-sa.ts:356`, `place.ts:511,548`. Only the R160 finalist goes.
- `series-rc-port-lead.ts` `repairSeriesRcPortLead` — called at
  `auto-layout.ts:730` on the ordinary R178+R179 path, not under R180-ports.
  It stays.
- `finish()`'s `signalTrunks` parameter and `plan(..., signalTrunks=false)`
  calls outside R44 (`planCandidate` `:3537`, `repair` `:2519`). Removing R44
  removes only the `alternative` argument and the code that consumes it.

Tests that reference these units: `planned-wire-channels.test.ts` (whole), `cell-port-plan.test.ts` (whole),
`route-quality.test.ts:125–129` (`ablate: R44`; keep its blocker spy),
`port-seat-search.test.ts:275`
(`ablate: R44`), `local-loop-amplifier.test.ts` (keep detection tests, drop
placement/finalist tests), `finished-selection.test.ts`, `quality.test.ts`,
`block-direction-generators.test.ts` (check each hit). Ablation registry:
`rule-trace.ts:7,36,40,49,64,65` (ABLATABLE_UNITS) and `:86,93`
(units whose adoption is unknown). Spec: `docs/specs/auto-layout.md` R44
`:600`, R156 `:800`, R160 `:872`, the drawing clause of R170 `:1334`, R180
`:2521`.

Product mode: the editor calls the default (non-optimized) quality, which is
also what `scripts/auto-layout-eval.mjs` uses unless `--optimized`.

## Scope

Owned paths:

- `packages/auto-layout/src/**`
- `packages/auto-layout/test/**`
- `docs/specs/auto-layout.md`
- `scripts/auto-layout-ablation.mjs`, `scripts/auto-layout-ablation.test.mjs`
  (only if they name a removed unit)
- `tasks/T225-remove-inert-rules/report.md`

Out of scope:

- R72 (see Context).
- Tier B units R177, R178+R179, R178-folded (owner-requested T220–T222;
  too few eligible cases to judge). They stay unless the owner decides
  otherwise before approval.
- R154-pitch, R159, R170-stage, R67-optimize and every unit classed mixed,
  helps or hurts.
- Retuning any remaining rule to compensate for a removed one.

## Steps

Each step ends with `pnpm --filter @icm/auto-layout build` and
`pnpm exec vitest run packages/auto-layout` (from the repository root; the
package-local command collects no tests) green before the next.

1. R44. Remove the `alternative` plan in `finishFinalist`, the second
   (`signalTrunks=false`) route in the seat trials with `canUseSignalTrunks`,
   and the `annealLayout` tail in `search.ts` plus its `alternative` result
   field. Callers pass `undefined` as `finish()`'s alternative where R44 used
   to supply one; R173's call is unchanged. Drop `ablate: R44` from the two
   tests; keep what they assert about the default path.
2. (R72 is kept; no step.)
3. R156 and R160 finalists. Delete both finalist blocks and their entries in
   the finalist map and `finalistUnits`. Delete `localLoopDraft` and the
   `place.ts` branch, `placeLocalLoopAmplifiers` and helpers only it uses.
   Keep `localLoopAmplifiers` and its detection tests.
4. R170-drawing. Delete `preserveDrawnSymmetry` and its call; keep the
   netlist R170 sub-units.
5. R180. Delete the channel route candidate, `chooseChannelRoute`, the
   channel bypass code in `route.ts`, `planned-wire-channels.ts`, the port
   branch and `portPlan` threading, `planSeriesRcPorts`, `cell-port-plan.ts`,
   `plannedCellPorts`, `planNetlistLeads`, and their tests. Keep
   `repairSeriesRcPortLead`.
6. Remove the deleted units from `ABLATABLE_UNITS` and the unknown-adoption
   list in `rule-trace.ts`. Delete their spec entries (R170: only the drawing
   clause). Leave the rule numbers unused; do not renumber.
7. Run `pnpm deadcode` and delete anything it reports as newly unused in the
   owned paths. Do not add `@internal` tags to keep removed code alive.
8. Investigate: run the evaluation below and report the table of changed
   cases.

## Acceptance

```bash
pnpm build                       # exit 0
pnpm typecheck                   # exit 0
pnpm lint && pnpm format:check   # exit 0
pnpm deadcode                    # exit 0
pnpm docs:check                  # exit 0
pnpm test                        # exit 0
pnpm test:slow                   # only the pre-existing ltc3452 crossings failure (T223 report)
git diff --check                 # no output
```

Behavioral checks (inputs are staged in this worktree under `tmp/t225/`;
base reports come from T224 head `0b6d1450`):

```bash
node --max-old-space-size=8192 scripts/auto-layout-eval.mjs tmp/t225/inputs/sample-drawing --jobs 8 --out tmp/t225/after/sample-drawing
node --max-old-space-size=8192 scripts/auto-layout-eval.mjs tmp/t225/inputs/sample-netlist --presentation netlist --reference tmp/t225/inputs/sample-drawing --jobs 8 --out tmp/t225/after/sample-netlist
node --max-old-space-size=8192 scripts/auto-layout-eval.mjs tmp/t225/inputs/heldout-drawing --jobs 8 --out tmp/t225/after/heldout-drawing
node --max-old-space-size=8192 scripts/auto-layout-eval.mjs tmp/t225/inputs/heldout-netlist --presentation netlist --reference tmp/t225/inputs/heldout-drawing --jobs 8 --out tmp/t225/after/heldout-netlist
```

Compare each `after/*/report.json` with `base/*/report.json` by case:

- No case changes status (completed / refused / threw).
- Changed `planHash` cases: on the 367-case sample at most 5; on the held-out
  set (200 drawing + 161 netlist, disjoint from the sample) report every one.
- Each changed case scored with `verdict()` from
  `scripts/auto-layout-ablation.mjs` (base = before, trial = after): no
  "default better" (before better) case on the sample; on held-out, "before
  better" ≤ "after better" and no case gains missing connections, floating
  pins or introduced wiring defects.
- Total planning time on each set no higher than base (report the totals).

`report.md` lists per step the removed lines, the changed-case table with
verdicts, and the timing totals.

## Notes for the implementer

- Removal only. Do not change the logic of any kept rule; if removing a unit
  seems to require it, stop and report.
- Removing a unit's whole effect is the same as permanently ablating it: the
  T224 gate `runRule(unit)` returning false already describes the target
  behavior at each site. Use the ablated branch as the spec.
- Do not commit, push, merge, rebase or switch branches; the reviewer
  commits. Record in `report.md` which tests each step removed.
- Gallery drawings and evaluation outputs stay under `tmp/` and are never
  committed.
