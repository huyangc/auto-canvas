# T265 — Improve signal paths and caption clarity

- Branch: `codex/T265-drawing-clarity`
- Base: `codex/T263-stage-axes` at `8ccdef6d` (PR #262)
- Worktree: `~/.codex/worktrees/T265-clarity/auto-canvas`
- Status: approved
- Plan review: checked both public planners, transaction replay, the routing ADR,
  R10, R15a, R87, R149, R165 and R181 against the request for continued
  improvement across the full collection.

## Goal

Make real schematics easier to trace. Remove redundant bends and empty space
without scattering device rows or crowding neighbours. Keep visible names
clear of conductors and next to the part or physical connection they identify.
Use the same decisions on unfamiliar inputs. Measure successes, ties,
regressions, refusals and fallback on the entire collection.

## Context

At the base commit, `packages/auto-layout/src/signal-tracks.ts:29` accepts
R181 track slides and shared stubs. The solo proposals keep the bend count.
Both engines already replay whole transactions. Their last selected drawing
can still have a long staircase, a sideways pin entrance or a caption with a
wire through it. In `packages/auto-layout/src/net-label-seat.ts:159`, R15a
leaves correctly owned labels alone. A conductor can pass through the text
of its own name. The writer at line 230 maps a seat to the leg that holds its
point before a transaction rejoins the Net. That leg can use a junction
which no longer exists on the finished drawing.

## Scope

- `packages/auto-layout/src/{auto-layout,rule-trace,signal-tracks,shared-track,units,net-label-seat,place-markers}.ts`
  and new private modules for candidate generation, compaction and checks.
- `packages/auto-layout/src/v2/{plan-v2,motif-poses}.ts` and the equivalent computation
  changes in `v2/{energy-wire-merge,energy-helpers,energy-phase}.ts`.
- `packages/auto-layout/test/{drawing-clarity,v2-energy,v2-cell-pin-legibility}.test.ts`,
  `docs/specs/auto-layout.md` and this task directory.
- The independent review of PR #267 found an ink check missing the
  optional crossing arches. Share the existing arc selection in
  `packages/derived/src/{index,wire-hops,label-clearance}.ts` and consume it
  in `packages/render-svg/src/wire-hops.ts`. Preserve the exact SVG,
  hit testing, scoring and connectivity. Keep the public planner API.
  The same review found that deterministic placements in step 6 also
  reduced negotiated routing effort. Pass the caller's options to the
  router. Add crossing and recovery tests, including an opt-in hop
  replay since no primary input requests arcs. The new four-stage
  crossing test took 5.24 seconds in GitHub Actions. Run that test
  with the same 30-second limit as the other full planner checks
  in this file. Keep all geometry assertions and existing tests.
  A second review found false hits just past butt caps, sightlines
  through the displayed arches and short labels touching the stroke
  edge only. In the same three packages share the conductor paint
  geometry in derived (wire-ink, wire-hops and wire-stroke), use it
  from render-svg (render and route-render) and auto-layout. Include
  dashes, joins, arcs and marker widths in the audit. Preserve the
  original centreline diagnostics and never treat a near miss as an
  improvement on a tie. Exercise hits, gaps and the short-leg fallback
  on independent fixtures before repeating the paired measurements.

Keep the public options, result shape, score weights, budgets for search,
model, schema, dependencies, editor defaults, manual editing, Algorithm B
and existing assertions. Keep private drawings, individual measurements
and replay tools local. No API-key jobs.

## Steps

1. Rebuild and hash the inputs. Use real symbols, the editor's search
   settings and `executeTransaction` to establish each delivered drawing.
   Review examples across sources. Never branch on the dataset, split,
   case identifier, part reference or title.
2. In `signal-tracks.ts` finish the selected drawing in both engines.
   Compact empty channels with a monotone coordinate map (R183). Try
   orthogonal shortcuts, three-arm medians, moving a tap along an existing
   arm and translating coupled devices and tracks together (R182). Carry
   recognized groups, placement units, attachments and tails. Preserve
   rows and columns across port styles, MOS polarities and power symbols.
   Budget each pass and stop between expensive checks.
   The full editor and corpus tests exposed differences with an omitted
   search budget, stale v1 port seats and repeated position edits. Apply
   final checks to the implicit budget as well. Preserve R26 pin labels
   and reproducible R146 seats, including after a host moves. Remove
   round trips only if the complete replay is unchanged. Keep the existing
   corpus and editor assertions. Use a synthetic RC ladder to test both
   adopted passes and a feedback circuit to exercise the new guards.
   Membership in R146's candidate set proved expensive on many-port
   drawings. In place-markers.ts reuse host geometry for a single
   drawing, and filter by the requested position before clearance checks.
   Stop on a verified local match before computing edge placements.
   Compare the answers against full enumeration for all signal ports.
   Test both local and edge seats around a blocked straight join.
   Also run both public planners with the search argument omitted.
3. Audit each normalized replay for unchanged connectivity, safe geometry,
   readable RC branches, centred T junctions, pin escapes, short gaps and
   actual changes in the visible ink. Preserve locks, drafting and authored
   constraints. Require both an ordered and an additive Energy v2 gain, with
   no increase in absolute defects or length. Record ratio changes separately.
4. In R184 check text against full stroke widths. Keep the same physical
   piece and binding. Recover the pre-join leg, including its missing
   junction when necessary. Keep existing leg identities on redrawn
   branches. For long names that cannot fit horizontally, try a turned
   seat on the same leg. Protect clear baselines, the nearest owner
   and the line of sight to that owner. Prioritize clearing direct strikes.
   At identical energy require an independently verifiable repair of
   ownership, stroke contact, separation by a wire or an ambiguous caption.
   Report these separately. Exclude ambiguous source names and selectors.
   The renderer also exposed free drafting captions touching the edge of a
   wire after placement. For a single unlocked caption with a new stroke
   contact, try a shift of at most half a grid. Keep the anchor kind, the
   nearest routed Net, R150 groups and authored overlaps. Require an exact
   energy tie, no increase in the calibrated score and full replay.
   Cover this in the same tests and in a separate drafting ink audit.
5. Profile dense drawings. Use exact bounded integer arithmetic for ordinary
   points, retaining the existing path for fractional and large coordinates.
   Reuse a collator, per-projection terminal indexes and per-plan snapshots.
   Compare both scorers and integrity checks on identical inputs.
6. Supplementary tests found a second source of overlapping text inside
   hierarchical symbols. In v2, when both the preferred poses and any
   legacy fallback fail to deliver, allow one recovery using the measured
   pin names. Exclude unreadable rotations before applying rail preferences.
   Keep working legacy drawings. Use only deterministic seeds, no extra
   annealing. Respect a stop, fixed geometry, quick mode and other refusals.
   Keep original errors unless the alternate passes the normal checks.
   Test this on independent imported subcircuits and the full hierarchy.
   The per-instance style audit found a mismatch for cells pasted between
   drawings. Measure names with the retained object style, test both
   larger and smaller host fonts, and repeat the paired comparisons.
   Also check fresh SPICE topologies generated independently of the corpus.
7. Repeat the full comparison on seeds 1 and 42. Inspect individual failures
   and changed SVGs. Keep the independent checks, paired CSV, aggregate JSON
   and offline viewer with the local results. Include experiments discarded
   because they trade clearance for alignment or allow ambiguous contacts.

8. Independent follow-up on the paired outputs identified space that could
   not close when the moving group defined the left or upper extent.
   Try a bounded R185 pass after the caption repairs using R182 proposals.
   Compensate a leading slide with an integer translation of the plan.
   Require the exact original top-left anchor, no growth on either axis,
   all geometry protections, no loss of caption baselines and full replay.
   Skip manual or fixed geometry, free text and drafting. Add private
   leading-edge.ts if needed. Test both axes, stops and rule ablation.
   The repeated-layout and intermediate transaction tests exposed an
   early translation of label fallbacks. Preserve R2 and apply the
   displacement only after the specific owner moves. Check all fallback
   coordinates after replay. With pre-existing groups, permit only exact
   restoration of the source instance placements. Repeat the paired
   comparison with the corrected ink tests.

9. Single-caption probes on the two full primary runs found shared
   text lines that could move safely only as a group. After R185 try
   one common translation along the shared coordinate of a row or
   column (R186). Require a clear view, an unambiguous owner, preserved
   port sides and existing guides for every member. Keep the finished
   drawing and the full energy identical apart from the caption anchors,
   and require no increase in calibrated score. Exclude grouped,
   locked and already struck captions. Use a bounded search, independent
   ablation and an additional source replay. Check both axes and a held
   member. Repeat the full comparisons. Check empty ink bounds as well.

10. Long channels can remain between very short leads. Moving just
    one device trades wire length with the next lead. Build a directed
    graph on the independent R182 movements and let the other end of
    a short lead follow a slide (R187). Carry all transitively affected
    axes as a single proposal. Bound the traversal, require two grid
    steps on shortened leads and keep R185's replay, origin, caption,
    grouping, clearance and energy guards. Keep every single-device
    proposal. On both primary runs, the first three
    slides accounted for most of the measured savings. Rebuild on
    each accepted move. A separate repeat of the leading-edge step
    also saved length on both input groups. Allow each of R185 and
    R187 up to three slides before R186. Share each rule's probe and
    replay limits across its slides. Cover
    both directions, longer chains, locking, cancellation, edit limits
    and ablation. Update aligned-moves.ts, drawing-candidates.ts,
    leading-edge.ts, signal-tracks.ts and rule-trace.ts in the same
    scope. Check the proposal in isolation and on all input groups.

11. Checking every replay against the PR base exposed stale fallback
    coordinates after channel compression. Use a common edit translation
    and anchor check in channel-compaction.ts and leading-edge.ts for
    R183, R185 and R187. Translate a fallback with its target and only
    after the relevant placement. Preserve existing offsets, label
    identities, leg parameters and cleanup edits. Audit all object and
    route anchors, including labels that remain readable while attached.
    Add separate route and object regressions to the drawing tests and
    record the rule in the specification.

12. The full editor regression for a matched RC reference failed
    even though both private RC traces retained their spacing and
    bends. Disabling R187 restored the original offset. A short lead
    was pulling the common feed and its port without the two branches.
    Treat parallel straight series RC branches and their shared signal
    hosts as a placement unit in aligned-moves.ts. Use the same protection
    for channel cuts and axis slides. Do not bind other loads on a
    supply rail. Test an independent shared feed and an ordinary short
    chain, keep the editor assertion and run all paired comparisons again.
    Also reapply both planners to the same delivered schematics.

13. Replaying the existing slow differential tests exposed a common
    axis lost by a coupled slide. The original and renamed inputs failed
    alike. A separate scan of the two full runs also found broken port
    pairs and displaced devices in electrically reflected groups. Preserve
    each detected pair, the shared axis, centre devices and port departures
    in all geometry changes after R181. Keep balanced shortening and common
    translations available. Reuse the R170 axes and port directions from
    netlist-port-symmetry.ts, netlist-port-sides.ts and port-convention.ts.
    Keep the R170 selection rules intact. Implement the check through
    drawing-guards.ts and drawing-ports.ts. Test both axes, partially
    aligned ports and components with no port. Keep the existing two
    permutations. Re-measure the offsets per pair throughout the dataset.

14. Resolve the third review on displayed sightlines and intersecting
    guides. Distinguish the painted spans of a dotted or dashed conductor
    from gaps. Carry the phase through elbows and hop arcs in either
    direction. Check both roots of a sightline through a hop. Keep the
    electrical centreline diagnostic, the SVG, and the separate spacing
    check unchanged. Verify the corner of an L of captions on replay,
    including a fixed caption on the crossing guide. Preserve the
    coordinate and local offset along that guide. Cover both axes.
    Repeat the full paired experiments and independent SVG checks.

15. Test the remaining blocked channels against all successful
    layouts. Compare extra two-elbow replacements and inward shifts
    with rebuilding R182 proposals once the later passes have finished.
    The latter reached more drawings across all three primary sources.
    Some early candidates are no longer blocked by a caption or a
    neighbouring branch. Add a bounded final sweep (R188) only if the
    drawing has changed since entry to R182. Reuse its transaction
    and geometry checks. Preserve device extents, annotation fallback
    displacements, usable port seats and calibrated score. Limit the
    extra work to a single list and at most three accepted proposals.
    Cover a blocked channel, an exhausted first sweep, ablation,
    the edit limit and a stop. Repeat all paired checks and compare
    to the previous snapshot, keeping the two baselines distinct.

16. Address the fourth review before merge. Check the whole port pose
    as well as the point. Use the nearest axis-wise distance to diagonal
    segments. Preserve exact parameters on unchanged route legs and tolerate
    only roundoff when replaying a remapped label. Keep the legacy strike
    diagnostic separate from painted contact when protecting owner margins
    and sightlines. Add independent regressions and repeat the full corpus
    comparison on both seeds.

17. Check the two remaining paint cases from review. Apply the same
    actual-contact rule to a clipped stroke edge in candidate selection
    and after replay. Count collinear intersections on painted intervals
    along the open caption sightline. Preserve the electrical centreline
    diagnostic and test both directions and open endpoints.

18. Return the best passing hierarchical pin-name recovery directly after
    ranking. Do not spend additional post-route trials on that path.
    Confirm each seed keeps its normal routing effort. For R184 include
    the original attachment when testing a turned long Net name. Test
    the resulting edits, placement, clearance and connectivity.

19. Preserve exact endpoint parameters as well as interior parameters on
    unchanged, nondegenerate legs. Do not infer an endpoint when remapping
    a different leg. Stop hierarchical recovery between emissions and
    before scoring if the caller cancels or the deadline expires.

## Acceptance

```sh
pnpm --filter @icm/auto-layout... --filter @icm/render-svg... --filter @icm/spice... build
pnpm test:local packages/auto-layout/test packages/derived/src packages/netlist2schematic-bridge/test --maxWorkers=4
pnpm test:local packages/render-svg/src --maxWorkers=4
pnpm test:local apps/editor/src/features/auto-layout/matched-rc-layout.test.ts --maxWorkers=1
pnpm test:slow --maxWorkers=3
pnpm typecheck
pnpm lint
pnpm deadcode
pnpm format:check
pnpm docs:check
node scripts/auto-layout-eval-v2.mjs --out tmp/T265-eval
```

- Require passing regressions on small independent circuits, unchanged
  held-out checks, no new delivery or integrity failures, and exact energy
  and Gate 0 agreement when the two versions score the same drawing.
- Compare v1 and v2 on all 1,224 primary inputs and v2 with two evaluations
  on all 864 flat CircuitGenome inputs. Keep the groups separate.
  Independently exercise subcells, archived variants and hierarchical inputs.
  Count a recovered v2 delivery through v1 as a fallback.
- Post independent review and local slow-suite evidence for the PR head.
