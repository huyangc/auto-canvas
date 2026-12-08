# T231 review

## Round 1 — dispatched (Codex round 1, gpt-6.2-astra)

First round; nothing to fix yet. Environment (all gitignored, in this worktree):

- Gallery corpus: `tmp/inputs/gallery/projects/` (661) and
  `tmp/inputs/gallery/catalog.json`. Owner data, never commit.
- T230 baseline run: `tmp/t230-lead/results.jsonl` (74 valid).
- T230 prototypes (reference only): `tmp/t230-whatif/` (`prepare.py`,
  variants `supply/`, `separate-supply/`).
- Upstream adapter extract (read-only):
  `tmp/lead-adapter/integrations/auto_canvas_huyangc/`.
- Python with `networkx==3.7`:
  `AUTO_CANVAS_N2S_PYTHON=/private/tmp/claude-501/s/931121252636/scratchpad/n2s/.venv/bin/python`.
- `node_modules` is installed. Build the bridge first. Do not commit.

## Round 1 — accepted

Reviewed the uncommitted Codex round 1 diff on `709c31ae`. Changed paths are
all owned: `profile.ts`, `native-plan.ts`, `visible-supplies.ts`, `apply.ts`
(verifier call), `test/plan.slow.test.ts`, new `test/split-supplies.test.ts`
and `test/split-fixtures/two-filters.icproj.json` (hand-made), and this task's
report and stats. No change under `engines/` or `test/fixtures/`.

| # | Severity | Where | Finding | Expected fix |
| --- | --- | --- | --- | --- |
| 1 | note | split labels | Step 4 census: of 696 split Base Nets in emitted plans, 673 already had a marker or formal owner. Only 23 labels were added, on 8 valid drawings, versus 623 in the prototype. Two more drawings than the prototype pass (189/359), because a formal owner no longer requires a device contact. | none |
| 2 | note | presentation | In the visual sample, the new pin-tip labels overlap gate leads and artwork (for example `2mh5d5sxhh`). Source free text stays at its old position, which is existing T229/upstream behavior. Electrical binding is verified. Label placement is a possible follow-up. | none (out of scope) |
| 3 | note | report wording | "578 newly added net labels" counts every label the plan adds (formal, supply and split). The split-group labels are the 23 in finding 1. | none |

Lead checks (rerun independently):

```text
pnpm --filter @icm/netlist2schematic-bridge... build → 0
pnpm vitest run packages/netlist2schematic-bridge → 9 files, 63 passed
slow project, packages/netlist2schematic-bridge/test → 4 passed
parity regeneration → 0; git status of test/fixtures and engines clean
pnpm n2s:corpus (fresh, tmp/t231-lead) → 661 rows, 332 valid in 282 s
  baseline 74 all valid; wrong-net cohort 69/69; multi-Base-Net 189/359;
  0 NATIVE_SUPPLY_TERMINAL_WRONG_NET; no other newly valid ids
  222 output files of the 74 baseline cases byte-identical to the T230 run
pnpm engines:vendor:check → OK
format:check / docs:check / lint / deadcode / typecheck → 0
pnpm test:local → 925 files, 10553 passed / 7 skipped
```

Committed as `201e0ceb`; PR #217.

## Round 2 — changes requested (Codex round 2, gpt-6.2-astra)

From the Codex PR review of `201e0ceb`
(<https://github.com/huyangc/auto-canvas/pull/217#issuecomment-7405424308>).
The lead checked each finding against the code; all three are real.

| # | Severity | Where | Finding | Expected fix |
| --- | --- | --- | --- | --- |
| 1 | must-fix | `src/visible-supplies.ts` `suppliesBySavedNet` | The check only requires a planned pin to stay in the same Logical Net, not with its source Base Net. The reviewer showed `applyNativePlan` returning `valid` for a plan that swapped `C1.2` and `C2.2` between the two existing ground conductors of `two-filters`. That is a false valid: the owner chose to keep authored divisions. | Record the source Base Net of every planned supply pin, from the source document. Each saved conductor may hold pins from only one source Base Net. One source Base Net may still split into several saved conductors. A mix → `NATIVE_SUPPLY_TERMINAL_WRONG_NET` (or a new specific code, named in the report). Add a unit test for the swap, built from the reviewer's repro, and keep the existing six controls passing. |
| 2 | must-fix | `src/visible-supplies.ts` `verifySupplyPresentation` (called at the end of `verifyVisibleSupplies`) | Presentation still checks each glyph against the planned `glyph.netId`. When a formal supply splits and a generated glyph's junction lands on a new Base Net, it throws `NATIVE_SUPPLY_ARTWORK_WRONG_OWNER` on a correct drawing. The reviewer reproduced this through `layoutDocument` with a formal ground feeding two branches through a junction. | Resolve each glyph owner's saved Base Net through the validated split mapping from finding 1. Accept only a fragment of the glyph's own source Base Net, then run the existing attachment and stroke checks against it. Add a test, a hand-made fixture or a unit document, that fails before the fix and passes after it. |
| 3 | must-fix | `src/profile.ts` `mapNets` (`:117-124`) | Two Base Nets joined by `gnd` labels can have `powerDomain: "none"`, as in corpus case `wj76fmt2de`. Both take the literal `gnd` alias. The duplicate fallback skips names in `supply`, so profile compilation fails with "Distinct native nets cannot share a layout alias" although low-rail aliases remain. | When a repeated name of the same group is a rail alias (`low` or `positive`), allocate the next unused alias from that rail list via `assignRail`. Native name and scope stay unchanged. Running out keeps the existing vocabulary errors. Add a profile unit test. |

Acceptance is unchanged from the plan. In addition:

- The gallery run must keep all 332 round-1 valid ids (`tmp/t231-lead/results.jsonl`) valid, or explain each
  loss in the report. The `two-filters` slow test must stay unchanged.
- In the report, give the count of valid drawings before and after each
  finding, with the newly valid ids for findings 2 and 3.
- Do not commit; the lead commits after review.

## Round 2 — accepted

Reviewed the uncommitted Codex round 2 diff on `67f819ca`. Changed paths:
`profile.ts`, `visible-supplies.ts`, `test/split-supplies.test.ts`,
`test/plan.slow.test.ts`, new hand-made `test/split-fixtures/formal-ground.icproj.json`,
and the report and stats.

| # | Verdict | Fix |
| --- | --- | --- |
| 1 | fixed | Each saved supply conductor records the single source Base Net of its planned pins and of its authored source pins. Mixed origins → `NATIVE_SUPPLY_TERMINAL_WRONG_NET`. A unit test swaps `C1.2`/`C2.2`. |
| 2 | fixed | `verifySupplyPresentation` accepts a glyph owner on any saved conductor whose recorded source is the glyph's planned net (`endpointBelongsToNet`). Covered by a slow test with the hand-made formal-ground fixture. |
| 3 | fixed | A repeated same-group low-rail name takes the next free `low` alias. Unit test: `MID` renamed to `gnd` → `gnd` / `vss!`. |

Note: Codex's first `test:local` exited 1 on an unhandled rejection in the
editor RNL import test (all assertions passed); its rerun and the lead's run
passed. Unrelated to the bridge.

Lead checks (rerun independently):

```text
bridge unit tests → 9 files, 65 passed; slow → 5 passed
parity regeneration → goldens unchanged; engines and test/fixtures clean
pnpm n2s:corpus (fresh, tmp/t231-lead2) → 661 rows, 333 valid in 276 s
  no round-1 valid id lost; new: wj76fmt2de; 0 WRONG_NET
  222 output files of the 74 baseline cases byte-identical to the T230 run
pnpm engines:vendor:check → OK
format:check / docs:check / lint / deadcode / typecheck → 0
pnpm test:local → 925 files, 10555 passed / 7 skipped
```

## Round 3 — changes requested (Codex round 3, gpt-6.2-astra; last round)

From the Codex PR review of `8791f2a5`
(<https://github.com/huyangc/auto-canvas/pull/217#issuecomment-7405895825>).
None of the four findings occurs in the gallery run `tmp/t231-lead2`: no
refusal mentions incompatible power markers or a shared alias, and no valid
output has a split formal ground. Findings 1 and 2 share one cause: the
second ground conductor's fallback alias `vss` is read as a negative supply.
Finding 2 is a false valid (wrong artwork passes), so both are fixed here.

| # | Severity | Where | Finding | Expected fix |
| --- | --- | --- | --- | --- |
| 1 | must-fix | `src/native-plan.ts` ground test (`:399-402`) | Two Base Nets named `0` by labels alone form a group with `powerDomain: "none"`. The profile gives them `0` and `vss`. The plan then makes a ground claim for the first and a `vdd` claim for the second, and `layoutDocument` rejects the transaction ("Transaction connects incompatible power markers"). | Classify ground from the native identity (the source Logical Net named `0`, or a ground power domain), not from the engine alias. Compute it once and use it in every marker and glyph path. |
| 2 | must-fix | `src/native-plan.ts` formal-supply branch (`:347-351`), `src/supply-glyphs.ts` `add` (`:83-89`) | `SupplyGlyphs.add` treats alias `vss`/`vss!` as a negative supply. A formal `0` port on the second ground conductor gets `vss`, so the drawing gets a negative-supply cap on a ground conductor and still validates. | Pass the native ground classification from finding 1 into `glyphs.add` for both formal paths (terminal and junction), so a native ground always draws ground artwork. Alternatively, make the profile's ground fallback skip `vss`/`vss!`, if the gallery shows no loss; report which you chose and why. Inputs without a split must keep byte-identical plans: the T230 baseline outputs and the parity goldens. |

Not fixed in T231 (lead rebuttal posted on the PR):

- Finding 3 (two `VEE` Base Nets in one group are refused): a safe refusal,
  with 0 gallery cases.
- Finding 4 (an existing device-anchored label is not counted as an owner,
  so a duplicate label is added): cosmetic, and the output is still valid.
  It belongs with the label-placement follow-up.

Tests: a label-only `0` variant and a formal-`0` variant of `two-filters`,
built in the test from the committed fixture, not as new fixture files.
Both must produce `valid`, ground artwork (`style: "ground"`) on both
conductors, and ground-domain claims.

Acceptance is unchanged. Additionally, the gallery run must keep all 333
round-2 valid ids (`tmp/t231-lead2/results.jsonl`) valid, and the 74
baseline outputs must stay byte-identical. This is the last round. If the fix
needs a design change, stop and report instead.

## Round 3 — accepted with a lead test change (owner decision)

Codex round 3 ended `partial` on `d2bc9a76`. Changed paths: `native-plan.ts`,
`supply-glyphs.ts`, `test/plan.slow.test.ts`, and the report and stats.

| # | Verdict | Notes |
| --- | --- | --- |
| 1 | known limit | Ground is now classified from the native identity (`group.name === "0"` or a ground power domain) in the marker and glyph paths. A label-only split `0` now gets two correct ground markers, but the export changes global node `0` into a formal `VSS` pin. Electrical equivalence refuses it, which is safe; no gallery drawing has this shape. The owner decided (2026-12-04, "Yes, close it") to keep the refusal. The lead changed the slow test to expect `NATIVE_ELECTRICAL_EQUIVALENCE_FAILED` with no published layout, and the export semantics of label-only `0` became a follow-up. |
| 2 | fixed | A formal `0` port on the second ground conductor (alias `vss`) now draws ground artwork and validates (slow test `formal`). |

The broader ground rule also applies to non-split inputs. On the gallery it
changes nothing: all 999 output files of the 333 valid drawings are
byte-identical between rounds 2 and 3.

Lead checks on the final tree:

```text
bridge unit tests → 65 passed; slow → 7 passed (label-only expects refusal)
parity regeneration → goldens unchanged; engines and test/fixtures clean
pnpm n2s:corpus (fresh, tmp/t231-lead3) → 661 rows, 333 valid in 278 s
  no round-2 valid id lost; 999 output files byte-identical to round 2; 0 WRONG_NET
pnpm engines:vendor:check → OK
format:check / docs:check / lint / deadcode / typecheck → 0
pnpm test:local → 925 files, 10555 passed / 7 skipped
```

## PR review round 3 — declined (follow-up)

The Codex PR review of `55cda9ba` raised two P2 alias-allocation findings: a
split formal `VSS` drawn with two different glyph styles, and a literal rail
alias taken by an earlier split fallback. Neither occurs in the gallery run
`tmp/t231-lead3`. No split non-ground group mixes `vss`/`vss!` with other
aliases, and there is no "share a layout alias" refusal. The rebuttal is
posted on the PR. Follow-up: an alias-allocation task that reserves literal
rail aliases first and classifies artwork from the source Logical Net. It
also covers the `VEE` finding from review round 2.

## PR review round 4 — fixed by lead (few lines)

The Codex PR review of `11652c0f` raised one real P2. The round-3 ground rule
also reached unsplit nets. A single formal `VSS` net in the ground domain used
to draw a negative-supply cap and now drew ground. That broke the plan's
byte-identical requirement for previously valid inputs, though no gallery
drawing has that shape.

Fix: in `native-plan.ts`, the native-ground rule applies only to groups with
several Base Nets. Unsplit nets keep main's rule
(`item.symbol === "ground" && item.net === "0"`), which feeds the marker path
and `glyphs.add` exactly as before.

Lead checks: unit 65 passed, slow 7 passed, parity goldens unchanged,
static checks 0. The gallery run `tmp/t231-lead4` gives 333 valid, all 999
output files byte-identical to round 3. `test:local` passed.

## PR review round 5 — fixed by lead (few lines)

The Codex PR review of `c6be4e14` raised one real P2, the signal counterpart
of review round 2 finding 1. A replayed plan swapped `C1.1` and `C2.1`
between `MID-1` and `MID-2`, and apply returned `valid`. Electrical
equivalence cannot see a swap between same-named conductors.

Fix: `apply.ts` now has `verifyAuthoredDivisions(source, saved)`, run
after the route audit. A saved conductor may hold pins of only one source
Base Net. Otherwise apply throws `NATIVE_AUTHORED_DIVISION_CHANGED`.
Splitting one source conductor stays allowed. A unit test in
`split-supplies.test.ts` covers three cases: unchanged, split, and swap
refused.

Lead checks: unit 66 passed, slow 7 passed, parity goldens unchanged,
static checks 0. The gallery run `tmp/t231-lead5` gives 333 valid, all 999
output files byte-identical, and no division refusal. `test:local` gave
10556 passed / 7 skipped.
