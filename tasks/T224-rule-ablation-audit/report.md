# T224 report — round 5

## Summary

The audit compares individual optional units against the default planner on 200 drawing and 167 netlist inputs. Sampling and bounded search both used seed 1. The drawing sample contains 50, 117, 19 and 14 projects from the 0–4, 5–10, 11–20 and 21-plus instance bands. The owner ranked filenames within each band by SHA-256 of `t224:1:` plus the filename. The SHA-256 of the ordered sample paths joined by LF, without a trailing LF, is `0e7f926977edd30ee5c1d91185d2ddd97df69e6d1e5fcced28015d5cb1b1bb7a`.

The round 5 audit measured **4,192 single-unit pairs**. Of 1,390 pairs with a changed plan hash or status, 547 favored the default, 346 favored the ablation and 497 tied. All 367 default plan hashes and statuses matched the staged base. The singleton evaluations introduced zero exceptions.

## Steps

| Step | Status | Evidence |
| --- | --- | --- |
| 1 | done | 62 gates inventoried below. |
| 2–3 | done | Evaluation-only switches and result-keyed trace. R44 gates routing comparisons for draft finalists, search finalists and seat trials. |
| 4 | done | Per-case trace, plan hash, bounds aspect ratio and planning time. Default reports carry the singleton configuration key. Compact trial measurements include the three introduced wiring defects. |
| 5 | done | Seeded single-unit sampling, configuration-keyed checkpoints and separate historical group evidence. The key includes the evaluator's transitive local script imports. |
| 6 | done | 4,192 singleton pairs across 367 staged inputs. |
| 7 | done | Tests cover R44 ablation on boxed-in R14 and R146 seat fixtures, stale default reports, transitive import hashing and introduced defects in verdict and Pareto comparisons. |

## Review findings addressed

1. Seat trials honor the R44 gate before routing a second policy. They pass an absent alternative through finishing when the rule is disabled. The three-pin R146 fixture observes both policies in ordinary planning and only the incumbent policy under R44 ablation. The boxed-in R14 test covers incumbent repair.
2. The evaluator stamps default reports with the singleton configuration key. The runner checks the key before reading their traces and measurements, then verifies the default plan hash and status for each sampled ID against the staged base.
3. The key hashes the built planner, the evaluator and the transitive local script imports discovered from static imports, re-exports and literal dynamic imports. It includes the compact measurement version. The regression test changes a transitive helper while holding the evaluator source constant.
4. The regenerated single-unit audit, classifications and default comparisons are recorded below. The round 4 verdict fix prioritizes the five visible wiring defect counts before geometry and includes each in the Pareto comparison.
5. The plan's acceptance commands and actual exit codes are recorded below.

## Acceptance results

```text
pnpm build → 0
pnpm typecheck → 0
pnpm lint && pnpm format:check && pnpm deadcode && pnpm docs:check → 1 at deadcode, lint and formatting passed
pnpm docs:check (separate run) → 0, validated links in 74 files
pnpm exec vitest run packages/auto-layout scripts/auto-layout-ablation.test.mjs → 0, 112 files and 1,475 tests passed
pnpm test:slow → 1, 44 passed and 1 failed, matching the base
git diff --check → 0, no output

node scripts/auto-layout-eval.mjs tmp/t224/inputs/drawing --jobs 8 --out tmp/t224/check-default/drawing
→ 1, report completed in 253.6 s. All 200 IDs, plan hashes and statuses matched the staged base.
node scripts/auto-layout-eval.mjs tmp/t224/inputs/netlist --presentation netlist --reference tmp/t224/inputs/drawing --jobs 8 --out tmp/t224/check-default/netlist
→ 0, report completed in 239.4 s. All 167 IDs, plan hashes and statuses matched the staged base.
node scripts/auto-layout-ablation.mjs --jobs 8 --resolve cached
→ 134, native worker heap exhaustion after seven completed checkpoints
node --max-old-space-size=8192 scripts/auto-layout-ablation.mjs --jobs 8 --resolve cached
→ 0, wrote summary.json, summary.md and index.html under tmp/t224.
```

The drawing evaluator exits 1 on its quality check for two introduced dangling wires on `sk29mm2ky6`. The staged base records the same defects. Disabling R176 on that drawing removes both, and the lexicographic verdict favors the ablation. Drawing had 193 completed and seven refused plans. All 167 netlist plans completed. Both default reports and the current singleton checkpoints carry configuration key `348b5fd741a2175e43cfb9747d317cb5f5c1bae72b1d143c91b8ac896a742ae1`.

The sole slow-suite failure was the editor-default LTC3452 assertion at `packages/auto-layout/test/held-out.slow.test.ts:101`, with 12 crossings against a ceiling of 11. The base records the same failure. [T223 verification](../T223-wire-readability/report.md#verification)

Codex's round-5 run had Knip reporting `planAutoLayoutWithLlm` (`packages/auto-layout/src/llm-layout.ts:134`) as an unused export. The base did not report it. The round-4 rewrite of `scripts/auto-layout-ablation.mjs` introduced it. During review Claude tagged the declaration `@internal`, with the reason already given on its index re-export, and `pnpm deadcode` now passes. The documentation link check ran separately and passed.

Verification checked all 4,192 keyed checkpoints, 248 coverage rows and 804 same-scale SVG references. A resume check in a scratch directory reused all 4,192 checkpoints and reproduced the classifications and grouped evidence with zero new trials.

## Investigation results

### Gate inventory

Locations are relative to `packages/auto-layout/src/`. Eligibility counts measure entry into the optional work. A pass may inspect its input and find no viable candidate. The small finishing pipeline requires an unpartitioned, ordinary-quality search with 1–40 instances and a live budget. The small local-branch pipeline additionally requires no fixed devices, constraints, inductor couplings or drafting objects. Core recognition, initial placement and routing, visible body wiring, transaction replay, contact and terminal preservation, and final connectivity refusal form the necessary planning path. Embedded heuristics within those core operations have no independent candidate or unchanged-input boundary. R97 tests columns and rows on the same evolving finalist. R178 and R179 share the RC placement trial. Each pair therefore has one gate. Disabling the R170 parent also bypasses its netlist refinements, and disabling the RC trial bypasses its R180 port alternative. The counts for those parent and child units overlap.

| Unit | Gate | Eligibility | Effect of disabling |
| --- | --- | --- | --- |
| R19-facing | `finalize-facing.ts:34` | Successful preview proposes at least one unlocked port-facing edit. | Keep the existing port orientations. |
| R22 | `refine.ts:215` | Coordinate descent is entered with at most 40 instances. | Set its trial budget to zero and keep the initial run. |
| R38-contacts | `contact-search.ts:50` | Finishing reaches contact search and the frozen contact policy identifies a pair. | Keep the incoming result without contact-placement trials. |
| R44 | `auto-layout.ts:3313`, `search.ts:283`, `auto-layout.ts:3874` | Selected draft finalist, distinct search finalist with enough budget and time, or uncached seat trial that preserves symmetry. | Skip the alternate routing policy and finish only the incumbent. |
| R55 | `auto-layout.ts:2808` | Starting draft portfolio is built. | Omit the stages draft. |
| R58-runner | `auto-layout.ts:3080` | A distinct refined runner has finite score, complete connections and passes the finishing margin. | Omit its independent finalist. |
| R63-layered | `auto-layout.ts:2808` | Starting draft portfolio is built. | Omit the layered draft. |
| R63-template | `auto-layout.ts:2808` | Starting draft portfolio is built with at most 40 instances. | Omit the template draft. |
| R66 | `search.ts:87` | Positive search budget, live deadline/signal and a quick run with a final document. | Return the quick incumbent before annealing. |
| R67-optimize | `auto-layout.ts:4173` | Optimized quality, at most 40 instances, finite-time opportunity, quick final available, no fixed devices, constraints, groups or inductor couplings. | Keep the contact result without optimizing pins. |
| R72 | `blocker-repair.ts:26` | A final document has an R14 routing diagnostic. | Keep the input without blocker relocation and its fanout follow-up. |
| R73-separate | `separate-labels.ts:54` | The label queue contains an object-anchored label with a movable owner. | Keep the incoming label edits. |
| R96 | `auto-layout.ts:2551` | The current finalist has a final document and finite routed score. | Omit the first rip-up candidate. |
| R96-deep | `auto-layout.ts:1334` | The live unpartitioned finalist still has crossings after the negotiation stage. | Keep the existing signal routing. |
| R96-portfolio | `reroute-portfolio.ts:34` | Unpartitioned finishing reaches the routing portfolio in active search. Fixed placement, symmetry drafts or more than 40 instances suppress additional starts. | Skip portfolio rerouting, including its incumbent trial. |
| R97 | `auto-layout.ts:2594` | Finite finished run with no fixed instances. A partition permits this comparison only in live optimized search without an arrangement. | Keep the run without column or row compaction. |
| R144 | `auto-layout.ts:2681` | Eligible finite finalist contains a recognized cross-coupled pair. | Skip its cross-coupled routing candidate. |
| R145 | `auto-layout.ts:3122` | Primary, live, unpartitioned finalist has a split symmetry component or a mirror-only component. | Omit the unsplit or mirrored symmetry finalist. |
| R146 | `port-seat-search.ts:64` | Small finishing pipeline has a movable non-rail signal port. | Keep its port seats. |
| R147 | `device-relocation-search.ts:276` | Small finishing pipeline has a finite candidate and positive shared relocation budget. | Skip device-relocation trials in the first phase. |
| R148 | `rail-seat-search.ts:152` | Small finishing pipeline identifies a movable marker on a rail net. | Keep its rail-marker seats. |
| R148-reroute | `auto-layout.ts:1371` | The final document still has crossings and a rail-crossing violation. | Skip the rail-specific reroute trial. |
| R149 | `device-relocation-search.ts:276` | Gap phase of small finishing has a finite candidate and relocation budget left. | Skip the gap-closing relocations. |
| R149-2D | `auto-layout.ts:985` | Search-mode, unlocked, effectively unpartitioned, replayable final with unchanged instance count of at least four. | Omit the two-dimensional compaction alternatives. |
| R149-crossings | `crossing-polish.ts:368` | Small finishing pipeline has a finite final with a crossing. | Skip crossing-polish placement trials. |
| R149-fold | `auto-layout.ts:985` | Live non-quick plan, unlocked and effectively unpartitioned, same count of at least six instances. Layout aspect exceeds 1.85 or device aspect exceeds 2.1. | Omit elongated-finalist folding. |
| R150 | `auto-layout.ts:2147` | Plain nonempty document, unlocked drafting object, and at most 40 instances or explicit positive search. | Plan with fixed drafting. |
| R151 | `auto-layout.ts:2081` | Series-level dispatch enables the variant directly or compares it after series-channel inference. Plain 21–40-instance inputs use base levels only. | Use base levels throughout. |
| R152 | `auto-layout.ts:4128` | Small finishing pipeline, branches allowed, no fixed devices, constraints, groups or couplings, recognized columns and a finished incumbent. | Pass the incumbent to label repair without the column candidate. |
| R154-labels | `stub-seat.ts:86` | Finished error-free candidate of at most 40 instances has label problems. | Skip stub or owner-seat repair. |
| R154-pitch | `auto-layout.ts:2060` | Live plan with 1–40 instances is classified as pitch-blocked. | Skip the retry at legacy pitch. |
| R155 | `local-rail-markers.ts:92` | Valid replay, crossed rail target and at most 120 source instances. | Omit local rail-marker trials. |
| R156 | `auto-layout.ts:3216` | Primary finalist has at least one recognized local-loop amplifier. | Omit the local-loop placement draft. |
| R157 | `auto-layout.ts:3262` | Primary finalist has at most 24 instances and recognized node attachments. | Omit the attachment placement draft. |
| R158 | `recover-drafting-owners.ts:612` | Live, non-error plan replays and has an owned drafting group or a wire with no terminals. | Skip owner and free-wire recovery. |
| R159 | `auto-layout.ts:3237` | Primary finalist has an amplifier gate-row pattern. | Omit the gate-row draft. |
| R160 | `auto-layout.ts:3286` | Primary finalist, no prescribed partition arrangement, symmetric half-parts exist. | Omit the independent half-order finalist. |
| R163 | `auto-layout.ts:2808` | At most 40 instances, no partition, fixed or locked owners, no transistor, and a feedback-row circuit. | Omit the feedback-rows draft. |
| R165 | `auto-layout.ts:462` | Caller requests netlist presentation. | Plan the netlist directly without inserting presentation rail symbols. |
| R166 | `auto-layout.ts:2889` | No prescribed arrangement and at least one recognized device stack pair. | Omit stack-aligned starting candidates. |
| R166-repair | `crossing-polish.ts:535` | Small finishing pipeline finds a broken stack in the current drawing. | Skip stack-repair trials. |
| R167 | `pin-jogs.ts:452` | Small finishing pipeline reaches pin-jog search with a finite calibrated final. | Keep its pin leads without jog-straightening trials. |
| R168 | `auto-layout.ts:2940` | At most 40 instances and 18 devices, no hierarchy, partition, pinned or locked owner, no stage symmetry, and at least four devices or a transistor. | Omit the convention-solved draft. |
| R169 | `polarity-order.ts:179` | An instance pose reverses the symbol's ordered inputs. | Leave that pose as supplied. |
| R170 | `auto-layout.ts:1507` | Netlist-mode unwired replayable document, at most 40 instances, live non-quick search without a deadline, fixed instances, partition, constraints, groups, drafting or couplings. | Keep the incoming placement and skip all R170 netlist refinements. |
| R170-drawing | `auto-layout.ts:1785` | Wired transistor drawing, at most 40 instances, on-grid poses, unrestricted live search. The candidate increases both crossings and symmetry violations. | Skip the trial using the author's device poses. |
| R170-mirror | `auto-layout.ts:1641` | Netlist refinement reaches a replayable candidate with a mirror-symmetry opportunity. | Keep the mirrored-device placements as supplied. |
| R170-ports | `netlist-port-sides.ts:260` | Netlist refinement identifies eligible ports. | Skip port-side placement refinement. |
| R170-power | `netlist-power-flow.ts:99` | Netlist refinement reaches the power-flow pass without differential branches. | Skip the power-direction comparison. |
| R170-stage | `differential-stage-columns.ts:885` | Netlist refinement recognizes or recovers a differential-stage structure. | Skip stage-column trials. |
| R171 | `auto-layout.ts:2968` | At most 40 instances, 2–20 devices, transistor, no hierarchical pins, locks, pins or partition. DC extraction finds multiple branches, a bridge or a clamp. | Omit the MCTS draft. |
| R173 | `auto-layout.ts:3481` | Primary live search finalist, no partition, positive budget, first attempt, successful preview with crossings, unsafe routing or readability score at least 0.5. | Skip APR detail placement. |
| R174 | `auto-layout.ts:3025` | Live non-quick primary search, 12–120 instances, at least 12 devices and a transistor, no hierarchy, partition, pins or locks. | Omit the skeleton annealing draft. |
| R175-hanan | `auto-layout.ts:1383` | Search-mode finalist still has crossings after signal and rail trials. | Skip Hanan-grid rerouting. |
| R175-negotiate | `auto-layout.ts:1423` | Live finalist reaches negotiation with its source instance count and without a diagonal route segment. | Skip negotiated rerouting. |
| R175-simplify | `auto-layout.ts:1282` | Search-mode final reaches route simplification. | Keep the existing route vertices. |
| R176 | `auto-layout.ts:4199` | First eligible search attempt, at most 120 instances, no locks, partition, pins or hierarchy. At least two core devices, transistor, passive and suitable passive modules. | Omit the passive-skeleton finalist. |
| R177 | `auto-layout.ts:772` | Small local-branch pipeline, transistor, global finalist, grouped branch-column placements available. | Skip the grouped branch trial. |
| R178+R179 | `auto-layout.ts:772` | Small local-branch pipeline has a poorly aligned series RC and offers a placement within the ordinary or mixed phase budget. | Omit the series-RC trial, including its dependent joint port trial. |
| R178-folded | `auto-layout.ts:772` | Small local-branch pipeline, transistor and an available folded-branch placement after global planning. | Skip the folded-branch trial. |
| R180-channels | `route.ts:1293` | Planned wire channels enabled for a fresh netlist/import, ordinary routing completed without cancellation. | Use ordinary routing directly. |
| R180-ports | `auto-layout.ts:777` | Eligible series-RC trial on a fresh netlist/import, planned leads enabled, port-trial budget remains. | Use the ordinary RC placement without joint port/lead planning. |

### Full-sample results

Drawing has 139 dev and 61 val cases. Netlist has 119 dev and 48 val cases. The audit kept the complete staged sample and measured 81.6% fewer pairs than the 22,754 pairs in an exhaustive sweep. The resumed run at 8 jobs with an 8 GiB Node heap took **90.5 minutes** against a 109.7-minute projection. The first-to-last checkpoint span, including the initial attempt, was 94.4 minutes. The runner executed 4,185 singleton trials and reused 7 checkpoints from the same configuration.

The 11 drawing gates never exercised were `R67-optimize`, `R165`, `R170`, `R170-mirror`, `R170-ports`, `R170-power`, `R170-stage`, `R178+R179`, `R178-folded`, `R180-channels`, `R180-ports`. The 5 netlist gates never exercised were `R67-optimize`, `R150`, `R158`, `R170-drawing`, `R178-folded`.

| Current singleton outcomes | Completed | Refused | Threw |
| --- | --- | --- | --- |
| Measured pairs | 4,126 | 66 | 0 |

Each classification uses measured pairs across both splits in its input mode. The pooled column counts drawing and netlist as distinct inputs. An unexercised unit was never eligible. Fewer than 10 measurements yield `insufficient`. With at least 10 measurements, fewer than 1% changed yields `inert`. A unit helps or hurts when the corresponding verdict accounts for at least two-thirds of changed pairs in each split. The remaining units classify as `mixed`.

| Classification | Drawing | Netlist | Pooled | Pooled units |
| --- | --- | --- | --- | --- |
| helps | 5 | 6 | 5 | `R148-reroute`, `R149-crossings`, `R155`, `R168`, `R171` |
| hurts | 1 | 1 | 0 | — |
| mixed | 35 | 39 | 44 | `R19-facing`, `R22`, `R38-contacts`, `R55`, `R58-runner`, `R63-layered`, `R63-template`, `R66`, `R73-separate`, `R96`, `R96-deep`, `R96-portfolio`, `R97`, `R144`, `R145`, `R146`, `R147`, `R148`, `R149`, `R149-2D`, `R149-fold`, `R150`, `R151`, `R152`, `R154-labels`, `R157`, `R158`, `R160`, `R163`, `R165`, `R166`, `R166-repair`, `R167`, `R169`, `R170`, `R170-mirror`, `R170-ports`, `R170-power`, `R173`, `R174`, `R175-hanan`, `R175-negotiate`, `R175-simplify`, `R176` |
| inert | 4 | 3 | 4 | `R44`, `R72`, `R156`, `R180-channels` |
| insufficient | 6 | 8 | 7 | `R154-pitch`, `R159`, `R170-drawing`, `R170-stage`, `R177`, `R178+R179`, `R180-ports` |
| not exercised | 11 | 5 | 2 | `R67-optimize`, `R178-folded` |

Coverage is measured divided by eligible cases. A gate can be visited, run or adopted multiple times within a case. The `?` adoption count marks a unit with unobservable adoption in that row.

| Unit | Mode | Split | Eligible cases | Eligible visits | Ran | Adopted | Measured | Coverage | Changed | Default better | Ablated better | Tie | Classification |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `R19-facing` | drawing | dev | 71 | 317 | 317 | 3 | 21 | 29.6% | 8 | 2 | 1 | 5 | mixed |
| `R19-facing` | drawing | val | 33 | 203 | 203 | 0 | 9 | 27.3% | 3 | 0 | 3 | 0 | mixed |
| `R19-facing` | netlist | dev | 78 | 823 | 823 | 9 | 21 | 26.9% | 13 | 4 | 3 | 6 | mixed |
| `R19-facing` | netlist | val | 30 | 715 | 715 | 5 | 9 | 30.0% | 7 | 3 | 2 | 2 | mixed |
| `R22` | drawing | dev | 136 | 436 | 436 | 0 | 22 | 16.2% | 2 | 0 | 1 | 1 | mixed |
| `R22` | drawing | val | 58 | 182 | 182 | 0 | 8 | 13.8% | 1 | 0 | 1 | 0 | mixed |
| `R22` | netlist | dev | 115 | 362 | 362 | 0 | 21 | 18.3% | 7 | 4 | 2 | 1 | mixed |
| `R22` | netlist | val | 46 | 143 | 143 | 0 | 9 | 19.6% | 2 | 0 | 1 | 1 | mixed |
| `R38-contacts` | drawing | dev | 129 | 379 | 379 | 49 | 46 | 35.7% | 43 | 20 | 11 | 12 | mixed |
| `R38-contacts` | drawing | val | 57 | 178 | 178 | 19 | 21 | 36.8% | 16 | 5 | 5 | 6 | mixed |
| `R38-contacts` | netlist | dev | 57 | 166 | 166 | 6 | 25 | 43.9% | 8 | 4 | 2 | 2 | mixed |
| `R38-contacts` | netlist | val | 23 | 56 | 56 | 0 | 5 | 21.7% | 1 | 1 | 0 | 0 | mixed |
| `R44` | drawing | dev | 139 | 4860 | 4860 | ? | 139 | 100.0% | 2 | 0 | 0 | 2 | mixed |
| `R44` | drawing | val | 61 | 2314 | 2314 | ? | 61 | 100.0% | 0 | 0 | 0 | 0 | mixed |
| `R44` | netlist | dev | 119 | 4358 | 4358 | ? | 119 | 100.0% | 0 | 0 | 0 | 0 | inert |
| `R44` | netlist | val | 48 | 1736 | 1736 | ? | 48 | 100.0% | 0 | 0 | 0 | 0 | inert |
| `R55` | drawing | dev | 139 | 161 | 161 | 30 | 34 | 24.5% | 27 | 12 | 13 | 2 | mixed |
| `R55` | drawing | val | 61 | 75 | 75 | 7 | 11 | 18.0% | 7 | 4 | 2 | 1 | mixed |
| `R55` | netlist | dev | 119 | 138 | 138 | 15 | 23 | 19.3% | 15 | 4 | 9 | 2 | mixed |
| `R55` | netlist | val | 48 | 58 | 58 | 6 | 7 | 14.6% | 5 | 2 | 3 | 0 | mixed |
| `R58-runner` | drawing | dev | 76 | 81 | 81 | 10 | 23 | 30.3% | 10 | 1 | 8 | 1 | hurts |
| `R58-runner` | drawing | val | 30 | 35 | 35 | 1 | 7 | 23.3% | 1 | 0 | 1 | 0 | hurts |
| `R58-runner` | netlist | dev | 61 | 63 | 63 | 4 | 22 | 36.1% | 6 | 3 | 2 | 1 | mixed |
| `R58-runner` | netlist | val | 23 | 25 | 25 | 3 | 8 | 34.8% | 3 | 2 | 0 | 1 | mixed |
| `R63-layered` | drawing | dev | 139 | 161 | 161 | 21 | 24 | 17.3% | 17 | 13 | 2 | 2 | mixed |
| `R63-layered` | drawing | val | 61 | 75 | 75 | 11 | 12 | 19.7% | 10 | 4 | 5 | 1 | mixed |
| `R63-layered` | netlist | dev | 119 | 138 | 138 | 7 | 21 | 17.6% | 7 | 4 | 3 | 0 | mixed |
| `R63-layered` | netlist | val | 48 | 58 | 58 | 5 | 9 | 18.8% | 5 | 3 | 1 | 1 | mixed |
| `R63-template` | drawing | dev | 136 | 158 | 158 | 28 | 29 | 21.3% | 6 | 2 | 2 | 2 | mixed |
| `R63-template` | drawing | val | 58 | 72 | 72 | 17 | 19 | 32.8% | 4 | 1 | 2 | 1 | mixed |
| `R63-template` | netlist | dev | 115 | 134 | 134 | 13 | 24 | 20.9% | 4 | 2 | 2 | 0 | mixed |
| `R63-template` | netlist | val | 46 | 56 | 56 | 3 | 6 | 13.0% | 1 | 0 | 1 | 0 | mixed |
| `R66` | drawing | dev | 139 | 159 | 159 | ? | 139 | 100.0% | 46 | 11 | 16 | 19 | mixed |
| `R66` | drawing | val | 61 | 73 | 73 | ? | 61 | 100.0% | 15 | 7 | 2 | 6 | mixed |
| `R66` | netlist | dev | 119 | 138 | 138 | ? | 119 | 100.0% | 49 | 17 | 12 | 20 | mixed |
| `R66` | netlist | val | 48 | 57 | 57 | ? | 48 | 100.0% | 16 | 5 | 2 | 9 | mixed |
| `R67-optimize` | drawing | dev | 0 | 0 | 0 | 0 | 0 | — | 0 | 0 | 0 | 0 | not exercised |
| `R67-optimize` | drawing | val | 0 | 0 | 0 | 0 | 0 | — | 0 | 0 | 0 | 0 | not exercised |
| `R67-optimize` | netlist | dev | 0 | 0 | 0 | 0 | 0 | — | 0 | 0 | 0 | 0 | not exercised |
| `R67-optimize` | netlist | val | 0 | 0 | 0 | 0 | 0 | — | 0 | 0 | 0 | 0 | not exercised |
| `R72` | drawing | dev | 21 | 168 | 168 | ? | 21 | 100.0% | 0 | 0 | 0 | 0 | inert |
| `R72` | drawing | val | 15 | 196 | 196 | ? | 15 | 100.0% | 0 | 0 | 0 | 0 | inert |
| `R72` | netlist | dev | 26 | 150 | 150 | ? | 26 | 100.0% | 0 | 0 | 0 | 0 | inert |
| `R72` | netlist | val | 12 | 205 | 205 | ? | 12 | 100.0% | 0 | 0 | 0 | 0 | inert |
| `R73-separate` | drawing | dev | 138 | 4362 | 4362 | 10 | 19 | 13.8% | 10 | 0 | 1 | 9 | mixed |
| `R73-separate` | drawing | val | 59 | 2024 | 2024 | 6 | 11 | 18.6% | 6 | 0 | 0 | 6 | mixed |
| `R73-separate` | netlist | dev | 119 | 5104 | 5104 | 5 | 22 | 18.5% | 5 | 0 | 2 | 3 | mixed |
| `R73-separate` | netlist | val | 48 | 2655 | 2655 | 1 | 8 | 16.7% | 1 | 0 | 0 | 1 | mixed |
| `R96` | drawing | dev | 139 | 3895 | 3895 | 11 | 19 | 13.7% | 8 | 3 | 2 | 3 | mixed |
| `R96` | drawing | val | 61 | 1834 | 1834 | 4 | 11 | 18.0% | 5 | 2 | 1 | 2 | mixed |
| `R96` | netlist | dev | 119 | 4137 | 4137 | 11 | 19 | 16.0% | 13 | 5 | 5 | 3 | mixed |
| `R96` | netlist | val | 48 | 1696 | 1696 | 2 | 11 | 22.9% | 4 | 2 | 0 | 2 | mixed |
| `R96-deep` | drawing | dev | 38 | 39 | 39 | 9 | 17 | 44.7% | 7 | 4 | 0 | 3 | mixed |
| `R96-deep` | drawing | val | 26 | 26 | 26 | 7 | 13 | 50.0% | 6 | 4 | 0 | 2 | mixed |
| `R96-deep` | netlist | dev | 40 | 44 | 44 | 4 | 18 | 45.0% | 4 | 2 | 0 | 2 | mixed |
| `R96-deep` | netlist | val | 22 | 25 | 25 | 8 | 12 | 54.5% | 7 | 3 | 0 | 4 | mixed |
| `R96-portfolio` | drawing | dev | 139 | 401 | 401 | 0 | 22 | 15.8% | 2 | 2 | 0 | 0 | mixed |
| `R96-portfolio` | drawing | val | 61 | 192 | 192 | 0 | 8 | 13.1% | 1 | 0 | 0 | 1 | mixed |
| `R96-portfolio` | netlist | dev | 119 | 324 | 324 | 0 | 21 | 17.6% | 1 | 0 | 0 | 1 | mixed |
| `R96-portfolio` | netlist | val | 48 | 126 | 126 | 0 | 9 | 18.8% | 1 | 0 | 0 | 1 | mixed |
| `R97` | drawing | dev | 139 | 4141 | 4141 | 46 | 40 | 28.8% | 18 | 3 | 4 | 11 | mixed |
| `R97` | drawing | val | 61 | 1978 | 1978 | 21 | 18 | 29.5% | 12 | 3 | 1 | 8 | mixed |
| `R97` | netlist | dev | 119 | 4371 | 4371 | 4 | 18 | 15.1% | 10 | 4 | 0 | 6 | mixed |
| `R97` | netlist | val | 48 | 1802 | 1802 | 4 | 12 | 25.0% | 9 | 1 | 2 | 6 | mixed |
| `R144` | drawing | dev | 9 | 145 | 145 | 2 | 9 | 100.0% | 0 | 0 | 0 | 0 | inert |
| `R144` | drawing | val | 5 | 36 | 36 | 1 | 5 | 100.0% | 0 | 0 | 0 | 0 | inert |
| `R144` | netlist | dev | 9 | 304 | 304 | 0 | 9 | 100.0% | 0 | 0 | 0 | 0 | mixed |
| `R144` | netlist | val | 5 | 69 | 69 | 2 | 5 | 100.0% | 1 | 0 | 0 | 1 | mixed |
| `R145` | drawing | dev | 8 | 9 | 9 | 0 | 8 | 100.0% | 0 | 0 | 0 | 0 | inert |
| `R145` | drawing | val | 7 | 8 | 8 | 0 | 7 | 100.0% | 0 | 0 | 0 | 0 | inert |
| `R145` | netlist | dev | 8 | 9 | 9 | 1 | 8 | 100.0% | 1 | 1 | 0 | 0 | mixed |
| `R145` | netlist | val | 5 | 6 | 6 | 0 | 5 | 100.0% | 0 | 0 | 0 | 0 | mixed |
| `R146` | drawing | dev | 114 | 325 | 325 | 16 | 18 | 15.8% | 14 | 5 | 4 | 5 | mixed |
| `R146` | drawing | val | 45 | 134 | 134 | 8 | 15 | 33.3% | 13 | 8 | 2 | 3 | mixed |
| `R146` | netlist | dev | 100 | 278 | 278 | 23 | 31 | 31.0% | 31 | 15 | 5 | 11 | mixed |
| `R146` | netlist | val | 38 | 97 | 97 | 8 | 12 | 31.6% | 12 | 5 | 2 | 5 | mixed |
| `R147` | drawing | dev | 136 | 394 | 394 | 11 | 24 | 17.6% | 22 | 4 | 5 | 13 | mixed |
| `R147` | drawing | val | 58 | 183 | 183 | 6 | 10 | 17.2% | 8 | 2 | 3 | 3 | mixed |
| `R147` | netlist | dev | 115 | 317 | 317 | 0 | 23 | 20.0% | 11 | 3 | 1 | 7 | mixed |
| `R147` | netlist | val | 46 | 123 | 123 | 1 | 7 | 15.2% | 3 | 2 | 1 | 0 | mixed |
| `R148` | drawing | dev | 125 | 373 | 373 | 0 | 24 | 19.2% | 1 | 0 | 1 | 0 | mixed |
| `R148` | drawing | val | 52 | 168 | 168 | 0 | 6 | 11.5% | 0 | 0 | 0 | 0 | mixed |
| `R148` | netlist | dev | 109 | 305 | 305 | 0 | 21 | 19.3% | 0 | 0 | 0 | 0 | mixed |
| `R148` | netlist | val | 41 | 111 | 111 | 0 | 9 | 22.0% | 1 | 0 | 0 | 1 | mixed |
| `R148-reroute` | drawing | dev | 8 | 8 | 8 | 1 | 8 | 100.0% | 1 | 1 | 0 | 0 | mixed |
| `R148-reroute` | drawing | val | 10 | 10 | 10 | 0 | 10 | 100.0% | 0 | 0 | 0 | 0 | mixed |
| `R148-reroute` | netlist | dev | 8 | 8 | 8 | 1 | 8 | 100.0% | 1 | 1 | 0 | 0 | helps |
| `R148-reroute` | netlist | val | 6 | 6 | 6 | 1 | 6 | 100.0% | 1 | 1 | 0 | 0 | helps |
| `R149` | drawing | dev | 107 | 278 | 278 | 12 | 16 | 15.0% | 11 | 1 | 1 | 9 | mixed |
| `R149` | drawing | val | 48 | 128 | 128 | 8 | 14 | 29.2% | 6 | 2 | 0 | 4 | mixed |
| `R149` | netlist | dev | 96 | 230 | 230 | 9 | 21 | 21.9% | 10 | 0 | 1 | 9 | mixed |
| `R149` | netlist | val | 37 | 86 | 86 | 3 | 9 | 24.3% | 5 | 0 | 0 | 5 | mixed |
| `R149-2D` | drawing | dev | 128 | 128 | 128 | 5 | 21 | 16.4% | 5 | 0 | 2 | 3 | mixed |
| `R149-2D` | drawing | val | 55 | 55 | 55 | 2 | 9 | 16.4% | 2 | 0 | 0 | 2 | mixed |
| `R149-2D` | netlist | dev | 118 | 118 | 118 | 16 | 23 | 19.5% | 16 | 7 | 3 | 6 | mixed |
| `R149-2D` | netlist | val | 47 | 47 | 47 | 3 | 7 | 14.9% | 3 | 0 | 3 | 0 | mixed |
| `R149-crossings` | drawing | dev | 61 | 140 | 140 | 1 | 19 | 31.1% | 5 | 3 | 1 | 1 | mixed |
| `R149-crossings` | drawing | val | 37 | 87 | 87 | 1 | 11 | 29.7% | 2 | 2 | 0 | 0 | mixed |
| `R149-crossings` | netlist | dev | 51 | 122 | 122 | 2 | 22 | 43.1% | 7 | 5 | 1 | 1 | helps |
| `R149-crossings` | netlist | val | 23 | 57 | 57 | 2 | 8 | 34.8% | 2 | 2 | 0 | 0 | helps |
| `R149-fold` | drawing | dev | 29 | 29 | 29 | 0 | 26 | 89.7% | 0 | 0 | 0 | 0 | inert |
| `R149-fold` | drawing | val | 9 | 9 | 9 | 0 | 4 | 44.4% | 0 | 0 | 0 | 0 | inert |
| `R149-fold` | netlist | dev | 31 | 31 | 31 | 2 | 25 | 80.6% | 2 | 1 | 1 | 0 | mixed |
| `R149-fold` | netlist | val | 8 | 8 | 8 | 0 | 5 | 62.5% | 0 | 0 | 0 | 0 | mixed |
| `R150` | drawing | dev | 75 | 240 | 240 | ? | 75 | 100.0% | 58 | 18 | 9 | 31 | mixed |
| `R150` | drawing | val | 34 | 119 | 119 | ? | 34 | 100.0% | 27 | 6 | 5 | 16 | mixed |
| `R150` | netlist | dev | 0 | 0 | 0 | 0 | 0 | — | 0 | 0 | 0 | 0 | not exercised |
| `R150` | netlist | val | 0 | 0 | 0 | 0 | 0 | — | 0 | 0 | 0 | 0 | not exercised |
| `R151` | drawing | dev | 128 | 330 | 330 | ? | 128 | 100.0% | 4 | 4 | 0 | 0 | helps |
| `R151` | drawing | val | 52 | 141 | 141 | ? | 52 | 100.0% | 2 | 2 | 0 | 0 | helps |
| `R151` | netlist | dev | 110 | 269 | 269 | ? | 110 | 100.0% | 8 | 3 | 4 | 1 | mixed |
| `R151` | netlist | val | 38 | 89 | 89 | ? | 38 | 100.0% | 2 | 0 | 1 | 1 | mixed |
| `R152` | drawing | dev | 60 | 210 | 210 | 2 | 20 | 33.3% | 3 | 3 | 0 | 0 | mixed |
| `R152` | drawing | val | 26 | 100 | 100 | 0 | 10 | 38.5% | 0 | 0 | 0 | 0 | mixed |
| `R152` | netlist | dev | 52 | 167 | 167 | 2 | 21 | 40.4% | 1 | 0 | 0 | 1 | mixed |
| `R152` | netlist | val | 20 | 68 | 68 | 0 | 9 | 45.0% | 0 | 0 | 0 | 0 | mixed |
| `R154-labels` | drawing | dev | 70 | 131 | 131 | 6 | 21 | 30.0% | 6 | 0 | 1 | 5 | mixed |
| `R154-labels` | drawing | val | 30 | 64 | 64 | 2 | 9 | 30.0% | 3 | 2 | 1 | 0 | mixed |
| `R154-labels` | netlist | dev | 63 | 110 | 110 | 2 | 20 | 31.7% | 2 | 0 | 0 | 2 | mixed |
| `R154-labels` | netlist | val | 26 | 53 | 53 | 0 | 10 | 38.5% | 0 | 0 | 0 | 0 | mixed |
| `R154-pitch` | drawing | dev | 1 | 1 | 1 | 1 | 1 | 100.0% | 1 | 1 | 0 | 0 | insufficient |
| `R154-pitch` | drawing | val | 2 | 3 | 3 | 3 | 2 | 100.0% | 1 | 1 | 0 | 0 | insufficient |
| `R154-pitch` | netlist | dev | 0 | 0 | 0 | 0 | 0 | — | 0 | 0 | 0 | 0 | insufficient |
| `R154-pitch` | netlist | val | 2 | 3 | 3 | 1 | 2 | 100.0% | 1 | 1 | 0 | 0 | insufficient |
| `R155` | drawing | dev | 18 | 33 | 33 | 6 | 17 | 94.4% | 6 | 5 | 0 | 1 | helps |
| `R155` | drawing | val | 14 | 27 | 27 | 4 | 13 | 92.9% | 5 | 4 | 1 | 0 | helps |
| `R155` | netlist | dev | 13 | 21 | 21 | 1 | 13 | 100.0% | 1 | 1 | 0 | 0 | helps |
| `R155` | netlist | val | 7 | 11 | 11 | 1 | 7 | 100.0% | 1 | 1 | 0 | 0 | helps |
| `R156` | drawing | dev | 6 | 10 | 10 | 0 | 6 | 100.0% | 0 | 0 | 0 | 0 | insufficient |
| `R156` | drawing | val | 3 | 5 | 5 | 0 | 3 | 100.0% | 0 | 0 | 0 | 0 | insufficient |
| `R156` | netlist | dev | 5 | 8 | 8 | 0 | 5 | 100.0% | 0 | 0 | 0 | 0 | insufficient |
| `R156` | netlist | val | 2 | 3 | 3 | 0 | 2 | 100.0% | 0 | 0 | 0 | 0 | insufficient |
| `R157` | drawing | dev | 110 | 131 | 131 | 15 | 22 | 20.0% | 15 | 6 | 5 | 4 | mixed |
| `R157` | drawing | val | 39 | 51 | 51 | 5 | 8 | 20.5% | 5 | 3 | 1 | 1 | mixed |
| `R157` | netlist | dev | 89 | 107 | 107 | 10 | 22 | 24.7% | 11 | 5 | 3 | 3 | mixed |
| `R157` | netlist | val | 30 | 39 | 39 | 0 | 8 | 26.7% | 1 | 1 | 0 | 0 | mixed |
| `R158` | drawing | dev | 75 | 75 | 75 | 1 | 20 | 26.7% | 1 | 0 | 0 | 1 | mixed |
| `R158` | drawing | val | 34 | 34 | 34 | 0 | 10 | 29.4% | 0 | 0 | 0 | 0 | mixed |
| `R158` | netlist | dev | 0 | 0 | 0 | 0 | 0 | — | 0 | 0 | 0 | 0 | not exercised |
| `R158` | netlist | val | 0 | 0 | 0 | 0 | 0 | — | 0 | 0 | 0 | 0 | not exercised |
| `R159` | drawing | dev | 3 | 5 | 5 | 0 | 3 | 100.0% | 0 | 0 | 0 | 0 | insufficient |
| `R159` | drawing | val | 0 | 0 | 0 | 0 | 0 | — | 0 | 0 | 0 | 0 | insufficient |
| `R159` | netlist | dev | 3 | 5 | 5 | 1 | 3 | 100.0% | 1 | 1 | 0 | 0 | insufficient |
| `R159` | netlist | val | 0 | 0 | 0 | 0 | 0 | — | 0 | 0 | 0 | 0 | insufficient |
| `R160` | drawing | dev | 3 | 4 | 4 | 0 | 3 | 100.0% | 0 | 0 | 0 | 0 | insufficient |
| `R160` | drawing | val | 4 | 5 | 5 | 0 | 4 | 100.0% | 0 | 0 | 0 | 0 | insufficient |
| `R160` | netlist | dev | 2 | 2 | 2 | 0 | 2 | 100.0% | 1 | 0 | 0 | 1 | insufficient |
| `R160` | netlist | val | 3 | 4 | 4 | 0 | 3 | 100.0% | 0 | 0 | 0 | 0 | insufficient |
| `R163` | drawing | dev | 16 | 18 | 18 | 7 | 16 | 100.0% | 7 | 2 | 4 | 1 | mixed |
| `R163` | drawing | val | 2 | 2 | 2 | 1 | 2 | 100.0% | 0 | 0 | 0 | 0 | mixed |
| `R163` | netlist | dev | 10 | 12 | 12 | 5 | 10 | 100.0% | 6 | 4 | 1 | 1 | helps |
| `R163` | netlist | val | 2 | 2 | 2 | 1 | 2 | 100.0% | 1 | 1 | 0 | 0 | helps |
| `R165` | drawing | dev | 0 | 0 | 0 | 0 | 0 | — | 0 | 0 | 0 | 0 | not exercised |
| `R165` | drawing | val | 0 | 0 | 0 | 0 | 0 | — | 0 | 0 | 0 | 0 | not exercised |
| `R165` | netlist | dev | 119 | 119 | 119 | 113 | 113 | 95.0% | 113 | 53 | 54 | 6 | mixed |
| `R165` | netlist | val | 48 | 48 | 48 | 43 | 43 | 89.6% | 43 | 16 | 24 | 3 | mixed |
| `R166` | drawing | dev | 89 | 103 | 103 | 3 | 18 | 20.2% | 2 | 1 | 0 | 1 | mixed |
| `R166` | drawing | val | 40 | 51 | 51 | 5 | 12 | 30.0% | 5 | 2 | 1 | 2 | mixed |
| `R166` | netlist | dev | 80 | 92 | 92 | 1 | 20 | 25.0% | 3 | 1 | 1 | 1 | mixed |
| `R166` | netlist | val | 32 | 39 | 39 | 2 | 10 | 31.2% | 3 | 2 | 0 | 1 | mixed |
| `R166-repair` | drawing | dev | 54 | 129 | 129 | 3 | 19 | 35.2% | 6 | 2 | 0 | 4 | mixed |
| `R166-repair` | drawing | val | 24 | 73 | 73 | 2 | 11 | 45.8% | 5 | 0 | 1 | 4 | mixed |
| `R166-repair` | netlist | dev | 53 | 124 | 124 | 1 | 23 | 43.4% | 5 | 1 | 1 | 3 | mixed |
| `R166-repair` | netlist | val | 19 | 54 | 54 | 1 | 7 | 36.8% | 1 | 0 | 1 | 0 | mixed |
| `R167` | drawing | dev | 136 | 394 | 394 | 16 | 23 | 16.9% | 14 | 3 | 1 | 10 | mixed |
| `R167` | drawing | val | 58 | 183 | 183 | 3 | 7 | 12.1% | 3 | 1 | 1 | 1 | mixed |
| `R167` | netlist | dev | 115 | 317 | 317 | 9 | 20 | 17.4% | 8 | 3 | 3 | 2 | mixed |
| `R167` | netlist | val | 46 | 123 | 123 | 5 | 10 | 21.7% | 5 | 2 | 0 | 3 | mixed |
| `R168` | drawing | dev | 97 | 113 | 113 | 34 | 34 | 35.1% | 33 | 27 | 4 | 2 | helps |
| `R168` | drawing | val | 36 | 47 | 47 | 15 | 16 | 44.4% | 15 | 12 | 3 | 0 | helps |
| `R168` | netlist | dev | 80 | 96 | 96 | 18 | 23 | 28.7% | 18 | 12 | 4 | 2 | helps |
| `R168` | netlist | val | 27 | 34 | 34 | 5 | 7 | 25.9% | 5 | 4 | 1 | 0 | helps |
| `R169` | drawing | dev | 27 | 314 | 314 | ? | 27 | 100.0% | 10 | 3 | 5 | 2 | mixed |
| `R169` | drawing | val | 8 | 88 | 88 | ? | 8 | 100.0% | 1 | 0 | 1 | 0 | mixed |
| `R169` | netlist | dev | 22 | 340 | 340 | ? | 22 | 100.0% | 4 | 2 | 2 | 0 | mixed |
| `R169` | netlist | val | 8 | 76 | 76 | ? | 8 | 100.0% | 1 | 0 | 1 | 0 | mixed |
| `R170` | drawing | dev | 0 | 0 | 0 | 0 | 0 | — | 0 | 0 | 0 | 0 | not exercised |
| `R170` | drawing | val | 0 | 0 | 0 | 0 | 0 | — | 0 | 0 | 0 | 0 | not exercised |
| `R170` | netlist | dev | 115 | 115 | 115 | 44 | 47 | 40.9% | 44 | 13 | 6 | 25 | mixed |
| `R170` | netlist | val | 46 | 46 | 46 | 19 | 20 | 43.5% | 20 | 5 | 1 | 14 | mixed |
| `R170-drawing` | drawing | dev | 1 | 1 | 1 | 0 | 1 | 100.0% | 0 | 0 | 0 | 0 | insufficient |
| `R170-drawing` | drawing | val | 1 | 1 | 1 | 0 | 1 | 100.0% | 0 | 0 | 0 | 0 | insufficient |
| `R170-drawing` | netlist | dev | 0 | 0 | 0 | 0 | 0 | — | 0 | 0 | 0 | 0 | not exercised |
| `R170-drawing` | netlist | val | 0 | 0 | 0 | 0 | 0 | — | 0 | 0 | 0 | 0 | not exercised |
| `R170-mirror` | drawing | dev | 0 | 0 | 0 | 0 | 0 | — | 0 | 0 | 0 | 0 | not exercised |
| `R170-mirror` | drawing | val | 0 | 0 | 0 | 0 | 0 | — | 0 | 0 | 0 | 0 | not exercised |
| `R170-mirror` | netlist | dev | 19 | 19 | 19 | 3 | 18 | 94.7% | 5 | 0 | 1 | 4 | mixed |
| `R170-mirror` | netlist | val | 14 | 14 | 14 | 2 | 12 | 85.7% | 3 | 1 | 1 | 1 | mixed |
| `R170-ports` | drawing | dev | 0 | 0 | 0 | 0 | 0 | — | 0 | 0 | 0 | 0 | not exercised |
| `R170-ports` | drawing | val | 0 | 0 | 0 | 0 | 0 | — | 0 | 0 | 0 | 0 | not exercised |
| `R170-ports` | netlist | dev | 87 | 87 | 87 | 37 | 37 | 42.5% | 37 | 8 | 4 | 25 | mixed |
| `R170-ports` | netlist | val | 31 | 31 | 31 | 15 | 16 | 51.6% | 16 | 1 | 1 | 14 | mixed |
| `R170-power` | drawing | dev | 0 | 0 | 0 | 0 | 0 | — | 0 | 0 | 0 | 0 | not exercised |
| `R170-power` | drawing | val | 0 | 0 | 0 | 0 | 0 | — | 0 | 0 | 0 | 0 | not exercised |
| `R170-power` | netlist | dev | 109 | 109 | 109 | 3 | 22 | 20.2% | 3 | 1 | 0 | 2 | mixed |
| `R170-power` | netlist | val | 40 | 40 | 40 | 0 | 8 | 20.0% | 0 | 0 | 0 | 0 | mixed |
| `R170-stage` | drawing | dev | 0 | 0 | 0 | 0 | 0 | — | 0 | 0 | 0 | 0 | not exercised |
| `R170-stage` | drawing | val | 0 | 0 | 0 | 0 | 0 | — | 0 | 0 | 0 | 0 | not exercised |
| `R170-stage` | netlist | dev | 4 | 4 | 4 | 3 | 4 | 100.0% | 3 | 3 | 0 | 0 | insufficient |
| `R170-stage` | netlist | val | 5 | 5 | 5 | 2 | 5 | 100.0% | 3 | 1 | 1 | 1 | insufficient |
| `R171` | drawing | dev | 91 | 107 | 107 | 5 | 22 | 24.2% | 5 | 4 | 1 | 0 | helps |
| `R171` | drawing | val | 42 | 55 | 55 | 1 | 8 | 19.0% | 1 | 1 | 0 | 0 | helps |
| `R171` | netlist | dev | 81 | 94 | 94 | 2 | 22 | 27.2% | 2 | 1 | 1 | 0 | mixed |
| `R171` | netlist | val | 33 | 42 | 42 | 0 | 8 | 24.2% | 0 | 0 | 0 | 0 | mixed |
| `R173` | drawing | dev | 68 | 68 | 68 | 0 | 18 | 26.5% | 2 | 2 | 0 | 0 | helps |
| `R173` | drawing | val | 36 | 36 | 36 | 0 | 12 | 33.3% | 2 | 2 | 0 | 0 | helps |
| `R173` | netlist | dev | 49 | 49 | 49 | 0 | 21 | 42.9% | 3 | 0 | 2 | 1 | hurts |
| `R173` | netlist | val | 25 | 25 | 25 | 0 | 9 | 36.0% | 1 | 0 | 1 | 0 | hurts |
| `R174` | drawing | dev | 15 | 18 | 18 | 1 | 15 | 100.0% | 1 | 0 | 1 | 0 | mixed |
| `R174` | drawing | val | 14 | 17 | 17 | 1 | 14 | 100.0% | 1 | 1 | 0 | 0 | mixed |
| `R174` | netlist | dev | 13 | 13 | 13 | 0 | 13 | 100.0% | 1 | 1 | 0 | 0 | helps |
| `R174` | netlist | val | 11 | 13 | 13 | 1 | 11 | 100.0% | 1 | 1 | 0 | 0 | helps |
| `R175-hanan` | drawing | dev | 38 | 39 | 39 | 2 | 17 | 44.7% | 2 | 2 | 0 | 0 | mixed |
| `R175-hanan` | drawing | val | 26 | 26 | 26 | 3 | 13 | 50.0% | 2 | 1 | 0 | 1 | mixed |
| `R175-hanan` | netlist | dev | 40 | 44 | 44 | 1 | 19 | 47.5% | 1 | 1 | 0 | 0 | mixed |
| `R175-hanan` | netlist | val | 22 | 25 | 25 | 2 | 11 | 50.0% | 0 | 0 | 0 | 0 | mixed |
| `R175-negotiate` | drawing | dev | 34 | 35 | 35 | 4 | 19 | 55.9% | 4 | 2 | 0 | 2 | mixed |
| `R175-negotiate` | drawing | val | 22 | 22 | 22 | 4 | 11 | 50.0% | 4 | 1 | 1 | 2 | mixed |
| `R175-negotiate` | netlist | dev | 40 | 44 | 44 | 6 | 19 | 47.5% | 6 | 3 | 0 | 3 | mixed |
| `R175-negotiate` | netlist | val | 20 | 23 | 23 | 8 | 11 | 55.0% | 8 | 4 | 0 | 4 | mixed |
| `R175-simplify` | drawing | dev | 134 | 135 | 135 | 2 | 22 | 16.4% | 2 | 1 | 0 | 1 | mixed |
| `R175-simplify` | drawing | val | 59 | 59 | 59 | 0 | 8 | 13.6% | 0 | 0 | 0 | 0 | mixed |
| `R175-simplify` | netlist | dev | 119 | 129 | 129 | 3 | 18 | 15.1% | 3 | 2 | 0 | 1 | mixed |
| `R175-simplify` | netlist | val | 48 | 54 | 54 | 7 | 12 | 25.0% | 7 | 3 | 0 | 4 | mixed |
| `R176` | drawing | dev | 40 | 40 | 40 | 7 | 18 | 45.0% | 7 | 4 | 2 | 1 | mixed |
| `R176` | drawing | val | 22 | 22 | 22 | 6 | 12 | 54.5% | 6 | 4 | 0 | 2 | mixed |
| `R176` | netlist | dev | 35 | 35 | 35 | 2 | 22 | 62.9% | 4 | 1 | 1 | 2 | mixed |
| `R176` | netlist | val | 15 | 15 | 15 | 0 | 8 | 53.3% | 0 | 0 | 0 | 0 | mixed |
| `R177` | drawing | dev | 1 | 1 | 1 | 0 | 1 | 100.0% | 0 | 0 | 0 | 0 | insufficient |
| `R177` | drawing | val | 0 | 0 | 0 | 0 | 0 | — | 0 | 0 | 0 | 0 | insufficient |
| `R177` | netlist | dev | 2 | 2 | 2 | 0 | 2 | 100.0% | 0 | 0 | 0 | 0 | insufficient |
| `R177` | netlist | val | 1 | 1 | 1 | 1 | 1 | 100.0% | 1 | 0 | 1 | 0 | insufficient |
| `R178+R179` | drawing | dev | 0 | 0 | 0 | 0 | 0 | — | 0 | 0 | 0 | 0 | not exercised |
| `R178+R179` | drawing | val | 0 | 0 | 0 | 0 | 0 | — | 0 | 0 | 0 | 0 | not exercised |
| `R178+R179` | netlist | dev | 3 | 8 | 8 | 0 | 3 | 100.0% | 0 | 0 | 0 | 0 | insufficient |
| `R178+R179` | netlist | val | 2 | 5 | 5 | 1 | 2 | 100.0% | 1 | 1 | 0 | 0 | insufficient |
| `R178-folded` | drawing | dev | 0 | 0 | 0 | 0 | 0 | — | 0 | 0 | 0 | 0 | not exercised |
| `R178-folded` | drawing | val | 0 | 0 | 0 | 0 | 0 | — | 0 | 0 | 0 | 0 | not exercised |
| `R178-folded` | netlist | dev | 0 | 0 | 0 | 0 | 0 | — | 0 | 0 | 0 | 0 | not exercised |
| `R178-folded` | netlist | val | 0 | 0 | 0 | 0 | 0 | — | 0 | 0 | 0 | 0 | not exercised |
| `R180-channels` | drawing | dev | 0 | 0 | 0 | 0 | 0 | — | 0 | 0 | 0 | 0 | not exercised |
| `R180-channels` | drawing | val | 0 | 0 | 0 | 0 | 0 | — | 0 | 0 | 0 | 0 | not exercised |
| `R180-channels` | netlist | dev | 119 | 19999 | 19999 | ? | 119 | 100.0% | 0 | 0 | 0 | 0 | inert |
| `R180-channels` | netlist | val | 48 | 9172 | 9172 | ? | 48 | 100.0% | 0 | 0 | 0 | 0 | inert |
| `R180-ports` | drawing | dev | 0 | 0 | 0 | 0 | 0 | — | 0 | 0 | 0 | 0 | not exercised |
| `R180-ports` | drawing | val | 0 | 0 | 0 | 0 | 0 | — | 0 | 0 | 0 | 0 | not exercised |
| `R180-ports` | netlist | dev | 3 | 8 | 8 | 0 | 3 | 100.0% | 0 | 0 | 0 | 0 | insufficient |
| `R180-ports` | netlist | val | 2 | 5 | 5 | 0 | 2 | 100.0% | 0 | 0 | 0 | 0 | insufficient |

The current singleton trials changed 190 pairs even though the default trace recorded zero adoptions. The trace records surviving edit identity, and rejected candidates can still affect later search.

| Unit | Changed current singleton pairs with zero observed adoptions |
| --- | --- |
| `R19-facing` | 14 |
| `R22` | 12 |
| `R38-contacts` | 10 |
| `R55` | 1 |
| `R58-runner` | 2 |
| `R63-layered` | 2 |
| `R63-template` | 1 |
| `R96` | 12 |
| `R96-portfolio` | 5 |
| `R97` | 19 |
| `R146` | 22 |
| `R147` | 30 |
| `R148` | 2 |
| `R149` | 5 |
| `R149-crossings` | 10 |
| `R152` | 1 |
| `R154-labels` | 2 |
| `R155` | 1 |
| `R157` | 2 |
| `R160` | 1 |
| `R163` | 1 |
| `R166` | 3 |
| `R166-repair` | 11 |
| `R167` | 2 |
| `R168` | 2 |
| `R170` | 1 |
| `R170-mirror` | 3 |
| `R170-ports` | 1 |
| `R170-stage` | 1 |
| `R173` | 8 |
| `R174` | 1 |
| `R176` | 2 |

The generated summary includes Pareto outcomes, median geometry deltas and paired planning-time deltas. `tmp/t224/summary.json` contains the machine-readable results. `tmp/t224/summary.md` contains the readable summary, and `tmp/t224/index.html` shows the same-scale comparisons.

### Historical grouped checks

The replay used only earlier-build checkpoints. At the root, 39 group probes matched the default, 328 changed it and 0 were missing. Cached bisection isolated 102 historical attribution misses and 90 interactions, where a changed parent had two cached halves that both matched the default. 648 groups across 269 mode/case pairs lacked at least one checkpoint. Current classifications use only current-key singleton outcomes.

| Unit | Historical isolated misses | Historical cases with an unresolved group |
| --- | --- | --- |
| `R19-facing` | 1 | 91 |
| `R22` | 0 | 141 |
| `R38-contacts` | 7 | 87 |
| `R55` | 1 | 80 |
| `R58-runner` | 0 | 21 |
| `R63-layered` | 0 | 49 |
| `R63-template` | 1 | 37 |
| `R73-separate` | 0 | 25 |
| `R96` | 11 | 46 |
| `R96-deep` | 0 | 7 |
| `R96-portfolio` | 0 | 83 |
| `R97` | 14 | 117 |
| `R144` | 0 | 3 |
| `R145` | 0 | 7 |
| `R146` | 22 | 125 |
| `R147` | 22 | 141 |
| `R148` | 2 | 64 |
| `R148-reroute` | 0 | 2 |
| `R149` | 1 | 31 |
| `R149-2D` | 0 | 27 |
| `R149-crossings` | 4 | 22 |
| `R149-fold` | 0 | 14 |
| `R152` | 1 | 15 |
| `R154-labels` | 1 | 19 |
| `R155` | 0 | 4 |
| `R157` | 0 | 12 |
| `R158` | 0 | 6 |
| `R160` | 0 | 1 |
| `R163` | 0 | 3 |
| `R165` | 0 | 1 |
| `R166` | 0 | 21 |
| `R166-repair` | 5 | 21 |
| `R167` | 1 | 53 |
| `R168` | 0 | 37 |
| `R170` | 1 | 18 |
| `R170-mirror` | 1 | 7 |
| `R170-ports` | 1 | 16 |
| `R170-power` | 0 | 14 |
| `R170-stage` | 0 | 1 |
| `R171` | 0 | 15 |
| `R173` | 4 | 13 |
| `R174` | 0 | 3 |
| `R175-hanan` | 0 | 1 |
| `R175-simplify` | 0 | 5 |
| `R176` | 1 | 2 |

## Deviations and open questions

Historical grouped probes can refuse when they disable all eligible starting drafts. Matching grouped probes can hide offsetting effects. A zero-adoption trace can miss edits after replanning or record a candidate that changed the search without surviving in the final drawing. Single-unit classifications describe the measured pairs.

Pareto counts consider crossings, bends, length, aspect ratio, area and the five connection counts without deadbands. The lexicographic verdict uses the plan's bend and relative geometry thresholds. It can give a tie when edits or diagnostics change outside the measured priorities. Symmetry, signal direction and rail presentation are outside the verdict. Planning-time deltas reflect the machine load during each run.
