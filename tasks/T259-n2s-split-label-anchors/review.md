# T259 review

## Round 1 — codex gpt-6.2-astra — accepted

The diff stays in the owned paths: `edit-engine` `transaction-connectivity.ts`,
`transaction-connectivity-rebuild.ts`, `power-label-net-split.test.ts`, and the
bridge's `test/split-label.test.ts`. The bridge needed no product change.

- `partitionNet` passes the pre-split terminals, `byEndpoint` and the
  resolver to `retargetOwnerEvidenceAfterSplit`.
- `partNetId` keeps its first rule: the label stays on its net while the
  part still has a pin on it. When the part no longer has one and the label
  was on the net being split, the label follows the fragment that holds one
  of the part's former pins on that net. If there are several, the pin
  nearest the resolved object anchor wins, and ties are broken by net ID.
  Otherwise the old `instanceNetId` fallback is unchanged. The final pass
  has no pre-partition membership and keeps the label on its current pin's
  net.
- Investigation:
  - Ordinary split labels were affected on main. Native apply rejected them
    with "conflicting Logical Net names", and so did `browserResult` when
    replayed in isolation.
  - In the gallery, 0 of 83 electrical-equivalence refusals came from this
    fallback, checked by instrumenting every partition.
- Tests:
  - Edit Engine: nearest drain or source, a tie, and an unrelated part
    (old fallback). The existing substrate case still passes.
  - Bridge: the ordinary-label partition case and the T258 restore
    partition case. Both complete in native apply and in `browserResult`.
- Gallery baseline note: main gained many Python engine commits before
  T258 merged, so `tmp/t258-main` is stale (47 diffs; codex showed with
  replay controls that 0 of them come from this change). The lead ran a
  fresh main baseline at `92b7205e` (`tmp/main-gallery`).

Lead acceptance rerun:

- vendor check, format, docs, lint, deadcode, typecheck: 0
- edit-engine + bridge + scripts: 1513 passed
- slow suite: only the known RC golden failure
- `engines:n2s:test`: 0, with known failures only
- `test:local`: 11067 passed, 7 skipped
- gallery `tmp/t259-lead` vs `tmp/main-gallery`: 521/2/138 both,
  regressed 0, differ 0, 1042 files checked. In codex's run only
  `7aevq3rx4z` (variance) differed.

## PR #257 codex review 1: lead fix

Both findings were fixed by the lead (a few lines in `partFragmentNetId`):

- P2: only visible contacts are ranked by distance (`isVisibleEndpoint`).
  Hidden or unresolved contacts still identify a fragment when no visible
  contact resolves. Test: an AND gate in its `signal-pins` variant with
  the label on hidden VSS's coordinates follows the visible A pin.
- P3: distances within 1e-6 count as a tie and are broken by net ID.
  Test: a 45-degree resistor at (10, 10) whose pin distances resolve as
  20.000000000000004 and 20, in both net-ID orders.
- Both new tests fail without the fix and pass with it.
- The full acceptance was rerun after the fix.
  Results: 1516 passed; test:local 11070 passed; slow suite only the RC
  golden failure; gallery 521/2/138 vs main, 0 regressions. Only
  `q44rkdkb5b` differs, and its Python wire plan already differs before
  native apply (wire length 5800 vs 6014), which is the same run-to-run
  variance codex observed.

## PR #257 codex review 2: lead fix (P3)

- P3: comparing each pin's distance with the current winner allowed the
  tolerance to chain across three pins, so the result depended on terminal
  order. `partFragmentNetId` now finds the minimum distance first and
  breaks ties by Net ID only among contacts within 1e-6 of that minimum,
  which makes it independent of order. With all distances `Infinity`, the
  lowest Net ID still wins, as before.
- No test was added: distances that differ by 1e-6 steps need off-grid
  geometry that the built-in symbols do not produce. The rounding-tie
  and hidden-pin tests still cover the rule.
- Rerun: edit-engine + bridge 1261 passed; lint, typecheck and format 0.
  The gallery was not rerun because the change only affects ties within
  1e-6. CI runs `test:local`.

## PR #257 codex review 3: lead fix (P2)

- P2: during a partition, a hidden MOS body that moves to a new fragment
  reads as drawn, because the bulk default and binding still name the
  original Net. It could therefore outrank the visible drain, so the
  ground label, its claim and the bulk default moved onto the body
  fragment, which is hidden again at commit. `partitionNet` now records
  pin visibility before rewriting membership and passes it as
  `NetPartition.visible`. `partFragmentNetId` ranks only those contacts.
- Test: "ranks contacts by their visibility before the partition" sets up
  the mid-partition state (it asserts that B reads visible there) with the
  label on B's contact at (-4, 0). It fails with the old in-place
  visibility check and passes with the fix.
- Rerun: all checks 0; edit-engine + bridge + scripts 1517 passed;
  `test:local` 11071 passed; slow suite only the RC golden failure;
  gallery vs main 521/2/138, regressed 0, differ 0.

## PR #257 codex review 4

- P2 (fixed by the lead): the pre-split visibility scan covered every
  terminal of the split net. It now covers only the pins of parts that
  anchor an object-anchored label on that net, and is skipped when there
  are none. Results are unchanged: the visible set is consulted only for
  those pins.
- P3 (rebutted on the PR): asked for a real `cut_connection` test. In three
  real cuts (an NMOS drain, an implicit body with a cell-default binding,
  and one or two resistors), the implicit body always stays on the drain's
  fragment, because unrouted membership follows its component. So the
  mid-partition state is not reachable through the public boundary with
  this setup. The unit test asserts its precondition (B reads visible
  mid-partition) and covers the fragment-choice contract.
- Rerun: edit-engine + bridge 1262 passed; lint, typecheck and format 0.

## PR #257 codex review 5

Fifth PR review, past the three-round limit; the owner chose to fix the
first finding, rebut the second and merge once review and CI pass.

- P2 (fixed by the lead): contacts were ranked by `resolveEndpointPoint`,
  which returns null when a pin has no legal grid landing (e.g. a 20-unit
  grid), so both distances became Infinity and the Net ID sort decided.
  Ranking now uses the drawn contact from a new
  `resolveTerminalContactPoint` in `packages/derived/src/endpoint.ts`
  (outside the plan's owned paths: it keeps pin geometry behind the
  derived boundary). New test "ranks a drawn contact that has no grid
  landing" fails with the old lookup and passes with the fix.
- P2 (rebutted on the PR): repeated Logical Net resolution per body pin.
  After review 4 the scan covers only pins of label hosts on the split Net;
  the remaining cost needs many MOS label hosts on one body rail with no
  route or cell default.
- Rerun: edit-engine + bridge + derived 1786 passed; lint, typecheck and
  format 0.
