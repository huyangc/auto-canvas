"""Sealed pixel-only API panels. Each chargeable call has a durable start and receipt."""

from __future__ import annotations

import base64
from pathlib import Path
import re
from tempfile import TemporaryDirectory
from time import monotonic

from n2s_judge import delivery, sheet as legacy
from n2s_judge.evidence import check, digest
from n2s_judge.plates import plate, render
from n2s_judge.release import parse
from . import reading, storage, vision
from .model import fingerprint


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


def plan(trial):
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
    if api_only and trial["raters"]:
        check(trial.get("api"), "missing API receipts")
    if api_only:
        panel = trial["review"]
        check(
            panel["size"] == len(bundle["questions"])
            and panel["size"] + panel["controls"] == len(bundle["keys"]["A"]),
            "incorrect API panel size",
        )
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


def run(db, state, rid, limit, *, retry=(), minutes=None, deadline=None):
    from . import controller

    trial = state.active
    check(
        trial and trial["id"] == rid and trial["phase"] == "reading",
        "expected the active blind round with this ID",
    )
    check(not trial["raters"] or trial.get("api"), "manual readers already used")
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
    check(require == set(retry), "unconfirmed requests; check billing and authorize exact --retry IDs")
    if require:
        check(limit >= len(require), "cap below pending retries")
    if state.paused:
        check(require and trial["last_pause"] == "api_unknown", "use resume")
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
                if pause():
                    return plan(trial)
                image = (Path(tmp) / (k + ".png")).read_bytes()
                try:
                    conn = vision.connect()
                except (ValueError, OSError):
                    controller.suspend(db, state, "api_offline")
                    return plan(trial)
                try:
                    if pause():
                        return plan(trial)
                    state.write(
                        db,
                        "api_start",
                        number=k,
                        retry=k in require,
                        pixels=digest(image),
                        **vision.profile(),
                        prompt=digest(vision.PROMPT.encode()),
                    )
                    try:
                        vote, meta = vision.ask(image, channel=conn)
                        check(meta["response"] not in state.api_ids, "duplicate API receipt")
                    except vision.Declined as exc:
                        state.write(db, "api_declined", number=k, error=str(exc))
                        controller.suspend(db, state, "api_declined")
                        return plan(trial)
                    except (OSError, ValueError, KeyError, TypeError, RuntimeError):
                        if not state.api_only:
                            raise
                        controller.suspend(db, state, "api_unknown")
                        return plan(trial)
                finally:
                    conn.close()
                state.write(db, "api_received", number=k, meta=meta, evidence={"api/" + k: vote})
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
    if plan(trial)["unknown"]:
        # Includes a hard kill between api_start and committing the response.
        controller.suspend(db, state, "api_unknown")
        return
    run(db, state, trial["id"], None, deadline=deadline)
