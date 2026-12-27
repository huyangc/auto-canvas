"""Codex dispatch and durable receipts. No API connection, CLI subprocess or parent ballot."""

from __future__ import annotations

from pathlib import Path
import re
from time import monotonic

from n2s_judge.evidence import check, digest, packed
from . import codex_ballot, codex_packets as packets, reading, storage, vision


def native(trial):
    return trial.get("reader_mode") == packets.MODE


def pending(trial):
    if trial.get("codex_wave"):
        remaining = {}
        for seat, pack in trial["codex_wave"].items():
            slots = [n for n in pack["slots"] if n not in trial.get("codex", {})]
            if slots:
                remaining[seat] = slots
        return remaining
    size = trial["review"]["size"] + trial["review"]["controls"]
    done = trial.get("codex", {})
    groups = {}
    for seat in vision.READERS:
        nums = [f"{seat}{i:03}" for i in range(1, size + 1)]
        todo = [n for n in nums if n not in done]
        if todo:
            groups[seat] = todo[:packets.BATCH]
    return groups


def usage(trials):
    ballots = [job for trial in trials for job in trial.get("codex", {}).values()]
    return dict(received=len(ballots), threads=len({b["thread"] for b in ballots}))


def plan(trial):
    panel = trial["review"]
    total = (panel["size"] + panel["controls"]) * len(vision.READERS)
    stats = usage([trial])
    wave = trial.get("codex_wave", {})
    return dict(
        mode=packets.MODE, requested=packets.profile(), readers=list(vision.READERS),
        calls=total, completed=stats["received"], remaining=total - stats["received"],
        threads=stats["threads"], batch_size=packets.BATCH,
        outstanding={s: sum(n not in trial.get("codex", {}) for n in p["slots"])
                     for s, p in wave.items()},
    )


def _hash(value):
    return isinstance(value, str) and bool(re.fullmatch("[a-f0-9]{64}", value))


def validate_packs(state, trial, packs):
    todo = pending(trial)
    check(todo and set(packs) == set(todo), "incomplete Codex wave")
    check(len({p["session"] for p in packs.values()}) == 1, "different Codex parents")
    seen = set()
    for seat, p in packs.items():
        check(set(p) == {"slots", "ticket", "images", "session"} and p["slots"] == todo[seat]
              and len(p["images"]) == len(todo[seat]) and all(_hash(h) for h in p["images"])
              and _hash(p["session"]) and re.fullmatch("[a-f0-9]{48}", p["ticket"])
              and p["ticket"] not in state.codex_tickets | seen, "invalid or reused Codex assignment")
        if trial.get("codex_wave"):
            old = trial["codex_wave"][seat]
            check(p["images"] == [old["images"][old["slots"].index(n)] for n in todo[seat]],
                  "replacement changed the original Codex pixels")
        seen.add(p["ticket"])


def link(threads, pack, thread):
    check(_hash(thread) and thread != pack["session"]
          and threads.get(thread, pack["ticket"]) == pack["ticket"],
          "reader must be a fresh child thread")
    check(not any(t != thread and k == pack["ticket"] for t, k in threads.items()),
          "one reader per assignment")
    threads[thread] = pack["ticket"]


def apply(state, trial, op, data):
    """Replay every assignment and receipt. Slots cannot be replaced after a vote."""
    check(native(trial) and trial["phase"] == "reading" and not trial.get("api")
          and not trial["raters"], "wrong channel or closed panel")
    wave = trial.get("codex_wave", {})
    if op == "codex_issue":
        check(data["supersedes"] == sorted(p["ticket"] for p in wave.values())
              and data["profile"] == packets.profile()
              and data["request"] == packets.request_id(), "bad Codex request or overlapping assignments")
        packs = data["packs"]
        validate_packs(state, trial, packs)
        state.codex_tickets.update(p["ticket"] for p in packs.values())
        trial["codex_wave"] = packs
        trial.setdefault("codex_issues", []).append(packs)
    elif op == "codex_received":
        n = data["number"]
        pack = wave.get(n[:1])
        jobs = trial.setdefault("codex", {})
        check(pack and n in pack["slots"] and n not in jobs and data["ticket"] == pack["ticket"]
              and data["image"] == pack["images"][pack["slots"].index(n)]
              and _hash(data["answer"]), "unknown or duplicate Codex vote")
        link(state.codex_threads, pack, data["thread"])
        jobs[n] = dict(state="received", thread=data["thread"], ticket=data["ticket"],
                       pixels=data["image"], answer=data["answer"])
    elif op == "codex_retire":
        check(wave and not pending(trial), "cannot drop an incomplete Codex wave")
        trial.pop("codex_wave")
    else:
        raise ValueError("unknown Codex event")


def assemble(db, trial, bundle, seat):
    from .model import fingerprint

    key = bundle["keys"][seat]
    jobs = trial.get("codex", {})
    check(not trial.get("codex_wave") and not pending(trial), "three complete Codex seats required")
    answers = {}
    for n in key:
        vote = db.read(trial["id"] + "/codex/" + n)
        check(n in jobs and fingerprint(vote) == jobs[n]["answer"], "different Codex answer")
        answers[n] = vote
    return dict(reader=seat, formHash=fingerprint(key), answers=answers)


def verify(db, trial, bundle):
    check(native(trial) and "api" not in trial and not trial["review"]["controls"],
          "mixed channels or unexpected controls")
    jobs = trial.get("codex", {})
    issues = {p["ticket"]: p for wave in trial.get("codex_issues", []) for p in wave.values()}
    threads = {}
    for n, job in jobs.items():
        p = issues.get(job["ticket"])
        check(p and n in bundle["keys"][n[0]] and n in p["slots"]
              and job["pixels"] == p["images"][p["slots"].index(n)], "changed Codex assignment")
        link(threads, p, job["thread"])
        answer = db.read(trial["id"] + "/codex/" + n)
        _, clean = codex_ballot.validate([1, answer["vote"], answer["reason"]], 1)
        check(clean == answer and digest(packed(answer)) == job["answer"], "changed Codex receipt")
    for seat in trial["raters"]:
        answer = db.read(trial["id"] + "/answer-" + seat)
        check(answer == dict(kind="AI", reader_id=reader_id(trial, seat),
                             reply=assemble(db, trial, bundle, seat)), "changed Codex ballot")


def reader_id(trial, seat):
    return "codex-" + trial["id"] + "-" + seat


def _registered(db, state, trial):
    check(state.codex_enabled and state.api_only and trial and native(trial) and not state.paused
          and not trial.get("api") and trial["phase"] == "reading"
          and Path(state.init["api_home"]) == db.home.resolve(), "not the active original Codex panel")
    check(vision.profile(trial["policy"]) == vision.profile()
          and trial["policy"]["visual"].get("controls") is False, "unsupported Codex panel")


def collect(db, state):
    trial = state.active
    _registered(db, state, trial)
    wave = trial.get("codex_wave")
    if not wave:
        return
    # Validate the entire inbox before counting a single new vote.
    threads = state.codex_threads.copy()
    receipts = []
    for pack in wave.values():
        for n, body in packets.collect(db.home, pack, trial.get("codex", {})):
            link(threads, pack, body["thread"])
            receipts.append((n, body))
    for n, body in receipts:
        state.write(db, "codex_received", number=n, ticket=body["ticket"], thread=body["thread"],
                    image=body["image"], answer=digest(packed(body["answer"])),
                    evidence={"codex/" + n: body["answer"]})
    if not pending(trial):
        state.write(db, "codex_retire")
        packets.cleanup(db.home, wave)


def dispatch(db, state, rid, *, replace=False):
    """One sealed wave at a time. Reissuing requires an explicit worker-stop acknowledgement."""
    from . import controller

    trial = state.active
    _registered(db, state, trial)
    check(trial["id"] == rid and not controller.pending(db, state), "check round and pause")
    check(not storage.resources(db.home, state.policy["limits"])["risks"], "insufficient resources")
    codex_ballot.identity(parent=True)
    bundle = reading.panel_for(db, trial)
    verify(db, trial, bundle)
    if trial.get("codex_wave"):
        check(replace, "outstanding readers; collect with run first")
        collect(db, state)
        if not trial.get("codex_wave"):
            return dict(tasks=[], action="run")
    else:
        check(not replace, "no pending workers to replace")
    todo = pending(trial)
    if not todo:
        return dict(tasks=[], action="run")
    previous = trial.get("codex_wave", {})
    packs = packets.build(db.home, bundle, todo, reuse=previous)
    try:
        check(not controller.pending(db, state)
              and not storage.resources(db.home, state.policy["limits"])["risks"], "dispatch paused")
        check(not any(packets.collect(db.home, p, trial.get("codex", {})) for p in previous.values()),
              "late votes arrived; use run to collect them")
        state.write(db, "codex_issue", packs=packs, request=packets.request_id(),
                    profile=packets.profile(), supersedes=sorted(p["ticket"] for p in previous.values()))
    except BaseException:
        if trial.get("codex_wave") != packs:
            packets.cleanup(db.home, packs)
        raise
    packets.cleanup(db.home, previous)
    return dict(tasks=packets.tasks(db.home, packs), action="spawn-independent-readers")


def automatic(db, state, deadline):
    from . import controller

    trial = state.active
    _registered(db, state, trial)
    collect(db, state)
    if pending(trial):
        return
    check(not trial.get("codex_wave"), "waiting for Codex receipts")
    if deadline is not None and monotonic() >= deadline:
        controller.suspend(db, state, "time_slice")
        return
    bundle = reading.panel_for(db, trial)
    verify(db, trial, bundle)
    for seat in vision.READERS:
        if seat not in trial["raters"]:
            reading.submit(db, state, assemble(db, trial, bundle, seat), "AI",
                           reader_id(trial, seat), automated=True)
    verify(db, trial, bundle)
    controller.step(db, state, stop_at=deadline)
