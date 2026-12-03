# Port turns and clearance between parallel wires

Both revisions start from identical inputs. The baseline is PR #206 at `8ade3730`. The editor imports the netlist, runs its ordinary worker, applies the complete edit transaction, saves the Project and reopens it. The comparison uses physical centerlines from the reopened drawing. One grid step is 10 canvas units on both featured sheets.

## Human reference and input identity

The benchmark manifest identifies extended_18 as AnalogGenie 295. In the textbook figure (dataset page entry 359), M1 and M2 share a tail and their gates face outward. Each gate has a local junction with two distinct paths. The feedback resistor runs horizontally toward X or Y. The input resistor, capacitor and open input terminal form a straight vertical column below the same junction. The two input chains occupy separate columns well before routing. The cascode and load stacks occupy the right side and X and Y have separate return paths. The drawing still contains bends and crossings on longer connections. [Original textbook drawing](https://github.com/xz-group/AnalogGenie/blob/efc25358939c6bedd247f28d3df61066964f3a90/Dataset/295/Book295.png)

The benchmark actually connects Vin1 and Vin2 to the outer capacitor pins. The upstream Cadence redraw labels its gate junctions VIN1/VIN2 and joins the two outer capacitor pins to VDD. The basic stage arrangement can inform placement, while the imported SPICE file remains authoritative for the connections to draw. [Cadence redraw](https://github.com/xz-group/AnalogGenie/blob/efc25358939c6bedd247f28d3df61066964f3a90/Dataset/295/Cadence295.png) · [Upstream netlist](https://github.com/xz-group/AnalogGenie/blob/efc25358939c6bedd247f28d3df61066964f3a90/Dataset/295/295.cir)

The human reference for extended_23 is Magic Li’s 25-device Gallery project. Its exported reference names, 88 ordered component pins and nets, and eight exported ports match the benchmark. The device models differ. In the drawing, each short horizontal RC goes from a first-stage drain to its local output column. The capacitor and resistor pins touch directly, with four grids between their centers. The output is accessible in three places marked OUTP. A reader sees the same name in each local branch. The global netlist imports that signal as a single terminal and the automatic version draws its tree explicitly. The original has no free wire segment between each R and C, so the gap from the output wire to that segment has no numeric value in the human drawing. [Original Gallery project](https://analog-canvas.tokenzhang.com/g/ye92zfggsa)

The human column order, from left to right, is M1/M2, M3/M5, M4/M6, M8/M9, followed by the bias and feedback network. M1 and M8 face their gates inward toward the corresponding first-stage drains. R1–C1 joins the left drain to the nearby M1/M2 output column, and R2–C2 similarly reaches M8/M9 on the right. The automatic sheet puts both output columns to the left of the input pair and both RCs above it. Reserving the upper wire channel improves that layout but leaves the column order intact. A broader placement candidate could flank matched driving branches with their respective output columns, reserve the row between them for compensation, and compare the larger of the two per-branch spans together with the global crossings. Repeated graphic ports constitute a separate presentation choice.

## Results on the editor inputs

| Measurement | #206 | Placement and route planning |
| --- | ---: | ---: |
| extended_18, Vin1.P to C1.2, turns / length in grids | 2 / 7 | 0 / 1 |
| extended_18, Vin2.P to C2.2, turns / length in grids | 2 / 8 | 0 / 1 |
| extended_18, whole-sheet crossings / bends | 12 / 21 | 12 / 17 |
| extended_18, inner-wire bends / center spacing of each RC | 0 / 6 | 0 / 6 |
| extended_18, close parallel length / whole wire length (grids) | 100 / 546 | 100 / 533 |
| extended_23, OUTP to each RC inner wire, gap / shared projection (grids) | 1 / 2 | 3 / 2 |
| extended_23, whole-sheet crossings / bends | 12 / 23 | 12 / 23 |
| extended_23, inner-wire bends / center spacing of each RC | 0 / 6 | 0 / 6 |
| extended_23, close parallel length / whole wire length (grids) | 127 / 991 | 123 / 995 |

Close parallel length sums overlapping projections of different logical nets at positive centerline gaps below two grids. Collinear fragments of the same net are first merged. When a shared projection disappears its gap becomes unobservable. On extended_23 both local two-grid projections survive. Other parts of both sheets still have one-grid gaps. All measured conductors in the 37 historical stages are orthogonal, including the LTC3452 source. Angled authored conductors are covered separately by synthetic cases.

## Choosing the placement before routing

On extended_18 the independent 40-unit port leads would pass one another in a 60-unit corridor. The planner now considers port artwork and the positions/exits of both host pins as it places the RCs. The original net router receives two disjoint leads. No wire or previously incorrect order is needed to detect the conflict. The label planner uses each port's visible name and the competing ports' positions when choosing its first label seats. A visible bound caption is associated with its terminal ID, including when its anchor is free. Searches with an interruption budget retain an ordinary RC candidate while assessing the optional joint placement. A finished candidate must have the original terminal pairs connected by straight lines with unambiguous names.

We also tested hanging the input RCs vertically as in the book while holding the active devices fixed. The nearer downward columns ran into M5/M6. Of 84 vertical placements, 49 collided before routing. Of the 35 routed, 14 passed the physical and pin-departure checks. The fewest crossings among those 14 was 15 with 26 bends. A downward alternative traded 17 crossings for 16 bends. The book also places the cascode/output block to the right. Reorienting only the two RCs cannot reserve the space occupied by that block. The selected drawing keeps the current stage layout and solves the two local leads. Moving the larger blocks together remains a broader placement opportunity.

On extended_23, the net router can derive both short inner connections and the outer output pins from the placements and net membership before drawing a wire. The planner compares the two occupied local spans with the open interval between them. Each span includes the terminal device from its outer output pin through the far tip of its prospective local connection. On extended_23 the two spans cover 12 of 24 grids in the editor and 12 of 36 in the plain planner. A separate tap with a short connection on a different row leaves the original unique pair eligible. Two distinct qualifying pairs make the candidate ambiguous and ordinary routing prevails. Rotated and renamed divider tests cover this distinction and the exact occupancy threshold. If the two spans cover at least half the row, it reserves a channel clear of the RC terminals and their captions. The ordinary net-tree algorithm still elects each edge. A selected two-bend edge between the outer pins can use the reserved channel before the next branch is attached. The same geometry applies to a transposed row and does not use component or net names. Frozen pin identities remain authoritative. The capacitors and their label ink rule out the nearer upper track.

## Controlled column-order experiment on the 25-device amplifier

The same imported circuit, native symbols, single OUTP and ordinary router can produce a drawing with seven crossings. A reference-seeded experiment uses the positions and orientations of all 25 devices and eight ports from the Gallery drawing (one OUTP location selected). It scales horizontal and vertical coordinates by 1.5 and 1.7, snaps to the grid, routes from scratch, seats captions, saves and reopens. No reference wires are used. A second control keeps the relative positions and orientations of the ten devices in the automatically placed bias block, together with its IREF and VCOM ports, and moves that block as a unit. The remaining 15 devices and six ports use reference positions.

| Placement | Crossings | Bends | Wire length (grids) | Close parallel length (grids) |
| --- | ---: | ---: | ---: | ---: |
| Automatic editor placement in this PR | 12 | 23 | 995 | 123 |
| Complete reference placement, left OUTP | 7 | 9 | 641 | 0 |
| Automatic bias block translated by (+100,+70), left OUTP | 7 | 13 | 734 | 0 |

The RC centers remain six grids apart in each branch, with zero bends. The reopened circuits preserve the editor-presented terminal partition and have no floating pins, missing connections, unsafe routes or visual diagnostics. Relative to the automatic sheet, the complete reference layout is about 20% narrower and 9% taller using the same SVG margin. These two seeded controls measure what placement permits. An automatic generator would have to infer the branch grouping and column order from the netlist. The experiment does not isolate the effect of moving any single pair of columns.

[Same-scale comparison](column-order.png) · [Native projects, rendered drawings and measurements](column-order.zip)

## Comparison with local repairs

The earlier prototype changed completed geometry. On extended_18 it straightened the two inputs, but an initial version passed all connectivity checks while putting Vin1's text nearest Vin2's port and vice versa. The first misplaced version measured 12.99 canvas units from Vin1's text box to its own open circle and 1.44 to the other. That prompted a native SVG label check for the reader's interpretation. The corrected repair prototype produced two- and three-grid leads versus one grid apiece with joint placement.

Across the whole extended_18 sheet the prototype reduced close parallel length to 47 grids with an additional change between Vb4 and VDD. On extended_23 it reached 107 close grids with 997 grids of total wire. Those extra rearrangements are absent from the planning version. They explain the different whole-sheet totals despite the same three-grid clearance on the two specified output/RC comparisons.

## Historical comparison

The comparison covers 17 editor input names (15 distinct contents) and an independent plain-planner run on extended_23. The two featured editor drawings changed. All other 15 input names have identical project and SVG bytes on both versions. The separate plain-planner extended_23 case has a wide middle aisle and retains the baseline at 15 crossings, 27 bends, 41 grids of close parallel length and 848 grids of wire. The gallery includes original inputs, reopened projects, native SVGs, per-case metrics and reproduction instructions.

LTC3452 still has 12 crossings against a slow-test limit of 11. The same editor-default assertion fails on the clean #206 base.

## Later-net regression from independent review

Two synthetic dense dividers exposed a timing dependency in candidate evaluation. A different net routed later can run parallel to the reserved channel. The first implementation increased their close parallel lengths from 4 to 24 and from 5 to 26 grids. Both regression cases now keep the ordinary drawing and its 4 or 5 grids of close parallel exposure. A third divider with two additional nets showed that a reduction from 29 to 10 grids of close exposure could add a crossing to an otherwise crossing-free sheet. The ordinary and reserved routes are compared at the same placement when a channel has actually been used. Connectivity, safe geometry, crossings and bends take priority over the clearance improvement. In a deadline replay, returning the channel before finishing the comparison let an extra crossing through. Computing the ordinary routing first provides a completed fallback when a deadline expires or the search is cancelled.

An additional seeded sweep compared 1,800 fixed placements with rip-up enabled. Both alternatives had complete connections, no floating terminals and no warnings or unsafe findings in 1,366 pairs. Within this subset 364 plans changed. None regressed on the precedence of crossings, then bends, then both clearance measurements. The other 434 pairs were excluded from that comparison.

## Verification

The first hosted CI run reached the 90-second timeout on the three-RC search-budget test (94.4 seconds). The test asserts the actual bounded candidate counts and final branch alignment. Isolated local replays finished on both revisions, at 29.6 seconds on #206 and 19.8 seconds on this branch under varying load. Its integration-test timeout now allows 150 seconds; the product search budget and geometry assertions are unchanged.

The database-backed full test run passed 10,457 tests with seven skipped. The full slow suite passed 44 of 45, with the LTC3452 baseline failure above. Typecheck, build, formatting, lint (zero errors), dead-code checks, documentation links, generated agent documentation and component checks passed. Both standard review and evaluation CLIs emitted the new independent wire-clearance measurements. On the 17 editor outputs we found no missing connections, floating pins or unsafe geometry and verified the terminal partition after reopening.

[Download the offline gallery, source hashes, measurements and replay inputs](wire-review.zip).
