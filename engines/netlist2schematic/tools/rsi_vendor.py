"""Record this experiment's local engine bytes without changing upstream pins.

The existing checker has no local-addition CLI. An all-zero Git object ID marks
an absent upstream path; local.added explicitly distinguishes additions from
overrides. The recorded empty-content hash is a sentinel, not an upstream file.
Actual payloads are always protected by local.sha256 and the ledger checksum.
"""
from __future__ import annotations
import argparse
import hashlib
import json
from pathlib import Path
import re
import subprocess


def replace_task_section(ledger, task, section):
    """Replace only this top-level task section, preserving every other task."""
    heading = re.compile(r'^## ' + re.escape(task) + r' local experiment\n', re.M)
    match = heading.search(ledger)
    if match is None:
        return ledger.rstrip() + '\n\n' + section.rstrip() + '\n'
    next_heading = re.search(r'^## ', ledger[match.end():], re.M)
    end = match.end() + next_heading.start() if next_heading else len(ledger)
    replacement = section.rstrip() + ('\n\n' if next_heading else '\n')
    return ledger[:match.start()] + replacement + ledger[end:]


def refresh(engine, git, base, *, task='RSI-eval100', branch='N2Simprove-by-zsh',
            report='docs/rsi-eval100/default-promotion.md'):
    engine = Path(engine).resolve()
    root = engine.parents[1]
    prefix = 'engines/netlist2schematic/'
    def paths(*arguments):
        return subprocess.check_output([git, '-C', str(root), *arguments], text=True).splitlines()
    manifest_path = engine/'VENDOR.json'
    manifest = json.loads(manifest_path.read_text(encoding='utf-8'))
    ledger_path = engine/'LOCAL_CHANGES.md'
    ledger = ledger_path.read_text(encoding='utf-8')
    if not task or any(c in task for c in '\n\r;`'):
        raise ValueError('Use a single plain task identifier')
    if any(c in branch + report for c in '\n\r`'):
        raise ValueError('Branch and report must be single-line identifiers')
    try:
        actual = paths('symbolic-ref', '--quiet', '--short', 'HEAD')
    except subprocess.CalledProcessError as exc:
        raise ValueError('Refresh needs the named task branch, not detached HEAD') from exc
    if actual != [branch]:
        raise ValueError('Task branch differs from the actual checkout')
    base_commit = paths('rev-parse', '--verify', base + '^{commit}')[0]
    ancestry = subprocess.run([git, '-C', str(root), 'merge-base', '--is-ancestor',
                               base_commit, 'HEAD'], check=False, capture_output=True)
    if ancestry.returncode != 0:
        raise ValueError('Task base must be an ancestor of this checkout')
    heading = re.search(r'^## ' + re.escape(task) + r' local experiment\n(.*?)(?=^## |\Z)',
                        ledger, flags=re.M | re.S)
    if heading:
        old_branch = re.search(r'Task branch: `([^`]+)`', heading[1])
        old_base = re.search(r'Task base: `([^`]+)`', heading[1])
        # Read the explicit replay command in older ledgers before adding the
        # canonical base field. Do not silently reattribute a later task diff.
        old_base = old_base or re.search(r'--base "([^"\n]+)"', heading[1])
        if old_branch and old_branch[1] != branch:
            raise ValueError('Existing task belongs to another branch; use a new task')
        if old_base and paths('rev-parse', '--verify', old_base[1] + '^{commit}')[0] != base_commit:
            raise ValueError('Existing task base differs; its diff scope is frozen')
    changed = paths('diff', '--name-only', base_commit, '--', prefix)
    changed += paths('ls-files', '--others', '--exclude-standard', '--', prefix)
    if any(not path.startswith(prefix) for path in changed):
        raise ValueError('Change outside engine')
    notes = []
    for path in sorted(set(changed)):
        relative = path[len(prefix):]
        if relative in ('VENDOR.json', 'LOCAL_CHANGES.md'):
            continue
        content = (engine/relative).read_bytes()
        if content.startswith(b'\xef\xbb\xbf') or b'\r' in content:
            raise ValueError('Expected normalized UTF-8/LF: ' + path)
        content.decode('utf-8')
        added = relative not in manifest['files'] or manifest['files'][relative].get('local', {}).get('added', False)
        entry = manifest['files'].setdefault(relative, {
            'sha256': hashlib.sha256(b'').hexdigest(), 'upstreamBlob': '0' * 40})
        prior_task = entry.get('local', {}).get('task', '')
        tasks = [t for t in prior_task.split('; ') if t and t != task]
        entry['local'] = {'sha256': hashlib.sha256(content).hexdigest(),
                          'task': '; '.join([*tasks, task])}
        if added:
            entry['local']['added'] = True
        notes.append(f"| `{relative}` | {'Local addition' if added else 'Local override'} |")
    section = '## ' + task + ' local experiment\n' + f'''
Task branch: `{branch}`. Task base: `{base_commit}`.
Scope, actual promotion status, opt-outs and evidence
are in `{report}`. Recording provenance does not itself enable a strategy.
Original experiment reports preserve the defaults of their own frozen versions.

Existing upstream commit/blob/hash pins are preserved. New paths use the null
Git OID and empty-content SHA-256 as **absence sentinels**, with `local.added=true`;
they were not imported from the pinned upstream commit. Every actual payload
has a local SHA-256. The unchanged repository checker verifies these hashes and
this ledger, and refuses an upstream sync over recorded local edits.

Refresh only this task's diff from the engine directory with:

```text
python tools/rsi_vendor.py --git "<git>" --base "{base_commit}" --task "{task}" --branch "{branch}" --report "{report}"
```

This command does not change runtime code, symbols, the upstream commit, or the
repository checker. An upstream update must reconcile these local additions.

| File | Provenance |
| --- | --- |
''' + '\n'.join(notes) + '\n'
    ledger = replace_task_section(ledger, task, section)
    ledger_path.write_text(ledger, encoding='utf-8', newline='\n')
    manifest['localChangesSha256'] = hashlib.sha256(ledger.encode()).hexdigest()
    manifest['files'] = dict(sorted(manifest['files'].items()))
    manifest_path.write_text(json.dumps(manifest, indent=2) + '\n', encoding='utf-8', newline='\n')
    print('Recorded local task files:', len(notes))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(__doc__)
    parser.add_argument('--git', default='git')
    parser.add_argument('--base', required=True)
    parser.add_argument('--task', default='RSI-eval100')
    parser.add_argument('--branch', default='N2Simprove-by-zsh')
    parser.add_argument('--report', default='docs/rsi-eval100/default-promotion.md')
    args = parser.parse_args()
    refresh(Path(__file__).resolve().parents[1], args.git, args.base,
            task=args.task, branch=args.branch, report=args.report)
