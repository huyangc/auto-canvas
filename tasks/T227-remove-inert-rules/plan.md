# T227 — Remove layout rules the ablation audit found inert

- Branch: `task/T225-remove-inert-rules` (planned as T225; renumbered T227
  at merge because T225 and T226 were taken on `main` meanwhile)
- Base: `task/T224-rule-ablation-audit` at `0b6d1450` (PR 210, not merged yet;
  rebase onto `main` once it merges)
- Status: approved
- Plan review: self-checked against the code at `0b6d1450`; owner approved
  2026-12-04 (R180 removed, Tier B kept); revised after round 1 with
  the owner: R72 stays (see Context); revised after round 2 with the
  owner: R170-drawing and R180 stay; revised after round 3 with the owner:
  R44 and R160 stay, only R156 is removed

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

Remove in this task (R156 only):

| Unit | Measured cases | Changed | Δ time when removed | Code |
|---|---|---|---|---|
| R156 local-loop finalist | 16 | 0 | small | `auto-layout.ts:3209–3227`, `:4302`; `localLoopDraft` option `:265`, `:4636`; `place.ts:263,289,305,814–830`; `placeLocalLoopAmplifiers` `local-loop-amplifier.ts:119` |

R72 blocker repair stays. Round 1 found that
`packages/auto-layout/test/rail-marker-hosts.test.ts` (T189) needs it: with R72
ablated on the unmodified T224 base, a valid three-edit plan becomes a refusal
with two floating pins. The audit sample never exercised that case. Keep
`blocker-repair.ts`, `fanout-repair.ts`, `place-markers.ts`
`nextMarkerPlacements`, the `repair` call in `finish()`, `repairBounds`,
`blocker-repair.test.ts` and every test spy on `repairBlockers` exactly as at
the base.

R170-drawing, R180-ports and R180-channels stay. Round 2 found slow-suite
fixtures that need each one: on the unmodified base, ablating only
R170-drawing reproduces two extra symmetry violations on `fd-two-stage`,
only R180-ports reproduces extra input-lead bends on `extended_18`, and only
R180-channels reproduces lost wire clearance on `extended_23`. Their code,
tests (including `apps/editor/src/features/auto-layout/local-branches.slow.test.ts`),
spec text and ablation switches stay exactly as at the base. Lesson for later
removals: an audit sample of zero changes does not cover dedicated fixtures;
ablate each candidate against the full unit and slow suites first.

R44 and R160 stay. Round 3 compared removal of R44, R156 and R160 against
T224 on a held-out set (200 drawing + 161 netlist, disjoint from the audit
sample): 7 cases before-better, 3 after-better. Single-unit replays on T224
reproduced five regressions with R44 alone and both `m3ek9hty4p`
regressions (crossings 0 → 4 drawing, 0 → 2 netlist) with R160 alone. No
changed case was attributed to R156. All R44 and R160 code, tests, spec text
and ablation switches stay exactly as at the base.

`finish()` stays exactly as at the base. R173 (APR detail placement,
`auto-layout.ts` around `:3577–3600` at the base) passes its own `rawAlt`
through it, and that comparison (collapse test, `repair(alternative)`,
`otherWins`, `selectRoutingAlternative`) must stay byte-for-byte. 

Shared code that stays (other live importers):

- `local-loop-amplifier.ts` `localLoopAmplifiers` — `amp-gate-row.ts:11` (R159).
  Only `placeLocalLoopAmplifiers` and its private helpers go, if nothing else
  calls them.

Tests that reference R156: `local-loop-amplifier.test.ts` (keep detection
tests, drop placement/finalist tests), `finished-selection.test.ts`,
`block-direction-generators.test.ts`, and the positional `place()` calls in
`amp-gate-row.test.ts` and `attachment-seat.test.ts` (round 2/3 edits there
are correct). Ablation registry: `rule-trace.ts:36`. Spec:
`docs/specs/auto-layout.md:800`.

Product mode: the editor calls the default (non-optimized) quality, which is
also what `scripts/auto-layout-eval.mjs` uses unless `--optimized`.

## Scope

Owned paths:

- `packages/auto-layout/src/**`
- `packages/auto-layout/test/**`
- `docs/specs/auto-layout.md`
- `scripts/auto-layout-ablation.mjs`, `scripts/auto-layout-ablation.test.mjs`
  (only if they name a removed unit)
- `tasks/T227-remove-inert-rules/report.md`

Out of scope:

- R44, R72, R160, R170-drawing, R180-ports, R180-channels (see Context).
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

1. Restore every R44 and R160 change from earlier rounds so that their
   code, tests, spec and registry entries equal the base `a8bfb681`.
2. R156 finalist. Delete the finalist block (base `auto-layout.ts:3209–3227`),
   its entries in the finalist map, `finalistUnits` and `FinalistKind`, its
   finish call (`:4302`), `localLoopDraft` and the `place.ts` branch,
   `placeLocalLoopAmplifiers` and helpers only it uses. Keep
   `localLoopAmplifiers` and its detection tests.
3. Remove R156 from `ABLATABLE_UNITS` in `rule-trace.ts` and its spec entry
   (`docs/specs/auto-layout.md:800`). Leave the rule number unused.
4. Run `pnpm deadcode` and delete anything it reports as newly unused in the
   owned paths. Do not add `@internal` tags to keep removed code alive.
5. Investigate: run the evaluation below and report the table of changed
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
- Changed `planHash` cases: none expected on any of the 728 cases (round 3
  attributed no change to R156); report every one.
- Each changed case scored with `verdict()` from
  `scripts/auto-layout-ablation.mjs` (base = before, trial = after): no
  "default better" (before better) case on the sample; on held-out, "before
  better" ≤ "after better" and no case gains missing connections, floating
  pins or introduced wiring defects.
- Report planning-time totals for information only. Round 3 showed that
  identical T224 output varies by about 40% between runs on this host, so
  time is not an acceptance criterion.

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
