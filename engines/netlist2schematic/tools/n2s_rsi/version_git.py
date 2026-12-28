"""Bounded Git transport for the opted-in RSI lab. Never stage the caller's worktree."""

from __future__ import annotations

import os
import re
import subprocess
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import urlsplit
from urllib.request import getproxies

from .model import ENGINE_PATH, ROOT

ORIGIN = "https://github.com/huyangc/auto-canvas.git"
BOT = "Netlist2Schematic RSI"
MAIL = "n2s-rsi@users.noreply.github.com"
# A revision is pushed with its ancestry. Validate the whole delta, including tests,
# modes and commit message, before linking it to any published branch.
SOURCE = re.compile(
    re.escape(ENGINE_PATH)
    + r"/(?:(?:(?:netlist2schematic|tests)/(?:[A-Za-z0-9_-]+/)*)?[A-Za-z0-9_-]+\.py|netlist2schematic/source_map\.json)"
)
FRAMEWORK = re.compile(
    re.escape(ENGINE_PATH) + r"/tools/n2s_rsi/"
    r"(?:(?:tests/)?[A-Za-z0-9_-]+\.py|README\.md|policy\.json|dashboard\.html"
    r"|skill/n2s-rsi/(?:SKILL\.md|agents/openai\.yaml))"
)
PRIVATE = re.compile(
    rb"sk-(?:proj-)?[a-z0-9_-]{18,}|(?:gh[pousr]_|github_pat_)[a-z0-9_]{20,}"
    rb"|-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----|(?:https?|ssh)://[^/\s]{1,200}@"
    rb"|(?:api[_-]?key|access[_-]?token|password|secret)\s*['\x22]?\s*[:=]\s*['\x22][^'\x22\r\n]{8,}"
    rb"|[a-z0-9+/]{1024,}={0,2}|(?:image/|application/octet-stream)[a-z0-9.+-]*;base64,[a-z0-9+/]{32,}"
    rb"|[a-z]:[\\/]users[\\/]|/(?:users|home)/[^/\s]+/",
    re.IGNORECASE,
)


class Blocked(ValueError):
    """Safe to show. Never propagate a raw Git error, remote URL or file contents."""


def require(ok, code):
    if not ok:
        raise Blocked(code)


def public(raw):
    require(b"\0" not in raw and not PRIVATE.search(raw), "sensitive_or_binary_content")
    try:
        raw.decode("utf-8")
    except UnicodeDecodeError:
        raise Blocked("non_utf8_content") from None


DIFF = ("--raw", "-r", "-z", "--no-renames", "--no-abbrev", "--ignore-submodules=none")


def edits(fields, allowed=SOURCE):
    require(0 < len(fields) <= 160 and len(fields) % 2 == 0, "empty_or_oversized_revision")
    changes = []
    for info, path in zip(fields[::2], fields[1::2], strict=True):
        before, after, old, new, _ = info.lstrip(b":").split()
        name = path.decode("utf8", "replace")
        require(
            allowed.fullmatch(name)
            and all(
                part.lower() not in ("output", "data", "cache", "__pycache__", "secrets")
                for part in name.split("/")
            ),
            "outside_engine_source",
        )
        require({before, after} <= {b"100644", b"100755", b"000000"}, "non_regular_file")
        changes.append((path, (before, old), (after, new)))
    return changes


@dataclass(frozen=True)
class Git:
    root: Path = ROOT

    def run(self, *args, data=None, network=False, identity=False):
        # Avoid redirection by a parent's working directory, alternate index or hooks.
        env = {k: v for k, v in os.environ.items() if not k.upper().startswith("GIT_")}
        env.pop("N2S_RSI_OPENAI_API_KEY", None)
        env.pop("OPENAI_API_KEY", None)
        env.update(GIT_TERMINAL_PROMPT="0", GIT_NO_LAZY_FETCH="1", GCM_INTERACTIVE="Never")
        if identity:
            env.update(
                GIT_AUTHOR_NAME=BOT,
                GIT_AUTHOR_EMAIL=MAIL,
                GIT_COMMITTER_NAME=BOT,
                GIT_COMMITTER_EMAIL=MAIL,
            )
        if network and not env.get("HTTPS_PROXY"):
            proxy = getproxies().get("https", "")
            url = urlsplit(proxy)
            if (
                url.scheme == "http"
                and url.hostname in ("127.0.0.1", "localhost", "::1")
                and not url.username
            ):
                env["HTTPS_PROXY"] = proxy
        try:
            p = subprocess.run(
                [os.environ.get("RSI_GIT", "git"), "--no-replace-objects", "-C", str(self.root), *args],
                env=env,
                input=data or b"",
                check=False,
                capture_output=True,
                timeout=25 if network else 60,
            )
        except (OSError, subprocess.TimeoutExpired):
            raise Blocked("remote_unconfirmed" if network else "local_git_unavailable") from None
        require(p.returncode == 0, "remote_unconfirmed" if network else "local_git_failure")
        return p.stdout

    def text(self, *args, **kw):
        return self.run(*args, **kw).decode("utf8").strip()

    def destination(self):
        for mode in ([], ["--push"]):
            require(self.text("remote", "get-url", *mode, "--all", "origin") == ORIGIN, "wrong_origin")
        # A configured mirror would publish unrelated refs even with explicit refspecs.
        cfg = self.text("config", "--get-regexp", "^remote[.]origin[.]")  # values stay local
        require(
            not re.search(
                r"^remote\.origin\.(mirror|receivepack|uploadpack)(?:\s|$)",
                cfg,
                re.MULTILINE | re.IGNORECASE,
            ),
            "unsupported_origin_config",
        )

    def revisions(self, pairs, *, framework=False):
        """Audit at most eight distinct proposals per batch, including the original parents."""
        result = {}
        work = list(dict.fromkeys(pairs))
        for parent, child in work:
            require(valid(parent) and valid(child), "invalid_revision")
            if parent == child:
                result[(parent, child)] = []  # unchanged pilot
        work = [k for k in work if k not in result]
        for i in range(0, len(work), 8):
            batch = work[i : i + 8]
            request = b"".join((child + "\n").encode() for _, child in batch)
            raw = self.run("cat-file", "--batch", data=request)
            public(raw)
            cursor = 0
            for parent, child in batch:
                end = raw.index(b"\n", cursor)
                sha, kind, size = raw[cursor:end].split()
                require(kind == b"commit" and sha.decode() == child, "invalid_revision")
                cursor = end + 1 + int(size) + 1
                header = raw[end + 1 : cursor - 1].partition(b"\n\n")[0]
                parents = re.findall(rb"^parent (.+)$", header, re.MULTILINE)
                require(parents == [parent.encode()], "expected_one_commit_on_baseline")
            request = b"".join(f"{child} {parent}\n".encode() for parent, child in batch)
            raw = self.run("diff-tree", "--stdin", *DIFF, data=request)
            fields = raw.rstrip(b"\0").split(b"\0")
            cursor = 0
            for parent, child in batch:
                require(
                    cursor < len(fields) and fields[cursor] == child.encode(), "missing_revision_delta"
                )
                start = cursor = cursor + 1
                while cursor < len(fields) and fields[cursor].startswith(b":"):
                    cursor += 2
                result[(parent, child)] = edits(fields[start:cursor], FRAMEWORK if framework else SOURCE)
            require(cursor == len(fields), "unexpected_revision_delta")
            self.scan([result[k] for k in batch])
        return result

    def scan(self, groups):
        files = [[new for _, _, (mode, new) in changes if mode != b"000000"] for changes in groups]
        request = b"".join(
            oid + b"\n" for oid in dict.fromkeys(blob for group in files for blob in group)
        )
        if not request:
            return
        sizes = self.run(
            "cat-file", "--batch-check=%(objectname) %(objecttype) %(objectsize)", data=request
        )
        table = {}
        for line in sizes.splitlines():
            oid, kind, size = line.split()
            require(kind == b"blob", "expected_source_blob")
            table[oid] = int(size)
        for group in files:
            require(sum(table[oid] for oid in group) <= 2 * 1024 * 1024, "oversized_code")
        public(self.run("cat-file", "--batch", data=request))

    def staged(self, folder, parent, rid):
        """Only an explicitly chosen sibling worktree and its reviewed index may be committed."""
        work = Git(Path(folder).resolve(strict=True))
        require(
            work.root != self.root.resolve()
            and Path(work.text("rev-parse", "--show-toplevel")).resolve() == work.root
            and Path(work.text("rev-parse", "--path-format=absolute", "--git-common-dir")).resolve()
            == Path(self.text("rev-parse", "--path-format=absolute", "--git-common-dir")).resolve()
            and work.text("rev-parse", "--absolute-git-dir")
            != work.text("rev-parse", "--path-format=absolute", "--git-common-dir"),
            "use_separate_engine_worktree",
        )
        ref = work.text("symbolic-ref", "HEAD")
        require(
            ref.startswith("refs/heads/rsi-work/"),
            "protected_branch",
        )
        require(work.text("rev-parse", "HEAD") == parent, "wrong_engine_base")
        directory = Path(work.text("rev-parse", "--absolute-git-dir"))
        require(
            not any(
                (directory / path).exists()
                for path in (
                    "MERGE_HEAD",
                    "REBASE_HEAD",
                    "rebase-merge",
                    "rebase-apply",
                    "CHERRY_PICK_HEAD",
                    "REVERT_HEAD",
                )
            ),
            "finish_in_progress_git_operation",
        )
        work.run("diff", "--quiet", "--")
        work.run("diff", "--cached", "--check", "--")
        tree = work.text("write-tree")
        require(valid(parent) and valid(tree), "invalid_revision")
        raw = self.run("diff-tree", "--no-commit-id", *DIFF, parent, tree)
        self.scan([edits(raw.rstrip(b"\0").split(b"\0"))])
        commit = work.text(
            "commit-tree", tree, "-p", parent, "-m", "RSI " + rid + " engine proposal", identity=True
        )
        return Staged(work, ref, tree, parent, commit)


@dataclass(frozen=True)
class Staged:
    git: Git
    ref: str
    tree: str
    parent: str
    commit: str

    def finish(self, rid):
        require(
            self.git.text("symbolic-ref", "HEAD") == self.ref
            and self.git.text("write-tree") == self.tree,
            "index_changed",
        )
        self.git.run("update-ref", "-m", "RSI " + rid, self.ref, self.commit, self.parent)


def valid(sha):
    return isinstance(sha, str) and bool(re.fullmatch(r"[0-9a-f]{40}", sha))
