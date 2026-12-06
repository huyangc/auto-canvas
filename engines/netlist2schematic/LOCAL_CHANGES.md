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
