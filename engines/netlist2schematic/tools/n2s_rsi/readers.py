"""Sealed pixel-only panels. Paid requests are isolated from native Codex assignments."""

from __future__ import annotations

import base64
from contextlib import suppress
from pathlib import Path
import re
import sys
from tempfile import TemporaryDirectory
from time import monotonic, sleep

from n2s_judge import delivery, sheet as legacy
from n2s_judge.evidence import check, digest
from n2s_judge.plates import plate, render
from n2s_judge.release import parse
from . import reading, storage, vision
from .model import CODEX, fingerprint


def sheet(html, start=1, rows=2, output=None):
    """All readers including C and the separate human calibration H. Never run HTML JS."""
    doc = Path(html).read_bytes()
    check(doc.count(legacy.MARK) == 1, "expected one masked form")
    data = parse(doc.split(legacy.MARK)[1].split(b"\n", 1)[0].strip())
    who = data["reader"]
    check(
        who in tuple(vision.READERS + "H") and re.fullmatch("[0-9a-f]{64}", data["formHash"]),
        "unknown form",
    )
    seq = data["form"]
    check(
        1 <= start <= len(seq)
        and 1 <= rows <= 3
        and [x[0] for x in seq] == [f"{who}{k + 1:03d}" for k in range(len(seq))],
        "invalid sheet request",
    )
    panels = [
        [
            (number + " / " + side, legacy.svg(data["assets"], ref))
            for side, ref in zip(("L", "R"), refs, strict=True)
        ]
        for number, *refs in seq[start - 1 : start - 1 + rows]
    ]
    with TemporaryDirectory(prefix="n2s-sheet-") as tmp:
        target = Path(tmp) / "mask.png"
        render(
            [
                plate(
                    target,
                    panels,
                    width=900 if rows == 1 else 722,
                    height=702 if rows == 1 else 435,
                )
            ]
        )
        raw = target.read_bytes()
    result = dict(
        reader=who,
        formHash=data["formHash"],
        total=len(seq),
        numbers=[x[0] for x in seq[start - 1 : start - 1 + rows]],
    )
    if output is None:
        result["png"] = base64.b64encode(raw).decode("ascii")
    else:
        check(output.suffix.lower() == ".png", "PNG required")
        with output.open("xb") as f:
            f.write(raw)
        result["png_file"] = str(output)
    return result


def pixels(bundle, numbers, tmp):
    pictures = {}
    for item in bundle["questions"].values():
        for identity, picture in zip(item["images"], item["pictures"], strict=True):
            raw = base64.b64decode(picture, validate=True)
            check(digest(raw) == identity, "wrong image")
            pictures[identity] = delivery.displayed(raw)
    tasks = []
    for number in numbers:
        ids = bundle["keys"][number[0]][number]["images"]
        # Always the same generic L/R header, no case ID, no SVG metadata in the request.
        row = [(side, pictures[key]) for side, key in zip(("L", "R"), ids, strict=True)]
        tasks.append(plate(tmp / (number + ".png"), [row], width=880, height=650))
    render(tasks)


def sequence(bundle):
    streams = [tuple(sorted(bundle["keys"][who])) for who in vision.READERS]
    return [x for trio in zip(*streams, strict=True) for x in trio]


def usage(trials):
    jobs = [job for trial in trials for job in trial.get("api", {}).values()]
    received = [j["meta"] for j in jobs if j["state"] == "received"]
    attempts = sum(j["attempt"] for j in jobs)
    refused = sum(j.get("declined", 0) for j in jobs)
    return dict(
        attempted=attempts,
        received=len(received),
        declined=refused,
        unconfirmed_attempts=attempts - len(received) - refused,
        input_tokens=sum(r["input_tokens"] for r in received),
        output_tokens=sum(r["output_tokens"] for r in received),
    )


def status(state):
    from . import codex_readers

    profile = vision.profile(state.policy)
    mode = "api-only" if state.api_only else "manual"
    extra = {}
    if state.codex_enabled:
        mode = (state.active or {}).get("reader_mode", CODEX)
        extra.update(default=CODEX, codex=codex_readers.usage(state.runs.values()))
        if mode == CODEX:
            profile.pop("max_output_tokens")
            extra.update(dispatch="codex-skill", model_source="requested")
    return dict(
        **profile, readers=list(vision.READERS), mode=mode, automatic=state.api_only,
        automatic_retry="unlimited" if state.retry_enabled and mode != CODEX else "off",
        usage=usage(state.runs.values()), **extra,
    )


def plan(trial):
    from . import codex_readers

    if codex_readers.native(trial):
        return codex_readers.plan(trial)
    submitted = trial.get("api", {})
    count = sum(x["state"] == "received" for x in submitted.values())
    panel = trial["review"]
    total = (panel["size"] + panel["controls"]) * len(vision.READERS)
    return dict(
        **vision.profile(trial["policy"]),
        readers=list(vision.READERS),
        calls=total,
        completed=count,
        remaining=total - count,
        unknown=[k for k, v in submitted.items() if v["state"] == "pending"],
        declined=[k for k, v in submitted.items() if v["state"] == "declined"],
        charged_attempts_unknown=usage([trial])["unconfirmed_attempts"],
    )


def assemble(db, trial, bundle, who):
    info = bundle["keys"][who]
    answers = {}
    for number in info:
        check(trial["api"][number]["state"] == "received", "incomplete reader")
        answers[number] = db.read(trial["id"] + "/api/" + number)
    return dict(reader=who, formHash=fingerprint(info), answers=answers)


def verify(db, trial, bundle, *, api_only=False):
    from . import codex_readers

    if api_only:
        panel = trial["review"]
        check(
            panel["size"] == len(bundle["questions"])
            and panel["size"] + panel["controls"] == len(bundle["keys"]["A"]),
            "incorrect API panel size",
        )
    if codex_readers.native(trial):
        check(api_only, "unregistered Codex ballots")
        return codex_readers.verify(db, trial, bundle)
    check(not any(k in trial for k in ("codex", "codex_issues", "codex_wave")), "mixed panel")
    if api_only and trial["raters"]:
        check(trial.get("api"), "missing API receipts")
    if not trial.get("api"):
        return
    check(set(trial["api"]) <= set(sequence(bundle)), "unexpected API question")
    expected = vision.profile(trial["policy"])
    calls = set()
    for number, job in trial["api"].items():
        check(
            job["prompt"] == digest(vision.PROMPT.encode())
            and all(job.get(k) == v for k, v in expected.items()),
            "reader implementation changed",
        )
        if job["state"] == "received":
            meta = job["meta"]
            if api_only:
                check(
                    re.fullmatch(r"[0-9a-f]{64}", meta["response"])
                    and re.fullmatch(re.escape(vision.MODEL) + r"(-\d{4}-\d{2}-\d{2})?", meta["model"])
                    and meta["reasoning_effort"] in (None, expected["reasoning_effort"])
                    and all(type(meta[t]) is int and meta[t] >= 0 for t in ("input_tokens", "output_tokens"))
                    and trial["id"] + "/api/" + number in db.objects,
                    "bad visual receipt",
                )
            check(meta["response"] not in calls, "one response for multiple blind votes")
            calls.add(meta["response"])
    for who in trial["raters"]:
        answer = db.read(trial["id"] + "/answer-" + who)
        check(
            answer["kind"] == "AI" and answer["reply"] == assemble(db, trial, bundle, who),
            "independent API receipts changed",
        )


def wait_for_retry(number, failures, reason, minimum, pause):
    """Bound the request rate, never the number of retries. No socket is held here."""
    delay = max(minimum, min(300, 5 * 2 ** min(failures - 1, 6)))
    print(f"Reader {number}: {reason}, retrying in {delay}s (failure {failures})",
          file=sys.stderr, flush=True)
    until = monotonic() + delay
    while not pause():
        left = until - monotonic()
        if left <= 0:
            return True
        sleep(min(2, left))
    return False


def require_api(state):
    if state.codex_enabled:
        check(state.active and state.active.get("reader_mode") == "api"
              and not state.active.get("codex_issues"), "paid API disabled on this trial")


def collect(db, state, number, image, *, persistent, pause):
    """Retry only one sealed slot. A successful vote is durable before the next pause."""
    from . import controller

    require_api(state)

    failures = state.active.get("api", {}).get(number, {}).get("attempt", 0)
    identity = dict(pixels=digest(image), prompt=digest(vision.PROMPT.encode()), **vision.profile())
    while not pause():
        if not vision.credentials.status()["configured"]:
            controller.suspend(db, state, "api_credential")
            return False
        try:
            conn = vision.connect()
        except vision.IntegrityError:
            controller.suspend(db, state, "api_connection_config")
            return False
        except (OSError, ValueError):
            reason, minimum = "api_offline", 0
        else:
            try:
                if pause():
                    return False
                previous = state.active.get("api", {}).get(number, {})
                state.write(db, "api_start", number=number,
                            retry=previous.get("state") == "pending", **identity)
                try:
                    vote, meta = vision.ask(image, channel=conn)
                except vision.IntegrityError:
                    controller.suspend(db, state, "api_invalid_receipt")
                    return False
                except vision.Declined as exc:
                    state.write(db, "api_declined", number=number, error=str(exc))
                    reason, minimum = "api_declined", exc.retry_after
                except (OSError, ValueError) as exc:
                    if not state.api_only:
                        raise
                    reason, minimum = "api_unknown", getattr(exc, "retry_after", 0)
                else:
                    if meta["response"] in state.api_ids:
                        controller.suspend(db, state, "api_invalid_receipt")
                        return False
                    state.write(db, "api_received", number=number, meta=meta,
                                evidence={"api/" + number: vote})
                    return True
            finally:
                with suppress(OSError):
                    conn.close()
        if not persistent:
            controller.suspend(db, state, reason)
            return False
        failures += 1
        details = state.active.get("api", {}).get(number, {})
        diagnostic = details["error"] if reason == "api_declined" else reason
        if not wait_for_retry(number, failures, diagnostic, minimum, pause):
            return False
    return False


def run(db, state, rid, limit, *, retry=(), minutes=None, deadline=None):
    from . import controller

    trial = state.active
    check(
        trial and trial["id"] == rid and trial["phase"] == "reading",
        "expected the active blind round with this ID",
    )
    if trial.get("reader_mode") == CODEX:
        check(limit == 0 and not retry and minutes is None, "paid API disabled on this trial")
        return plan(trial)
    require_api(state)
    check(not trial["raters"] or trial.get("api"), "manual readers already used")
    # Explicit readers --allow-requests N remains a hard cap, even in an enrolled lab.
    persistent = limit is None and state.retry_enabled
    if limit is None:
        check(state.api_only, "automatic API not enrolled")
        limit = plan(trial)["calls"]
    check(type(limit) is int and limit >= 0, "invalid request count")
    check(minutes is None or 0 < minutes <= 1440, "invalid minutes")
    if minutes is not None:
        deadline = monotonic() + minutes * 60
    bundle = reading.panel_for(db, trial)
    verify(db, trial, bundle, api_only=state.api_only)
    if not limit:
        return plan(trial)
    check(vision.profile(trial["policy"]) == vision.profile(), "use the sealed reader version")
    if state.api_only:
        check(
            Path(state.init["api_home"]) == db.home.resolve(),
            "automatic API requests are disabled in copies of the lab",
        )
    require = set(plan(trial)["unknown"])
    if not persistent:
        check(require == set(retry), "unconfirmed requests; check billing and authorize exact --retry IDs")
    if require:
        check(limit >= len(require), "cap below pending retries")
    if state.paused:
        check(not persistent and require and trial["last_pause"] == "api_unknown", "use resume")
        controller.resume(db, state)
    remaining = [
        k for k in sequence(bundle) if trial.get("api", {}).get(k, {}).get("state") != "received"
    ]
    remaining.sort(key=lambda k: k not in require)
    remaining = remaining[:limit]

    def pause():
        message = controller.pending(db, state)
        if not message and deadline is not None and monotonic() >= deadline:
            message = "time_slice"
        if not message and storage.resources(db.home, state.policy["limits"])["risks"]:
            message = "reader_resource_limit"
        if message:
            controller.suspend(db, state, message)
        return bool(message)

    if remaining and not vision.credentials.status()["configured"]:
        controller.suspend(db, state, "api_credential")
        return plan(trial)
    for i in range(0, len(remaining), 9):
        if pause():
            return plan(trial)
        batch = remaining[i : i + 9]
        with TemporaryDirectory(dir=db.home, prefix="n2s-pixels-") as tmp:
            pixels(bundle, batch, Path(tmp))
            for k in batch:
                image = (Path(tmp) / (k + ".png")).read_bytes()
                if not collect(db, state, k, image, persistent=persistent, pause=pause):
                    return plan(trial)
    result = plan(trial)
    if not result["remaining"]:
        for who in vision.READERS:
            if who not in trial["raters"]:
                reading.submit(
                    db,
                    state,
                    assemble(db, trial, bundle, who),
                    "AI",
                    "api-" + rid + "-" + who,
                    automated=True,
                )
        verify(db, trial, bundle, api_only=state.api_only)
        controller.step(db, state, stop_at=deadline)
    return result


def automatic(db, state, deadline):
    """Invoked only by run/resume in a lab explicitly enrolled at initialization."""
    from . import controller

    trial = state.active
    if not state.api_only or not trial or state.paused or trial["phase"] != "reading":
        return
    if trial.get("reader_mode") == CODEX:
        from . import codex_readers

        return codex_readers.automatic(db, state, deadline)
    require_api(state)
    if not state.retry_enabled and plan(trial)["unknown"]:
        # Includes a hard kill between api_start and committing the response.
        controller.suspend(db, state, "api_unknown")
        return
    run(db, state, trial["id"], None, deadline=deadline)
