# T262 — Algorithm B: faster split-label visibility scan

- Branch: `task/T262-n2s-split-visibility-scan` (task-created worktree `.claude/worktrees/T262-n2s-split-visibility-scan`)
- Base: `main` at `e9231fb6`
- Status: approved (owner confirmed 2026-12-11; codex gpt-6.2-sol implements)
- Plan review: self-checked against the code

## Goal

When an edit splits a Base Net, the Edit Engine checks which pins of
label-hosting parts were visible before the split (T259). For a MOS body
pin with explicit membership, no drawn body route and no configured bulk
default, each check resolves the whole draft's Logical Nets again. On a
shared body-bias rail with several label hosts, that is one document-wide
resolution per body pin. After this task, one partition resolves the
Logical Nets once and every visibility check reuses it. Parts with only
one pin on the split Net are not checked at all, because visibility
cannot change their fragment. Which fragment a label follows does not
change.

Codex raised this as a non-blocking P2 in PR #257 reviews 4–6. The owner
merged T259 and kept this as a follow-up.

## Context

- `packages/edit-engine/src/transaction-connectivity-rebuild.ts`
  `partitionNet` (line 41):
  - Line 50 already calls `resolveDocumentLogicalNets(draft)` and keeps
    only `.byBaseNetId.get(net.id)`. The draft is not modified between
    line 50 and the visibility scan, so that resolution is the pre-split
    resolution.
  - Lines 65–73 collect `anchoredParts`: the object anchors of
    annotations whose `netId` or `net-name` binding is this Net.
  - Lines 74–82 build `visible` by calling
    `isVisibleEndpoint(draft, resolver, endpoint)` with no lookup for
    each terminal of an anchored part.
  - Line 209 passes `{ terminals, byEndpoint, visible, resolver }` to
    `retargetOwnerEvidenceAfterSplit`.
- `packages/edit-engine/src/transaction-connectivity.ts`
  `partFragmentNetId` (line 445) reads `visible` only when the part has
  more than one former pin on the Net (line 452). With one pin it returns
  that pin's fragment directly.
- `packages/derived/src/endpoint.ts`:
  - `EndpointObjectLookup` (line ~51) has `instancesById`,
    `junctionsById` and optional `logicalNetResolution`. Its doc comment
    names exactly this cost: without `logicalNetResolution`, the bulk
    policy resolves the whole Document per endpoint.
  - `isVisibleEndpoint(document, resolver, endpoint, lookup?)` (line 278)
    passes `lookup?.logicalNetResolution` to `mosBulkShouldBeVisible`.
  - `buildEndpointObjectLookup` resolves through
    `resolveCommittedDocumentLogicalNets`, which on a mutable draft
    recomputes. Do not call it here: it would add a second resolution.
- `packages/derived/src/mos-bulk.ts` `mosBulkShouldBeVisible` (line 1023)
  uses `logicalNets ?? resolveCommittedDocumentLogicalNets(document)`;
  given the same draft, the passed resolution gives the same answer.
- Existing tests: `packages/edit-engine/src/power-label-net-split.test.ts`
  (describe "a split label choosing between its part's former pins") and
  `packages/netlist2schematic-bridge/test/split-label.test.ts`.
- Spec: [docs/specs/performance.md](../../docs/specs/performance.md)
  lines 9–19 (guards against per-Net full-document rescans; unit tests
  assert structure, the benchmark script enforces budgets).

## Scope

Owned paths:

- `packages/edit-engine/src/transaction-connectivity-rebuild.ts`
- `packages/edit-engine/src/power-label-net-split.test.ts`, or a new test
  file next to it
- `tasks/T262-n2s-split-visibility-scan/report.md`

Out of scope (do not change):

- `packages/derived/**` (the lookup contract already supports this)
- `partFragmentNetId` and `retargetOwnerEvidenceAfterSplit` behavior
- `scripts/` benchmark budgets

## Steps

1. In `partitionNet`, keep the full result of the line-50
   `resolveDocumentLogicalNets(draft)` call in a constant and derive
   `logical` from it.
2. Restrict the scan to parts with more than one terminal on this Net:
   count terminals per `instanceId` among `net.terminals` and keep only
   anchored parts with a count above one. Skip the scan when none remain.
3. When the scan runs, build one `EndpointObjectLookup` for the draft:
   `instancesById` and `junctionsById` maps from `draft.instances` and
   `draft.junctions`, and `logicalNetResolution` set to the constant from
   step 1. Pass it as the fourth argument of every `isVisibleEndpoint`
   call. Build it only when the scan runs.
4. Update the comment above the scan to say why the pre-split resolution
   is reused and why single-pin hosts are skipped.
5. Add tests in `packages/edit-engine/src/power-label-net-split.test.ts`
   (structure, not timing):
   - Every `isVisibleEndpoint` call made during a split receives a lookup
     whose `logicalNetResolution` is set. Use `vi.mock("@icm/derived",
     async (importOriginal) => ...)` to wrap `isVisibleEndpoint` with
     `vi.fn` around the original, scoped to that test file or a new one.
     Drive a real `executeTransaction` split of a rail where two MOS
     instances each anchor a label and each has two pins on the rail.
   - A split where the only label host has a single pin on the rail makes
     no `isVisibleEndpoint` call from the scan.
   - The existing T259 fragment-choice tests pass unchanged.
6. Investigate and report: on the codex reproduction shape (a body-bias
   rail with explicit body membership, no body route, no bulk default,
   many label hosts), time one split before and after with a throwaway
   script. Do not commit the script; put the numbers in report.md.

## Acceptance

Run from the repository root; all must pass.

```bash
pnpm -s vitest run packages/edit-engine packages/netlist2schematic-bridge packages/derived   # expected: all pass (1786 on main + new tests)
pnpm -s lint        # expected: exit 0
pnpm -s typecheck   # expected: exit 0
pnpm -s format:check   # expected: exit 0
pnpm test:local     # expected: same failures as main only (known flakes: mcp-server resources, auto-layout v2-symmetry-chirality)
```

Behavioral checks:

- The T259 tests in `power-label-net-split.test.ts` and
  `split-label.test.ts` pass without edits.
- The new structure tests fail against main's `partitionNet` (no lookup,
  single-pin hosts scanned).

## Notes for the implementer

- Do not change which fragment a label follows. This is a performance
  change only.
- Do not call `buildEndpointObjectLookup` or
  `resolveCommittedDocumentLogicalNets` on the draft; reuse the existing
  resolution.
- If mocking `@icm/derived` in `power-label-net-split.test.ts` disturbs
  its other tests, put the new tests in a new file next to it.
- Commit on the task branch with a `Test-Impact:` trailer; never push,
  merge, rebase or switch branches.
