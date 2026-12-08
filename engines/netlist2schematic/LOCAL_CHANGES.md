# Local engine changes

The upstream blobs and normalized SHA-256 values remain pinned in `VENDOR.json`. Its local hashes identify the bytes used by the bridge. Reconcile the following files when updating the upstream engine.

| Task | File | Change |
| --- | --- | --- |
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
