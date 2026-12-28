# Local engine changes

The upstream blobs and normalized SHA-256 values remain pinned in `VENDOR.json`. Its local hashes identify the bytes used by the bridge. Reconcile the following files when updating the upstream engine.

| Task | File | Change |
| --- | --- | --- |
| T285 | `README.md` | Point the default run and evidence guide at the joint synthesis program. |
| T285 | `docs/README.md` | Distinguish active synthesis documentation from the historical comparison protocols. |
| T285 | `docs/candidate-pipeline.md` | Preserve explicit replay budgets separately from current defaults. |
| T285 | `docs/candidate-selection.md` | Scope paired-result selection rules to explicit legacy comparisons. |
| T285 | `docs/flow-guide.md` | Document default search budgets, replay switches, and the single release record. |
| T285 | `docs/flow-walkthrough.md` | Mark the multi-candidate walkthrough as historical. |
| T285 | `docs/unified-generation.md` | Explain how electrical evidence drives one shared search, independent acceptance and native publication. |
| T285 | `netlist2schematic/flow/presentation_eligibility.py` | Allow the search to inspect placement-specific wire conflicts from a failed formal export. |
| T285 | `netlist2schematic/flow/route_family.py` | Charge alternate signal cleanup to the same request as the primary drawing. |
| T285 | `netlist2schematic/flow/run_flow.py` | Dispatch default new layouts to unified synthesis and retain explicit reproduction and saved-coordinate modes. |
| T285 | `netlist2schematic/plugins/composition/alternatives.py` | Expose the port-geometry inventory before any signal routing. |
| T285 | `netlist2schematic/plugins/composition/search.py` | Factor unrouted column ordering and contraction from the historical routed search. |
| T285 | `netlist2schematic/plugins/passive_skeleton/bay_channels.py` | Share the 64 placement trials and bound channel work to the original first second. |
| T285 | `netlist2schematic/plugins/passive_skeleton/candidates.py` | Share a geometry-only frame packer without fabricating candidate identities for unified runs. |
| T285 | `netlist2schematic/plugins/preflight/placement_preflight.py` | Permit an in-place turn of rotatable native footprints when a supply stub would reenter the symbol. Keep the full static checks. |
| T285 | `netlist2schematic/rendering/nearby_labels.py` | Report wire-obstructed label rectangles only when no compliant assignment exists, without weakening slot guards. |
| T285 | `netlist2schematic/synthesis/__init__.py` | Shared synthesis program for new structured drawings. |
| T285 | `netlist2schematic/synthesis/channels.py` | Refine congested terminal tracks while the electrical plan is still provisional, with local rollback and bounded memory. |
| T285 | `netlist2schematic/synthesis/delivery.py` | Remove unverified guide state at the final validation boundary and preserve the formal drawing, channel and web identity contracts. |
| T285 | `netlist2schematic/synthesis/engine.py` | Allocate a single search and release one verified drawing. Send detached partial primary frames to the web draft validator when routing fails. |
| T285 | `netlist2schematic/synthesis/frames.py` | Place ambiguous and congested sections from branch tiers, realistic port access and resumable module packing. |
| T285 | `netlist2schematic/synthesis/geometry.py` | Use branch integrity, attachment evidence, terminal congestion and wire estimates to decide where to spend relaxation effort. |
| T285 | `netlist2schematic/synthesis/plan.py` | Build one request-local inventory of actual terminals, electrical levels and layout relations. |
| T285 | `netlist2schematic/synthesis/pockets.py` | Reserve local text space in the actual routing board and reverify changes at the original terminals. |
| T285 | `netlist2schematic/synthesis/search.py` | Score geometry orders with disposable channel sketches and retain a bounded frontier under a shared deadline. |
| T285 | `tests/test_aesthetic_flow.py` | Explicitly replay the paired-candidate budget diagnostic contract. |
| T285 | `tests/test_branch_defaults.py` | Exercise legacy branch-policy resolution on the explicit paired entry point. |
| T285 | `tests/test_candidate_archive.py` | Keep the publication error contract for both unified synthesis and archived comparisons. |
| T285 | `tests/test_composition_backup.py` | Retain the old port-then-frame comparison protocol as an explicit replay. |
| T285 | `tests/test_port_composition.py` | Separate historical rendering opt-outs from a new unified run without formal output. |
| T285 | `tests/test_presentation_flow.py` | Check the paired entry point still forwards the static preflight option. |
| T285 | `tests/test_primary_candidates.py` | Replay the original two-result shared cleanup budget explicitly. |
| T285 | `tests/test_primary_failure_repair.py` | Exercise isolated historical per-candidate repair through the replay switch. |
| T285 | `tests/test_unified_synthesis.py` | Require one verified synthesis session, preserve compatibility IDs and guard stock, failed, interrupted and saved-layout paths. |
| T281 | `netlist2schematic/common/retained_strategies.py` | Independent rollback for generation-time conductor planning. |
| T281 | `netlist2schematic/plugins/organization/branch_layout.py` | Include orders that bring stranded signal interfaces close to their hosts within the existing placement trials. |
| T281 | `netlist2schematic/plugins/organization/port_span.py` | Minimize the span of real terminal groups without increasing peak channel demand or splitting a branch. |
| T281 | `tests/test_port_span.py` | Test one-sided placement, fanout, evidence, mirrors and rollback. |
| T281 | `tests/test_retained_defaults.py` | Verify the independently selectable production settings. |
| T281 | `netlist2schematic/flow/run_flow.py` | Select the physical supply cap policy for new default drawings. |
| T281 | `netlist2schematic/routing/supply_ink.py` | Derive cap stroke obstacles, identify recessed contacts and detect crossings between track samples. |
| T281 | `netlist2schematic/routing/directional_power.py` | For a constrained recessed terminal, reserve the outward lead before turning toward a supply. |
| T281 | `netlist2schematic/routing/routing_rules.py` | Share supply ink between scene construction, edge tests and independent validation. |
| T281 | `netlist2schematic/routing/search_neighborhoods.py` | Include real cap strokes in the accelerated occupancy index. |
| T281 | `tests/test_supply_ink.py` | Cover cap geometry, approval of blank padding, routing, transforms and legacy replay. |
| T281 | `docs/power-rails.md` | Document generation-time signal planning, route qualification, early stopping and rollback settings. |
| T281 | `netlist2schematic/routing/orthogonal_router.py` | Price excursions at confirmed same-row access pairs. Cache exact goal bounds and track-local congestion only within an immutable branch search. |
| T281 | `tests/test_orthogonal_router.py` | Compare the bounded caches against direct costs for tree growth, repeated rectangles, reversals and rip-up. |
| T281 | `netlist2schematic/routing/sa_routing.py` | Initialize local supply-aware access from real terminals and device bodies for final routing. |
| T281 | `netlist2schematic/routing/channel_window.py` | Derive a clear signal lane from projected port and body intervals while moving intact modules. |
| T281 | `tests/test_channel_window.py` | Check clearance windows, rigid module translation and seed retention. |
| T281 | `netlist2schematic/plugins/passive_skeleton/module_alternatives.py` | Offer an inner bridge axis from real facing port pairs, preserving active rows and validated module guides. |
| T281 | `netlist2schematic/plugins/passive_skeleton/terminal_slots.py` | Exclude impossible core channels through fixed pin stubs. Estimate reachable central trunks and the shared part of competing multi-terminal spans before seating passive modules. Avoid double charging a proposed guide already blocked by a supply lead for touching that lead's cap. |
| T281 | `tests/test_tapped_bridge.py` | Check port projections, paired lanes and unobstructed ends under mirroring, rail reversal, ambiguous nodes and blocked channels. |
| T281 | `netlist2schematic/flow/candidate_pipeline.py` | Generate independent signal trees before nomination. Reserve publishing time and admit individually verified alternatives after a confirmed presentation rejection. |
| T281 | `netlist2schematic/flow/route_family.py` | Keep the original proposal available. Require geometric and publication checks before selecting a signal variant. Rank a replacement on its own wire metrics. |
| T281 | `netlist2schematic/plugins/composition/choose.py` | Include channel plans in the bounded composition window. Preserve complete shortlist members for the same structure and export checks when optional cleanup time runs out. |
| T281 | `netlist2schematic/plugins/composition/search.py` | Reserve time for wiring and consider real feedback taps when resolving tied placement costs. |
| T281 | `tests/test_route_family.py` | Verify presentation, budgets, fallback and exact selection of a publishable tree in the live candidate order. |
| T281 | `netlist2schematic/routing/channel_search.py` | Generate bounded trees using free lanes or a shared trunk. Validate every tree and reserve time for checking a short return. |
| T281 | `netlist2schematic/routing/interior.py` | Derive soft costs from actual supply contacts, signal escapes and net spans. |
| T281 | `netlist2schematic/plugins/composition/signal_slot.py` | Forecast horizontal access from pin and obstacle projections before routing. |
| T281 | `netlist2schematic/plugins/composition/tracks.py` | Support lane prices, complete passive seeds and optional landing coordinates on both heading planes. |
| T281 | `tests/test_channel_search.py` | Exercise tree synthesis, budget limits, early stopping, the external escape policy, fixed seeds, reflections and timing. |
| T277 | `tests/test_net_labels_flow.py` | Check that unversioned net-label artwork still uses the original ground bars. |
| T277 | `netlist2schematic/layout/layout_quality.py` | Support interruption of optional winner remeasurement before the export reserve. |
| T277 | `tests/test_power_rail_core.py` | Verify the V1 coplanar lift convention separately from the new per-tap distance limit. |
| T277 | `netlist2schematic/flow/corridor_check.py` | Bound the complete optional formal check and reap timed-out renderers. |
| T277 | `netlist2schematic/flow/presentation_eligibility.py` | Keep the original presentation path and expose a separate bounded postselection check. |
| T277 | `tests/test_presentation_eligibility.py` | Check available time and cancellation of the optional renderer. |
| T277 | `README.md` | Link the default common rails and selected-route behavior. |
| T277 | `docs/power-rails.md` | Document supply projection, return repair, budgets and rollback switches. |
| T277 | `docs/formal-figures.md` | Specify separate presentation and route responsibilities. |
| T277 | `docs/flow-guide.md` | Describe default upper and lower rails and final signal measurements. |
| T277 | `netlist2schematic/rendering/ground_ink.py` | Fit the bars of a ground symbol into the actual signal clearance. |
| T277 | `netlist2schematic/rendering/sa_render.py` | End crowded ground leads at the real contact and use the fitted artwork. |
| T277 | `tests/test_ground_ink.py` | Exercise directed and ordinary ground contacts next to signal wires. |
| T277 | `tools/measure_supply_corridor.py` | Measure verified exported signals against fixed tap offsets separately from symbol positions. |
| T277 | `tests/test_measure_supply_corridor.py` | Exercise boundary returns, independent ports, overlaps and marker-only movement. |
| T277 | `tests/test_retained_defaults.py` | Check the two independent supply policies alongside the established routing and layout defaults. |
| T277 | `netlist2schematic/flow/candidate_pipeline.py` | Finish only the actual winner after the original composition-first decision. |
| T277 | `netlist2schematic/flow/run_flow.py` | Independently recheck the finished winner without a second simplification pass. |
| T277 | `netlist2schematic/flow/finish_corridor.py` | Preserve competing candidates and restore the exact winner if final presentation is ineligible. |
| T277 | `netlist2schematic/plugins/composition/tracks.py` | Reuse the same obstacle masks in the bounded interior search. |
| T277 | `netlist2schematic/routing/corridor_graph.py` | Reconnect retained portions of a net without disturbing other nets. |
| T277 | `netlist2schematic/routing/supply_corridor.py` | Verify a complete candidate before accepting any channel or route change. |
| T277 | `netlist2schematic/rendering/nearby_labels.py` | Distinguish lack of room for a name from malformed input. |
| T277 | `tests/test_supply_corridor.py` | Cover protected terminals, transforms, glyphs, budgets and rollback. |
| T277 | `netlist2schematic/common/retained_strategies.py` | Keep supply and signal refinements independently selectable. |
| T277 | `netlist2schematic/plugins/power_rails/common_rails.py` | Project outward taps onto verified horizontal supply tracks and split at obstacles. |
| T277 | `netlist2schematic/plugins/power_rails/rail_core.py` | Reconstruct named supply terminals, connected wires and both cap orientations. |
| T277 | `netlist2schematic/plugins/power_rails/power_rails.py` | Version the verified plan and preserve redraw of saved local rails. |
| T277 | `netlist2schematic/plugins/formal_output/formal_output.py` | Retry independent taps only if sharing leaves no legal formal text placement. |
| T277 | `netlist2schematic/rendering/formal_svg.py` | Use the rotated cap bounds, real supply text and a typed collision diagnostic. |
| T277 | `tests/test_common_supply_rails.py` | Check domain separation, projection, budgets and geometry tampering. |
| T277 | `tests/test_formal_output.py` | Exercise safe independent fallback and propagation of unrelated errors. |
| T276 | `netlist2schematic/flow/candidate_pipeline.py` | Try composition before primary pipelines, retain one search for comparison and run the reference only after all usable alternatives are exhausted. |
| T276 | `netlist2schematic/flow/run_flow.py` | Describe the new automatic candidate order in CLI help. |
| T276 | `netlist2schematic/plugins/composition/choose.py` | Separate bounded projection generation, verified direct delivery and guarded comparison using the same drawings and audit. |
| T276 | `netlist2schematic/plugins/composition/rank_projection.py` | Check absolute structure, trace and attachment quality before skipping comparisons. |
| T276 | `tests/test_composition_backup.py` | Exercise early delivery, reuse, formal eligibility, source errors, archive integrity and last-resort selection. |
| T276 | `tests/test_port_composition.py` | Check composition before SA and retain coverage of the existing relative guards. |
| T276 | `tests/test_shared_transistor_topology.py` | Check that a verified BJT projection skips SA while preserving saved terminals and redraw validation. |
| T275 | `netlist2schematic/flow/run_flow.py` | Expose optional progress snapshots and the existing layout budget to embedding callers. |
| T275 | `netlist2schematic/flow/candidate_pipeline.py` | Bound optional detached checkpoints by the time before the finishing reserve. Notify observers of the pre-render selection ID and pass the requested placement budget into repair. |
| T243 | `netlist2schematic/netlist/netlist_core.py` | Read private Y layout cards and project the supplied footprint and ordered pin connections into the document and net index. |
| T243 | `netlist2schematic/layout/structured_placement.py` | Include each visible footprint terminal in placement connectivity. |
| T243 | `netlist2schematic/layout/place_layered.py` | Use the passive row rule for two contacts and anchor larger footprints on their first signal net. |
| T243 | `netlist2schematic/recognition/circuit_structures.py` | Count footprint taps when recognizing passive chains and comparing connectivity. |
| T243 | `netlist2schematic/plugins/layout_shared/layout_evidence.py` | Include footprint pins when deriving net roles and comparing visible loads. |
| T243 | `tests/test_netlist.py` | Exercise footprint parsing, repeated nodes, malformed pairs, graph projection, level discovery and recognition of tapped nets. |
| T244 | `netlist2schematic/common/sa_geometry.py` | Resolve the geometry resource independently of the component family. |
| T244 | `netlist2schematic/common/sa_saved.py` | Validate saved orientation indices against the instance geometry. |
| T244 | `netlist2schematic/common/supply_markers.py` | Measure clearance against each instance’s oriented outline. |
| T244 | `netlist2schematic/layout/place_and_route.py` | Use the selected shape for placement orientations, world pins, directions and bounds. |
| T244 | `netlist2schematic/layout/structured_placement.py` | Include the drawn body in visible placement connectivity and measure the selected geometry. |
| T244 | `netlist2schematic/netlist/netlist_core.py` | Read per-device layout metadata, expose a drawn MOS body and keep electrical class and polarity. |
| T244 | `netlist2schematic/plugins/attachment/attachment_channels.py` | Measure oriented outlines and select only gate/base control taps on parallel paths. |
| T244 | `netlist2schematic/plugins/attachment/attachment_control_nodes.py` | Use the selected host geometry for control-node placement. |
| T244 | `netlist2schematic/plugins/attachment/attachment_controllers.py` | Verify controller outputs against transistor gate/base pins. |
| T244 | `netlist2schematic/plugins/attachment/attachment_local.py` | Use the actual control pin when aiming local attachments. |
| T244 | `netlist2schematic/plugins/attachment/attachment_path_banks.py` | Orient path banks using the selected device pins. |
| T244 | `netlist2schematic/plugins/attachment/attachment_physical.py` | Measure the physical attachment envelope with the selected instance shape. |
| T244 | `netlist2schematic/plugins/attachment/attachment_port_banks.py` | Use the selected host and member shapes for port banks. |
| T244 | `netlist2schematic/plugins/attachment/attachment_rail_clearance.py` | Use the selected pin directions for rail-clearance candidates. |
| T244 | `netlist2schematic/plugins/attachment/attachment_series_paths.py` | Use the selected shape when scoring oriented series paths. |
| T244 | `netlist2schematic/plugins/attachment/attachment_shunt_banks.py` | Use the selected shape when orienting shunt banks. |
| T244 | `netlist2schematic/plugins/attachment/attachment_source_axis.py` | Recognize source-axis control loads by transistor terminal role. |
| T244 | `netlist2schematic/plugins/attachment/attachment_sources.py` | Check gate/base loads on source paths and measure their selected geometry. |
| T244 | `netlist2schematic/plugins/attachment/attachment_tail_transistors.py` | Test mixed-polarity control banks using the gate/base terminal. |
| T244 | `netlist2schematic/plugins/layout_shared/branch_alignment.py` | Align branches using the instance orientation, directions and pin offsets. |
| T244 | `netlist2schematic/plugins/layout_shared/layout_evidence.py` | Include the drawn body in visible incidence and distinguish it from a bipolar control terminal. |
| T244 | `netlist2schematic/plugins/net_labels/net_labels.py` | Fingerprint the actual symbol resources used by the drawing. |
| T244 | `netlist2schematic/plugins/organization/branch_layout.py` | Use the component’s control terminal for inter-branch weights. |
| T244 | `netlist2schematic/plugins/passive_embedding/passive_embedding.py` | Fit embedded passives using their own dimensions and pin positions. |
| T244 | `netlist2schematic/plugins/passive_skeleton/candidates.py` | Anchor source-control candidates on the gate/base terminal. |
| T244 | `netlist2schematic/plugins/passive_skeleton/junction_modules.py` | Require two gate/base terminals for a matched control junction. |
| T244 | `netlist2schematic/plugins/passive_skeleton/module_geometry.py` | Compose envelopes and paths from each part’s selected shape. |
| T244 | `netlist2schematic/plugins/passive_skeleton/placement.py` | Use gate/base pins for control-chain and port-extension proposals. |
| T244 | `netlist2schematic/plugins/passive_skeleton/plan.py` | Check module orientations against the selected shape and classify source-control chains by pin role. |
| T244 | `netlist2schematic/plugins/passive_skeleton/terminal_slots.py` | Compute slot exits from the selected terminal geometry. |
| T244 | `netlist2schematic/plugins/preflight/placement_preflight.py` | Check orientation availability and pin directions on the selected shape. |
| T244 | `netlist2schematic/plugins/readability/readability_layout.py` | Distinguish MOS body-only junctions from gate/base junctions in layout evidence. |
| T244 | `netlist2schematic/plugins/readability/readability_refinement.py` | Classify control loads by pin role and refine the selected shape. |
| T244 | `netlist2schematic/plugins/readability/readability_routing.py` | Identify control-terminal escapes using the connected device family. |
| T244 | `netlist2schematic/plugins/symmetry/symmetry_layout.py` | Enumerate symmetry poses from the instance geometry. |
| T244 | `netlist2schematic/recognition/transistor_topology.py` | Distinguish MOS body contacts and bipolar base contacts in control-pin queries. |
| T244 | `netlist2schematic/recovery/fallback_bus.py` | Use selected device bounds for fallback bus spacing. |
| T244 | `netlist2schematic/rendering/formal_svg.py` | Frame the formal drawing around the selected instance outlines. |
| T244 | `netlist2schematic/rendering/formal_svg_v1.py` | Measure selected outlines for version-one formal drawings. |
| T244 | `netlist2schematic/rendering/presentation.py` | Determine formal port roles from their devices and visible pin names. |
| T244 | `netlist2schematic/rendering/sa_render.py` | Render each instance’s selected artwork with its oriented bounds. |
| T244 | `netlist2schematic/routing/routing_rules.py` | Build routing obstacles from each oriented instance geometry. |
| T244 | `netlist2schematic/routing/sa_routing.py` | Validate clearance against each selected oriented body. |
| T244 | `tests/test_netlist.py` | Exercise mixed body visibility, stable electrical recognition and independent geometry selection. |

## RSI-eval100 local experiment

Task branch: `N2Simprove-by-zsh`. The retained strategies were promoted by
explicit user request; scope, opt-outs and evidence are in
`docs/rsi-eval100/default-promotion.md`. Original experiment reports preserve
the defaults of their own frozen versions.

Existing upstream commit/blob/hash pins are preserved. New paths use the null
Git OID and empty-content SHA-256 as **absence sentinels**, with `local.added=true`;
they were not imported from the pinned upstream commit. Every actual payload
has a local SHA-256. The unchanged repository checker verifies these hashes and
this ledger, and refuses an upstream sync over recorded local edits.

Refresh only this task's diff with `tools/rsi_vendor.py --git <git> --base <base>`.
This command does not change runtime code, symbols, the upstream commit, or the
repository checker. An upstream update must reconcile these local additions.

| File | Provenance |
| --- | --- |
| `docs/README.md` | Local override |
| `docs/candidate-pipeline.md` | Local override |
| `docs/rsi-eval100/GOAL.txt` | Local addition |
| `docs/rsi-eval100/attachment-coordination.md` | Local addition |
| `docs/rsi-eval100/attachment-freeze.json` | Local addition |
| `docs/rsi-eval100/attachment-results.json` | Local addition |
| `docs/rsi-eval100/continuation-freeze.json` | Local addition |
| `docs/rsi-eval100/continuation-goal.txt` | Local addition |
| `docs/rsi-eval100/continuation-results.json` | Local addition |
| `docs/rsi-eval100/continuation-runtime.json` | Local addition |
| `docs/rsi-eval100/continuation.md` | Local addition |
| `docs/rsi-eval100/default-promotion.md` | Local addition |
| `docs/rsi-eval100/layout-extra-requests.json` | Local addition |
| `docs/rsi-eval100/layout-followup.md` | Local addition |
| `docs/rsi-eval100/layout-provenance.json` | Local addition |
| `docs/rsi-eval100/layout-results.json` | Local addition |
| `docs/rsi-eval100/layout-routing-evidence.json` | Local addition |
| `docs/rsi-eval100/layout-routing-goal.txt` | Local addition |
| `docs/rsi-eval100/layout-routing-results.md` | Local addition |
| `docs/rsi-eval100/layout-routing.md` | Local addition |
| `docs/rsi-eval100/layout-runtime-snapshots.json` | Local addition |
| `docs/rsi-eval100/plan.md` | Local addition |
| `docs/rsi-eval100/report.md` | Local addition |
| `docs/rsi-eval100/reproduce.md` | Local addition |
| `docs/rsi-eval100/reproducibility-index.json` | Local addition |
| `docs/rsi-eval100/results.json` | Local addition |
| `netlist2schematic/common/retained_strategies.py` | Local addition |
| `netlist2schematic/flow/aesthetic_flow.py` | Local override |
| `netlist2schematic/flow/candidate_pipeline.py` | Local override |
| `netlist2schematic/flow/run_flow.py` | Local override |
| `netlist2schematic/layout/structured_placement.py` | Local override |
| `netlist2schematic/plugins/passive_embedding/passive_embedding.py` | Local override |
| `netlist2schematic/plugins/passive_skeleton/candidates.py` | Local override |
| `netlist2schematic/plugins/passive_skeleton/endpoint_taps.py` | Local addition |
| `netlist2schematic/plugins/passive_skeleton/junction_local.py` | Local addition |
| `netlist2schematic/plugins/passive_skeleton/junction_modules.py` | Local override |
| `netlist2schematic/plugins/passive_skeleton/module_alternatives.py` | Local override |
| `netlist2schematic/plugins/passive_skeleton/modules.py` | Local override |
| `netlist2schematic/plugins/passive_skeleton/normal_choice.py` | Local override |
| `netlist2schematic/plugins/passive_skeleton/packing_search.py` | Local override |
| `netlist2schematic/plugins/passive_skeleton/partial_plan.py` | Local addition |
| `netlist2schematic/plugins/passive_skeleton/plan.py` | Local override |
| `netlist2schematic/plugins/passive_skeleton/pure_node_modules.py` | Local addition |
| `netlist2schematic/plugins/passive_skeleton/signal_islands.py` | Local addition |
| `netlist2schematic/plugins/power_rails/power_rails.py` | Local override |
| `netlist2schematic/plugins/preflight/placement_preflight.py` | Local override |
| `netlist2schematic/recovery/spacing_retry.py` | Local override |
| `netlist2schematic/rendering/formal_svg.py` | Local override |
| `netlist2schematic/rendering/sa_render.py` | Local override |
| `netlist2schematic/routing/directional_power.py` | Local addition |
| `netlist2schematic/routing/routing_rules.py` | Local override |
| `tests/test_candidate_pipeline.py` | Local override |
| `tests/test_directional_power.py` | Local addition |
| `tests/test_junction_modules.py` | Local override |
| `tests/test_power_stub_direction.py` | Local override |
| `tests/test_retained_defaults.py` | Local addition |
| `tests/test_rsi_attachment_final.py` | Local addition |
| `tests/test_rsi_bridge_layout.py` | Local addition |
| `tests/test_rsi_continuation_final.py` | Local addition |
| `tests/test_rsi_deferred_layout.py` | Local addition |
| `tests/test_rsi_endpoint_taps.py` | Local addition |
| `tests/test_rsi_experiment.py` | Local addition |
| `tests/test_rsi_final.py` | Local addition |
| `tests/test_rsi_junction_access.py` | Local addition |
| `tests/test_rsi_layout_final.py` | Local addition |
| `tests/test_rsi_layout_roster.py` | Local addition |
| `tests/test_rsi_measure.py` | Local addition |
| `tests/test_rsi_module_access.py` | Local addition |
| `tests/test_rsi_partial_modules.py` | Local addition |
| `tests/test_rsi_pure_node_modules.py` | Local addition |
| `tests/test_rsi_relations.py` | Local addition |
| `tests/test_rsi_signal_islands.py` | Local addition |
| `tests/test_rsi_summary.py` | Local addition |
| `tools/rsi_attachment_final.py` | Local addition |
| `tools/rsi_attachment_survey.py` | Local addition |
| `tools/rsi_bridge_supplement.py` | Local addition |
| `tools/rsi_continuation_final.py` | Local addition |
| `tools/rsi_continuation_samples.py` | Local addition |
| `tools/rsi_experiment.py` | Local addition |
| `tools/rsi_final.py` | Local addition |
| `tools/rsi_layout_final.py` | Local addition |
| `tools/rsi_layout_routing.py` | Local addition |
| `tools/rsi_measure.py` | Local addition |
| `tools/rsi_relations.py` | Local addition |
| `tools/rsi_report.py` | Local addition |
| `tools/rsi_summary.py` | Local addition |
| `tools/rsi_supplement.py` | Local addition |
| `tools/rsi_vendor.py` | Local addition |

## RSI-eval100-round3 local experiment

Task branch: `N2Simprove-by-zsh-20261209-round3`. Scope, actual promotion status, opt-outs and evidence
are in `docs/rsi-eval100/round3-results.md`. Recording provenance does not itself enable a strategy.
Original experiment reports preserve the defaults of their own frozen versions.

Existing upstream commit/blob/hash pins are preserved. New paths use the null
Git OID and empty-content SHA-256 as **absence sentinels**, with `local.added=true`;
they were not imported from the pinned upstream commit. Every actual payload
has a local SHA-256. The unchanged repository checker verifies these hashes and
this ledger, and refuses an upstream sync over recorded local edits.

Refresh only this task's diff from the engine directory with:

```text
python tools/rsi_vendor.py --git "<git>" --base "b315b2cb07bd20e999ef75cd3c7b222098ece00d" --task "RSI-eval100-round3" --branch "N2Simprove-by-zsh-20261209-round3" --report "docs/rsi-eval100/round3-results.md"
```

This command does not change runtime code, symbols, the upstream commit, or the
repository checker. An upstream update must reconcile these local additions.

| File | Provenance |
| --- | --- |
| `docs/README.md` | Local override |
| `docs/rsi-eval100/round3-clearance.md` | Local addition |
| `docs/rsi-eval100/round3-design.md` | Local addition |
| `docs/rsi-eval100/round3-final-evidence.json` | Local addition |
| `docs/rsi-eval100/round3-first-sweep.json` | Local addition |
| `docs/rsi-eval100/round3-goal.txt` | Local addition |
| `docs/rsi-eval100/round3-label-regression.md` | Local addition |
| `docs/rsi-eval100/round3-plan.md` | Local addition |
| `docs/rsi-eval100/round3-results.md` | Local addition |
| `netlist2schematic/common/retained_strategies.py` | Local addition |
| `netlist2schematic/plugins/columns/branch_rows.py` | Local override |
| `netlist2schematic/plugins/formal_output/formal_output.py` | Local override |
| `netlist2schematic/plugins/layout_shared/branch_levels.py` | Local override |
| `netlist2schematic/plugins/passive_skeleton/bay_channels.py` | Local addition |
| `netlist2schematic/plugins/passive_skeleton/candidates.py` | Local override |
| `netlist2schematic/plugins/passive_skeleton/network_rows.py` | Local addition |
| `netlist2schematic/plugins/passive_skeleton/plan.py` | Local override |
| `netlist2schematic/rendering/formal_svg.py` | Local override |
| `netlist2schematic/rendering/nearby_labels.py` | Local override |
| `netlist2schematic/routing/clearance_math.py` | Local addition |
| `netlist2schematic/routing/orthogonal_router.py` | Local override |
| `netlist2schematic/routing/routing_rules.py` | Local override |
| `tests/test_bay_channels.py` | Local addition |
| `tests/test_clearance_math.py` | Local addition |
| `tests/test_formal_output.py` | Local override |
| `tests/test_formal_svg.py` | Local override |
| `tests/test_label_slot_completion.py` | Local addition |
| `tests/test_passive_network_rows.py` | Local addition |
| `tests/test_retained_defaults.py` | Local addition |
| `tests/test_rsi_vendor.py` | Local addition |
| `tools/rsi_layout_routing.py` | Local addition |
| `tools/rsi_vendor.py` | Local addition |

## RSI-round4 local experiment

Task branch: `N2Simprove-by-zsh-20261210`. Task base: `3cc6b6b78352df06047cd45b9cf85f13bf7e2e37`.
Scope, actual promotion status, opt-outs and evidence
are in `docs/rsi-eval100/round4-results.md`. Recording provenance does not itself enable a strategy.
Original experiment reports preserve the defaults of their own frozen versions.

Existing upstream commit/blob/hash pins are preserved. New paths use the null
Git OID and empty-content SHA-256 as **absence sentinels**, with `local.added=true`;
they were not imported from the pinned upstream commit. Every actual payload
has a local SHA-256. The unchanged repository checker verifies these hashes and
this ledger, and refuses an upstream sync over recorded local edits.

Refresh only this task's diff from the engine directory with:

```text
python tools/rsi_vendor.py --git "<git>" --base "3cc6b6b78352df06047cd45b9cf85f13bf7e2e37" --task "RSI-round4" --branch "N2Simprove-by-zsh-20261210" --report "docs/rsi-eval100/round4-results.md"
```

This command does not change runtime code, symbols, the upstream commit, or the
repository checker. An upstream update must reconcile these local additions.

| File | Provenance |
| --- | --- |
| `docs/rsi-eval100/round4-evaluation-lock.json` | Local addition |
| `docs/rsi-eval100/round4-plan.md` | Local addition |
| `docs/rsi-eval100/round4-results.md` | Local addition |
| `netlist2schematic/common/retained_strategies.py` | Local addition |
| `netlist2schematic/flow/candidate_archive.py` | Local addition |
| `netlist2schematic/flow/candidate_pipeline.py` | Local override |
| `netlist2schematic/flow/run_flow.py` | Local override |
| `netlist2schematic/plugins/passive_skeleton/bay_channels.py` | Local addition |
| `netlist2schematic/plugins/passive_skeleton/network_rows.py` | Local addition |
| `tests/fixtures/rsi-standard-v1/decision.py` | Local addition |
| `tests/fixtures/rsi-standard-v1/provenance.json` | Local addition |
| `tests/fixtures/rsi-standard-v1/standard.json` | Local addition |
| `tests/test_bay_channels.py` | Local addition |
| `tests/test_candidate_archive.py` | Local addition |
| `tests/test_passive_network_rows.py` | Local addition |
| `tests/test_retained_defaults.py` | Local addition |
| `tests/test_rsi_comparison.py` | Local addition |
| `tests/test_rsi_experiment.py` | Local addition |
| `tests/test_rsi_measure.py` | Local addition |
| `tests/test_rsi_replay.py` | Local addition |
| `tests/test_rsi_vendor.py` | Local addition |
| `tools/rsi_candidate_review.py` | Local addition |
| `tools/rsi_comparison.py` | Local addition |
| `tools/rsi_experiment.py` | Local addition |
| `tools/rsi_layout_routing.py` | Local addition |
| `tools/rsi_measure.py` | Local addition |
| `tools/rsi_replay.py` | Local addition |
| `tools/rsi_vendor.py` | Local addition |

## RSI-layout-round5 local experiment

Task branch: `N2Simprove-by-zsh-layout-20261210`. Task base: `24c88ec2b480e0fbb1e4b31cca9f981e4b28625e`.
Scope, actual promotion status, opt-outs and evidence
are in `docs/rsi-eval100/layout-round5-results.md`. Recording provenance does not itself enable a strategy.
Original experiment reports preserve the defaults of their own frozen versions.

Existing upstream commit/blob/hash pins are preserved. New paths use the null
Git OID and empty-content SHA-256 as **absence sentinels**, with `local.added=true`;
they were not imported from the pinned upstream commit. Every actual payload
has a local SHA-256. The unchanged repository checker verifies these hashes and
this ledger, and refuses an upstream sync over recorded local edits.

Refresh only this task's diff from the engine directory with:

```text
python tools/rsi_vendor.py --git "<git>" --base "24c88ec2b480e0fbb1e4b31cca9f981e4b28625e" --task "RSI-layout-round5" --branch "N2Simprove-by-zsh-layout-20261210" --report "docs/rsi-eval100/layout-round5-results.md"
```

This command does not change runtime code, symbols, the upstream commit, or the
repository checker. An upstream update must reconcile these local additions.

| File | Provenance |
| --- | --- |
| `README.md` | Local override |
| `docs/rsi-eval100/layout-round5-acceptance.json` | Local addition |
| `docs/rsi-eval100/layout-round5-plan.md` | Local addition |
| `docs/rsi-eval100/layout-round5-results.md` | Local addition |
| `netlist2schematic/common/retained_strategies.py` | Local addition |
| `netlist2schematic/flow/candidate_archive.py` | Local addition |
| `netlist2schematic/flow/candidate_pipeline.py` | Local override |
| `netlist2schematic/flow/candidate_state.py` | Local addition |
| `netlist2schematic/flow/presentation_eligibility.py` | Local addition |
| `netlist2schematic/flow/run_flow.py` | Local override |
| `netlist2schematic/layout/structured_placement.py` | Local override |
| `netlist2schematic/plugins/columns/branch_rows.py` | Local override |
| `netlist2schematic/plugins/columns/display_domains.py` | Local addition |
| `netlist2schematic/plugins/organization/branch_layout.py` | Local override |
| `netlist2schematic/plugins/organization/fork_domains.py` | Local addition |
| `netlist2schematic/plugins/organization/region_order.py` | Local addition |
| `netlist2schematic/plugins/passive_skeleton/module_alternatives.py` | Local override |
| `netlist2schematic/plugins/passive_skeleton/placement.py` | Local override |
| `netlist2schematic/plugins/passive_skeleton/port_shapes.py` | Local addition |
| `tests/test_candidate_archive.py` | Local addition |
| `tests/test_corresponding_branch_rows.py` | Local override |
| `tests/test_display_domains.py` | Local addition |
| `tests/test_fork_domains.py` | Local addition |
| `tests/test_junction_mirror_rows.py` | Local override |
| `tests/test_module_alternatives.py` | Local override |
| `tests/test_port_shapes.py` | Local addition |
| `tests/test_presentation_eligibility.py` | Local addition |
| `tests/test_region_order.py` | Local addition |
| `tests/test_retained_defaults.py` | Local addition |
| `tests/test_rsi_comparison.py` | Local addition |
| `tests/test_rsi_layout_changes.py` | Local addition |
| `tests/test_rsi_layout_continuation.py` | Local addition |
| `tests/test_rsi_layout_inventory.py` | Local addition |
| `tests/test_rsi_layout_roster.py` | Local addition |
| `tests/test_rsi_layout_summary.py` | Local addition |
| `tools/rsi_candidate_review.py` | Local addition |
| `tools/rsi_comparison.py` | Local addition |
| `tools/rsi_layout_changes.py` | Local addition |
| `tools/rsi_layout_continuation.py` | Local addition |
| `tools/rsi_layout_inventory.py` | Local addition |
| `tools/rsi_layout_panel.py` | Local addition |
| `tools/rsi_layout_summary.py` | Local addition |
| `tools/rsi_replay.py` | Local addition |

## RSI-main-integration-20261210 local experiment

Task branch: `N2Simprove-by-zsh-layout-20261210`. Task base: `3e014d2fd08a71682fcb5eeadc6e729bc41797f4`.
Scope, actual promotion status, opt-outs and evidence
are in `docs/rsi-eval100/main-integration-20261210.md`. Recording provenance does not itself enable a strategy.
Original experiment reports preserve the defaults of their own frozen versions.

Existing upstream commit/blob/hash pins are preserved. New paths use the null
Git OID and empty-content SHA-256 as **absence sentinels**, with `local.added=true`;
they were not imported from the pinned upstream commit. Every actual payload
has a local SHA-256. The unchanged repository checker verifies these hashes and
this ledger, and refuses an upstream sync over recorded local edits.

Refresh only this task's diff from the engine directory with:

```text
python tools/rsi_vendor.py --git "<git>" --base "3e014d2fd08a71682fcb5eeadc6e729bc41797f4" --task "RSI-main-integration-20261210" --branch "N2Simprove-by-zsh-layout-20261210" --report "docs/rsi-eval100/main-integration-20261210.md"
```

This command does not change runtime code, symbols, the upstream commit, or the
repository checker. An upstream update must reconcile these local additions.

| File | Provenance |
| --- | --- |
| `docs/rsi-eval100/main-integration-20261210.md` | Local addition |
| `docs/rsi-eval100/round3-plan.md` | Local addition |

## RSI-coupled-opt-20261211 local experiment

Task branch: `N2Simprove-by-zsh-coupled-opt-20261211`. Task base: `cf9ec49ee6fc2be85e63d57f4409915d313f4f92`.
Scope, actual promotion status, opt-outs and evidence
are in `docs/rsi-eval100/coupled-optimization-results.md`. Recording provenance does not itself enable a strategy.
Original experiment reports preserve the defaults of their own frozen versions.

Existing upstream commit/blob/hash pins are preserved. New paths use the null
Git OID and empty-content SHA-256 as **absence sentinels**, with `local.added=true`;
they were not imported from the pinned upstream commit. Every actual payload
has a local SHA-256. The unchanged repository checker verifies these hashes and
this ledger, and refuses an upstream sync over recorded local edits.

Refresh only this task's diff from the engine directory with:

```text
python tools/rsi_vendor.py --git "<git>" --base "cf9ec49ee6fc2be85e63d57f4409915d313f4f92" --task "RSI-coupled-opt-20261211" --branch "N2Simprove-by-zsh-coupled-opt-20261211" --report "docs/rsi-eval100/coupled-optimization-results.md"
```

This command does not change runtime code, symbols, the upstream commit, or the
repository checker. An upstream update must reconcile these local additions.

| File | Provenance |
| --- | --- |
| `docs/rsi-eval100/coupled-optimization-plan.md` | Local addition |
| `docs/rsi-eval100/coupled-optimization-results.md` | Local addition |
| `netlist2schematic/common/retained_strategies.py` | Local addition |
| `netlist2schematic/plugins/passive_skeleton/bridge_access.py` | Local addition |
| `netlist2schematic/plugins/passive_skeleton/bridge_reservation.py` | Local addition |
| `netlist2schematic/plugins/passive_skeleton/module_alternatives.py` | Local override |
| `netlist2schematic/plugins/passive_skeleton/module_geometry.py` | Local override |
| `netlist2schematic/plugins/passive_skeleton/normal_choice.py` | Local override |
| `netlist2schematic/plugins/passive_skeleton/placement.py` | Local override |
| `netlist2schematic/plugins/passive_skeleton/plan.py` | Local override |
| `netlist2schematic/plugins/passive_skeleton/port_shapes.py` | Local addition |
| `tests/test_branch_row_cost.py` | Local override |
| `tests/test_bridge_access.py` | Local addition |
| `tests/test_bridge_reservation.py` | Local addition |
| `tests/test_port_shapes.py` | Local addition |
| `tests/test_retained_defaults.py` | Local addition |
| `tests/test_rsi_coupled_review.py` | Local addition |
| `tools/rsi_candidate_review.py` | Local addition |
| `tools/rsi_coupled_review.py` | Local addition |
| `tools/rsi_layout_routing.py` | Local addition |
| `tools/rsi_replay.py` | Local addition |

## Routing-reliability-20261212 local experiment

Task branch: `N2Simprove-by-zsh-routing-20261212`. Task base: `416f7d7180a3674e90689c46e71567464cbccea4`.
Scope, actual promotion status, opt-outs and evidence
are in `docs/rsi-eval100/routing-reliability-results.md`. Recording provenance does not itself enable a strategy.
Original experiment reports preserve the defaults of their own frozen versions.

Existing upstream commit/blob/hash pins are preserved. New paths use the null
Git OID and empty-content SHA-256 as **absence sentinels**, with `local.added=true`;
they were not imported from the pinned upstream commit. Every actual payload
has a local SHA-256. The unchanged repository checker verifies these hashes and
this ledger, and refuses an upstream sync over recorded local edits.

Refresh only this task's diff from the engine directory with:

```text
python tools/rsi_vendor.py --git "<git>" --base "416f7d7180a3674e90689c46e71567464cbccea4" --task "Routing-reliability-20261212" --branch "N2Simprove-by-zsh-routing-20261212" --report "docs/rsi-eval100/routing-reliability-results.md"
```

This command does not change runtime code, symbols, the upstream commit, or the
repository checker. An upstream update must reconcile these local additions.

| File | Provenance |
| --- | --- |
| `docs/rsi-eval100/routing-reliability-plan.md` | Local addition |
| `docs/rsi-eval100/routing-reliability-results.md` | Local addition |
| `netlist2schematic/common/retained_strategies.py` | Local addition |
| `netlist2schematic/plugins/formal_output/formal_output.py` | Local override |
| `netlist2schematic/plugins/passive_skeleton/access_slots.py` | Local addition |
| `netlist2schematic/plugins/passive_skeleton/module_alternatives.py` | Local override |
| `netlist2schematic/plugins/passive_skeleton/packing_search.py` | Local override |
| `netlist2schematic/plugins/passive_skeleton/placement.py` | Local override |
| `netlist2schematic/plugins/passive_skeleton/supply_rows.py` | Local addition |
| `netlist2schematic/rendering/nearby_labels.py` | Local override |
| `netlist2schematic/routing/orthogonal_router.py` | Local override |
| `netlist2schematic/routing/routing_rules.py` | Local override |
| `netlist2schematic/routing/search_neighborhoods.py` | Local addition |
| `netlist2schematic/routing/track_sampling.py` | Local addition |
| `tests/test_access_slots.py` | Local addition |
| `tests/test_label_slot_completion.py` | Local addition |
| `tests/test_nearby_labels.py` | Local override |
| `tests/test_retained_defaults.py` | Local addition |
| `tests/test_rsi_bridge_layout.py` | Local addition |
| `tests/test_search_neighborhoods.py` | Local addition |
| `tests/test_supply_rows.py` | Local addition |
| `tests/test_track_sampling.py` | Local addition |

## RSI-local-axis local experiment

Task branch: `N2Simprove-by-zsh-local-axis-20261212`. Task base: `b797c3518a8ba88c6084f9dc46425452aa0cea09`.
Scope, actual promotion status, opt-outs and evidence
are in `docs/rsi-eval100/local-axis-results.md`. Recording provenance does not itself enable a strategy.
Original experiment reports preserve the defaults of their own frozen versions.

Existing upstream commit/blob/hash pins are preserved. New paths use the null
Git OID and empty-content SHA-256 as **absence sentinels**, with `local.added=true`;
they were not imported from the pinned upstream commit. Every actual payload
has a local SHA-256. The unchanged repository checker verifies these hashes and
this ledger, and refuses an upstream sync over recorded local edits.

Refresh only this task's diff from the engine directory with:

```text
python tools/rsi_vendor.py --git "<git>" --base "b797c3518a8ba88c6084f9dc46425452aa0cea09" --task "RSI-local-axis" --branch "N2Simprove-by-zsh-local-axis-20261212" --report "docs/rsi-eval100/local-axis-results.md"
```

This command does not change runtime code, symbols, the upstream commit, or the
repository checker. An upstream update must reconcile these local additions.

| File | Provenance |
| --- | --- |
| `docs/rsi-eval100/local-axis-evaluation.md` | Local addition |
| `docs/rsi-eval100/local-axis-plan.md` | Local addition |
| `docs/rsi-eval100/local-axis-results.md` | Local addition |
| `netlist2schematic/common/retained_strategies.py` | Local addition |
| `netlist2schematic/flow/aesthetic_flow.py` | Local override |
| `netlist2schematic/layout/local_axis.py` | Local addition |
| `netlist2schematic/layout/structured_placement.py` | Local override |
| `netlist2schematic/plugins/columns/column_layout.py` | Local override |
| `netlist2schematic/plugins/passive_skeleton/candidates.py` | Local override |
| `netlist2schematic/plugins/passive_skeleton/packing_recovery.py` | Local override |
| `tests/test_local_axis.py` | Local addition |
| `tests/test_retained_defaults.py` | Local addition |

## RSI-c2-axis local experiment

Task branch: `N2Simprove-by-zsh-c2-axis-20261213`. Task base: `96feb376f5e7f19c0674f1a9e7016f4a25602afa`.
Scope, actual promotion status, opt-outs and evidence
are in `docs/rsi-eval100/local-axis-results.md`. Recording provenance does not itself enable a strategy.
Original experiment reports preserve the defaults of their own frozen versions.

Existing upstream commit/blob/hash pins are preserved. New paths use the null
Git OID and empty-content SHA-256 as **absence sentinels**, with `local.added=true`;
they were not imported from the pinned upstream commit. Every actual payload
has a local SHA-256. The unchanged repository checker verifies these hashes and
this ledger, and refuses an upstream sync over recorded local edits.

Refresh only this task's diff from the engine directory with:

```text
python tools/rsi_vendor.py --git "<git>" --base "96feb376f5e7f19c0674f1a9e7016f4a25602afa" --task "RSI-c2-axis" --branch "N2Simprove-by-zsh-c2-axis-20261213" --report "docs/rsi-eval100/local-axis-results.md"
```

This command does not change runtime code, symbols, the upstream commit, or the
repository checker. An upstream update must reconcile these local additions.

| File | Provenance |
| --- | --- |
| `docs/rsi-eval100/local-axis-results.md` | Local addition |
| `netlist2schematic/common/retained_strategies.py` | Local addition |
| `netlist2schematic/flow/aesthetic_flow.py` | Local override |
| `netlist2schematic/layout/structured_placement.py` | Local override |
| `tests/test_local_axis.py` | Local addition |

## RSI-selection-taps local experiment

Task branch: `N2Simprove-by-zsh-rsi-selection-20261213`. Task base: `5ccb65fd3a565f796d2f9c13a55e586f228b0460`.
Scope, actual promotion status, opt-outs and evidence
are in `docs/rsi-eval100/selection-and-taps.md`. Recording provenance does not itself enable a strategy.
Original experiment reports preserve the defaults of their own frozen versions.

Existing upstream commit/blob/hash pins are preserved. New paths use the null
Git OID and empty-content SHA-256 as **absence sentinels**, with `local.added=true`;
they were not imported from the pinned upstream commit. Every actual payload
has a local SHA-256. The unchanged repository checker verifies these hashes and
this ledger, and refuses an upstream sync over recorded local edits.

Refresh only this task's diff from the engine directory with:

```text
python tools/rsi_vendor.py --git "<git>" --base "5ccb65fd3a565f796d2f9c13a55e586f228b0460" --task "RSI-selection-taps" --branch "N2Simprove-by-zsh-rsi-selection-20261213" --report "docs/rsi-eval100/selection-and-taps.md"
```

This command does not change runtime code, symbols, the upstream commit, or the
repository checker. An upstream update must reconcile these local additions.

| File | Provenance |
| --- | --- |
| `README.md` | Local override |
| `docs/candidate-pipeline.md` | Local override |
| `docs/candidate-selection.md` | Local override |
| `docs/flow-guide.md` | Local override |
| `docs/flow-walkthrough.md` | Local override |
| `docs/rsi-eval100/selection-and-taps.md` | Local addition |
| `netlist2schematic/common/retained_strategies.py` | Local addition |
| `netlist2schematic/flow/candidate_pipeline.py` | Local override |
| `netlist2schematic/flow/presentation_eligibility.py` | Local addition |
| `netlist2schematic/flow/route_choice.py` | Local addition |
| `netlist2schematic/plugins/organization/branch_layout.py` | Local override |
| `netlist2schematic/plugins/passive_skeleton/branch_tap.py` | Local addition |
| `netlist2schematic/plugins/passive_skeleton/normal_choice.py` | Local override |
| `tests/test_branch_tap.py` | Local addition |
| `tests/test_retained_defaults.py` | Local addition |
| `tests/test_route_choice.py` | Local addition |

## T274 port-driven composition

Port-driven alternative for new structured formal drawings, guarded by validated selection. Use --composition off to bypass it. Includes tests and paired evaluation.

| Path | Change |
| --- | --- |
| `netlist2schematic/flow/presentation_eligibility.py` | Local addition |
| `netlist2schematic/flow/candidate_pipeline.py` | Local override |
| `netlist2schematic/flow/run_flow.py` | Local override |
| `netlist2schematic/plugins/composition/__init__.py` | Local addition |
| `netlist2schematic/plugins/composition/alcoves.py` | Local addition |
| `netlist2schematic/plugins/composition/alternatives.py` | Local addition |
| `netlist2schematic/plugins/composition/arms.py` | Local addition |
| `netlist2schematic/plugins/composition/axis_reading.py` | Local addition |
| `netlist2schematic/plugins/composition/bands.py` | Local addition |
| `netlist2schematic/plugins/composition/bias_route.py` | Local addition |
| `netlist2schematic/plugins/composition/blocks.py` | Local addition |
| `netlist2schematic/plugins/composition/bridges.py` | Local addition |
| `netlist2schematic/plugins/composition/bundles.py` | Local addition |
| `netlist2schematic/plugins/composition/cascades.py` | Local addition |
| `netlist2schematic/plugins/composition/channel_reading.py` | Local addition |
| `netlist2schematic/plugins/composition/choose.py` | Local addition |
| `netlist2schematic/plugins/composition/compaction.py` | Local addition |
| `netlist2schematic/plugins/composition/comparison.py` | Local addition |
| `netlist2schematic/plugins/composition/compress.py` | Local addition |
| `netlist2schematic/plugins/composition/corridors.py` | Local addition |
| `netlist2schematic/plugins/composition/criterion.py` | Local addition |
| `netlist2schematic/plugins/composition/deck_order.py` | Local addition |
| `netlist2schematic/plugins/composition/decks.py` | Local addition |
| `netlist2schematic/plugins/composition/domains.py` | Local addition |
| `netlist2schematic/plugins/composition/driven_sections.py` | Local addition |
| `netlist2schematic/plugins/composition/fanouts.py` | Local addition |
| `netlist2schematic/plugins/composition/fold.py` | Local addition |
| `netlist2schematic/plugins/composition/forests.py` | Local addition |
| `netlist2schematic/plugins/composition/geometry.py` | Local addition |
| `netlist2schematic/plugins/composition/ladders.py` | Local addition |
| `netlist2schematic/plugins/composition/passages.py` | Local addition |
| `netlist2schematic/plugins/composition/perimeter.py` | Local addition |
| `netlist2schematic/plugins/composition/port_paths.py` | Local addition |
| `netlist2schematic/plugins/composition/ports.py` | Local addition |
| `netlist2schematic/plugins/composition/rank_projection.py` | Local addition |
| `netlist2schematic/plugins/composition/reading.py` | Local addition |
| `netlist2schematic/plugins/composition/replicas.py` | Local addition |
| `netlist2schematic/plugins/composition/retention.py` | Local addition |
| `netlist2schematic/plugins/composition/ribbons.py` | Local addition |
| `netlist2schematic/plugins/composition/search.py` | Local addition |
| `netlist2schematic/plugins/composition/sections.py` | Local addition |
| `netlist2schematic/plugins/composition/signal_order.py` | Local addition |
| `netlist2schematic/plugins/composition/stacks.py` | Local addition |
| `netlist2schematic/plugins/composition/stage_cover.py` | Local addition |
| `netlist2schematic/plugins/composition/tiers.py` | Local addition |
| `netlist2schematic/plugins/composition/topology.py` | Local addition |
| `netlist2schematic/plugins/composition/towers.py` | Local addition |
| `netlist2schematic/plugins/composition/tracks.py` | Local addition |
| `tests/test_port_composition.py` | Local addition |
| `tests/test_role_retention.py` | Local addition |
| `docs/rsi-eval100/composition-20261215.md` | Local addition |
| `docs/rsi-eval100/composition-20261215.csv` | Local addition |
| `tests/test_presentation_eligibility.py` | Local addition |
| `tests/test_shared_transistor_topology.py` | Local override |
| `tools/rsi_candidate_review.py` | Local addition |
| `tests/test_candidate_archive.py` | Local addition |
| `netlist2schematic/common/retained_strategies.py` | Local addition |
| `tests/test_replicas.py` | Local addition |
| `tests/test_signal_precedence.py` | Local addition |
| `tests/test_driven_sections.py` | Local addition |
| `tests/test_bias_route.py` | Local addition |
| `tests/test_domain_measures.py` | Local addition |
| `tests/test_decks.py` | Local addition |
| `tests/test_stage_cover.py` | Local addition |
| `tests/test_composition_backup.py` | Local addition |
| `tests/test_track_bounds.py` | Local addition |
| `tests/test_run_bounds.py` | Local addition |
| `netlist2schematic/routing/routing_rules.py` | Local override |
| `tests/test_fork_windows.py` | Local addition |
| `tests/test_terminal_columns.py` | Local addition |
| `tests/test_star_fanouts.py` | Local addition |
| `tests/test_occupied_passages.py` | Local addition |
| `netlist2schematic/plugins/power_rails/rail_core.py` | Local override |
| `tests/test_supply_clearance.py` | Local addition |
| `tests/test_transverse_projection.py` | Local addition |
| `tests/test_channel_reading.py` | Local addition |
| `tests/test_channel_compaction.py` | Local addition |
| `tests/test_projection.py` | Local addition |
| `tests/test_axis_selection.py` | Local addition |
| `docs/rsi-eval100/paired-projection-20261215.md` | Local addition |
| `docs/rsi-eval100/paired-projection-20261215.csv` | Local addition |

## T298 local experiment

Task branch: `N2S-release-unified-rsi-20261223`. Task base: `608174b47ff1e4201283e57b5298a6dbcdec12e5`.
Scope, actual promotion status, opt-outs and evidence
are in `tools/n2s_rsi/README.md`. Recording provenance does not itself enable a strategy.
Original experiment reports preserve the defaults of their own frozen versions.

Existing upstream commit/blob/hash pins are preserved. New paths use the null
Git OID and empty-content SHA-256 as **absence sentinels**, with `local.added=true`;
they were not imported from the pinned upstream commit. Every actual payload
has a local SHA-256. The unchanged repository checker verifies these hashes and
this ledger, and refuses an upstream sync over recorded local edits.

Refresh only this task's diff from the engine directory with:

```text
python tools/rsi_vendor.py --git "<git>" --base "608174b47ff1e4201283e57b5298a6dbcdec12e5" --task "T298" --branch "N2S-release-unified-rsi-20261223" --report "tools/n2s_rsi/README.md"
```

This command does not change runtime code, symbols, the upstream commit, or the
repository checker. An upstream update must reconcile these local additions.

| File | Provenance |
| --- | --- |
| `netlist2schematic/common/sa_common.py` | Local override |
| `netlist2schematic/common/sa_saved.py` | Local override |
| `netlist2schematic/flow/candidate_state.py` | Local addition |
| `netlist2schematic/flow/run_flow.py` | Local override |
| `netlist2schematic/plugins/composition/topology.py` | Local addition |
| `netlist2schematic/plugins/power_rails/power_rails.py` | Local override |
| `netlist2schematic/synthesis/branch_frames.py` | Local addition |
| `netlist2schematic/synthesis/bridge_lanes.py` | Local addition |
| `netlist2schematic/synthesis/contact_columns.py` | Local addition |
| `netlist2schematic/synthesis/delivery.py` | Local addition |
| `netlist2schematic/synthesis/engine.py` | Local addition |
| `netlist2schematic/synthesis/entry_tracks.py` | Local addition |
| `netlist2schematic/synthesis/outer_spines.py` | Local addition |
| `netlist2schematic/synthesis/search.py` | Local addition |
| `netlist2schematic/synthesis/terminal_bank.py` | Local addition |
| `tests/test_branch_frames.py` | Local addition |
| `tests/test_bridge_lanes.py` | Local addition |
| `tests/test_contact_columns.py` | Local addition |
| `tests/test_entry_tracks.py` | Local addition |
| `tests/test_formal_output.py` | Local override |
| `tests/test_outer_spines.py` | Local addition |
| `tests/test_rsi_measure.py` | Local addition |
| `tests/test_saved_resources.py` | Local addition |
| `tests/test_terminal_bank.py` | Local addition |
| `tests/test_unified_synthesis.py` | Local addition |
| `tools/n2s_judge/CHALLENGE.md` | Local addition |
| `tools/n2s_judge/CHECKS.md` | Local addition |
| `tools/n2s_judge/CROSSOVER.md` | Local addition |
| `tools/n2s_judge/DECISION31.md` | Local addition |
| `tools/n2s_judge/EXPERIMENT.md` | Local addition |
| `tools/n2s_judge/ITERATIONS.md` | Local addition |
| `tools/n2s_judge/METHOD.md` | Local addition |
| `tools/n2s_judge/README.md` | Local addition |
| `tools/n2s_judge/TRANSFER.md` | Local addition |
| `tools/n2s_judge/__init__.py` | Local addition |
| `tools/n2s_judge/__main__.py` | Local addition |
| `tools/n2s_judge/abstract.mjs` | Local addition |
| `tools/n2s_judge/adviser.py` | Local addition |
| `tools/n2s_judge/aggregate.py` | Local addition |
| `tools/n2s_judge/archive_visual.py` | Local addition |
| `tools/n2s_judge/atlas.html` | Local addition |
| `tools/n2s_judge/atlas.py` | Local addition |
| `tools/n2s_judge/balance.py` | Local addition |
| `tools/n2s_judge/ballot.py` | Local addition |
| `tools/n2s_judge/bias.py` | Local addition |
| `tools/n2s_judge/blind.py` | Local addition |
| `tools/n2s_judge/burden.py` | Local addition |
| `tools/n2s_judge/calibration.py` | Local addition |
| `tools/n2s_judge/challenger.py` | Local addition |
| `tools/n2s_judge/collect.py` | Local addition |
| `tools/n2s_judge/composition.py` | Local addition |
| `tools/n2s_judge/controls.py` | Local addition |
| `tools/n2s_judge/crossover.py` | Local addition |
| `tools/n2s_judge/delivery.py` | Local addition |
| `tools/n2s_judge/evidence.py` | Local addition |
| `tools/n2s_judge/evolution.py` | Local addition |
| `tools/n2s_judge/exchange_trial.py` | Local addition |
| `tools/n2s_judge/experiments.py` | Local addition |
| `tools/n2s_judge/field.py` | Local addition |
| `tools/n2s_judge/field_trace.py` | Local addition |
| `tools/n2s_judge/fit_next.py` | Local addition |
| `tools/n2s_judge/form.html` | Local addition |
| `tools/n2s_judge/fresh.py` | Local addition |
| `tools/n2s_judge/history.py` | Local addition |
| `tools/n2s_judge/interventions.py` | Local addition |
| `tools/n2s_judge/judge.py` | Local addition |
| `tools/n2s_judge/lab_book.py` | Local addition |
| `tools/n2s_judge/locks/distribution.json` | Local addition |
| `tools/n2s_judge/locks/field.json` | Local addition |
| `tools/n2s_judge/locks/lab.json` | Local addition |
| `tools/n2s_judge/locks/panels.json` | Local addition |
| `tools/n2s_judge/locks/r30.txt` | Local addition |
| `tools/n2s_judge/locks/r31.json` | Local addition |
| `tools/n2s_judge/locks/r32.json` | Local addition |
| `tools/n2s_judge/locks/reader-c.json` | Local addition |
| `tools/n2s_judge/locks/reader-t.json` | Local addition |
| `tools/n2s_judge/locks/responses31.json` | Local addition |
| `tools/n2s_judge/locks/test32.json` | Local addition |
| `tools/n2s_judge/locks/trace31.json` | Local addition |
| `tools/n2s_judge/locks/vintage.json` | Local addition |
| `tools/n2s_judge/material.py` | Local addition |
| `tools/n2s_judge/measure.py` | Local addition |
| `tools/n2s_judge/neighborhood.json` | Local addition |
| `tools/n2s_judge/norms.py` | Local addition |
| `tools/n2s_judge/observed.py` | Local addition |
| `tools/n2s_judge/orbits.py` | Local addition |
| `tools/n2s_judge/page.py` | Local addition |
| `tools/n2s_judge/page_study.py` | Local addition |
| `tools/n2s_judge/paired_example.py` | Local addition |
| `tools/n2s_judge/plates.cjs` | Local addition |
| `tools/n2s_judge/plates.py` | Local addition |
| `tools/n2s_judge/policies/p0.json` | Local addition |
| `tools/n2s_judge/policies/p1.json` | Local addition |
| `tools/n2s_judge/policies/p2.json` | Local addition |
| `tools/n2s_judge/policies/p3.json` | Local addition |
| `tools/n2s_judge/policies/p4.json` | Local addition |
| `tools/n2s_judge/policies/p5.json` | Local addition |
| `tools/n2s_judge/policies/r30.json` | Local addition |
| `tools/n2s_judge/policies/r31.json` | Local addition |
| `tools/n2s_judge/prospect.py` | Local addition |
| `tools/n2s_judge/protocol.py` | Local addition |
| `tools/n2s_judge/provenance.py` | Local addition |
| `tools/n2s_judge/rebind.py` | Local addition |
| `tools/n2s_judge/reference.py` | Local addition |
| `tools/n2s_judge/relations.py` | Local addition |
| `tools/n2s_judge/release.py` | Local addition |
| `tools/n2s_judge/replay.py` | Local addition |
| `tools/n2s_judge/revision.py` | Local addition |
| `tools/n2s_judge/rounds.py` | Local addition |
| `tools/n2s_judge/shadow.py` | Local addition |
| `tools/n2s_judge/sheet.py` | Local addition |
| `tools/n2s_judge/source_check.py` | Local addition |
| `tools/n2s_judge/speed.py` | Local addition |
| `tools/n2s_judge/tests/check_atlas.cjs` | Local addition |
| `tools/n2s_judge/tests/test_bias.py` | Local addition |
| `tools/n2s_judge/tests/test_rounds.py` | Local addition |
| `tools/n2s_judge/tests/test_rules.py` | Local addition |
| `tools/n2s_judge/trace.py` | Local addition |
| `tools/n2s_judge/transfer.py` | Local addition |
| `tools/n2s_judge/trial.py` | Local addition |
| `tools/n2s_judge/verify.py` | Local addition |
| `tools/n2s_judge/wayfinding.py` | Local addition |
| `tools/n2s_rsi/README.md` | Local addition |
| `tools/n2s_rsi/__init__.py` | Local addition |
| `tools/n2s_rsi/archive-lock.json` | Local addition |
| `tools/n2s_rsi/archive.py` | Local addition |
| `tools/n2s_rsi/calibration.py` | Local addition |
| `tools/n2s_rsi/continuation.py` | Local addition |
| `tools/n2s_rsi/controller.py` | Local addition |
| `tools/n2s_rsi/conventions-v1-diagnostic.json` | Local addition |
| `tools/n2s_rsi/conventions.json` | Local addition |
| `tools/n2s_rsi/conventions.py` | Local addition |
| `tools/n2s_rsi/credentials.py` | Local addition |
| `tools/n2s_rsi/dashboard.html` | Local addition |
| `tools/n2s_rsi/dashboard.py` | Local addition |
| `tools/n2s_rsi/evidence.py` | Local addition |
| `tools/n2s_rsi/gallery.py` | Local addition |
| `tools/n2s_rsi/gates.py` | Local addition |
| `tools/n2s_rsi/guidance.py` | Local addition |
| `tools/n2s_rsi/model.py` | Local addition |
| `tools/n2s_rsi/policy.json` | Local addition |
| `tools/n2s_rsi/readers.py` | Local addition |
| `tools/n2s_rsi/reading.py` | Local addition |
| `tools/n2s_rsi/reference.py` | Local addition |
| `tools/n2s_rsi/reserve.py` | Local addition |
| `tools/n2s_rsi/run.py` | Local addition |
| `tools/n2s_rsi/scoring.py` | Local addition |
| `tools/n2s_rsi/skill/n2s-rsi/SKILL.md` | Local addition |
| `tools/n2s_rsi/skill/n2s-rsi/agents/openai.yaml` | Local addition |
| `tools/n2s_rsi/solver.py` | Local addition |
| `tools/n2s_rsi/storage.py` | Local addition |
| `tools/n2s_rsi/tests/check_pages.cjs` | Local addition |
| `tools/n2s_rsi/tests/test_api_panels.py` | Local addition |
| `tools/n2s_rsi/tests/test_conventions.py` | Local addition |
| `tools/n2s_rsi/tests/test_coordination.py` | Local addition |
| `tools/n2s_rsi/tests/test_gates.py` | Local addition |
| `tools/n2s_rsi/tests/test_human.py` | Local addition |
| `tools/n2s_rsi/tests/test_journal.py` | Local addition |
| `tools/n2s_rsi/tests/test_offline.py` | Local addition |
| `tools/n2s_rsi/tests/test_reserve.py` | Local addition |
| `tools/n2s_rsi/tests/test_versions.py` | Local addition |
| `tools/n2s_rsi/tests/test_viewer.py` | Local addition |
| `tools/n2s_rsi/tests/test_vision.py` | Local addition |
| `tools/n2s_rsi/tests/test_web.py` | Local addition |
| `tools/n2s_rsi/version_git.py` | Local addition |
| `tools/n2s_rsi/version_records.py` | Local addition |
| `tools/n2s_rsi/versioning.py` | Local addition |
| `tools/n2s_rsi/viewer.py` | Local addition |
| `tools/n2s_rsi/vision.py` | Local addition |
| `tools/n2s_rsi/web.py` | Local addition |
| `tools/n2s_rsi/web_batch.cjs` | Local addition |
| `tools/rsi_measure.py` | Local addition |

## T300 contact alignment after routing

The R0015 generator change derives contact positions from incident pin directions and keeps the existing placement safeguards. The optional search uses remaining time and skips fixed devices, protected frames and unsupported grids. It keeps the validated result if the alternative increases length, bends or crossings, fails presentation checks or misses its deadline. The search does not run with cleanup disabled.

| Path | Change |
| --- | --- |
| `netlist2schematic/synthesis/contact_islands.py` | Move mutually constrained contacts as a unit and validate the entire resulting net geometry. |
| `netlist2schematic/synthesis/delivery.py` | Check the optional proposal after cleanup and retain the existing routed drawing when a gate fails. |
| `netlist2schematic/synthesis/port_seats.py` | Project eligible terminals onto actual pin axes and evaluate moves against the delivered drawing. |
| `tests/test_port_seats.py` | Exercise connected strips, paired arms, fixed guides, clearance, deadlines and presentation vetoes. |

## T301 · Branch routing and inline placement

The release carries the accepted R0019, R0030 and R0033 refinements
from research revisions `4b8d60d8`, `91381bf1` and `1b16b398`.
These optional passes operate on a verified drawing. Branch collection can
move a junction on a connection between pins of one device. Trunk growth
protects the local paths it receives after that step. A rejected refinement
leaves the last valid drawing available for delivery.

Disabling simplification or setting its duration to zero skips all three
passes. Otherwise, each polish attempt allows up to 0.42, 0.42 and 0.20
seconds of search for collection, trunk growth and passive placement,
respectively, subject to the remaining diagram budget. These allowances
are separate from the time assigned to the route simplifier. Building
occupancy and checking presentation can run past a local deadline.

| Path | Change |
| --- | --- |
| `netlist2schematic/synthesis/trace_lanes.py` | Connect related forks along one straight trunk where the resulting network remains legal and easier to follow. |
| `netlist2schematic/synthesis/inline_seats.py` | Balance leads on straight runs while preserving existing component rows, columns and junctions. |
| `netlist2schematic/synthesis/control_trees.py` | Preserve short local connections and passive paths when choosing how branches join a multi-terminal net. |
| `netlist2schematic/synthesis/delivery.py` | Check trunk changes before moving inline components and keep the existing verification and presentation gates. |
| `tests/test_trace_lanes.py` | Exercise fork rewiring and rejection of unsafe paths. |
| `tests/test_inline_seats.py` | Check alignment, placement restrictions and movement limits. |
| `tests/test_control_trees.py` | Check trunk alternatives, protected local connections and full routing validation. |

## T310 · R0050 drawing refinements

The three accepted stages use the generator changes from R0045 (`08614e39`),
R0047 (`6387c509`) and R0050 (`d448104b`). The product keeps its existing
resource checks, initial draft checks and final verification reserve.

- `netlist2schematic/synthesis/bridge_spans.py` places series components
  between their actual contacts before the existing inline spacing pass.
- `synthesis/control_contacts.py` and `synthesis/tree_exchange.py` choose
  control access and connection points without discarding the retained branches.
- `synthesis/contact_alignment.py` moves related terminals and wire segments
  together to remove short jogs.
- `synthesis/delivery.py` and `flow/presentation_eligibility.py` check the
  new drafts against the exported supply groups and label constraints.
  Disabling simplification skips these refinements. Search allowances are
  0.25, 0.48 and 0.26 seconds per polish attempt, bounded by the remaining
  drawing budget. Validation and export can take additional time.
- Regression coverage lives in `tests/test_bridge_spans.py`,
  `tests/test_tree_exchange.py` and `tests/test_contact_alignment.py`.

## T310 · Dual-loop research tools

The research tool changes under `tools/n2s_rsi/` come from `c2a8c1da..7ac1e905`.
The 3.2 policy uses signed score differences, decisive blind preferences and
the previous full run for timing. Web results remain a separate diagnostic.
Judge experiments record the source of a targeted reference review before
using independent validation. Codex readers submit sealed votes on new
studies that opt in. Explicit API mode supports resumable retries.

The research README and Skill retain deployment-specific configuration
through `N2S_RSI_ROOT` and require authorization for tracking and paid
operations. The product keeps its own generator, resource audit and export
checks. The measurement checkout is pinned separately. The research
archive, web assets generated during experiments and operator credentials
stay outside this release.
