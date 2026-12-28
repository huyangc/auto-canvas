"""Self-contained receiver copied into a single masked seat. No lab, network or SDK access."""

from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
import re
import sys
import tempfile


def require(ok, message):
    if not ok:
        raise ValueError(message)


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def identity(*, parent):
    # Host-provided process IDs are useful provenance, not model or hardware attestation.
    session, thread = (os.getenv(key, "") for key in ("CODEX_SESSION_ID", "CODEX_THREAD_ID"))
    require(all(re.fullmatch(r"[a-zA-Z0-9_-]{12,128}", value) for value in (session, thread)),
            "use native Codex with separate session and thread IDs")
    require((thread == session) == parent, "wrong Codex role for this action")
    return sha(session.encode()), sha(thread.encode())


def validate(row, count):
    require(type(row) is list and len(row) == 3, "expected [index,vote,reason]")
    i, vote, reason = row
    require(type(i) is int and 1 <= i <= count and vote in ("L", "R", "T", "U"), "invalid ballot")
    require(isinstance(reason, str) and 0 < len(reason.strip()) <= 1000 and "sk-" not in reason
            and not re.search(r"[\x00-\x1f\x7f]", reason) and reason.isprintable(), "invalid visual reason")
    return i, dict(vote=vote, reason=reason.strip())


def submit(folder, rows):
    session, thread = identity(parent=False)
    task = json.loads((folder / "card.json").read_bytes())
    require(task["session"] == session, "another session owns the seat")
    count = len(task["images"])
    require(type(rows) is list and 0 < len(rows) <= count, "empty or oversized submission")
    entries = [validate(item, count) for item in rows]
    require(len({i for i, _ in entries}) == len(entries), "duplicate index")
    outputs = []
    for i, answer in entries:
        image = sha((folder / f"{i:02}.png").read_bytes())
        require(image == task["images"][i-1], "image changed")
        dest = folder / f"{i:02}.vote"
        body = dict(ticket=task["ticket"], session=session, thread=thread, index=i, image=image,
                    answer=answer)
        raw = json.dumps(body, ensure_ascii=False, sort_keys=True).encode()
        if dest.exists():
            require(dest.read_bytes() == raw, "a submitted vote cannot be replaced")
        else:
            outputs.append((dest, raw))
    for dest, raw in outputs:
        with tempfile.NamedTemporaryFile(dir=folder, prefix=".pending-", delete=False) as temp:
            scratch = Path(temp.name)
            temp.write(raw)
            temp.flush()
            os.fsync(temp.fileno())
        try:
            os.link(scratch, dest)  # Never replace a vote, even on concurrent delivery.
        finally:
            scratch.unlink(missing_ok=True)
    return len(entries)


if __name__ == "__main__":
    try:
        data = sys.stdin.buffer.read(65537)
        require(len(data) <= 65536, "oversized reply")
        print("recorded", submit(Path(__file__).resolve().parent, json.loads(data.decode("utf-8-sig"))))
    except (OSError, KeyError, ValueError, TypeError, RecursionError):
        sys.exit("Not submitted. Check the seat, index, input and Codex thread.")
