# T247 - Temporary PR merge-permission test

- Branch: `task/T247-merge-permission-smoke-20261208`
- Base: `main` at `5b0903d9`
- Status: approved
- Plan review: self-checked; the user explicitly requested the merge and cleanup.

## Goal

Verify that `zhaosh56-star` can merge a pull request into
`huyangc/auto-canvas`, then remove this temporary Markdown file through a
second pull request. This file is the test payload and its task record.

## Scope

Only `tasks/T247-merge-permission-smoke/plan.md` may be added or removed.
Application code, algorithms, configuration, dependencies, and other files
remain outside this test.

## Steps

1. Add this file on a dedicated branch and open a pull request against `main`.
2. Wait for CI and independent review of the exact PR head, then merge it.
3. Confirm the file exists on remote `main`.
4. Open a cleanup pull request that removes this file, check and merge it.
5. Confirm the file is absent and both pull requests report merged.

## Acceptance

- Each PR changes only this path; `git diff --check` passes.
- Markdown formatting passes and no application behavior changes.
- Both PRs pass the repository's checks and exact-head review requirements.
- The cleanup restores the repository content affected by this test.
- Existing local files and unrelated changes remain untouched.

## Test impact

This is a temporary documentation-only permission test. No new automated
product test is needed. Merge history remains as evidence after cleanup.
