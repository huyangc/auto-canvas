# T231 report — round 1

## Summary

The bridge validated **332 of 661 drawings (50.2%)**, up from 74. It recovered all 69 drawings previously refused for a supply terminal on the wrong Base Net and 189 of the 359 drawings with separate same-named conductors. All 74 baseline-valid cases passed again.

The verifier distributes planned supply pins by their saved Base Net membership and checks each conductor's naming owners and geometry. The planner assigns a separate alias to each authored Base Net and adds a pin-anchored name claim when the conductor needs one. In the 332 valid outputs, 23 new split-group labels were needed.

## Steps

| Step                   | Status | Evidence                                                                                                                                                                                                                                    |
| ---------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Supply verification | Done   | The saved membership must be unique. Pooling planned entries requires the same source Logical Net, name and scope. Every saved Base Net in a split supply must have a connected naming owner. The remaining-guide check covers the new IDs. |
| 2. Verifier controls   | Done   | A two-conductor ground passed. Six negative controls rejected a foreign pin, duplicate membership, a changed scope, a severed wire, a conductor with only a global declaration, and accidental pooling of two source Logical Nets.          |
| 3. Profile             | Done   | Repeated ground and VDD rails use the engine's rail vocabulary. Repeated signal names in the same group receive a deterministic Base Net alias.                                                                                             |
| 4. Naming owners       | Done   | The plan retains formal and marker owners, preserves ground artwork on the second ground alias and attaches each needed label to its first visible device pin. The owner census is below.                                                   |
| 5. Split fixture       | Done   | Two hand-built RC branches exercise separate ground, VDD and MID conductors. The slow test checks the six aliases, exact named Base Net partitions, both required labels and source bytes through the public layout entry point.            |
| 6. Gallery             | Done   | The fresh run covers all 661 input IDs. [Counts and case IDs](stats/coverage.json)                                                                                                                                                          |
| 7. Visual sample       | Done   | Eight pairs of input and output drawings are available locally in `tmp/t231-visual/index.html`, with individual SVGs and paired PNGs.                                                                                                       |

## Review findings addressed

Round 1 contained environment information and no must-fix findings.

## Acceptance results

The Python interpreter was `/private/tmp/claude-501/s/931121252636/scratchpad/n2s/.venv/bin/python`, with NetworkX 3.7. In the commands below, `$PY` denotes that path.

```text
pnpm --filter @icm/netlist2schematic-bridge... build
  exit 0, all bridge dependencies and the bridge built
pnpm vitest run packages/netlist2schematic-bridge
  exit 0, 9 files and 63 tests passed
AUTO_CANVAS_N2S_PYTHON=$PY pnpm vitest run --mode slow --project slow packages/netlist2schematic-bridge/test
  exit 0, 1 file and 4 tests passed
AUTO_CANVAS_N2S_PYTHON=$PY node scripts/netlist2schematic-parity.mjs --adapter tmp/lead-adapter/integrations/auto_canvas_huyangc && git status --short packages/netlist2schematic-bridge/test/fixtures
  exit 0, clean fixture directory
rm -rf tmp/t231-corpus && AUTO_CANVAS_N2S_PYTHON=$PY pnpm n2s:corpus --input-dir tmp/inputs/gallery/projects --catalog tmp/inputs/gallery/catalog.json --out-dir tmp/t231-corpus
  exit 0, processed 661 and skipped 0 in 288.60 seconds, 332 valid, 74 baseline cases retained, 0 NATIVE_SUPPLY_TERMINAL_WRONG_NET
pnpm engines:vendor:check
  exit 0, 593 files verified at e19aad88dd342afddd5ed95529fadfbb92878389
pnpm format:check && pnpm docs:check && pnpm lint && pnpm deadcode && pnpm typecheck
  exit 0, formatting and Markdown links passed, oxlint reported 0 errors, Knip and TypeScript passed
pnpm test:local
  exit 0, 925 files passed and 2 skipped, 10,553 tests passed and 7 skipped
```

The full suite used a disposable PostgreSQL database on loopback. The sandbox denied PostgreSQL shared memory on the first attempt. The authorized rerun started the database, ran the suite and shut it down.

All 661 gallery input hashes match their pre-run values and the gallery catalog. For the 74 baseline successes, the saved project, SVG and native plan matched byte for byte (222 files). The 74 native validation reports matched byte for byte after substituting the run directory in their absolute `output` field. The oracle goldens also matched. The vendor tree and existing fixtures have clean Git status.

## Investigation results

### Corpus outcomes

| Baseline population            | Drawings | Valid now | Refused now |
| ------------------------------ | -------: | --------: | ----------: |
| Valid                          |       74 |        74 |           0 |
| Wrong supply terminal net      |       69 |        69 |           0 |
| Separate same-named conductors |      359 |       189 |         170 |
| Other refusals                 |      159 |         0 |         159 |
| **Total**                      |  **661** |   **332** |     **329** |

Two drawings beyond the prototype's 187 now pass, `h79fjtcvaw` and `p85m2pf92t`. The prototype required a device contact even for a Base Net with a formal owner. Skipping that redundant label lets both plans complete. All 187 prototype successes remain valid.

| Remaining refusal                                            | All drawings | Separate-group cohort |
| ------------------------------------------------------------ | -----------: | --------------------: |
| Unsupported instance binding                                 |          191 |                    99 |
| Unsupported native device class                              |           35 |                    14 |
| Drawn pins disagree with the native MOS or passive interface |           30 |                    15 |
| Heterogeneous op-amp geometries                              |            1 |                     0 |
| Supply alias vocabulary exhausted                            |            2 |                     2 |
| Distinct nets collide on a layout alias                      |            1 |                     1 |
| Engine cannot verify a routing candidate                     |           12 |                     7 |
| Label required but no visible device contact                 |           10 |                    10 |
| Separate group has no name                                   |            1 |                     1 |
| `NATIVE_ELECTRICAL_EQUIVALENCE_FAILED`                       |           36 |                    14 |
| `NATIVE_ROUTE_AUDIT_FAILED`                                  |            8 |                     6 |
| `NATIVE_TRANSACTION_REJECTED`                                |            1 |                     0 |
| `NATIVE_SIGNAL_LOOP_ADDED`                                   |            1 |                     1 |

### Naming owners and binding

Before implementing owner selection, I examined all 359 cases in the T230 separate-group run. Of those, 207 produced a native plan. Among their 686 split Base Nets, 536 had only a kept marker, 109 had only a formal owner, 10 had both kept and generated markers, and 8 had a formal owner and a generated marker. The remaining 23 carried source labels, 14 anchored to old routes and 9 at free positions. None of these 23 had a planned marker or formal owner.

The production census covers all 359 drawings. Of those, 210 produced a native plan with 696 split Base Nets. The other 149 drawings, with 692 split Base Nets, stopped before a plan was emitted and have no planned owner to count. Each row below counts a Base Net once.

| Planned owner before adding the split label | All emitted plans | Valid outputs |
| ------------------------------------------- | ----------------: | ------------: |
| Kept power marker with matching claim       |               538 |           499 |
| Formal terminal                             |               117 |            99 |
| Kept and generated power markers            |                10 |             7 |
| Formal terminal and generated power marker  |                 8 |             3 |
| Requires a new pin-anchored label           |                23 |            23 |
| **Split Base Nets**                         |           **696** |       **631** |

Across every valid output, the binding audit called `resolveNetLabelBinding` for all **578 newly added net labels**. All resolved to the intended saved conductor and Logical Net name and scope. This includes **23 split-group labels on eight drawings**. For those 23, the audit also resolved the anchor to the planned device pin tip and checked the owner-addressed claim's Base Net, name and scope. There were zero mismatches. The local audits can be rerun with `node tmp/t231-measure.mjs` and `node tmp/t231-divisions.mjs tmp/t231-corpus`.

All 2,629 Base Nets in the valid inputs received unique per-drawing aliases. The 631 Base Nets belonging to 232 authored split groups retained their Logical Net name and scope. Nine were further partitioned during apply. No saved conductor pooled terminals from different authored members of those groups.

### Visual sample

| Cohort          | Case         | Observation in the generated layout                                                                                                                     |
| --------------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Split supply    | `296p9s5vn2` | The two VDD cap labels are clear. Several existing bias and input labels touch MOS outlines or vertical wires.                                          |
| Split supply    | `2b6xxwhh59` | The top horizontal wire runs through both VDD labels. Another horizontal wire crosses Vinn.                                                             |
| Split supply    | `btp7aaeaft` | A vertical cap lead crosses the VDD text above M3. The I4 annotation crowds the output label.                                                           |
| Split supply    | `x8wctv9v73` | The R2 label lies on its horizontal wire. The retained dashed stage frame also intersects the lower circuit.                                            |
| Separate groups | `2mh5d5sxhh` | The new A and B labels sit directly on gate leads. On the left-facing gates the letters touch the gate artwork.                                         |
| Separate groups | `3m85qkkgkt` | The new X labels touch the vertical conductors at the Q1 and I1 contacts. The I1 label area also contains the blue source annotation.                   |
| Separate groups | `d294ejx3g9` | CLK and CLKB overlap gate leads and crowd the M2 and M4 symbols.                                                                                        |
| Separate groups | `s75dft4ssy` | The phase labels overlap MOS gate artwork and the two voltage-source leads. Several authored phase annotations also remain at their previous positions. |

## Deviations and open questions

Label overlap remains a presentation limitation of the requested first-contact placement. Electrical binding passed for every new label in the gallery. The visual review covered eight drawings. The task statistics contain only counts and case IDs. The source drawings, generated layouts and visual pairs are under `tmp/`.
