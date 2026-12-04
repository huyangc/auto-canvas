# T231 report — round 2

## Summary

The bridge validated **333 of 661 gallery drawings**, including all 332 round‑1 successes. The additional drawing, `wj76fmt2de`, has two conductors named `gnd` by labels. The verifier now rejects a swap between authored ground conductors and accepts a formal-ground glyph whose junction moves to a fragment of its own conductor.

## Steps

| Plan step | Status | Evidence |
| --- | --- | --- |
| 1–2. Supply verification and controls | Done | The capacitor-pin swap fails with `NATIVE_SUPPLY_TERMINAL_WRONG_NET`. The legitimate split and all six earlier rejection controls pass their assertions. |
| 3. Profile | Done | Repeated low-rail names in the same Logical Net can use the next available engine rail alias even when the power domain is `none`. The profile test also exercises an already occupied alias. |
| 4. Naming owners | Done | The 211 emitted plans in the separate-group cohort contain 706 split Base Nets. Of these, 25 require a split label. |
| 5. Split fixtures | Done | The original two-filter slow test passes as written. A second hand-made project runs a formal ground through a junction to two RC branches. The layout produces two verified glyphs with eight strokes. |
| 6. Gallery | Done | 661 processed, zero skipped. Per-cohort counts, case IDs and binding audit totals are in [coverage.json](stats/coverage.json). |
| 7. Visual sample | Done | Regenerated all eight side-by-side pairs from the fresh run under `tmp/t231-visual/`. Their image hashes match the eight reviewed pairs. |

## Review findings addressed

| Finding | Fix and regression evidence | Valid before | Valid after | Newly valid IDs |
| --- | --- | ---: | ---: | --- |
| 1. Swapped supply pins | Each saved supply conductor records one source Base Net. Retained IDs, planned pins (including new markers) and authored pin memberships must agree. A source Net can give rise to several saved conductors. The round‑1 verifier accepted the two-filter swap of C1.2 and C2.2 even when the plan reported their swapped locations. The new unit test checks its rejection against the source document. | 332 | 332 | None |
| 2. Split glyph owner | The presentation check resolves the terminal or junction against saved conductors with the glyph’s validated source ID. The round‑1 verifier rejected the hand-made fixture with `NATIVE_SUPPLY_ARTWORK_WRONG_OWNER`. The new slow test checks the junction’s new Base Net ID, its Logical Net and the eight strokes. It also verifies rejection when the two conductors are already separate in the source and the glyph claims its sibling. | 332 | 332 | None |
| 3. Repeated rail alias | The profile uses the existing low-rail allocator for a repeated low-rail name within one group. The positive-rail allocator already handles repeated positive names. The gallery case keeps its native name and receives the engine aliases `gnd` and `agnd`. | 332 | 333 | `wj76fmt2de` |

To isolate findings 1 and 2, replayed all 378 round‑1 emitted plans through `applyNativePlan`, first with source membership checking and the original glyph ownership rule, then with fragment-aware ownership. Both replays produced the same 332 valid IDs. The other 283 cases had stopped before apply. Comparing both profile compilers on all 661 saved snapshots identified exactly one changed outcome, confirmed by the fresh end-to-end run for finding 3.

## Acceptance results

The interpreter named by the review imported NetworkX 3.7. In the commands below, `$PY` is `/private/tmp/claude-501/s/931121252636/scratchpad/n2s/.venv/bin/python`.

```text
pnpm --filter @icm/netlist2schematic-bridge... build
  exit 0, bridge and dependencies built
pnpm vitest run packages/netlist2schematic-bridge
  exit 0, 9 files and 65 tests passed
AUTO_CANVAS_N2S_PYTHON=$PY pnpm vitest run --mode slow --project slow packages/netlist2schematic-bridge/test
  exit 0, 1 file and 5 tests passed
AUTO_CANVAS_N2S_PYTHON=$PY node scripts/netlist2schematic-parity.mjs --adapter tmp/lead-adapter/integrations/auto_canvas_huyangc && git status --short packages/netlist2schematic-bridge/test/fixtures
  exit 0, clean fixture directory
rm -rf tmp/t231-corpus && AUTO_CANVAS_N2S_PYTHON=$PY pnpm n2s:corpus --input-dir tmp/inputs/gallery/projects --catalog tmp/inputs/gallery/catalog.json --out-dir tmp/t231-corpus
  exit 0, 661 processed in 300.66 seconds, 333 valid, zero wrong-net refusals
pnpm engines:vendor:check
  exit 0, 593 files verified at e19aad88dd342afddd5ed95529fadfbb92878389
pnpm format:check && pnpm docs:check && pnpm lint && pnpm deadcode && pnpm typecheck
  exit 0, formatting and links passed, oxlint reported zero errors, Knip and TypeScript passed
pnpm test:local
  exit 0 on rerun, 925 files passed and 2 skipped, 10,555 tests passed and 7 skipped
```

All 661 input files matched their SHA‑256 manifest before and after the run. For all 332 retained round‑1 cases, the saved project, SVG and plan matched byte for byte (996 files). All 332 validation reports also matched after substituting the absolute run directory in the output path. The 74 T230 baseline cases passed the same comparisons against T230. Git status was clean for the vendor tree and the parity fixtures.

## Investigation results

| T230 population | Cases | Valid in round 2 | Refused in round 2 |
| --- | ---: | ---: | ---: |
| Baseline valid | 74 | 74 | 0 |
| Wrong supply terminal net | 69 | 69 | 0 |
| Separate same-named conductors | 359 | 190 | 169 |
| Other refusals | 159 | 0 | 159 |
| **Total** | **661** | **333** | **328** |

The one round‑1 alias collision became valid. The remaining refusal counts are below. The machine-readable counts distinguish the individual device interfaces.

| Refusal | All cases | Separate-group cohort |
| --- | ---: | ---: |
| Unsupported instance binding | 191 | 99 |
| Unsupported device class | 35 | 14 |
| Drawn pins disagree with device interface | 30 | 15 |
| Heterogeneous op-amp geometries | 1 | 0 |
| Supply alias vocabulary exhausted | 2 | 2 |
| Engine could not verify a routing candidate | 12 | 7 |
| Split label lacks a visible contact | 10 | 10 |
| Split group lacks a name | 1 | 1 |
| `NATIVE_ELECTRICAL_EQUIVALENCE_FAILED` | 36 | 14 |
| `NATIVE_ROUTE_AUDIT_FAILED` | 8 | 6 |
| `NATIVE_TRANSACTION_REJECTED` | 1 | 0 |
| `NATIVE_SIGNAL_LOOP_ADDED` | 1 | 1 |

### Owner census and label binding

The pre-implementation T230 prototype emitted plans for 207 of the 359 separate-group drawings. Its 686 split Base Nets included 536 with a kept marker only, 109 with a formal owner only, 10 with kept and generated markers, eight with a formal owner and a generated marker, and 23 with neither. In the fresh round‑2 census, 211 drawings emitted a plan. The other 148 stopped before plan generation and account for 682 split Base Nets.

| Planned owner before adding a split label | All emitted plans | Valid drawings |
| --- | ---: | ---: |
| Kept power marker only | 542 | 503 |
| Generated power marker only | 2 | 2 |
| Formal terminal only | 119 | 101 |
| Kept and generated markers | 10 | 7 |
| Formal terminal and generated marker | 8 | 3 |
| Requires a pin-anchored label | 25 | 25 |
| **Split Base Nets** | **706** | **641** |

Across the 333 valid outputs, `resolveNetLabelBinding` resolved all **584** newly added net labels to the intended saved conductor, Logical Net name and scope. These included **25 split-group labels on nine drawings**. All 25 had the expected owner-addressed claim and pin-tip anchor. The 2,647 input Base Nets had unique per-drawing aliases. The 641 Base Nets in 236 authored split groups kept their Logical Net identities. Nine were further partitioned, and zero saved conductors mixed pins from different authored members.

### Visual sample

All eight regenerated pairs match the round‑1 sample pixel for pixel as verified by PNG hashes.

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

The first-contact label placement can overlap wires and symbols, as shown in the sample. The sandbox denied the shared memory required by the disposable PostgreSQL instance for the full test suite. The suite ran with loopback PostgreSQL after escalation. The first full run passed all assertions but exited 1 after an unhandled rejection in the editor RNL import test. A fresh full run passed in 59.91 seconds.
