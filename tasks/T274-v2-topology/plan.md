# T274 — Topology-driven initial V2 layouts

- Branch: `codex/T274-v2-topology`
- Base: `main` at `133aada5`
- Status: approved
- Plan review: checked against the native planner, transaction, and scoring contracts.

## Goal

Improve the weakest drawings broadly through initial global placement.
Generate initial placements from circuit structure, symbol geometry and
a provisional route before label seating and local refinement. Verify
the drawings with the same public planner, transaction replay, Gate 0
and Energy V2 as the baseline.

## Context

The native search in placer-search.ts constructs several hundred candidate
arrangements, mostly from the same stage and column geometry. A few reach
the router. The optional functional pass in plan-v2.ts and placer-functional.ts
orders intact components in one or two bands. Changing just their order
helped very few drawings in T273. Significant routing costs can come from
pin directions, rail and signal interfaces, long feedback and channel
competition even when the order of the stages is already right.

## Scope

- `packages/auto-layout/src/v2/{topology,topology-*,plan-v2,placer-*,parametric-placer,route-span,pathfinder-router,label-and-emit}.ts` for independent initial placement, projection, bounded routing and verified selection
- `packages/auto-layout/src/drafting-groups.ts` to share the existing
  geometric owner lookup between grouping and candidate caption placement.
  Keep the ownership rules and V1 behaviour intact.
- `packages/auto-layout/test/v2-topology{,.slow}.test.ts`
  (keep the more expensive four-stage feedback benchmark in the slow suite)
- `docs/specs/auto-layout.md`, this plan and the review record

Keep V1, API, scoring, electrical and transaction checks, existing tests,
timeouts, fallback and fixed or constrained behaviour unchanged. No
fixture keys, ranks, preferred reference coordinates or private assets in
generation or selection. Avoid using the input drawing as a target.

## Steps

1. Freeze the merged baseline, the original 50 and the current tail.
   Group structurally identical inputs by pin-labelled graph refinement.
   Reserve the tails and a separate hash-selected group of topologies.
   Develop only on the remaining circuits and generic synthetic graphs.
2. Investigate layout diversity, interface placement, predicted congestion
   and alignment. Try different global coordinate and ordering strategies.
   Limit exploration and preserve a validated incumbent under cancellation.
3. Test through the V2 planner, replay and scoring boundary. Verify
   determinism, net and terminal preservation and visual improvement.
4. Run the complete corpus with matched hashes, seed 1 and the original
   budgets. Check the unseen topology group, compare the fixed and current
   worst groups separately, and repeat with another seed. Inspect rendered
   comparisons, measure CPU and report remaining limitations on the PR.

Use 1,486 development inputs. Quarantine 106 including the original and
current tails and all inputs with matching structural fingerprints.
Reserve a disjoint 496 for validation. Choose the split by hashing
four rounds of pin-labelled graph refinement without coordinates.
Use aggregate Energy V2 on the development set to assess progress.
A blind check may report only whether both fixed-tail targets have
been met. Keep row-level results and the validation set sealed until
release. Additional drawing-only stress probes use 128 new unplaced
graphs with disjoint fingerprints, selected before evaluating them.
Stop further optimization if two consecutive complete rounds do not
improve the best result.
Keep the automated tests and full evaluation even when stopping early.
Compare early projections alone and all starts from provisional routes
against the full search to measure the effect of initial placement.
Use seed 42 for the second full run. Repeat seed 1 independently for the
94 inputs selected by the first 32 bits of SHA-256 of the input id modulo 20.
Also exercise the editor worker with its default V2 budget on all inputs
after freezing the implementation. Report this run separately.

## Acceptance

```sh
pnpm --filter @icm/auto-layout... --filter @icm/render-svg... build
pnpm test:local packages/auto-layout/test --maxWorkers=4
pnpm test:slow --maxWorkers=3
pnpm typecheck
pnpm docs:check
pnpm format:check
pnpm lint
pnpm deadcode
```

Target a reduction of at least 10% in aggregate Energy V2 with at least
25 wins among the original 50. Require improvements outside that cohort
and inspect the paired effect distribution and routing metrics. Verify
all 2,088 inputs. No new refusals, fallbacks or per-drawing increases in
energy, crossings, visible corners or total wire length.

## First PR review follow-up

The original run used seeds 1 and 42. Additional sensitivity measurements
use the consecutive seeds 2, 3 and 4 on all inputs. The first two seeds
remain the pre-specified measurements. Keep the same split throughout.

For PR #278, cover the three findings in review.md with synthetic tests.
Measure why the CI geometry tests time out and bound redundant work.
Use the same routing limits for all inputs and retain the existing test
timeouts. Evaluate performance changes on general development inputs
and do not select a revision by its results on the opened tails. Lock
the follow-up implementation before rerunning every comparison above.
Include a new set of previously unseen topologies for the revised build.

Also run the three affected suites together without changing their
time limits.

```sh
pnpm test:local packages/auto-layout/test/v2-round12b-layout.test.ts packages/auto-layout/test/v2-round24-crossing-reduction.test.ts packages/auto-layout/test/v2-symmetry-chirality.test.ts --maxWorkers=1 --reporter=verbose
```

### Routing cost of the additional placement search

CPU sampling during the CI investigation showed the graph router
accounted for 36% of samples in the slow examples. In pathfinder-router.ts
reuse arrival states within one placement, avoid per-expansion neighbour
arrays and skip paths already dominated by the length and bend lower
bound. Keep costs, tie-breaking, expansion limits, cancellation and
priority order identical. Verify via the existing router tests, a
four-terminal cancellation and congestion regression, differential
testing on 3,000 weighted grids and paired edit hashes over all 2,088
inputs with and without the router acceleration.

## Second PR review follow-up

Cover the three P2 findings from the review of `857a9039`. The 100 ms
reserve also applies to the work between stages of trial emission.
Thread the optional stop predicate through label-and-emit.ts for
topology trials only, keeping the original emission path intact.
Enforce signal and rail crossing budgets independently when ranking
paths. Avoid merging with stationary ink while searching caption seats.
Use synthetic regressions for all three. Recheck the same validation
commands, frozen split, seeds, control experiments and per-input limits
after these corrections. Use an additional unseen bank of unplaced
topologies after freezing this revision. Do not select any changes by
performance on previously revealed groups.

### Remaining CI performance

The second CI run no longer timed out in the symmetry and repeated-stage
suites. Three routing tests exceeded five seconds. Investigate repeated
work on all 1,486 development inputs. Compare CPU usage across the
existing suites and general cases without changing test settings.
Within the existing scope, reuse immutable pin geometry during routing
and reuse deterministic annealing state scores. Preserve random
transitions and progress events. Check partial route bounds before
checking obstacles. Measure the marginal contribution of the second and
third finishing passes on unlabelled trials before reducing the shortlist.
Verify the deterministic accelerations against a control with the same
shortlist and no accelerations across all inputs. Do not use scores
from the reserved groups to select a policy.

Use one finishing pass after ranking all eligible unlabelled trials.
Record the measured tradeoff in the review. The differential control
keeps the same finalist policy and the three correctness fixes.

## Third PR review follow-up

Keep free drafting without a geometric owner stationary during topology
caption repair. Test the direct translation and the nearby-seat search
with a separate title and a device caption. Preserve the general
whole-drawing displacement helper and its use outside topology trials.
Keep the split, acceptance checks, seeds and measurements unchanged.

### Repeated work during validation

Two existing timing checks on `83703779` took 5.13 and 5.95 seconds
on the CI runner. Keep the same five-second checks. Profile the
planner and test small changes under the same search policy.

- In plan-v2.ts give the existing read-only checks an owned, frozen
  presentation snapshot. Do not freeze caller data. Share only within
  the current plan and resolver. Keep the original mutable source for
  edits.
- In placer-scoring.ts accumulate the pin and body extents without
  arrays of temporary coordinates. Keep contact, landing and visibility
  semantics. In pathfinder-router.ts reuse the grid index to test whether
  a point is on the current tree. Keep all search and tie order.
- Repeat the grid and whole-library differential checks against a
  control without these accelerations. The control must include the
  independent-title correction. Run the following suite at its standard
  limit in addition to the previous commands.

```sh
pnpm test:local packages/auto-layout/test/v2-round22-macro-floorplan.test.ts --maxWorkers=1 --reporter=verbose
```

For this revision, add another 128 unplaced circuits with fingerprints
disjoint from all previous inputs. In a sensitivity check, remove from
the original test fold any topology that occurs outside that fold
when pin names and symbol identities are hidden. Separately repeat
with only the two degree distributions. Neither subset is for tuning.
Compare all original cases and seeds as before.

## Fourth PR review follow-up

Cover the two P2 findings at `843ad796` with synthetic regressions.
In addition to the existing paths, change
`packages/auto-layout/src/v2/marker-polish.ts` to observe the optional
trial stop check before moves, previews and validation. Keep ordinary
emission and the rollback to a verified layout intact.

In `packages/derived/src/label-clearance.ts`, expose the position and
net of nearby junction dots alongside the existing wire ID query. This
keeps the dot classification, reach and rail exclusions in their owning
module. In topology-notes.ts compare the dot's position relative to the
caption both when choosing a seat and during replay. Keep wire contact
checks too. Do not change the label-clearance or energy rules.

Run the existing checks and the derived suite. Repeat the frozen
comparisons without new optimization decisions. Use the prior revision
as an additional reference to measure the untimed effect of the fix.

```sh
pnpm test:local packages/derived --maxWorkers=3
```

## Fifth PR review follow-up

Protect R161 frame contacts throughout topology repair and selection
by comparing the final drawing with the original source. For centred
junctions, preserve the terminal groups on all three branches, including
the stem reached through another junction. A different centred tee on
the same net cannot replace it.

Add optional cancellation checks in
`packages/auto-layout/src/{follow-drafting-groups,follow-drafting-labels,net-label-seat,seat-labels,separate-labels,v2/label-repair}.ts`.
These are the shared helpers called while emitting a private trial.
Check before new retries, preview calls and expensive validation
stages. Keep normal V1 and V2 calls unchanged. Test these changes and
the drawing guards in `packages/auto-layout/test/v2-topology-guards.test.ts`.
Rerun the same checks, independent controls and all input cohorts.
Do not select geometric thresholds or change scoring based on retests.

## Sixth PR review follow-up

Count failed local caption searches towards the existing cap of five
per topology pass. Validate the limit with a synthetic circuit and
unsuccessful caption trials. Split drafting validation at expensive
boundaries so an interrupted private trial cannot proceed from the
source partition to the replay partition, or from run comparison to
one or both of the ownership checks. Exercise those boundaries with
synthetic frame contacts in the existing guard tests.

Keep the same validation protocol and compare against `139fb65b`
as another intermediate reference. The cap must apply uniformly.
Repeat all three ablations and the complete regression checks without
changing placement heuristics or scoring.

Run one additional validation bank after the implementation is frozen.
For each of the 16 unplaced graph families, select eight new structures
from a fresh sequence. Exclude all fingerprints from the 2,088 inputs
and the previous 640 synthetic drawings. Attach an instance name to
each non-marker device using a deterministic local offset. Keep this
bank separate to report performance on labelled drawings. Execute
the same drawings twice and compare the recorded results byte for byte.
Use it for reporting only.

### Editor entry point after the main branch update

PR #276 changed the editor's Algorithm A worker while these checks
were running. Rebase onto `e9275303` and repeat acceptance. The
`packages` tree at that commit is identical to `133aada5`. Keep the
matched planner baseline and all frozen cohorts. For the editor run
and latency measurements, send a request with no engine, size limit
or search override through `createAlgorithmAWorker` to `runAutoLayout`.
Check that the delegate receives V2 and the standard 120-instance
limit. Inject the two planners in turn under that same editor code.
Use the updated editor tests as part of local validation.

```sh
pnpm test:local apps/editor/src/features/auto-layout --maxWorkers=2
```

## Seventh PR review follow-up

A private topology trial can still enter a new document-level operation
after it consumes the 100 ms reserve. Extend the cancellation work to
`packages/auto-layout/src/drafting-interface.ts`. Recheck after the
frame preview, before the next whole-document label context or net
projection, and between comparable operations during caption and
marker validation. Cover the review findings with controlled stops
and check that work without the optional stop retains its behaviour.

Cancellation is cooperative. Let an individual synchronous operation
such as a transaction replay or a geometry query finish. Check at
document-level boundaries and when starting a new trial, retry or
validation. Discard an interrupted trial, even if a subsequent clock
reading moves backwards. Do not skip any check on an accepted drawing
or change V1 or the scoring rules.

Keep the additional labelled validation bank sealed until after the
revision is frozen. Compare the full seed 1 results to `f112ed09`,
including edit hashes, refusals, fallback flags and every energy
term. An untimed run must produce the same results.

## Eighth PR review follow-up

The latest review identifies the same cooperative stop rule at three
boundaries in shared drawing comparisons. Address it in
`packages/auto-layout/src/{readability,readability-selection,drawing-labels,drawing-guards,clear-drafting-edges}.ts`
and the private caption retry. Stop before scanning the second document
if the first consumed the reserve. Distinguish incomplete comparisons
from a successful match or a label regression. Cache only complete
answers for abortable reads in `planning-reuse.ts`. Leave the ordinary
cache semantics for other queries in place.

Also check the corresponding whole-drawing boundaries in
`drawing-ports.ts`, `series-rc-layout.ts`, `clear-struck-labels.ts`
and `caption-lines.ts`. Keep other callers' defaults and scoring
unchanged. Cover interruption and retry in the current synthetic guard
suite. Recheck the matched full-corpus run against both `f112ed09`
and `0a6d62dd` without time limits. The additional bank with device
names remains sealed until release.

## Ninth PR review follow-up

Address the two P2 findings on `96a5edfa` without changing the search.
Include `packages/auto-layout/src/refine.ts` in the existing comparison
scope. Give the internal comparison a way to stop between the two
physical completeness checks, before soft scoring and between the two
scores. An interruption cannot mean a tie. Do not cache a partial
completeness count. Keep the existing signatures for ordinary callers,
the order of the scores and the tolerance for floating-point ties.

In topology-search.ts, separate obstacle construction from measurement
and discard a proposal interrupted during assembly. Cover the boundaries
with synthetic trials in both topology test files. Continue to treat a
single synchronous query, such as computing one score, as one operation.
There is no hard preemption inside a synchronous call.

Keep the extra bank of 128 labelled circuits sealed. Freeze the build
again, rerun the acceptance commands and check that unrestricted results
for seed 1 agree with `96a5edfa`, `0a6d62dd` and `f112ed09` for every
input. In a separate test on the same synthetic variants, interrupt
real planner calls during emission and finishing. Verify the returned
edits with replay and Gate 0.

Check the same transition between whole-document operations along
the V2 finishing path in `channel-compaction.ts`, `leading-edge.ts`,
`signal-tracks.ts` and `v2/branch-packing.ts`. In particular, check
between source and replay routing geometry, score comparisons and
drafting reads in packing. Do not change the available moves or
which checks a completed proposal must pass. Exercise these boundaries
with the same synthetic guard suite.

Investigate the three 5.3–5.5 second results in the last CI run.
Measure independent local optimizations without changing test limits,
the score, any search budget or the outputs of the untimed planner.
Retain only changes with a reproducible benefit on general inputs.

### Additional time for better initial placements

The developer accepts up to 50% additional planning time for better
drawings. Use the merged V2 baseline above, matched inputs and equal
search settings. Check aggregate planning CPU on the corpus and the
sum of wall times in the single-worker editor check. Report percentiles
and any individual slowdown separately. Keep test timeouts, the public
search controls and the cooperative reserve unchanged.

After the ninth review corrections, test whether an additional early
projection can open a channel by moving several related devices at once.
Build the proposal from an unlabelled provisional route before emitting
the first edit. Also investigate recovery of excess length in the
projected geometry and the contribution of alternate channel choices.
The proposal must earn selection on the original acceptance criteria.

Use only aggregate measurements of the fixed 1,486 development inputs
for this decision. Compare with both the reviewed search and the original
baseline. An extra round should reduce total energy, have more improved
than worsened outputs, preserve or reduce the total number of crossings
and bends, and fit the time allowance. Stop after two unsuccessful
rounds. Keep all previous improvements and per-input limits relative to
the merged baseline. Do not change the split, evaluation or criteria in
response to tail results. Save the new bank with device names until the
chosen implementation is frozen. Run the complete acceptance protocol
on the selected build.

## Tenth PR review follow-up

Stop a topology trial before checking the leads of a newly connected
graph or measuring an interrupted graph. Keep the same rule between
placement, constraint, assembly and scoring steps.

Also include `packages/auto-layout/src/route.ts` for the optional
stop check on visible MOS body leads. Pass it from the V2 emitter and
stop between successive repairs, routing attempts, replays and audits.
The ordinary caller must continue to receive the same full result.
Do not accept an interrupted partial repair. Use synthetic graphs
and compare the unlimited results with the preceding frozen build.
Keep public options, V1, budgets and evaluation rules unchanged.

## Extra projection and restart checks

In the untimed search, examine a shared channel from the cheapest
provisional guide or projection. Include the original guide in that
choice. Keep the two earlier alignment starts and one compact start.
If the new channel lengthens the path, investigate a single compact
follow-up. Also try another exploratory and compact round from the last
verified drawing. Revisit an objective only after the drawing changes.
Bound any further trials with a small fixed number of rounds, including
when no external deadline is set. Keep the original budget for each
individual start and all replay, collision and score checks.

Update the candidate-count assertion introduced by T274 in
`v2-topology.slow.test.ts` to account for the additional projection
and any adopted packing step. Retain a finite bound and add a stronger
pre-emission quality check for the feedback chain. Cover the shorter
unlabelled alignment on the synthetic ladder. Keep the existing final
drawing and timeout assertions. Check the additional work in the
presence of cancellation, fixed placements and deadlines.

Record energy, crossings, bends, length and paired CPU for each variant
on all 1,486 development inputs. Keep the fixed tail, the independent
group and all other original inputs out of this decision. For fresh
verification, use 128 unplaced circuits with device names and another
128 without names from the same sixteen families. Check that their
fingerprints are disjoint from each other, the corpus and all 640 older
synthetic circuits. Score neither batch until the search is frozen.
Report the change from `ba4c64fd` separately from the comparison with
the merged baseline. Disable only the extra search in a control run to
check every untimed edit hash against the preceding review revision.

Check whether the new projection should compete immediately or after
the conventional starts have had a chance to improve. Also examine
using the next distinct placement for bent guides with no crossings.
Use the same development criteria and stop after two unsuccessful
rounds. Add two timing checks to the planned single-worker measurement.
Run its 94 inputs again with both the circuit order and within-pair
order reversed. Measure the fixed 50 separately, after the freeze.

If the two trials interact, test the combination under the same
rules. Check whether a further distinct provisional placement warrants
the additional work. Bound the shortlist explicitly and retain the
original at every decision. Keep the early common channel separate
until the conventional starts have each had a chance to settle.
Test the order of comparison and that rejection cannot lead to a loop.
For a larger adopted shortlist, update the T274 slow test's projection
count to the number of distinct guide slots plus the compact and
common-channel proposals. Keep all geometry and timing assertions.
Also report the energy change after excluding the two largest gains
from each incremental comparison. Never select from individual records.

Use a single common projection for the shortlist, including the
original and up to three different routed placements. Test whether
it helps to defer the secondary alignments until the leading guide
has been explored. Check the additional placement slots with synthetic
uncrossed but bent guides and duplicate placements. No additional
routing passes for the original placement generator. Keep evaluating
each complete drawing against the original under the existing rules.

## Main branch update during validation

Rebase the task onto `b1531221` and repeat acceptance. The 83 intervening
file changes are confined to `engines/netlist2schematic`. Verify that
the source and compiled JavaScript inputs of the V2 experiments remain
identical. Keep the original V2 baseline and the frozen splits. Repeat
the optional Python bridge checks on the updated engine as well.

## Eleventh PR review follow-up

Preserve the chosen three-guide search without further tuning. The
review of `32647d07` found two correctness gaps. Compare the actual
painted stroke when checking drafting captions, in addition to the
existing clipped centreline and junction dot checks. Use the same
derived hit test as `wireInkAt`. Cover solid stroke edges, raised
wire hops, rigid translations, regenerated branch IDs and a contact
moving on a previously touching net. Keep electrical contacts and
scoring unchanged. Include `packages/derived/src/wire-ink.ts` and
`packages/derived/src/label-clearance.ts` for a read-only view of
the bounds of the ink patches which pass that test. Retain the public
behaviour of the existing ID-only query.

Pass the cooperative stop into the structure comparison and recheck
the reserve between placement scores. Verify that a stopped baseline
scan cannot start another full placement scan, using a synthetic graph
and the real estimator. Rerun the acceptance checks. Separately check
the selected development build before the corrections and the output
of the corrected release on all inputs, including the two reserved
batches that have not yet been scored.

## Twelfth PR review follow-up

Check the two gaps on `6675db19` with synthetic drawings. Ordinary
whole-sheet placement can move independent drafting with the edge of
the circuit. Restore unowned ink to its position in the incumbent
when evaluating a topology alternative. Do this before accepting an
otherwise clear trial or moving device captions. Check the stationary
objects again at final replay and preserve ordinary sheet behaviour
outside this search. Refuse a trial if the restored ink is obstructed
or the repair would exceed the edit limit.

Use separate signal and power crossing limits on the emitted drawing
before it can take the single refinement slot, as well as in path
selection and final acceptance. Leave the shortlisted guides, restart
counts, scoring and budgets frozen. Repeat acceptance including the
independent checks and the two sealed batches. Compare with the
previous reviewed outputs for all inputs.

As a further check on the 50% time allowance, run the same
single-worker timing protocol on all 2,088 editor requests after the
94-case, reverse-order and fixed-50 measurements. Compare every edit,
status and score with the editor run. Use the same per-pair order as
the first run. Report elapsed time, median, P95 and the number over
1.5 times the original. Retain the original CPU and 94-case targets.
Run no other local planner during the timing sessions. Exclude sleep
interruptions by checking the system log and both clocks.

## Thirteenth PR review follow-up

Address the two comments on `d86e0422`. When a topology proposal
repairs a group or restores independent drafting, replace its R10
drafting warnings with the audit of the replay. Check again when the
finished candidate wins. Preserve unrelated diagnostics and the R150
exception for a device's authored overlap. Reuse the ownership rule
from follow-drafting-groups.ts. Include drafting-groups.ts and
routing-audit.ts for the shared lookup and warning formatter.

Keep a junction dot contact separate from a wire intersecting the
caption. Changing the number of incident routes without moving the dot
or touching the caption should be permitted by the contact check.
Retain the relative dot position, clipped path and painted ink checks.
Exercise actual transaction replay on synthetic drawings and check
cancellation between the new stages. Rerun acceptance unchanged.

Keep all search choices, scoring and data splits frozen. Report the
results after additionally removing cross-fold Gallery and SPICE
identifiers and their graph relatives. Repeat the external CircuitThink
check on all 100 unplaced netlists, without importing coordinates.
Treat previously opened groups as retests. A sleep affected the
additional full single-worker editor timing. Discard that partial
measurement and time all requests from the start on the revised head.

Independent of the replay examples, compare the warnings on all
returned plans with the geometry of the final drawings. On the
previous branch head 40 of the 295 accepted inputs with drafting
had an unreported intersection or a stale warning. The original V2
also disagreed on 27 drawings. Some skip the topology pass entirely.
Update plan-v2.ts to derive R10 drafting warnings at the common
native success boundary, including an ordinary winner retained after
optional search. Cover the public API with a synthetic diagram. Keep
all rejection, fallback, fixed placement and ranking rules unchanged.
The correction must leave accepted edits intact.

## Fourteenth PR review follow-up

Address the P2 on `00323b38`. A nonempty R150 owner map makes the
full routing audit scan route pairs again. For final R10 warnings
and the topology caption guard, read only drafting intersections.
Use one implementation in routing-audit.ts for the full and partial
audits. Share unfiltered contacts in a single planning scope, apply
owner exemptions per call and never retain an interrupted result.
Keep the route, pin, crossing and electrical checks in the full audit.
Keep the serialized audit and all diagnostics identical.

Cover the extra scan, contact identity, interrupted reads and owner
filtering in v2-topology.test.ts. Update the specification, the review
record and v2/topology-notes.ts. Repeat the local and corpus checks
with the same frozen builds for all control strategies. Check the
warning sequence on all five seeds and the editor-default requests.
Do not change the strategies, stops, limits or scores.

## Fifteenth PR review follow-up

Correct the two P2 findings on `b4cd77da`. In seat-labels.ts check
cancellation when ranking conflicts, scoring each seat, and accepting
members. Never start another group's clearance read once the reserve
is reached. Limit these checks to the existing cooperative callbacks.

In v2/topology-notes.ts use the derived electrical projection to
compare physical trees by their terminal sets, including separate
local supplies on a shared Base Net. Apply the same identity when
checking owners on a final replay and searching for a free caption
seat. Preserve the existing instance and pin keys. Recreated branches
and junctions on the same tree must be allowed. Keep distinct trees
separate when comparing both painted paths and junction dots. In
drafting-groups.ts retain the actual route or junction selected by the
existing geometric owner lookup. Allow the topology displacement
search to stay within that conductor. Keep ordinary ownership and V1
behaviour unchanged. The new dot contact reader in
packages/derived/src/label-clearance.ts may expose a contact endpoint
for this comparison. Keep the existing clearance API and drawing
format unchanged.

Add focused regressions to v2-topology.test.ts and
v2-topology-guards.test.ts, update the specification and repeat
the acceptance plan. Retain all budgets, frozen control sets,
quality decisions, corpus membership and timing limits. Check the
large-layout timing failure against the unchanged time limit,
including the reproducible layout, deterministic routing and CPU
cost of general workloads. Do not tune the layout to a fixture.

## Sixteenth PR review follow-up

On `cbd89ccf`, a clear conflict scan could be followed by a junction
dot scan and further objects in the same group after the reserve was
exhausted. Treat a stopped clearance check as an unusable seat. Share
the checks across group seating, individual drafting labels, drawing
edge repair and branch packing. Keep the original overlap exemption
for conflicts with the owner only. A dot remains an obstacle.

Update drafting-groups.ts, follow-drafting-groups.ts,
follow-drafting-labels.ts, clear-drafting-edges.ts and
v2/branch-packing.ts. Check the equivalent boundaries in
drawing-labels.ts and v2/marker-polish.ts, including interruption
before the next visible annotation. Inspect the optional trial paths
in caption-lines.ts, clear-struck-labels.ts, separate-labels.ts,
net-label-seat.ts, v2/label-repair.ts and v2/topology-captions.ts for
the same unbounded or repeated reads. Keep interrupted readings out
of memoized comparisons. These paths are in packages/auto-layout/src.
Update the V2 specification and v2-topology-guards.test.ts. Verify
with synthetic groups, real contact queries, and replay. Run the
existing full acceptance, independent and timing checks on the
resulting build. Keep scoring, search choices, existing time limits,
untimed results and the selection protocol unchanged.

## Seventeenth PR review follow-up

Apply the 512-segment cap to each proposal before connecting the
rerouted trees or starting pairwise measurement. Check the total
across all trees, counting all unchanged branches. Continue to
admit exactly 512 segments. Keep the common eligibility rules in
topology-graph.ts and apply them in topology-search.ts. Check the
route, junction and drafting comparison limits at trial emission and
after finishing as well as on the incumbent in topology.ts. A trial
outside the limits cannot win a refinement slot. In label-repair.ts,
check the reserve between reading a port label's clearance and reading
its net ownership. All four files are in packages/auto-layout/src/v2.

Document the boundaries in docs/specs/auto-layout.md. Exercise both
sides of the cap and cancellation during a successful clearance
query in v2-topology.test.ts and v2-topology-guards.test.ts. Run the
same validation protocol, including the ablations with matching
review checks. Keep the search, budgets, scoring, baseline and all
corpus splits frozen. Check for any change in untimed results.

## Eighteenth PR review follow-up

Resolve the two P2 findings on `1a350631` in
packages/auto-layout/src. In v2/topology-notes.ts, check the reserve
after processing the previous ink or dot contacts and before the next
clearance query. Cover processing inside a group and repeated contact
reads in the seat search as well as on replay. In net-label-seat.ts,
guard the Base Net and Logical Net pin scans separately in both source
and trial drawings. Check before starting a new ownership, membership
or clearance read. Keep the first matching pin and the same fallback
order. Check the corresponding conductor search in clear-struck-labels.ts
and the measured power label in v2/label-repair.ts.

Extend v2-topology-guards.test.ts with synthetic interrupted queries
and an uninterrupted retry. Share the original net-label fixture with
its existing test while retaining its assertions. Update the reserve
contract and review record. No changes to the search choices, energy,
acceptance cohorts or time limits. Repeat the full checks on the new
build, including the existing independent timing and quality protocol.

## Nineteenth PR review follow-up

Resolve the P2 and P3 findings on `a6205d8f`. In packages/auto-layout/src,
keep the public Gate 0 API and report unchanged. Share the implementation
with an interruptible internal check in v2/energy.ts that returns no
report on abort. Check between the source and candidate physical and
logical partitions (including transaction.ts), definition signatures
(v2/energy-helpers.ts), label ownership and ERC reads. Check between
visual, routing, contact and wire-pair scans (v2/energy-symbol-ink.ts).
Do not cache partial data. Route the existing reserve through emission,
marker polish, caption replay and drawing guards in v2/label-and-emit.ts,
v2/marker-polish.ts, v2/topology-notes.ts and drawing-guards.ts.
Untimed validation must keep all its checks, reasons and ordering.

In v2/plan-v2.ts deliver the same lightweight drafting warnings on a
valid empty or single-instance sheet as on other native V2 drawings.
Keep the no-op edit list empty and the R150 owner exemption intact.
Document both contracts in docs/specs/auto-layout.md. Add synthetic
regressions in test/v2-topology{,-guards}.test.ts. Adjust the three
existing internal Gate 0 spies there and in test/signal-tracks.test.ts
to track the interruptible call, preserving their assertions.

Check the interrupted, uninterrupted and retry paths. Rerun the
signal-track suite and all existing acceptance commands, controlled
comparisons and timing on the updated build. Keep the search policy,
energy, baseline, splits and limits frozen. Report the contribution of
each start on the same source-isolated groups as an additional check,
without using those results to select the strategy.

## Twentieth PR review follow-up

Resolve the P2 findings on `fe98335d` without changing any search
choices, size thresholds or time limits. In packages/auto-layout/src/v2
share the existing comparison predicate between topology.ts and
topology-graph.ts. Apply it to optional trials from the first routed
preview through the final replay, before auditing a repaired route,
before and after marker polishing and on replayed caption repairs
(label-and-emit.ts, marker-polish.ts, topology-notes.ts). Keep normal
emission and public validation available for large drawings.

In src/channel-compaction.ts and src/v2/branch-packing.ts check the
reserve while building label spans and between paired anchor and
ink measurements. Avoid starting more groups or another axis on
interruption. Add regressions in test/v2-topology{,-guards}.test.ts
that exercise the real emitter, as well as the earlier tests of the
selection boundary. Update the specification and review record.
Use the same acceptance commands and verification protocol. Include
all shared size checks in both arms of the ablations. Keep the
choice of placement strategy, source groups and baseline fixed.

## Twenty-first PR review follow-up

Address the three P2 issues on `64b679cf`. Pass the existing topology
replay size predicate down to nested validations. In
packages/auto-layout/src use a shared predicate type in transaction.ts.
Pass it from v2/label-and-emit.ts into the private body-lead pass in
route.ts. Pass it from v2/plan-v2.ts through signal-tracks.ts to the
local and source replays and through the other geometry-changing
passes in channel-compaction.ts, leading-edge.ts and v2/branch-packing.ts.
Check before auditing proposals and replays. An oversized candidate
cannot displace the accepted drawing. Keep the limits off ordinary
refinement, V1 and public wire routing.

In routing-audit.ts check the time between objects and before
switching from instance to route contacts during interruptible
drafting checks. Keep incomplete contact lists out of the planning
memo and keep public routing audits complete. Update the specification
and review record. Add tests in test/signal-tracks.test.ts and
test/v2-topology{,-guards}.test.ts for size guards on both replays
and body repairs and for contact interruption, retry and reuse.
Repeat the existing acceptance and control checks. Keep the search,
public scoring and validation, cohorts and budgets fixed.

## Twenty-second PR review follow-up

Resolve the two P2 findings on `de5cf6a3`. Check the trial reserve in
packages/auto-layout/src/drafting-groups.ts while finding a caption's
owner and following the same tree on another drawing. Stop before
another route, projection or geometry query. Do not treat a partial
search as an unowned group. In net-label-seat.ts stop between route
lookups while remapping an anchor, including when the drawn leg
changes at normalization. Pass the same predicate from the other
writer call in clear-struck-labels.ts. Keep untimed order and results.

Update the specification and review evidence. Exercise cancellation
and uninterrupted retries of both searches in v2-topology-guards.test.ts.
Repeat the same acceptance and comparison commands. Do not change
placement proposals, scoring, cohorts, limits, timeouts or CI.

## Twenty-third PR review follow-up

Resolve three P2 findings on `8df345da`. In packages/auto-layout/src
use the replay's physical components for local marker membership in
v2/topology-graph.ts. A different guide may supply stable ordering
but must not join two independent trees or decide which host belongs
to a marker. Pass the reconstructed clusters through v2/topology-search.ts
for structure checks, proxy costs and emission. Preserve the previous
search budget, ordering of unchanged trees, scoring, safety checks and
refusal of unsupported drawings.

Pass the reserve from v2/topology.ts to feedback reconstruction.
Stop before a new route read, before physical projection and before
graph connection. In drawing-labels.ts check the reserve during
caption grouping and before returning guides. Use the interruptible
path from v2/topology-captions.ts, caption-lines.ts and
clear-struck-labels.ts. Complete untimed grouping as before.

Add crossed marker assignment, replay cancellation, retry and caption
measurement tests in v2-topology{,-guards}.test.ts. Update the
specification and review record. Repeat full acceptance. Apply the
same correctness fixes to all comparison builds, keeping the frozen
search schedules and the same input cohorts.

## Twenty-fourth PR review follow-up

Resolve the two P2 findings on `511c1813`. In packages/auto-layout/src
use auditDrafting for contact-only reads in follow-drafting-labels.ts
and clear-drafting-edges.ts. Pass the reserve through these queries.
Do not publish partial diagnostics or edits. Check before starting
another object or wire lookup. Keep full audit and scoring calls where
electrical, routing or calibrated metrics are actually needed.

In v2/topology.ts keep both strict comparisons and all drawing guards
against the same original drawing. Among eligible results rank by total
energy and use the existing ordered comparison to break a total tie.
Keep the search schedule, early cuts, scoring formula and evaluation
cohorts fixed. Update docs/specs/auto-layout.md and review evidence.

Test both trial orders and cancellation of a moved caption with retry
in v2-topology{,-guards}.test.ts. Rerun the existing full verification.
Apply the same winner selection rule to every comparison arm.

## Twenty-fifth PR review follow-up

For `902bf460`, keep the direct winning verified layout and the single
refinement choice consistent in packages/auto-layout/src/v2/topology.ts.
Let the direct winner determine the verified finalist, including ties in
total energy. Use the same comparison on estimates only while there is
no verified winner. Retain the existing admission checks, trial budgets
and one refinement slot. Extend the two-order tests through refinement
in test/v2-topology.test.ts while keeping the cancellation checks.

The second finding describes an unreachable branch. Both V2 arguments
to repairBulkContactRoutes are the same replay, so every id is present
on both sides. Remove this redundant comparison in v2/label-and-emit.ts,
explain why, and test the absence of repairs for identical documents
and the absence of this comparison in the V2 emitter. Keep V1, the
separate visible lead pass and electrical validation unchanged.
Update the specification and review evidence. Run the existing full
acceptance including the same final selection in every control arm.

## Twenty-sixth PR review follow-up

Handle the two reserve findings on `575e2ff1`. In
packages/auto-layout/src/drafting-interface.ts check for interruption
during source and trial endpoint collection. Count resolved endpoints
once per drawing and share a net's terminal signature within that
drawing only. Index the drawing's instances and junctions so a
segmented wire does not require a full junction scan per endpoint.
Stop during indexing and discard the partial index. Keep the open-end
count, net identity, position tolerance and frame attachment rules
unchanged.

In drawing-labels.ts stop between binding resolution, collecting the
conductor's terminals and measuring ink. Check between terminal reads
in net-label-seat.ts and guard the related lookups in
clear-struck-labels.ts. Do not commit a partial answer or reuse one.
Add cancellation and retry tests for both drawings and readings in
test/v2-topology-guards.test.ts. Update the specification and review
record. Repeat the existing acceptance. Preserve the frozen search,
scoring, selection, cohorts and deadlines.

## Twenty-seventh PR review follow-up

Handle the two P2 reserve findings on `52cfaaf4`. In
packages/auto-layout/src/v2/topology-notes.ts stop after physical
projection and during construction of the terminal, component, route
and junction indexes. Publish a planning cache entry only after the
entire index has been read. Do not change how trees are identified,
including separate branches on the same Base Net. Recheck when moving
from the bounds of visible instances to collecting wire contacts.

In v2/topology-captions.ts check the reserve between measuring the
caption margin and querying the painted path to its owner. Check the
same transition in caption-lines.ts and clear-struck-labels.ts. Keep
the ordinary untimed behaviour and the existing clearance thresholds.
Add interrupted read and retry coverage in test/v2-topology-guards.test.ts
and update the specification and review evidence. Keep the same scoring,
proposals, budgets, search schedule, CI and cohorts. Rerun acceptance.

## Twenty-eighth PR review follow-up

Address the P2 finding on `6083381b`. In packages/auto-layout/src
make the planner's full auditWithPairs path in routing-audit.ts
interruptible. Pass the reserve into the shared drafting contact
scan and stop before a pin or route check when it returns no result.
Check during route, pin and pair collection. Keep only complete results
in both planning caches and preserve caller-specific exemptions. Keep
the public auditRouting arguments and report unchanged.

Use the interruptible path for both documents in follow-drafting-groups.ts
and for direct audits in the same optional emitter and refinement path
in v2/label-and-emit.ts, v2/marker-polish.ts, route.ts (body leads),
signal-tracks.ts, channel-compaction.ts and leading-edge.ts. Leave the
public score, verification and completed output rules intact. Keep
the frozen schedules, budgets, acceptance groups and test limits.

Test both cache orders, stops during a full audit, retry and propagation
in test/v2-topology{,-guards}.test.ts. Point the existing body lead
spies at the planner's new call without changing the assertions. Update
the specification and review record. Repeat full acceptance.

## Twenty-ninth PR review follow-up

Resolve the two P2 findings on `a53020d5`. In
packages/auto-layout/src/seat-labels.ts measure a member only once
per group score. Use the same ink bounds for the individual and
pairwise checks. Check for interruption when reading locked and
multi-row positions and comparing pairs. Preserve candidate order,
conflict counts and the distance tie-break.

In label-ownership.ts give Gate 0 an interruptible version of the
existing ownership read, including the read model and the individual
label measurements. In v2/energy.ts propagate the trial stop on both
documents and discard any incomplete read without a verdict. Keep
public Gate 0 and untimed label results complete.

Add interrupted, repeated and measurement-count coverage in
test/v2-topology-guards.test.ts. Update the specification and review
record. Repeat full acceptance with the same settings, cohorts and
search schedule. Keep V1 output, diagnostics and scores unchanged.

## Thirtieth PR review follow-up

Address the remaining eager Gate 0 scan on `205f6bb8`. In
packages/auto-layout/src/label-ownership.ts separate the narrow
read used to flag net and power labels from the full clearance
context used to move them. Reuse the existing logical nets, routing,
visibility rule, style and annotation presentation. Check the
reserve between these reads. Keep the public flag list and complete
Gate 0 report. Preserve the planner's full context for arranging labels.

In test/v2-topology-guards.test.ts move the existing stop probes to
the actual routing and annotation presentation calls, retaining the
pin, retry and public validation assertions. Cover visibility on both
documents, hidden labels and unrelated captions. Check that a flag
scan never creates a clearance index. Update the specification and
review log. Repeat acceptance without changing thresholds, timing
or the evaluation protocol.

## Thirty-first PR review follow-up

Check the topology reserve between projections on one authored
route in `packages/auto-layout/src/follow-drafting-labels.ts`.
A free caption within reach of any wire must not follow a device.
The position of the nearest segment is irrelevant. Stop on the
first hit using the existing projection and reach. Preserve the
untimed decision. Cover first and last hits, interruption on one
polyline and a complete retry. Validate on synthetic route geometry
and on existing drawings before running the full protocol.

## Thirty-second PR review follow-up

In `src/label-ownership.ts` share the interruptible feature reader
between reports and repairs. In `src/v2/label-repair.ts`,
`src/net-label-seat.ts`, `src/caption-lines.ts` and
`src/clear-struck-labels.ts` pass the existing stop predicate
through source and replay ownership. Only the seating side needs
a full clearance context. Exercise both sides with real labels in
`test/v2-topology-guards.test.ts`. Keep the existing assertion that
interruption after the source read never starts the trial read.

In `src/v2/plan-v2.ts` pair the first required valid drawing with
complete R10 diagnostics before optional work on a timed sheet.
Keep a completed pair across optional rounds. Discard incomplete
diagnostics and the corresponding trial on interruption. Test abort,
deadline, replay and retry in `test/v2-topology.test.ts`. All
paths above are relative to `packages/auto-layout`. Update the
specification and review record. Repeat full acceptance without
changing placement, scoring, budgets, time limits or cohort membership.

## Thirty-third PR review follow-up

In `packages/auto-layout/src/v2/plan-v2.ts`, retain any completed
reroute and its R10 warnings before branch packing, including
equivalent boundaries when packing matched modules. Cover a
cancellation in the following phase with a real transaction and
independently checked warnings. In `src/v2/energy-symbol-ink.ts`
check the existing trial stop predicate while comparing two
polylines. Verify interruption on both axes of the nested scan,
full overlap counts and clean retries. Use the two existing
topology test files, update the specification and record results.
Keep untimed checks, scoring, search policy, deadlines, timeouts
and evaluation inputs unchanged. Repeat full verification.

## Thirty-fourth PR review follow-up

In `packages/auto-layout/src/routing-audit.ts`, interrupt a full
trial audit between comparisons within long routes, including
the bounds prefilter and overlap resolution. Never cache a
partial audit. In `src/v2/{topology,plan-v2,route-span,branch-packing}.ts`
pass a delivery callback to searches selecting a complete replacement
for the incumbent. Save a candidate and its own R10 warnings once
selected, before a later optional trial can abort. Keep edits from
nested refinement private until the outer search accepts them.
Cover both findings in the existing topology suites. Update the
layout specification and record results. Recheck the frozen
controls, complete acceptance, independent inputs and timing.
Keep scoring, candidate order, limits, V1 and existing tests intact.

## Thirty-fifth PR review follow-up

In `packages/auto-layout/src/v2/plan-v2.ts` and `src/signal-tracks.ts`,
retain a verified signal slide before continuing work on a timed
incumbent with drafting. Check the transitions to caption refinement
for the same issue. Keep all inner trial edits private until the
outer comparison accepts the drawing. Cover acceptance, interruption
and trial isolation in `test/signal-tracks.test.ts` and
`test/v2-topology.test.ts`. Document the delivery rule and record
verification in this task. Repeat the frozen controls, independent
checks, full corpus and timing. Keep scheduling, budgets, V1,
scoring, fixtures and test limits unchanged.

Also close the equivalent gap in `src/v2/post-route-refine.ts`.
A three-component circuit shows that cancellation after an accepted
move can lose the lower-energy drawing. Pass the result to timed
delivery only after the outer clearance check for locked drafting.
Test both a real improvement and a conflicting provisional result.
Keep the default post-route search and the LLM entry point unchanged.
