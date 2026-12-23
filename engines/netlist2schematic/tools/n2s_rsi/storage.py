"""Append-only evidence and event receipts. Human-readable reports are projections."""

from __future__ import annotations

from contextlib import contextmanager
from datetime import datetime, timezone
import hashlib
import re
import stat
import os
from pathlib import Path
import shutil
import sqlite3
import sys
from tempfile import NamedTemporaryFile
import zlib

from n2s_judge.evidence import check, digest, packed
from n2s_judge.release import parse


def now():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def atomic(path, content):
    path = Path(path)
    path.parent.mkdir(exist_ok=True, parents=True)
    if isinstance(content, str):
        content = content.encode()
    with NamedTemporaryFile(dir=path.parent, prefix=".rsi-", delete=False) as f:
        staged = Path(f.name)
        try:
            f.write(content)
            f.flush()
            os.fsync(f.fileno())
        except BaseException:
            f.close()
            staged.unlink(missing_ok=True)
            raise
    try:
        os.replace(staged, path)
    finally:
        staged.unlink(missing_ok=True)


@contextmanager
def writer(folder):
    """Handle-owned advisory lock. OS releases it even after an interpreter crash."""
    folder.mkdir(parents=True, exist_ok=True)
    with (folder / "writer.lock").open("a+b") as handle:
        if not handle.tell():
            handle.write(b"0")
            handle.flush()
        handle.seek(0)
        try:
            if sys.platform == "win32":
                import msvcrt

                msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl

                fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as exc:
            raise ValueError("another run owns this lab; status and pause are available") from exc
        yield


def _check_event(seq, prev, doc):
    check(seq == doc["n"] and prev == doc["prev"], "journal order or previous hash changed")
    return digest(packed(doc))


# A JSON string that contains an encoded drawing can be repeated in the native
# receipt, pair, reader deck, and in subsequent rounds. A binary delimiter
# cannot occur in the original UTF-8 JSON. Keep its original digest throughout.
_ASSET = re.compile(rb'"[A-Za-z0-9+/]{4096,}={0,2}"')
_DIV = b"\xff"


def _ordinary(path):
    item = path.lstat()
    return not (
        stat.S_ISLNK(item.st_mode)
        or getattr(item, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT
    )


def lab_size(home):
    total = 0
    dirs = [home]
    while dirs:
        for p in dirs.pop().iterdir():
            try:
                if _ordinary(p):
                    if p.is_dir():
                        dirs.append(p)
                    elif p.is_file():
                        total += p.stat().st_size
            except FileNotFoundError:
                continue
    return total


class Ledger:
    """One commit covers the job and all its inputs/outputs. No executable serialization."""

    def __init__(self, folder, *, new=False, readonly=False):
        self.home = Path(folder)
        self.path = self.home / "journal.sqlite3"
        check(self.path.is_file() or new, "no lab; initialize once with init --study")
        if self.path.exists():
            check(not self.path.is_symlink(), "refusing linked journal")
        mode = "rwc" if new else "ro" if readonly else "rw"
        self.db = sqlite3.connect(self.path.as_uri() + "?mode=" + mode, uri=True, timeout=10)
        try:
            if new:
                self.db.executescript(
                    """
                    CREATE TABLE IF NOT EXISTS events(n INTEGER PRIMARY KEY,body BLOB NOT NULL,id TEXT NOT NULL);
                    CREATE TABLE IF NOT EXISTS objects(k TEXT PRIMARY KEY,body BLOB NOT NULL);
                    CREATE TABLE IF NOT EXISTS parts(id TEXT PRIMARY KEY,body BLOB NOT NULL);
                    PRAGMA user_version=1;
                """
                )
            check(self.db.execute("PRAGMA user_version").fetchone() == (1,), "journal schema")
            self.db.execute("PRAGMA synchronous=FULL")
            self.chunked = bool(
                self.db.execute(
                    "SELECT 1 FROM sqlite_master WHERE type='table' AND name='parts'"
                ).fetchone()
            )
            self.events = []
            self.objects = {}
            self.tip = "0" * 64
            for n, raw, sha in self.db.execute("SELECT n, body, id FROM events ORDER BY n"):
                event = parse(raw)
                check(
                    n == len(self.events) + 1 and sha == _check_event(n, self.tip, event),
                    "event proof mismatch at " + str(n),
                )
                self._accept(event, sha)
        except BaseException:
            self.db.close()
            raise

    def __enter__(self):
        return self

    def __exit__(self, *args):
        self.db.close()

    def _accept(self, event, sha):
        check(not self.objects.keys() & event["artifacts"].keys(), "reused artifact name")
        self.events.append(event)
        self.objects.update(event["artifacts"])
        self.tip = sha

    def _compress(self, raw):
        if not self.chunked:
            return zlib.compress(raw, 4)
        chunks = []
        pos = 0
        for match in _ASSET.finditer(raw):
            image = match.group()
            key = digest(image)
            row = self.db.execute("SELECT 1 FROM parts WHERE id=?", (key,)).fetchone()
            if not row:
                self.db.execute("INSERT INTO parts VALUES (?,?)", (key, zlib.compress(image, 4)))
            chunks.extend([raw[pos : match.start()], key.encode("ascii")])
            pos = match.end()
        chunks.append(raw[pos:])
        return zlib.compress(_DIV.join(chunks), 4)

    def _unpack(self, data, used):
        chunks = zlib.decompress(data).split(_DIV)
        check(len(chunks) % 2 == 1, "invalid evidence parts")
        for i in range(1, len(chunks), 2):
            key = chunks[i].decode("ascii")
            row = self.db.execute("SELECT body FROM parts WHERE id=?", (key,)).fetchone()
            check(row is not None, "missing drawing " + key)
            chunks[i] = zlib.decompress(row[0])
            check(digest(chunks[i]) == key, "changed drawing " + key)
            if used is not None:
                used.add(key)
        return b"".join(chunks)

    def record(self, op, data, files=None, *, stream=()):
        """Commit a whole event atomically without holding a large baseline in RAM."""
        from itertools import chain

        files = files or {}
        refs = {}
        n = len(self.events) + 1
        with self.db:
            for k, value in chain(files.items(), stream):
                check(k not in self.objects and k not in refs, "conflict with existing evidence")
                b = packed(value)
                refs[k] = digest(b)
                self.db.execute("INSERT INTO objects VALUES (?,?)", (k, self._compress(b)))
            event = dict(n=n, prev=self.tip, at=now(), op=op, data=data, artifacts=refs)
            sha = _check_event(n, self.tip, event)
            self.db.execute("INSERT INTO events VALUES (?,?,?)", (n, packed(event), sha))
        self._accept(parse(packed(event)), sha)

    def read(self, key, *, used=None):
        row = self.db.execute("SELECT body FROM objects WHERE k=?", (key,)).fetchone()
        check(row is not None and key in self.objects, "missing evidence " + key)
        raw = self._unpack(row[0], used)
        check(self.objects[key] == digest(raw), "evidence changed " + key)
        return parse(raw)

    def audit(self):
        check(self.db.execute("PRAGMA integrity_check").fetchall() == [("ok",)], "database errors")
        check(
            set(self.objects) == {k for (k,) in self.db.execute("SELECT k FROM objects")},
            "unexpected or missing evidence",
        )
        used = set()
        for key in self.objects:
            self.read(key, used=used)
        if self.chunked:
            check(
                used == {k for (k,) in self.db.execute("SELECT id FROM parts")},
                "unused drawing records",
            )
        return dict(events=len(self.events), objects=len(self.objects), tip=self.tip)

    def backup(self, target):
        target = Path(target)
        check(not target.exists(), "use a new backup path")
        self.audit()
        target.parent.mkdir(parents=True, exist_ok=True)
        with target.open("xb"):
            pass
        copy = sqlite3.connect(target)
        try:
            self.db.backup(copy)
            check(copy.execute("PRAGMA integrity_check").fetchall() == [("ok",)], "backup invalid")
        finally:
            copy.close()
        with target.open("rb") as f:
            return dict(
                path=str(target), tip=self.tip, sha256=hashlib.file_digest(f, "sha256").hexdigest()
            )


def free_memory():
    if sys.platform == "win32":
        import ctypes

        class Memory(ctypes.Structure):
            _fields_ = [("length", ctypes.c_ulong), ("load", ctypes.c_ulong)] + [
                (name, ctypes.c_ulonglong) for name in ("total", "free", "pf", "af", "vt", "av", "ex")
            ]

        rec = Memory()
        rec.length = ctypes.sizeof(rec)
        check(ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(rec)), "memory unavailable")
        return rec.free // (1024**2)
    if Path("/proc/meminfo").exists():
        for line in Path("/proc/meminfo").read_text().splitlines():
            if line.startswith("MemAvailable:"):
                return int(line.split()[1]) // 1024
    return None


def resources(home, limits):
    mem = free_memory()
    disk = shutil.disk_usage(home).free // (1024**2)
    used = lab_size(home) / (1024**2)
    risks = []
    if mem is not None and mem < limits["free_ram_mib"]:
        risks.append("free_ram")
    if disk < limits["free_disk_mib"]:
        risks.append("free_disk")
    if used >= limits["workspace_mib"]:
        risks.append("workspace_budget")
    return dict(free_disk_mib=disk, free_ram_mib=mem, lab_mib=round(used, 2), risks=risks)
