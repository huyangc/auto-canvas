# T236 report — round 1

## Summary

Algorithm B runs now fall back to Algorithm A with a status note when the
requested Cells or serialized job body exceed the server limits. An unavailable
poll shows “Algorithm B is unavailable”. Admin saves time out after 10 seconds,
including response body reads. A failed save re-reads the stored setting and
keeps the save error visible.

## Steps

| Step | Status | Notes |
| --- | --- | --- |
| 1 | done | Selection measures the adapter’s exact UTF-8 request body. Both Algorithm B modes fall back before creating the server worker when a limit is exceeded. |
| 2 | done | The adapter maps the unavailable error code to neutral text and retains `submit-unavailable` for submit HTTP 503. |
| 3 | done | The control clears `saving` after the save and any recovery read. If the read fails, it keeps the previous setting and the original save error. |
| 4 | done | Tests cover both selection modes, 33 Cells, a multibyte payload one byte above the limit, both exact limits, polling HTTP 503, save recovery and a body-read timeout. |
| 5 | done | The Engine selection paragraph now lists the limit fallback. |

## Review findings addressed

Round 1 had no review findings.

## Acceptance results

```text
pnpm vitest run apps/editor/src/features/auto-layout apps/editor/src/accounts → 0
  Test Files  16 passed (16)
       Tests  133 passed (133)
pnpm format:check && pnpm docs:check && pnpm lint && pnpm deadcode && pnpm typecheck → 0
  All matched files use Prettier code style!
  Validated local Markdown links in 74 files
  oxlint: 2401 files, 0 errors, 4567 warnings
  Knip reported one unused @internal tag hint in netlist2schematic-bridge.
AUTO_CANVAS_TEST_DATABASE_URL=postgresql:///auto_canvas_test_2897 pnpm test:local → 0
  Test Files  931 passed | 2 skipped (933)
       Tests  10636 passed | 7 skipped (10643)
pnpm --filter @icm/editor build → 0
  ✓ built in 770ms
  Vite emitted config-loader, browser-externalization and chunk-size warnings.
grep -rn "Netlist2schematic" apps/editor/src --include="*.tsx" --include="*.ts" | grep -v test → 1
  No matches outside tests, as expected.
```

## Investigation results

The plan had no investigation steps.

## Deviations and open questions

The full suite used a disposable database on local PostgreSQL port 5432 because
the default sandbox blocks access to PostgreSQL sockets. Reopening the admin
menu during a pending save uses the setting returned by that save or its
recovery GET.
