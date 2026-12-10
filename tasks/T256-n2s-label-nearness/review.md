# T256 review

## Round 1 — codex gpt-6.2-astra

Verdict: accepted.

The diff stays in the owned paths. `label-nearness.ts` holds the single rule
(text box within 80 document units of the bound physical component's wires or
contact points), and both `conductorHasNamingLabel` and
`verifyVisibleSupplies` use it. The verifier refactor keeps
`NATIVE_SUPPLY_LABEL_UNBOUND` for a net-label owner that names the wrong net
or none, keeps the `hiddenOnly` exemption and the marker contacts, and now
skips `global-declaration` owners explicitly (they were skipped before by
falling through both branches).

Lead checks:

- The slow test "writes a verified editable RC drawing and preserves its
  source" also fails with only `split-label.ts` and `visible-supplies.ts`
  reverted to the base (1 failed, 24 passed). It is pre-existing and not
  caused by this task.
- The three gallery byte differences (`9r4prxnen5`, `m7jcwrpkex`,
  `8pvqfhsxqr`) are all on the known adaptive-search variance list. In each
  one the far label is not a claim owner on the changed piece, and replaying
  the baseline wire plans reproduces the baseline files.

Renumbering: another task merged as T254 on main while this one was planned,
so this task is T256 (branch `task/T256-n2s-label-nearness`; the worktree
directory keeps its old name).

Acceptance rerun by the lead after rebasing onto `5be0a109`: vendor check
(125 recorded local changes), static checks, bridge and scripts (437),
`engines:n2s:test` (the 2 known failures only), and `test:local` (11055
passed, 7 skipped) pass. The slow suite has only the pre-existing RC golden
failure (24 passed). Gallery: 521 complete / 1 draft / 139 refused, the same
as the `804fa212` baseline, with 0 regressions. One drawing differs in bytes
from the baseline (`m7jcwrpkex`) and one from the pre-rebase run
(`9r4prxnen5`); both are on the known adaptive-search variance list.
