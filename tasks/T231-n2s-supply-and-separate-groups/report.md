# T231 report — round 3

## Summary

The formal `0` regression now passes. The second conductor keeps its engine alias `vss` and receives a four-stroke ground glyph. The label-only `0` case now receives two ground markers and two ground-domain claims. Its transaction succeeds, but electrical equivalence rejects the added `VSS` subcircuit pin. The round remains partial pending a decision on the export semantics of label-only node `0`.

## Steps

| Plan step | Status | Evidence |
| --- | --- | --- |
| 1–2. Supply verification and controls | Done | All 65 fast bridge tests pass, including split membership, foreign pins, scope changes, open connections, naming owners and the capacitor-pin swap. |
| 3. Profile | Done | Both variants use the existing aliases. The original two-filter slow test still verifies one alias per Base Net. |
| 4. Native plan | Done | The source Logical Net supplies the ground classification to marker creation and to both the terminal-owned and junction-owned glyph paths. |
| 5. Split fixture and slow tests | Partial | Both new cases derive from the committed two-filter fixture. The formal-port case and all five existing slow tests pass. The label-only case exposes the export difference below. |
| 6. Gallery | Done | 661 inputs, 333 valid, all 333 round-2 successes retained and zero wrong-net refusals. | |
| 7. Visual sample | Done | Regenerated eight human/layout pairs under `tmp/t231-visual/`. All eight PNG hashes matched the reviewed sample. | |

## Review findings addressed

1. **Label-only node `0`**. Before the change, conductor `0-1` acquired a ground claim and `0-2` acquired a VDD claim. The transaction failed with “Transaction connects incompatible power markers.” The new plan classifies both from the native name `0`. On replay, the edit transaction succeeds and both markers have style `ground`, pin `0` and a global power-marker claim named `0` with domain `ground`. The end-to-end acceptance assertion still fails with `NATIVE_ELECTRICAL_EQUIVALENCE_FAILED`.
2. **Formal node `0` on the second conductor**. The original layout returned `valid` with `style: "negative-cap"` and `sourceSymbol: "vdd-port"` on port `G2`. It now returns `valid` with `style: "ground"` and `sourceSymbol: "ground"`. The first conductor retains its ground marker and claim, and both conductors resolve to the same ground-domain Logical Net. The planner passes the native classification to both formal glyph calls so the routing alias can stay stable. The existing formal-ground junction test also passes.

## Acceptance results

`$PY` below is `/private/tmp/claude-501/s/931121252636/scratchpad/n2s/.venv/bin/python`, with NetworkX 3.7.

```text
pnpm --filter @icm/netlist2schematic-bridge... build
  exit 0
pnpm vitest run packages/netlist2schematic-bridge
  exit 0, 9 files and 65 tests passed
AUTO_CANVAS_N2S_PYTHON=$PY pnpm vitest run --mode slow --project slow packages/netlist2schematic-bridge/test
  exit 1, 6 passed and 1 failed
  draws ground on both conductors of a label-only split 0 net
  NATIVE_ELECTRICAL_EQUIVALENCE_FAILED: Native electrical connectivity or exported terminal order changed; the drawing was preserved.
AUTO_CANVAS_N2S_PYTHON=$PY node scripts/netlist2schematic-parity.mjs --adapter tmp/lead-adapter/integrations/auto_canvas_huyangc && git status --short packages/netlist2schematic-bridge/test/fixtures
  exit 0, clean fixture directory
rm -rf tmp/t231-corpus && AUTO_CANVAS_N2S_PYTHON=$PY pnpm n2s:corpus --input-dir tmp/inputs/gallery/projects --catalog tmp/inputs/gallery/catalog.json --out-dir tmp/t231-corpus
  exit 0, processed 661, skipped 0 in 303.78 seconds, 333 valid
pnpm engines:vendor:check
  exit 0, 593 vendor files verified at e19aad88dd342afddd5ed95529fadfbb92878389
pnpm format:check && pnpm docs:check && pnpm lint && pnpm deadcode && pnpm typecheck
  exit 0, formatting, Markdown links, oxlint, Knip and TypeScript passed
pnpm test:local
  exit 0, 925 files passed and 2 skipped, 10,555 tests passed and 7 skipped
```

The full local suite used a disposable loopback PostgreSQL server because the sandbox denied the shared memory needed by `initdb`. The runner stopped the server after the suite.

## Investigation results

### Why the label-only case remains open

The input has two physically separate capacitor pins. Each has a global net label named `0`. Their Logical Net has power domain `none`, and the cell has no declared interface pins. I replayed the emitted edits through `executeTransaction` and compared the graphs produced by `projectElectricalGraph` on the source and resulting documents. Both graphs have status `ready`.

| Exported identity | Source | Applied plan |
| --- | --- | --- |
| Ground-related graph label | `global:0` | `port:0:VSS` |
| Exported formal pins | none | `VSS` at index 0 |

The equivalence checker exports with `groundPin: "pin"`. Once the generated claims give the group domain `ground`, the exporter recognizes the cell as reaching ground and adds a formal pin. This changes its caller-visible interface. The slow test retains the requested `valid` assertion and reproduces the refusal. [Electrical graph construction](../../packages/netlist/src/equivalence.ts) · [Ground detection](../../packages/netlist/src/extract-ground-pin.ts) · [Subcircuit pin construction](../../packages/netlist/src/extract-cell.ts)

### Gallery coverage and naming owners

| T230 population | Inputs | Valid in round 3 |
| --- | ---: | ---: |
| Baseline valid | 74 | 74 |
| Wrong supply terminal net | 69 | 69 |
| Separate same-named groups | 359 | 190 |
| Other refusals | 159 | 0 |
| **Total** | **661** | **333** |

All case IDs retained their round-2 lead-run status, refusal stage and code. The 328 refusals comprise 191 unsupported instance bindings, 35 unsupported device classes, 30 drawn-pin mismatches, one mixed op-amp geometry, two exhausted supply vocabularies, 13 engine routing refusals, ten split nets without a visible label contact and one unnamed split group. Apply rejected 35 for electrical equivalence, eight for routing audit, one for a rejected transaction and one for an added signal loop. There were zero new refusal codes and zero `NATIVE_SUPPLY_TERMINAL_WRONG_NET` refusals. [Counts and case IDs](stats/coverage.json)

The source projects matched their SHA-256 manifest before and after the run. All 222 baseline files (74 saved projects, SVGs and plans) were byte-identical to T230. Against round 2, all 999 corresponding files also matched. The 74 baseline and 333 round-2 validation reports matched after substituting only the absolute run-directory prefix. Git status was clean under both the vendor tree and the parity fixtures.

Of the 359 separate-group cases, 210 produced a native plan. The 149 that stopped earlier account for 684 source Base Nets in split groups. The owner census covers all 704 split Base Nets in the emitted plans.

| Owner before adding a split label | Emitted plans | Valid drawings |
| --- | ---: | ---: |
| Kept power marker only | 542 | 503 |
| Generated power marker only | 2 | 2 |
| Formal terminal only | 117 | 101 |
| Kept and generated markers | 10 | 7 |
| Formal terminal and generated marker | 8 | 3 |
| Requires an added split label | 25 | 25 |
| **Total split Base Nets** | **704** | **641** |

The binding audit called `resolveNetLabelBinding` for all 584 newly added net labels in valid outputs. All resolved to the intended physical conductor with the source name and scope. That count includes 25 split labels on nine drawings. All 25 had an owner-addressed claim and a pin-tip anchor. All 2,647 input Base Nets had unique per-drawing aliases. The 641 Base Nets in 236 split groups retained their identity. Nine divided further, and zero saved conductors mixed authored members.

### Visual sample

The fresh human/layout pairs matched the eight previously inspected images byte for byte. Their visible overlaps are listed below.

| Cohort | Case | Label overlap in the layout |
| --- | --- | --- |
| Split supply | `296p9s5vn2` | Bias and input labels touch MOS outlines or vertical wires. The VDD cap labels are clear. |
| Split supply | `2b6xxwhh59` | Horizontal wires cross both VDD labels and Vinn. |
| Split supply | `btp7aaeaft` | A vertical cap lead crosses VDD above M3. The I4 annotation crowds the output label. |
| Split supply | `x8wctv9v73` | R2 lies on its horizontal wire. |
| Separate groups | `2mh5d5sxhh` | A and B sit on gate leads and touch left-facing gate artwork. |
| Separate groups | `3m85qkkgkt` | X touches the vertical conductors at Q1 and I1. |
| Separate groups | `d294ejx3g9` | CLK and CLKB overlap the gate leads and crowd M2 and M4. |
| Separate groups | `s75dft4ssy` | Phase labels overlap MOS gates and the voltage-source leads. |

## Deviations and open questions

The owner needs to decide how a label-only node `0` should export before and after layout. The requested ground-domain claims change the interface under the current export contract. I stopped at that boundary as directed in the round-3 review. The earlier visual sample also documents pin-tip labels that touch device artwork or wires.
