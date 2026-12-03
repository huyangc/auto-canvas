# Matched output stages and port leads

The comparison starts at PR #207, commit `9ab5a59a`. Each editor replay imports the same input, applies the worker’s edits, saves the project, reopens it and renders the reopened drawing. The [offline comparison](drawing-review.zip) contains the three-way gallery, inputs, provenance, rendered outputs, independent geometry measurements and replay scripts.

## Compensation from the netlist

The two resistors connect to different input-pair drain nets. Those nets also drive the gates of two output transistors. The two capacitors connect the private RC junctions to a common output. These electrical roles identify which side owns each branch. The two electrically interchangeable output loads retain their horizontal order. The planner places the output drains on the outer capacitor pin axes, then routes and validates the candidate. The bias devices, divider, bias ports and their orientations retain their prior poses. The supply marker keeps its horizontal bar.

| 25-device amplifier                       | Human source | #207 editor | New editor |
| ----------------------------------------- | -----------: | ----------: | ---------: |
| C1 output pin to M1 drain, length / bends |        3 / 0 |      67 / 2 |      3 / 0 |
| C2 output pin to M8 drain, length / bends |        3 / 0 |     109 / 5 |      3 / 0 |
| Internal RC bends, left / right           |        0 / 0 |       0 / 0 |      0 / 0 |
| RC device-center spacing, left / right    |        4 / 4 |       6 / 6 |      6 / 6 |
| Minimum positive parallel wire gap        |            2 |           1 |          2 |
| Parallel overlap at a gap below two grids |            0 |         123 |          0 |
| Full drawing, crossings / bends           |       2 / 14 |     12 / 23 |      9 / 9 |
| Full wire length                          |          362 |         995 |        775 |

Distances are in drawing grids. The human project has the same 25 named devices and 88 ordered device pins. Its three OUTP markers represent one electrical output. The imported netlist has one OUTP marker, and its generic MOS model bindings differ from the human source. The automatic sheet still uses more than twice the human drawing’s total wire length.

The optional proposal keeps its incumbent if either side already has a short straight local output, if device ownership is ambiguous, or if the complete routing degrades the protected geometry. The local compensation search currently covers sheets with at most 40 instances including markers. Its layouts are horizontal flanking arrangements.

## Multi-terminal port placement

The old outN exit faced away from all four device pins on its net. Projecting the outer host pin and using an existing host row supplies a position before routing. Each candidate is routed and compared against the incumbent, with separate checks for topology, the port lead, other nets’ physical routes and conductor clearance.

| Cross-output RC                               | #207 editor |  New editor |
| --------------------------------------------- | ----------: | ----------: |
| outN to first branch, length / bends          |       7 / 2 |       2 / 0 |
| Internal RC bends, left / right               |       0 / 0 |       0 / 0 |
| RC device-center spacing, left / right        |       4 / 7 |       4 / 7 |
| Minimum positive wire gap / close overlap     |       2 / 0 |       2 / 0 |
| Full drawing, crossings / bends / wire length | 0 / 5 / 133 | 0 / 3 / 132 |

Only the outN marker moved. The other five port poses, nine device poses and all unrelated nets’ centerlines match the previous drawing. This is a synthetic fixture with no known human original.

## Regression set

Of 17 editor input names (15 distinct inputs), the 25-device amplifier and cross-output RC changed. One input is byte-identical to cross-output RC under the name twin0-02. The other 14 saved projects and their SVGs match #207 byte for byte, including extended_18, StrongARM, extended_24 and LTC3452. The reopened terminal partitions are equivalent on all inputs. No wires are missing and there are no floating pins or unsafe geometry. The separate public plain planner on the same 25-device amplifier went from 15 crossings / 27 bends / 41 grids of close overlap to 11 / 22 / 21. Both local output paths reach their drains in three grids without bending.

## Additional generalization checks

We also replayed three variations of the 25-device input. Reordering the SPICE instances, exchanging the private pin order on R1 and C2, and replacing the four local net names together improved crossings / bends from 10 / 19 to 7 / 12. The topology recognizer also proposed flanking seats on a renamed and renumbered input and a circuit with swapped MOS polarities and exchanged supplies. On the former, attempted routes would have merged a drive net with the supply. On the latter, attempted seats collided with the retained bias devices or produced an invalid contact. The ordinary drawings were retained. Occupied space around the bias block still limits the layout search.

## Independent review follow-up

Host pins on the other boundary may now supply a port station, with deterministic tie-breaking on host and pin identities. The routed port keeps its caption constraint through final label cleanup. A sheet with the same total bends may win if its wire gets shorter and its port lead becomes straight without lengthening. A four-bend test sheet shortens the port lead from 18 grids to 2 and total wire from 71 to 55 grids. An equal-wire candidate retains the incumbent, as does a shorter overall drawing that lengthens the local lead. Degree-two junctions continue the measured lead to the first actual host or branch. The same caption-owner check protects ports moved by the flanking placement. Both routing modes on the 25-device amplifier passed the browser check on all eight port captions.

## Verification

The PostgreSQL-backed regular suite passed 10,471 tests with seven skipped. The existing LTC3452 slow search exceeds the crossing ceiling by one (12 versus 11), as on #207. Its saved project and rendered SVG are unchanged. The full build, typecheck, formatting, lint, dead-code, documentation and generated catalog checks are recorded in the PR.
