# T208 — Routing audit sees different-Net contacts; reroutes stop editing their input; slow suite covers the editor default

- Branch: `task/T208-routing-audit-hardening`
- Base: `main` at `317a6a5d`
- Worktree: `/Users/huzhifeng/workspace/auto-canvas/.claude/worktrees/t208-routing-audit-hardening` (task-created)
- Status: approved
- Plan review: self-checked against the code named in Context. The three changes were prototyped on the base commit before this plan was written (`tmp/t208/prototype.diff`): 1337 of 1337 `packages/auto-layout` tests passed and all 48 fixture plans kept their edit hashes. Scope follows the owner's instruction of 2026-12-01 (open the fix plan the two codex review rounds justify, implement with codex, Claude reviews); no codex plan review was asked for. Amended after round 1 (`tasks/T208-routing-audit-hardening/review.md`): step 4 names the portfolio call sites as the exception steps 5–6 migrate, and step 2 gets a cost bound with an acceptance check, because round 1's pin scan added about 1.5 s to ltc3452's editor-mode plan.

## Goal

Three small hardening changes in `packages/auto-layout`, none of which is meant to change a delivered drawing:

1. **The routing audit reports a different-Net contact.** Today a bend of one Net can rest on another Net's wire, or a wire can rest on another Net's pin, and `auditRouting` reports nothing; the R144 cross-coupled X is gated only by that audit. After this task both are `unsafeProblems`.
2. **`rerouteCrossings` no longer writes to the result it is given.** Today it assigns `result.edits` in place, so `keepIntactReroute(…, baseline, rerouteCrossings(…, baseline, …))` compares an object with itself and returns before its connection check.
3. **The slow suite plans the held-out fixtures the way the editor does.** Today no test plans `ltc3452`, `deadtime` or `widlar` with the editor's explicit search budget, and on those three that budget draws a different drawing from an omitted `search`.

## Context

All line numbers are at `317a6a5d`.

### 1. Audit gap (review finding E1)

- `computeAuditRouting` (`packages/auto-layout/src/routing-audit.ts:297-406`) fills `unsafeProblems` from two tests only: a segment entering an instance box (`:327-360`) and `collinearOverlap` of two Routes with different `netId` (`:369-372`). `properCrossing` (`:236-253`) returns `undefined` when an end of one segment lies on the other (a zero cross product), so such a pair is neither a crossing nor a problem.
- Reproduction (`packages/auto-layout/test/cross-coupled.test.ts:72-97` has the helpers `pair()` and `route()`): two NMOS cross-coupled pairs, `a`/`b` at `placement(0, 0, "horizontal")` and `placement(100, 0)`, `c`/`d` translated by (+40, −80), Nets `left`/`right`/`source` and `zleft`/`zright`/`zsource`, routed with `{ crossX: true, ripUp: true }` and committed. On the base commit the bend of `right` at (110, −90) lies strictly inside the diagonal of `zleft` from (120, −80) to (30, −170); `auditRouting(...).unsafeProblems` is `[]`, `missingConnections` is 0, `floatingPins` is empty and `terminalPartition` is unchanged. With the prototype the `zleft` diagonal is not drawn (its Net is routed orthogonally), `unsafeProblems` stays `[]`, and the pairs shifted by (0, −200) or (300, 0) keep all four diagonals.
- The X wire is planned without keep-clear and kept when "the routing audit's problem count does not grow" (`packages/auto-layout/src/route.ts:1210-1215`; spec R144, `docs/specs/auto-layout.md:2049-2064`). R87 already says "endpoint touches and collinear runs remain clearance conflicts" for keep-clear planning (`docs/specs/auto-layout.md:1702-1705`).
- `packages/derived` already reports a pin on an unrelated Route as `VISUAL_TERMINAL_ON_FOREIGN_ROUTE` (`packages/derived/src/visual.ts:1096-1175`). It skips pins whose presentation is `implicit`, pins hidden by the symbol variant and no-connect endpoints, takes the pin's contact point from `resolveEndpointPoint`, and treats a Route as related when any of `route.members?.map((m) => m.netId) ?? [route.netId]` is a Net of the pin. That diagnostic reaches planning only through `routedGuards` (`packages/auto-layout/src/routed-search-score.ts:101-133`), which compares counts and is not an absolute gate.
- `routing-audit.ts` already imports `isVisibleEndpoint` (`packages/derived/src/endpoint.ts:273-302`: false for a variant-hidden pin unless it is a MOS bulk that must be visible, false for an `implicit` pin) and builds per-pin Base Nets in `computeConnectionPins` (`:24-53`, which additionally drops MOS bulk pins). `resolveEndpointPoint` is exported from `@icm/derived`.
- `unsafeProblems` is read as a gate in about 40 places in `packages/auto-layout/src` (must be empty, or must not grow). Nothing outside that package reads it except tests and review scripts.

### 2. In-place edit of the reroute input (review finding D3)

- `rerouteNets` (`packages/auto-layout/src/local-reroute.ts:131-431`) ends an accepted signal reroute with `else result.edits = winner.result.edits;` (`:417`) and returns `result`, the caller's object. In the rail path (`finish` given) it already does `result = winner.result` (`:416`). Each trial's candidate is a fresh object: `withDraftingTranslation({ ...result, edits, diagnostics: [...result.diagnostics] }, draftingTranslation(result))` (`:359-362`).
- `:426-427` then sets `refinementMetrics(result).score`. Refinement accounting is a `WeakMap` keyed by the result object (`packages/auto-layout/src/refine.ts:50-63`); `copyRefinedResult` (`refine.ts:65-71`) shows the existing way to give a new object a copy. The drafting translation is another identity-keyed `WeakMap` (`packages/auto-layout/src/drafting-search.ts:9-23`).
- Callers:
  - `packages/auto-layout/src/auto-layout.ts:1854-1867` and `:3161-3166`: `keepIntactReroute(document, resolver, X, rerouteCrossings(document, resolver, X, …))`. `keepIntactReroute` (`:293-303`) starts with `if (after === before) return after;`, so the intact check never runs here.
  - `auto-layout.ts:3172-3207`: the same guard around `reroutePortfolio(document, resolver, baseline, …)`.
  - `packages/auto-layout/src/reroute-portfolio.ts:33`: `const winner = rerouteCrossings(document, resolver, baseline, stopped);` and `:80-83`: `const prior = result.edits; rerouteCrossings(document, resolver, result, stopped); if (prior === result.edits) continue;`. The second relies on the in-place edit and discards the return value.
  - `auto-layout.ts:936-947` and `:985-994` pass a shallow copy (`{ ...incumbent }`, `{ ...current }`) and compare `edits` identity; `:3388-3396` uses the return value. These three work with either behaviour.
- After the reroute at `:3169-3207` the code reads `refinementMetrics(result)?.strategy` (`:3213`) and `draftingTranslation(result)` (`:3219`), so the returned object must carry both.
- `finishedLabels` (`auto-layout.ts:1885-1898`) is a `WeakSet` of results whose labels are finished; `finishLabels` returns such a result unchanged. A reroute that returned a new object for a result already in that set would have its labels finished a second time. I found no caller that passes a label-finished object to a reroute (see Investigate step 4).
- `rerouteNets` rejects a winner that loses a connection, a name claim or a body lead, or changes the terminal partition (`local-reroute.ts:369-377`), so no lost connection is known. The outer guard is the defence that is currently dead.

### 3. Editor-default coverage (review finding D2)

- The editor worker always passes an explicit budget: `request.search ?? defaultLayoutSearch(document)` (`apps/editor/src/features/auto-layout/auto-layout-core.ts:48`). `defaultLayoutSearch` is exported from `packages/auto-layout/src/index.ts:1`.
- `packages/auto-layout/test/held-out.slow.test.ts:24-101` plans the seven held-out fixtures with `search` omitted; `held-out.test-support.ts:40-42` (default suite) uses `{ seed: 1, evaluations: 0 }`; `corpus-plans.ts:13` omits it. An omitted `search` is not the editor default: `auto-layout.ts:385-388` and `:481-483` read it as zero evaluations, `:1414` and `:2829` substitute `defaultLayoutSearch`. Tests pin both readings (`test/search.test.ts:105-123`, `test/passive-skeleton.test.ts:243-265`, `test/route-simplify.test.ts:92-104`) and `planAutoLayoutWithLlm` depends on the difference (`src/llm-layout.ts:77-91`). **This task does not change that meaning.**
- Measured on the base commit with the build output, one run each on the owner's machine:

  | fixture | omitted `search`: ms / crossings / bends | editor default: ms / crossings / bends |
  | --- | --- | --- |
  | fd-two-stage | 3803 / 9 / 11 | 3750 / 9 / 11 |
  | common-source-ac | 1071 / 0 / 0 | 1230 / 0 / 0 |
  | skew | refused (R161) | refused (R161) |
  | deadtime | 15335 / 7 / 36 | 22838 / 5 / 28 |
  | ota-sky130 | 599 / 0 / 2 | 621 / 0 / 2 |
  | widlar | 5220 / 0 / 9 | 7213 / 0 / 10 |
  | ltc3452 | 28645 / 13 / 25 | 37000 / 11 / 18 |

  In both modes `refinementMetrics(plan)?.candidates` is 0, `unsafeProblems` is empty, no pin floats, and fd-two-stage has `netlistSymmetry` `{ opportunities: 5, violations: 0 }`.
- `*.slow.test.ts` files run only under `pnpm test:slow` (`vitest.config.ts:66-69`), never in `pnpm test:local`, `pnpm check` or CI (`docs/testing/README.md:37-44`).

### Task inputs (git-ignored, already in this worktree)

- `tmp/t208/plan-hashes.mjs`: plans the 16 corpus and held-out fixtures in three modes (`editor`, `omitted`, `quick`) from the build output, 48 plans in about one minute, and with `--check <file>` prints every plan whose edit hash or diagnostics differ and exits 1 if any does. It also counts, independently of the audit, delivered drawings with a different-Net vertex contact.
- `tmp/t208/baseline.json`: its output on the base commit.
- `tmp/t208/prototype.diff`: the prototype named in the Plan review line. A reference for where the changes go, not the required form; it has no tests, and its pin test is narrower than step 2 asks.
- `tmp/t208/baseline/*.log`: the acceptance commands on the base commit (all exit 0).

## Scope

Owned paths (may be created, edited or deleted):

- `packages/auto-layout/src/routing-audit.ts`
- `packages/auto-layout/src/local-reroute.ts`
- `packages/auto-layout/src/reroute-portfolio.ts`
- `packages/auto-layout/src/refine.ts` (only a helper that copies refinement accounting to a derived result, if `copyRefinedResult` does not fit)
- `packages/auto-layout/test/routing-audit.test.ts` (new)
- `packages/auto-layout/test/cross-coupled.test.ts`
- `packages/auto-layout/test/rip-up.test.ts`
- `packages/auto-layout/test/held-out.slow.test.ts`
- `docs/specs/auto-layout.md` (R87 and R144 only)
- `docs/testing/README.md` (the slow-suite paragraph at `:37-48` only)
- `tasks/T208-routing-audit-hardening/report.md`

Out of scope (do not change):

- `packages/edit-engine`, `packages/derived`, `packages/model` and every other package.
- `packages/auto-layout/src/auto-layout.ts`, `route.ts` and every source file not listed above. If a step cannot be done without touching one, stop and record why in the report.
- The meaning of an omitted `search`; any score, weight, budget or threshold; `localeCompare` call sites; the router's cost model.
- Existing assertions and crossing limits. Do not relax or delete one to make a command pass.
- `tmp/t208/plan-hashes.mjs` and `tmp/t208/baseline.json`.

## Steps

1. **Different-Net segment contact.** In `computeAuditRouting`, inside the existing pair loop over Routes with different `netId` (`routing-audit.ts:362-377`), report a contact when an end of a segment of one Route lies on a segment of the other (closed, with the file's `1e-6` tolerance) and the pair is neither a `properCrossing` nor a `collinearOverlap`. Push one message per Route pair into `unsafeProblems`, in the style of the neighbouring message, for example ``Routes ${a}/${b} of different Nets touch``. End-to-end touches count. A proper crossing stays a crossing and is not a problem. Add no second pass over all segment pairs.
2. **Different-Net pin contact.** In the same function, report into `unsafeProblems` a Route segment that passes through the contact point of a visible pin of another Net. Use the eligibility and Net test of `VISUAL_TERMINAL_ON_FOREIGN_ROUTE` (`packages/derived/src/visual.ts:1114-1146`): the instance is placed; the pin is visible (`isVisibleEndpoint`); it is not a no-connect endpoint (`document.noConnects`, entries without `memberId`); the contact point is `resolveEndpointPoint(document, resolver, endpoint)`; a Route is related when one of `route.members?.map((m) => m.netId) ?? [route.netId]` is the pin's Base Net (`deriveElectricalTopologyProjection(...).endpointToBaseNet`, as `computeConnectionPins` reads it). A pin with no Base Net has no related Route. Do not filter out MOS bulk pins here: `isVisibleEndpoint` already hides the ones that are not drawn. Message for example ``Route ${id} touches pin ${instance}.${pin} of another Net``, one per Route and pin. **Cost bound:** `auditRouting` runs for every candidate drawing, so the scan must not add measurable planning time. Reduce it to per-pin coordinate lookups instead of testing every pin against every segment (pins and Route geometry are grid points: group the pins by their `x` and `y` and test a segment only against pins on its row, column or bounding box). Build the pin list once per audit from data the function already computes; do not let it resolve Document connectivity a second time (`buildRouteClearance`-style indexed views are the model). Round 1's version cost about 1.5 s of ltc3452's 37 s editor-mode plan because it tested every visible pin against every segment of every Route and built an `EndpointObjectLookup` (with its own Logical Net resolution) per audit.
3. **Tests for steps 1 and 2.** New file `packages/auto-layout/test/routing-audit.test.ts`, building small documents the way `test/routing.test.ts`, `test/cross-coupled.test.ts` and `test/hidden-pin-routing.test.ts` do (real routing or real transactions, no hand-written stand-in for the audit's inputs). Cover, each as its own case:
   - a bend of Net A strictly inside a segment of Net B: one unsafe problem naming both Routes;
   - ends of two different Nets' segments at the same point: unsafe;
   - a proper orthogonal crossing of two Nets: no unsafe problem, `crossings` is 1;
   - a T junction within one Net: no unsafe problem;
   - a wire of Net B through a visible pin of Net A: unsafe, the message names the pin;
   - a wire of Net A passing a pin of Net A that it does not end on: no unsafe problem;
   - a wire of Net B over a hidden pin of Net A: no unsafe problem.

   In `test/cross-coupled.test.ts` add the reproduction from Context as a regression: after routing and committing, no end of a segment of one Net lies strictly inside a segment of another Net (compute it in the test from `resolveRouteGeometry`, not from the audit), `auditRouting(...).unsafeProblems` is `[]`, `missingConnections` is 0, `floatingPins` is empty and `terminalPartition` is unchanged. Add the two controls: pairs shifted by (0, −200) and by (300, 0) keep four diagonal segments and no unsafe problem. The existing single-pair R144 test (`:104-161`) must pass unchanged.
4. **Investigate, before changing `rerouteNets`:** for each caller listed in Context 2, record in the report (a) whether the object it passes can already be in `finishedLabels`, and (b) whether any code after the call reads the object that was passed in and expects it to hold the rerouted edits. If you find a "yes", stop and report it instead of working around it — **except the two portfolio call sites** (`reroute-portfolio.ts:33` and `:80-83`), whose reliance on the in-place edit is exactly what step 6 removes; they are the documented exception, not a reason to stop. Round 1's report already answers this table; re-check it and carry it forward.
5. **`rerouteNets` owns its result.** Remove every write to the argument. If no reroute is accepted, return the argument itself, so identity and `edits` identity are preserved for the callers that test them. If at least one is accepted, return a different object whose `edits` are the winner's, whose `diagnostics` array is not shared with the argument, which carries the argument's drafting translation, and which has its own copy of the argument's refinement accounting when the argument has one; `score` is then updated on that copy only. The rail path keeps returning the finisher's result. Successive Nets in one call must keep building on the previous winner as they do now.
6. **`reroutePortfolio` uses the return value** (`reroute-portfolio.ts:78-93`): take the result of `rerouteCrossings`, skip the alternate when it is the object passed in, and use the returned object from there on. Nothing in that file may depend on the argument being edited.
7. **Tests for steps 5 and 6**, in `test/rip-up.test.ts` (it already imports `rerouteCrossings` and has fixtures that reroute):
   - when nothing is rerouted the returned value is the argument;
   - when a Net is rerouted: the returned value is a different object; the argument's `edits` is the same array as before with deep-equal content; `diagnostics` arrays are different objects; `draftingTranslation` is equal on both; when the argument has refinement accounting, the returned object has an equal `strategy` and `candidates`, and changing the returned object's `score` does not change the argument's;
   - `keepIntactReroute(document, resolver, input, rerouteCrossings(document, resolver, input, () => false))` receives two different objects in that case (assert the identity difference; `keepIntactReroute`'s own behaviour is already covered at `test/connection-acceptance.test.ts:131-138`).
8. **Editor-default slow coverage.** In `test/held-out.slow.test.ts` run the existing body for two modes, for all seven fixtures: `search` omitted (unchanged limits, unchanged 60 s timeout) and `{ search: defaultLayoutSearch(document) }`. For the editor mode use these crossing ceilings, recorded on `317a6a5d`: fd-two-stage 9, common-source-ac 0, deadtime 5, ota-sky130 0, widlar 0, ltc3452 11 (skew is refused before the ceiling is read; keep its R161 branch for both modes). Every other assertion applies to both modes. Give the editor mode a 300 s per-test timeout and say in a comment that it guards against a hang only (ltc3452 takes about 37 s alone on the owner's machine). Test titles must name the mode.
9. **Documents.**
   - `docs/specs/auto-layout.md`, R87 (`:1702-1713`): add that the routing audit reports as unsafe a contact between different Base Nets that is neither a proper crossing nor a collinear overlap (a segment end on another Net's segment, or a Route through a visible pin of another Net), with `T208`.
   - R144 (`:2049-2064`): add that an X whose wire would touch another Net is therefore not retained.
   - `docs/testing/README.md` (`:41-44`): the held-out full-search checks run in the slow suite twice, with `search` omitted and with the editor's explicit default, the second with crossing ceilings recorded at T208.
10. **Run the acceptance commands** and write `tasks/T208-routing-audit-hardening/report.md` from `tasks/_template/report.md`, including the answers to step 4, the last lines of each command, and the `ms` total of the `editor` rows in `tmp/t208/after.json` beside the same total from `tmp/t208/baseline.json`.

## Acceptance

Run from the repository root; all must pass. Baseline results on `317a6a5d` are in `tmp/t208/baseline/`.

```bash
pnpm build                              # exit 0
pnpm vitest run packages/auto-layout    # exit 0; baseline 99 files, 1337 tests, all passed; this task only adds tests
pnpm test:slow                          # exit 0; baseline 6 files, 18 tests, 68 s; this task adds 7 tests and about 80 s
node tmp/t208/plan-hashes.mjs --out tmp/t208/after.json --check tmp/t208/baseline.json
                                        # exit 0; last line: "48 plans, 0 changed against tmp/t208/baseline.json; delivered drawings with a foreign vertex touch: 0"
pnpm typecheck                          # exit 0
pnpm lint                               # exit 0
pnpm format:check                       # exit 0
pnpm docs:check                         # exit 0
pnpm deadcode                           # exit 0
node tmp/t208/plan-hashes.mjs --one ltc3452:editor   # three times in a row; the fastest must be <= 38.0 s
                                        # base commit, same machine: 37.09 s and 37.52 s; round 1: 38.94 s twice
node --cpu-prof --cpu-prof-dir=tmp/t208/prof --cpu-prof-name=final.cpuprofile tmp/t208/plan-hashes.mjs --one ltc3452:editor
node tmp/t208/prof-summary.mjs tmp/t208/prof/final.cpuprofile '^(auditRouting|visiblePinContacts|buildEndpointObjectLookup)'
                                        # the inclusive share of auditRouting must be within 0.5 points of the base
                                        # profile (tmp/t208/prof/base.cpuprofile, 4.3%); visiblePinContacts must be
                                        # at most about 1%, and buildEndpointObjectLookup must not appear under it
```

`plan-hashes.mjs` reads the build output, so run `pnpm build` before it.

Behavioral checks:

- All 48 plan hashes and diagnostics are unchanged. If a plan changes, do not edit the checker or the baseline: copy the `CHANGED` lines into the report and stop there with `STATUS: partial`.
- The reproduction in step 3 no longer contains a different-Net contact, and the single-pair and separated-pair X drawings are unchanged.
- `git diff --stat` touches only owned paths.

## Notes for the implementer

- Work only in this worktree, on this branch. Do not commit, push, switch branches, install or upgrade dependencies, or edit `plan.md` or `review.md`. The sandbox has no network.
- Read `CODING_STANDARDS.md` and `docs/testing/README.md` first. Tests go through real routing and real transactions.
- Keep the diff small. Do not restructure `rerouteNets` beyond what step 5 needs, and do not tidy the defensive copies at `auto-layout.ts:936-947` and `:985-994` (that file is out of scope).
- The audit runs for every candidate drawing, so keep the new work inside the existing loops and cheap; the report's `ms` comparison is how the owner will check.
- Comments say why, in the present tense, without task history beyond a `T208` tag where the spec gets one.
- The owner will separately count how often the new audit problems fire inside planning; you do not need to instrument for that.
