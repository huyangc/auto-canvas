# T261 report — round 1

## Summary

Algorithm B publishes the captured Common-Source Amplifier with all four authored ground instances physically connected to their original nets. Three needed new seats. The browser applied the edits atomically and verified electrical equivalence, signal wiring, supply wiring and the routing audit. The engine net aliases and the four original ground IDs are preserved.

## Steps

| Step | Status | Notes |
| --- | --- | --- |
| 1 | Done | Built the bridge and reproduced the electrical refusal from the captured worker request. |
| 2 | Partial | Named single-marker base nets have no same-base device pin. The exception and evidence are recorded below. The planner records surplus marker instances and their home pins. It ranks staged device pins on the source base net by physical conductor membership, source distance and a deterministic terminal key. A native MOS body landing can host a marker on a body-only net. |
| 3 | Done | After the ordinary marker seats, the adapter searches for a short orthogonal connection on the placement grid, trying the authored orientation first. It can extend a short open engine stub. Candidate symbol bounds clear neighboring symbols, wires and labels. The audit checks the resulting routes. Each accepted seat records its marker, home pin, position and replay edits. |
| 4 | Done | A failed search produces structured native validation with code `NATIVE_MARKER_UNSEATED` and the marker ID. The existing web worker reads the validation message and its editor mapping presents `AUTO_LAYOUT_REFUSED`. The message names Algorithm B. |
| 5 | Done | Added route-connected and contact-only RC cases, a pin enclosed by foreign wires, and atomic editor replay of the captured amplifier. The routed RC case puts the marker closer to a different pin on the same net to exercise conductor priority. |
| 6 | Done | Completed all 661 gallery cases, compared published project and SVG bytes, and visually inspected every newly completed SVG. |

## Review findings addressed

The round 1 review contains dispatch information and the main gallery baseline. It lists no must-fix findings.

## Acceptance results

Run from the task worktree with `AUTO_CANVAS_N2S_PYTHON="$PWD/tmp/n2s-venv/bin/python"`.

```text
pnpm engines:vendor:check → 0. OK, 712 files, 189 recorded local changes.
pnpm format:check && pnpm docs:check && pnpm lint && pnpm deadcode && pnpm typecheck → 0.
  Formatting passed. Markdown links validated in 74 files. Lint reported 0 errors.
pnpm vitest run packages/netlist2schematic-bridge scripts apps/editor/src/features/auto-layout → 0.
  55 files passed, 561 tests passed.
pnpm vitest run --config vitest.config.ts --mode slow --project slow --maxWorkers=1 packages/netlist2schematic-bridge → 1 (expected).
  24 passed, 1 failed. plan.slow.test.ts:147, native RC serialized project golden.
  The RC result itself was valid and electrically equivalent.
pnpm n2s:corpus --result-policy editable --layout-budget adaptive --input-dir tmp/inputs/gallery/projects --catalog tmp/inputs/gallery/catalog.json --out-dir tmp/t261-after → 0.
  Processed 661, skipped 0 in 863.51 seconds.
node tmp/compare-corpus.mjs tmp/t261-main tmp/t261-after → 0.
  Main     521 valid, 2 editable drafts, 138 failed.
  Round 1  528 valid, 2 editable drafts, 131 failed.
  Regressed 0, previously valid outputs changed 5, files checked 1042, newly complete 7.
```

The first sandboxed fast run could not bind the launcher's loopback port, and the notebook build initially lacked compiled editor workspace packages. Built the local editor prerequisites. The final fast run used host loopback access. The slow suite's process-group test also needed host access to `ps`. No dependency installation was required.

### Gallery changes

The table covers all changed publication statuses, project/SVG pairs and native refusal codes. All 516 other previously valid drawings and both editable drafts retained byte-identical project and SVG files. The seven adaptive-variance cases named in the plan had identical outcomes and published bytes in this full run.

| Drawing | Before → after | Verified change or SVG observation |
| --- | --- | --- |
| `2sdassf7em` | failed → valid | GND1 and GND2 finish the vertical stubs below I3 and I4. Both ground bars are clear in the SVG. The drawing also contains detached source text. |
| `eafrm5c3q9` | failed → valid | The VDD1 bar branches from R1.1 at the upper-right of the parallel RLC load. |
| `ec4pqk2sbd` | failed → valid | The copied VDD bar is wired to R1-copy-1.1, clear of the resistor body. The separate VDD annotation remains next to Vout. |
| `f1a0b46a-180f-47cc-9bb2-815554aa7575` | failed → valid | The gallery amplifier shows all four ground symbols. The drain branch clears M1, CGS has a ground below it, and the input source's negative pin turns down to ground. |
| `faf6sbq7bc` | failed → valid | Three grounds end short branches at X1-copy-1.2, C1.2 and R2.2. The SVG shows them at the switch, capacitor and load resistor. |
| `hrya6nrqet` | failed → valid | The two grounds sit next to R1.2 and V4.− on different halves of the drawing. The existing “Variant” arrow remains to the right. |
| `tgz65cq5kt` | failed → valid | The copied VDD bar connects above the resistor on a short branch. Its separate VDD annotation still overlaps the inductor output. |
| `ced3zr4rr6` | valid → valid | Four authored grounds follow two distinct switch instances, C2 and R3. |
| `gn3g4kzvjv` | valid → valid | GND1 follows M1.B. The separate named VDD3 base net has no device pin. |
| `j8ap3bv7d6` | valid → valid | The authored GND instance follows MN2.S. |
| `sbdmdbt4wt` | valid → valid | VDD1 follows M2.B on its original cell-default base net. |
| `z9mewmgkst` | valid → valid | Three grounds follow emitter pins QREF1.E, QM.E and Q1.E. |
| `xtqkr89xy3` | failed → failed | The refusal changed from the route audit to `NATIVE_MARKER_UNSEATED`. GND1-copy-2 is alone on an unnamed base net with no home pin. |
| `zsgcm4w69n` | failed → failed | The refusal changed from electrical equivalence to `NATIVE_MARKER_UNSEATED`. The search found no acceptable short connection for GND1-copy-3 at I2.−. |

I rendered and inspected the newly complete SVGs. As a control, I replayed their final engine candidates with the new marker-seat records omitted. Six reproduced the electrical refusal. On `faf6sbq7bc` the audit instead rejected the contact-follow wire that crossed C1 and R5. On `hrya6nrqet` the final candidate differs from main’s candidate. Replaying main’s candidate with seating still failed the unchanged route audit. The final candidate required seating to pass electrical verification.

## Investigation results

The clean worker run from the captured request produced `NATIVE_ELECTRICAL_EQUIVALENCE_FAILED` and zero editor edits. Removing `route-ui-25` split `GND5.0` from the drain. The source graph assigned M1.D, RD.2 and CGD.1 to VSS. The rejected layout assigned them to net1. The two contact-only copies retained their base-net memberships while their old positions were far from the relaid devices.

In the verified worker result, all three drain terminals are back on the original grounded net. The validation report locates the three new seats and the engine seat as follows.

| Authored ground | Connected pin (instance ID) | Marker origin | Result |
| --- | --- | --- | --- |
| GND5 | M2.D | (238, 62) | A short branch off the drain clears the M1 reference. |
| GND5-copy-2 | M2.S | (198, 108) | The source ground remains connected. |
| GND5-copy-2-copy-3 | C1.2 | (150, 196) | The ground finishes the CGS stub. |
| GND5-copy-2-copy-3-copy-4 | V6.− | (−34, 82) | The ground finishes the negative input stub. |

The amplifier regression checks physical wire components on the editor's committed document, in addition to electrical equivalence and exact ground IDs. The captured serialized project contains the editor's bound transistor model. The raw bundled example JSON alone lacks that runtime binding.

A real refusal check on gallery input `xtqkr89xy3` returned zero editor edits. The native JSON identifies `NATIVE_MARKER_UNSEATED` and `GND1-copy-2`. The worker's `NETLIST2SCHEMATIC_REFUSED` diagnostic says “Algorithm B could not connect marker GND1-copy-2 beside a pin of its original net.”

Temporary separate commits can split a base net or synthesize a stretch wire when a device moves away from a marker in contact. Each trial therefore replays the base transaction plus the accepted seat edits from the source document. This preserves the net ID and geometry that the editor will actually save. The normal final verifiers run on the result.

## Deviations and open questions

A named base net whose sole terminal is its own marker can be a separate piece of a multi-base logical supply. Such a marker has no same-base device pin. Existing split-supply tests explicitly require keeping this piece and its naming evidence. Main’s captured gallery plans contain 16 such pieces, 11 in previously valid drawings. Round 1 preserves that behavior. Extending the seating requirement to those pieces would require an owner decision on changing their base-net division or refusing previously valid drawings.

The corpus also contains body-only device nets. For these, a short ordinary lead to the MOS symbol's native auxiliary B landing keeps the original cell-default binding. Captured-plan browser replays verified this on `gn3g4kzvjv` and `sbdmdbt4wt`.

Text and pre-existing annotation positions remain part of T262. The amplifier SVG still shows the authored VDD and current annotations at their former positions.
