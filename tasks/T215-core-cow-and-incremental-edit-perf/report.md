# T215 report — round 1

## Summary

Cell edits can now retain validated rows and unrelated Cells by identity. The Wire gate reuses completed validation and restricts geometry checks and physical membership rebuilds to affected scalar Nets when the committed Cell and its resolver support that proof. The protocol reader and writers reuse validated snapshots and copy changed branches during encoding.

## Steps

| Step | Status | Notes                                                                                                                                                                                                                                                   |
| ---- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | done   | Mapped the six specified commits against base `98422a3d` and checked each changed path against the task scope.                                                                                                                                          |
| 2    | done   | Added JSON equality, validated Cell provenance, retained-row validation, structural sharing for mutable receipts, and history content identity. Failed optimized validation returns the canonical schema diagnostics.                                   |
| 3    | done   | Reused ordered contact groups, stable symbol lookups, and MOS body reads. Retained the local negative-supply rule.                                                                                                                                      |
| 4    | done   | Updated snapshot validation, compact and readable file writers, short-field transforms, and source-connectivity encoding. Compared canonical output against the task base.                                                                              |
| 5    | done   | Added local drafts, affected-Net selection, prepared Wire reuse, and a placement Project draft. External caller validation indexes references once per Cell and preserves refusal order.                                                                |
| 6    | done   | Updated the document controller, editor session, Razavi presentation, and Wire commit gate. The ordinary controller receipt remains detached, and the existing transaction handoff finds the prepared result for the matching Cell, edits, and context. |
| 7    | done   | Ran the acceptance commands below.                                                                                                                                                                                                                      |

## Review findings addressed

Round 1 had no prior review findings.

## Acceptance results

```text
pnpm format:check → 0; all matched files use Prettier code style
pnpm docs:check → 0; validated local Markdown links in 74 files
pnpm typecheck → 0; no TypeScript errors
pnpm lint → 0; 2,301 files, 0 errors, 4,470 warnings
pnpm deadcode → 0; normal and production Knip passed
pnpm build → 0; workspace build completed, including the editor and bundled headless server
pnpm test:local packages/model packages/project-protocol packages/derived packages/symbols packages/edit-engine apps/editor/src/document apps/editor/src/presentation → 0; 267 files, 2,817 tests passed
pnpm test:local --maxWorkers=3 → 0; 893 files passed, 2 skipped; 10,306 tests passed, 7 skipped (111.49 s)
```

The initial sandboxed full run encountered `EPERM` on PostgreSQL connections and loopback listeners. The database-backed runs used the dedicated `auto_canvas_test_215` database, which was removed after verification.

## Investigation results

- Compared all 28 tracked `*.icproj.json` files using the protocol from `98422a3d` and the round 1 implementation. All 27 loadable fixtures produced identical bytes in both readable and compact form. Both versions rejected the missing-top fixture with `INVALID_PROJECT`.
- The routing regression tests compare optimized results and diffs with the full executor. Increasing unrelated Nets from 2 to 24 leaves the inspected routes unchanged. Extending the affected branch increases the work. Separate cases cover a cut, PDK MOS pins, bus members, and a frozen Cell without validated provenance.
- The base already had the schema feature gate table, the reusable UTF-8 encoder for stable IDs, stable resolver detection, and several migration fast paths. The port keeps those implementations.

## Deviations and open questions

- The two repositories differ on a batch that draws and immediately cuts a temporary bridge across two previously unrouted portions of the same Net. The local full executor preserves their existing common Net. The new test checks that result and compares the complete optimized receipt against the local executor. A separate bridge-cut test checks that cutting an existing Route splits the conductor.
- The committed connectivity lookup wraps the existing Project index within the owned derived paths. The local planner preview continues to use its existing validation path.
