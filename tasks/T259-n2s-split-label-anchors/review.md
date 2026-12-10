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
