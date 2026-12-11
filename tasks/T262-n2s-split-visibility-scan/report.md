# T262 report — round 1

## Summary

`partitionNet` shares its pre-split Logical Net resolution across label-host
visibility checks and skips hosts with only one terminal on the split Base
Net. Two transaction-level regression tests cover the shared lookup and the
single-pin fast path. The timing fixture produced identical split documents.

## Steps

| Step | Status | Notes                                                                                                                                |
| ---- | ------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| 1    | done   | Kept the full `resolveDocumentLogicalNets(draft)` result and used it to read the original Net identity.                              |
| 2    | done   | Counted former terminals for anchored parts and selected only hosts with multiple terminals.                                         |
| 3    | done   | Built one endpoint lookup from the draft's instances, Junctions, and existing Logical Net resolution when the scan had work.         |
| 4    | done   | Documented the pre-split visibility read and why single-pin hosts are skipped.                                                       |
| 5    | done   | Added `split-label-visibility.test.ts` with a file-scoped spy around the real visibility function. The T259 tests passed as written. |
| 6    | done   | Timed the same body-bias rail split before and after the change.                                                                     |

## Review findings addressed

Round 1 started without a `review.md`.

## Acceptance results

```text
pnpm -s vitest run packages/edit-engine packages/netlist2schematic-bridge packages/derived
  → 0; 169 files passed, 1788 tests passed.
pnpm -s lint
  → 0; oxlint: 2518 files, 0 errors, 5564 warnings.
pnpm -s typecheck
  → 0; tsc -p tsconfig.check.json --noEmit completed.
pnpm -s format:check
  → 0; All matched files use Prettier code style!
pnpm test:local
  → 1; 27 files failed, 945 passed, 2 skipped.
       62 tests failed, 10729 passed, 298 skipped.
       Error: connect EPERM 127.0.0.1:5432 - Local (0.0.0.0:0)
       Error: listen EPERM: operation not permitted 127.0.0.1
```

Every failed suite and case in `pnpm test:local` also failed on the
unmodified code from base `e9231fb6`. The baseline run had 34 failed files
and 65 failed tests. Seven baseline-only files passed in the candidate run
after lint built the package outputs they require. The remaining failures
involved PostgreSQL connections and local listeners blocked by the sandbox.

Both new structure tests failed with the base `partitionNet`. The four
multi-pin visibility calls had no lookup, and the single-pin host generated
one call. On the candidate, all four calls shared the lookup and the
single-pin host generated zero calls. The standalone run of the two T259
test files and the new file passed all 58 tests.

## Investigation results

The temporary Vitest script cut one drain-to-drain wire on a Base Net shared
by 160 textbook NMOS label hosts. Each host had explicit D and B membership
on the rail. No B pin had a route, and the document had no bulk default. The
fixture included another 320 Base Nets. Each run used the same original
document and timed only `executeTransaction`, with three warmups and seven
measured splits per version on an Apple M5 Max with Node v26.7.0.

| Version         | Measured times (ms)                                    | Median (ms) |
| --------------- | ------------------------------------------------------ | ----------: |
| Base `e9231fb6` | 105.52, 103.51, 105.68, 113.92, 103.89, 104.00, 103.37 |      104.00 |
| Round 1         | 40.24, 37.64, 36.96, 37.05, 36.77, 36.08, 36.58        |       36.96 |

Median whole-transaction time fell by 64.5% on this fixture. All outputs had
the same SHA-256 digest of the serialized document. The temporary benchmark
file was removed from the worktree.

## Deviations and open questions

The regression tests live in an adjacent file so the visibility spy is
isolated from the original T259 tests. A green full-suite run remains
unverified in the sandbox because it blocks local database and listener
tests. The working tree is ready for review.
