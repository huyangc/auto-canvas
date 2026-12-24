"""Off by default for offline labs. One opt-in, append-only Git history per pinned lab."""

from __future__ import annotations

import re
import subprocess
from pathlib import Path

from n2s_judge.release import read

from . import model, storage
from .version_git import BOT, MAIL, Blocked, Git, public, require, valid
from .version_records import FOLDER, journal, rule_file, serialize, snapshots

RECEIPT = "git-sync.json"
FRAME = r"refs/heads/N2Simprove-by-zsh-rsi-[a-zA-Z0-9-]+"


def register(home):
    git = Git()
    git.destination()
    branch = git.text("symbolic-ref", "HEAD")
    require(re.fullmatch(FRAME, branch), "use_published_framework_branch")
    return {"version": 1, "home": str(home.resolve()), "branch": branch}


def preflight(state, goal, candidate, axis):
    if not state.init.get("tracking"):
        return
    public(model.explain(goal).encode())
    if axis == "algorithm":
        Git().revisions([(state.current["algorithm"]["commit"], candidate["commit"])])
    else:
        rule_file(candidate)


def name(db):
    return model.fingerprint(db.events[0])[:16]


def branch(db):
    return "N2Simprove-by-zsh-rsi-history-" + name(db)


def tag_prefix(db):
    return "n2s-rsi/" + name(db) + "/"


def status(db, state):
    """A last-confirmed receipt, never a remote query. No targets come from this file."""
    cfg = state.init.get("tracking")
    if not cfg:
        return {"enabled": False}
    changes = journal(db)
    out = {
        "enabled": True,
        "branch": branch(db),
        "pending": len(changes),
        "verified_at": None,
        "error": None,
        "tags": 0,
        "head": None,
        "local": None,
    }
    try:
        cache = read(db.home / RECEIPT)
        if cache["lab"] != name(db):
            return out
        out["error"] = cache.get("error")
        out["local"] = cache.get("local")
        count = cache["acknowledged"]
        if (
            type(count) is int
            and 0 < count <= len(changes)
            and valid(cache["head"])
            and type(cache["tags"]) is int
            and cache["proof"] == model.fingerprint(changes[count - 1])
        ):
            out.update(
                pending=len(changes) - count,
                verified_at=cache["verified_at"],
                head=cache["head"],
                tags=cache["tags"],
            )
    except (ValueError, KeyError, TypeError, OSError):
        pass
    return out


def _data(raw):
    return b"data %d\n" % len(raw) + raw + b"\n"


def build(git, db, state):
    """Replay only boundary events, with exact dates. Never reset, checkout or stage files.

    The first parent is the record timeline. A new audited algorithm revision is
    linked once as a second parent so the original tested SHA survives a clone.
    """
    stream = bytearray()
    root = state.init["framework"]
    require(valid(root) and state.framework == git.text("rev-parse", "HEAD"), "use_pinned_framework")
    origin = state.init.get("continuation")
    chain = origin["lineage"] if origin else []
    linked = {state.policy["baseline"] if chain else state.init["initial"]["algorithm"]["commit"]}
    revisions = [
        (r["before"]["algorithm"]["commit"], r["candidate"]["commit"])
        for r in state.runs.values()
        if r["axis"] == "algorithm"
    ]
    inherited = list(zip([state.policy["baseline"], *chain], chain))
    tasks = git.revisions([*inherited, *revisions])
    frames = [root] + [e["data"]["framework"] for e in journal(db) if e["op"] in {"protocol", "adopt"}]
    require(frames[-1] == state.framework, "wrong_framework_chain")
    if len(frames) > 1:
        tasks.update(git.revisions(zip(frames, frames[1:]), framework=True))
    frame = root
    tag_at = {}
    ref = "refs/n2s-rsi/history/" + name(db)
    last = root
    count = 0
    for count, (timestamp, subject, tag, change, files) in enumerate(snapshots(db, state), 1):
        stream += (f"commit {ref}\nmark :{count}\ncommitter {BOT} <{MAIL}> {timestamp} +0000\n").encode(
            "ascii"
        )
        stream += _data(f"RSI {subject}\n".encode("ascii"))
        stream += f"from {last}\n".encode("ascii")
        last = f":{count}"
        if count == 1 and chain:
            # Preserve the framework as first parent and the exact tested SHA as second.
            # Reapply only audited engine deltas, never another lab's reports.
            require(chain[-1] == state.init["initial"]["algorithm"]["commit"], "wrong_seed")
            stream += f"merge {chain[-1]}\n".encode("ascii")
            linked.update(chain)
            for key in inherited:
                for path, _, (mode, oid) in tasks[key]:
                    if mode == b"000000":
                        stream += b"D " + path + b"\n"
                    else:
                        stream += b"M " + mode + b" " + oid + b" " + path + b"\n"
        deltas = [change] if change else []
        next_frame = files["current.json"]["framework"]
        if frame != next_frame and files["current.json"]["event"] == "adopt":
            deltas.append((frame, next_frame, False))
        frame = next_frame
        # fast-import requires all parent declarations before the first file operation.
        for _, candidate, _ in deltas:
            if candidate not in linked:
                stream += f"merge {candidate}\n".encode("ascii")
                linked.add(candidate)
        for parent, candidate, reverse in deltas:
            key = (parent, candidate)
            if parent == candidate:
                tasks[key] = []
            for path, old, new in tasks[key]:
                mode, oid = old if reverse else new
                if mode == b"000000":
                    stream += b"D " + path + b"\n"
                else:
                    stream += b"M " + mode + b" " + oid + b" " + path + b"\n"
        for path, value in sorted(files.items()):
            stream += f"M 100644 inline {FOLDER}/{path}\n".encode("ascii") + _data(serialize(value))
        stream += f"\nget-mark :{count}\n".encode("ascii")
        if tag:
            tag_at["refs/tags/" + tag_prefix(db) + tag] = count - 1
    stream += b"done\n"
    commits = git.text("fast-import", "--quiet", "--done", data=bytes(stream)).splitlines()
    require(len(commits) == count and all(valid(v) for v in commits), "incomplete_history")
    require(git.text("rev-parse", ref) == commits[-1], "local_history_conflict")
    return commits, {tag: commits[i] for tag, i in tag_at.items()}


def _remote(git, frame, head, prefix):
    refs = git.text("ls-remote", "--refs", "origin", frame, head, prefix + "*", network=True)
    return {ref: oid for oid, ref in (line.split("\t") for line in refs.splitlines())}


def publish(git, db, state, commits, tags):
    git.destination()
    frame = state.init["tracking"]["branch"]
    require(re.fullmatch(FRAME, frame), "invalid_framework_branch")
    head = "refs/heads/" + branch(db)
    prefix = "refs/tags/" + tag_prefix(db)
    expected = {head: commits[-1], **tags}
    here = git.text("for-each-ref", "--format=%(refname) %(objectname)", prefix)
    local = dict(row.split() for row in here.splitlines())
    require(all(tags.get(k) == sha for k, sha in local.items()), "local_tag_conflict")
    there = _remote(git, frame, head, prefix)
    # Never publish a new ancestry from an unpublished or redirected tool checkout.
    require(there.get(frame) == state.init["framework"], "framework_not_published")
    require(there.get(head) in (None, *commits), "remote_history_conflict")
    require(
        all(tags.get(k) == sha for k, sha in there.items() if k.startswith(prefix)),
        "remote_tag_conflict",
    )
    updates = [f"{sha}:{ref}" for ref, sha in expected.items() if there.get(ref) != sha]
    if updates:
        git.run(
            "push",
            "--atomic",
            "--no-follow-tags",
            "--recurse-submodules=no",
            "--porcelain",
            "origin",
            *updates,
            network=True,
        )
        there = _remote(git, frame, head, prefix)
    require(all(there.get(k) == sha for k, sha in expected.items()), "remote_unconfirmed")
    creates = "".join(f"create {k} {v}\n" for k, v in tags.items() if k not in local)
    if creates:
        git.run("update-ref", "--stdin", data=creates.encode("ascii"))


def sync(db, state, *, force_check=False):
    """The enclosing lab writer lock serializes publication. Failure never replays a trial."""
    prev = status(db, state)
    if not prev["enabled"] or (not force_check and not prev["pending"] and not prev["error"]):
        return prev
    changes = journal(db)
    acknowledged = len(changes) - prev["pending"]
    receipt = {
        "lab": name(db),
        "local": prev["local"],
        "head": prev["head"],
        "tags": prev["tags"],
        "acknowledged": acknowledged,
        "verified_at": prev["verified_at"],
        "proof": model.fingerprint(changes[acknowledged - 1]) if acknowledged else None,
    }
    try:
        cfg = state.init["tracking"]
        require(
            cfg["version"] == 1 and db.home.resolve() == Path(cfg["home"]).resolve(),
            "use_original_lab_for_sync",
        )
        git = Git()
        commits, tags = build(git, db, state)
        receipt["local"] = commits[-1]
        publish(git, db, state, commits, tags)
        receipt.update(
            head=commits[-1],
            acknowledged=len(changes),
            verified_at=storage.now(),
            tags=len(tags),
            proof=model.fingerprint(changes[-1]),
        )
    except Blocked as exc:
        receipt["error"] = str(exc)
    except (OSError, ValueError, KeyError, RuntimeError, TypeError, subprocess.SubprocessError):
        receipt["error"] = "local_snapshot_error"
    storage.atomic(db.home / RECEIPT, serialize(receipt))
    return status(db, state)
