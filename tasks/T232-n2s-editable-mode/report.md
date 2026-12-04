# T232 report — round 3

## Summary

Both RC drafts retain separate ground conductors in the same Logical Net. Their only remaining flightlines are C1.1 to R1.2 and R1.1 to V1.+. The bridge validates every source pin's Logical Net membership after reopening the project and continues to reject a saved Base Net that mixes pins from different source Base Nets.

## Steps

| Step | Status | Evidence |
| --- | --- | --- |
| 1–3. Sidecar, Python tests and candidate selection | Done | The three sidecar diffs are below. Atomic checkpoint selection passed the bridge and Python tests. |
| 4–6. Native plan, apply and worker | Done | The draft planner skips joins between marked components. The worker applies the membership edits in one transaction, then checks the saved project. Legacy plans use the same derivation. |
| 7–8. Supervisor and CLI | Done | The editable end-to-end and cancellation tests passed. All five default CLI fixture layouts matched the golden projects and SVGs. |
| 9. Draft fixtures and parity | Done | Both draft fixtures passed exact join, serialized plan parity, electrical graph, Logical Net membership and signal progress checks. The wired fixture has five source routes and one junction. |
| 10. End to end | Done | All ten slow tests passed. |
| 11. Corpus | Measured | Fresh complete, legacy editable and adaptive editable runs are compared below. The counts and ID lists are in [editable.json](stats/editable.json). |

## Review findings addressed

1. **Marker joins.** The planner identifies the routed components that contain the net's markers. In deterministic terminal order, it joins each unmarked component to the first marked component. On a net without markers, the first component anchors the joins. Removing the explicit ground join alone still left both RC ground pins in one saved Base Net. The edit engine had preserved their source membership as existing unrouted intent. Apply now uses typed `disconnect_endpoint` edits to release source pins on the other marked components after removal of the old route geometry. The new planned wires attach those pins to their own marker conductors in the same transaction. The edit limit includes these releases.
2. **Authored divisions.** For a draft, the validator resolves the saved document's Logical Nets once and checks that every terminal of a source Base Net belongs to a single saved Logical Net. It also checks each saved Base Net for pins from multiple source Base Nets. The named ground split passes. The unnamed signal split and the mixed-conductor pin swap are refused.
3. **Regression coverage.** Before the fix, both RC fixtures emitted the extra C1.2 to V1.- join and the validator refused a valid split ground. All three assertions failed. The fixture tests now check both complete join records in order, separate saved Base Nets for C1.2 and V1.- within the same Logical Net, and one remaining connection on each of the two signals. A focused test also covers an unmarked pin that sorts before the marked components.

## Acceptance results

Commands ran from the worktree root. The Python commands used this interpreter. The gallery array holds the shared input arguments.

```bash
export AUTO_CANVAS_N2S_PYTHON=/private/tmp/claude-501/s/931121252636/scratchpad/n2s/.venv/bin/python
gallery=(--input-dir tmp/inputs/gallery/projects --catalog tmp/inputs/gallery/catalog.json)
adapter=tmp/lead-adapter/integrations/auto_canvas_huyangc
```

```text
pnpm --filter @icm/netlist2schematic-bridge... build → 0
pnpm vitest run packages/netlist2schematic-bridge → 0, 79 passed
pnpm vitest run --mode slow --project slow packages/netlist2schematic-bridge/test → 0, 10 passed
pnpm engines:n2s:test → 0, 2,714 engine tests with the two known failures/errors and 15 skips. All 21 bridge Python tests passed.
node scripts/netlist2schematic-parity.mjs --adapter "$adapter" && git status --short packages/netlist2schematic-bridge/test → 0, all ten draft fixture files retained their SHA-256. Existing complete fixtures had no changes.
for f in engine_runner candidate_schedule drafts; do diff -u "$adapter/$f.py" "packages/netlist2schematic-bridge/python/$f.py"; done → 1, 0, 1 respectively. The import and sys.path differences are reproduced below.
diff "$adapter/engine_export.py" packages/netlist2schematic-bridge/python/engine_export.py → 0, empty
pnpm engines:vendor:check → 0, 593 files
pnpm format:check && pnpm docs:check && pnpm lint && pnpm deadcode && pnpm typecheck → 0
pnpm test:local → 1 with sandbox loopback restrictions (EPERM). With loopback access it exited 0, 10,569 passed and 7 skipped.
```

The default layout CLI reproduced the five complete fixture projects and SVGs byte for byte. Replaying the 379 saved T231 wire plans reproduced all native plans and all 333 successful projects, SVGs and native validation reports byte for byte.

The original `ajwgak3wbv` draft had **11 joins before and 11 after** the fix. Each marker belongs to a different source Base Net, so there is no pair of supply markers to separate on any one net. The saved round 1 plan published a project and SVG with seven remaining signal connections. The two RC fixtures each went from three joins to two. The editor's `deriveImportedRoutingGuidance` returned one guide for each signal on both reopened RC drawings.

The saved `sda9kxhddy` plan failed with `NATIVE_SIGNAL_LOOP_ADDED` and published neither output. The lead accepted this refusal and deferred marker seating. In the earlier gallery measurement, `4fb59zv76m` selected a complete engine plan and failed electrical equivalence, matching the T231 refusal.

The direct oracle command below also reproduced the RC fixture's native-plan SHA-256 from the default CLI placement.

```bash
"$AUTO_CANVAS_N2S_PYTHON" -B scripts/netlist2schematic-oracle/make-draft-fixture.py \
  --adapter tmp/lead-adapter/integrations/auto_canvas_huyangc \
  --run tmp/r3-cli/native-rc-filters \
  --fixture packages/netlist2schematic-bridge/test/fixtures/native-rc-filters \
  --out tmp/r3-draft-oracle
```

### Gallery outcomes

The previous output directories were moved aside before each run. Each invocation started with an empty output path and skipped zero cases.

```text
pnpm n2s:corpus "${gallery[@]}" --out-dir tmp/t232-complete → 0, 661 rows on each of two full runs
pnpm n2s:corpus --result-policy editable "${gallery[@]}" --out-dir tmp/t232-editable → 0, 661 rows
pnpm n2s:corpus --result-policy editable --layout-budget adaptive "${gallery[@]}" --out-dir tmp/t232-adaptive → 0, 661 rows
```

| Run | Complete | Draft | Failed | Of the 333 T231 complete (complete / draft / failed) | Of the 12 T231 engine failures (complete / draft / failed) |
| --- | ---: | ---: | ---: | --- | --- |
| Round 1 legacy | 328 | 0 | 333 | 328 / 0 / 5 | 0 / 0 / 12 |
| Round 2 legacy | 328 | 1 | 332 | 328 / 1 / 4 | 0 / 0 / 12 |
| Round 2 adaptive | 328 | 1 | 332 | 328 / 1 / 4 | 0 / 0 / 12 |
| Round 3 legacy | 328 | 1 | 332 | 328 / 1 / 4 | 0 / 0 / 12 |
| Round 3 adaptive | 328 | 1 | 332 | 328 / 1 / 4 | 0 / 0 / 12 |

Across both round 3 editable runs, the gallery checks compared all 661 source hashes with T231. Every published layout had the full profile device set, verified pin geometry, a clean route audit and an equivalent electrical graph after serialization. Every failed case lacked both layout outputs. The safety diagnostics for `95z435k8zx`, `esqdqvs3g7` and `q44rkdkb5b` were refusals. Per-stage counts and the ID lists are in the accompanying statistics.

The first complete run overlapped the full local test suite. The engine reached its time limit for `ajwgak3wbv`, yielding 332 complete outputs. A fresh run after the suite finished restored all 333 T231 valid IDs, with byte-identical project and SVG files for each. After substituting run paths, all 378 native plans emitted on that run matched T231. The remaining T231 plan belonged to the refused case `4fb59zv76m`. Its engine exhausted the routing budget during both the repeat run and a separate CLI retry with the same 120-second limit. Of 661 adapter reports, 648 matched after normalizing paths and removing elapsed-time fields. Twelve engine failures embed variable timings in their messages, and the thirteenth difference is the refusal stage for `4fb59zv76m`.

## Investigation results

The Python exporter uses `load_placement` to configure the staged resources and supply policy, verify the source netlist hash, rebuild device and net indices, and restore the saved coordinates and orientations. The draft oracle supplies that context to `make_draft` with default routing options, empty metadata and no checkpoint. The oracle checks the pose and fixed pin stubs and emits a draft. The Python native plan serializer supplies the byte oracle before repository JSON formatting.

To regenerate both draft fixtures, including the complete RC layout and the wired-source junction transaction, run the following command after building the bridge.

```bash
AUTO_CANVAS_N2S_PYTHON=/private/tmp/claude-501/s/931121252636/scratchpad/n2s/.venv/bin/python \
  node scripts/netlist2schematic-parity.mjs --adapter tmp/lead-adapter/integrations/auto_canvas_huyangc
```

### Python sidecar diff

`candidate_schedule.py` produced an empty diff. The other two diffs follow.

```diff
--- tmp/lead-adapter/integrations/auto_canvas_huyangc/engine_runner.py	2026-12-04 20:20:52
+++ packages/netlist2schematic-bridge/python/engine_runner.py	2026-12-04 20:23:08
@@ -15,14 +15,13 @@
 
 
 def run(args):
-    adapter_repository=Path(__file__).resolve().parents[2]
-    sys.path.insert(0,str(adapter_repository))
+    sys.path.insert(0,str(Path(__file__).resolve().parent))
     sys.path.insert(0,str(args.engine_root.resolve()))
-    from integrations.auto_canvas_huyangc.drafts import make_draft,write_atomic,choose_payloads,selection_key
-    from integrations.auto_canvas_huyangc.engine_export import export_context
+    from drafts import make_draft,write_atomic,choose_payloads,selection_key
+    from engine_export import export_context
     from netlist2schematic.common.sa_common import configure_resources,load_local,resource_root
     from netlist2schematic.flow import run_flow as flow
-    from integrations.auto_canvas_huyangc.candidate_schedule import run_candidates,POLICY
+    from candidate_schedule import run_candidates,POLICY
     from netlist2schematic.routing.routing_rules import RoutingOptions
     from netlist2schematic.flow.aesthetic_flow import _clean_primary_results
     from netlist2schematic.plugins.organization.branch_layout import select_results
--- tmp/lead-adapter/integrations/auto_canvas_huyangc/drafts.py	2026-12-04 20:20:52
+++ packages/netlist2schematic-bridge/python/drafts.py	2026-12-04 20:23:08
@@ -78,7 +78,7 @@
         static_shape_conflicts,canonical_topology,check_deadline)
     from netlist2schematic.routing.sa_routing import measure_routes
     from netlist2schematic.plugins.organization.branch_layout import valid,measure,rank
-    from .engine_export import export_context
+    from engine_export import export_context
     placement,comps,nets,index,metadata=context
     if {c['id'] for c in comps}!=set(profile['components']):
         raise ValueError('Draft requires every electrical device in one complete pose')
```

## Deviations and open questions

The upstream binding relies on geometry removal to settle draft membership. Here, the edit engine deliberately retains some source memberships. The bridge therefore derives both logical joins and the source pins to release from the canonical plan edits, its markers and the hashed source document. This also handles saved plans carrying the earlier redundant joins. The upstream edit array and transaction ID retain byte parity. Complete plans omit the draft extension.

Wall-clock candidate selection accounts for the fresh-run comparison limits above. Fixed-input replay covered all 379 T231 native plans. Marker-seat loop handling remains the accepted follow-up for `sda9kxhddy`.
