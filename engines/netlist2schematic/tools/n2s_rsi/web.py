"""One bounded, offline browser transaction batch on actual round outputs."""

from __future__ import annotations

import importlib.util
from pathlib import Path
from tempfile import TemporaryDirectory
import os
import subprocess
import time

from n2s_judge.evidence import check, digest, from_bytes, packed
from n2s_judge.release import parse
from . import model, solver

ROOT = model.ROOT
BRIDGE = ROOT / "packages/netlist2schematic-bridge"
SCRIPT = Path(__file__).with_name("web_batch.cjs")


def exporter():
    spec = importlib.util.spec_from_file_location("rsi_export", BRIDGE / "python" / "engine_export.py")
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    return m


def payload(key, source, files, home):
    # First verify unaltered images, signed formal supply merges and pin geometry.
    v = from_bytes(source, files, home)
    bridge = exporter()
    layout, image, side = files
    data = parse(layout)
    check(v.proof["svg"] == digest(image) and v.proof["netlist"] == digest(source), "different source")
    with TemporaryDirectory(prefix="n2s-web-", dir=home) as tmp:
        path = Path(tmp)
        (path / "input.cir").write_bytes(source)
        # Relocate only the source pointer on a temporary copy. Never change
        # coordinates, routes, styles or the signed original in the journal.
        data["source_netlist"] = "input.cir"
        file = path / "layout.json"
        file.write_bytes(packed(data))
        profile = dict(
            components={cid: dict(instance_id=cid) for cid in data["placement"]},
            markers=[],
            net_names={},
        )
        wire = bridge.export_saved(file, profile)
        manifest = parse(side)
        labels = {x["component"]: x for x in manifest["style"]["labels"] if x["kind"] == "component"}
        for comp in wire["components"]:
            item = labels.get(comp["engine_id"])
            if item:
                comp["label"] = {k: item[k] for k in ("x", "y", "anchor")}
        power = manifest.get("power_snapshot")
        if power and power["view"]["groups"]:
            from netlist2schematic.plugins.power_rails import power_rails

            context = power_rails._load_context(file, view=power["view"])
            bridge._apply_verified_rails(
                profile, wire, power["view"]["groups"], context["geometry"]["pin"]
            )
        return dict(
            id=key,
            source=solver.encoded(source),
            cell=data.get("source_cell"),
            svg=digest(image),
            selected=data.get("quality", {}).get("selected_candidate", data.get("candidate_id")),
            wire=packed(wire).decode("utf8"),
        )


def node_batch(rows, timeout, *, reference=False):
    check(0 < len(rows) <= (12 if reference else 5) and timeout > 0, "invalid quick batch")
    allowed = {
        "PATH",
        "PATHEXT",
        "HOME",
        "LANG",
        "USERPROFILE",
        "APPDATA",
        "LOCALAPPDATA",
        "COMSPEC",
        "WINDIR",
        "TEMP",
        "TMP",
        "SYSTEMROOT",
        "SYSTEMDRIVE",
        "JUDGE_PLAYWRIGHT_ROOT",
        "JUDGE_CHROMIUM",
        "PLAYWRIGHT_BROWSERS_PATH",
    }
    env = {k: v for k, v in os.environ.items() if k.upper() in allowed}
    from netlist2schematic.flow.process_budget import run_bounded
    from tempfile import TemporaryFile

    if "JUDGE_PLAYWRIGHT_ROOT" not in env:
        local = next(
            (p for p in [ROOT, *ROOT.parents] if (p / "node_modules/@playwright/test").exists()), ROOT
        )
        env["JUDGE_PLAYWRIGHT_ROOT"] = str(local)
    with TemporaryFile() as stdin, TemporaryFile() as stdout, TemporaryFile() as stderr:
        stdin.write(packed(rows))
        stdin.seek(0)
        rc = run_bounded(
            [os.getenv("JUDGE_NODE", "node"), str(SCRIPT), *(["--reference"] if reference else [])],
            seconds=timeout,
            cwd=ROOT,
            env=env,
            stdin=stdin,
            stdout=stdout,
            stderr=stderr,
        )
        stderr.seek(0)
        check(
            rc == 0,
            "web timeout"
            if rc == 124
            else "web worker: " + stderr.read().decode(errors="replace")[-300:],
        )
        stdout.seek(0)
        return parse(stdout.read())


def batch(rows, timeout):
    outcomes = node_batch(rows, timeout)
    check(
        [(r["id"], r["svg"]) for r in rows] == [(r["id"], r["engine"]) for r in outcomes],
        "browser returned unrelated samples",
    )
    return outcomes


def selection(rows, limits):
    """Sample moved results first, small/median/large. Never replace a failed check."""
    pool = [r for r in rows if r.get("status") == "paired"]
    take = min(limits["browser_sample"], len(pool))
    changed = [r for r in pool if not r["same"]]
    items = []
    for choices in (changed, [r for r in pool if r["same"]]):
        seq = sorted(choices, key=lambda x: (x["n"], model.fingerprint(["sample", x["id"]])))
        n = min(len(seq), take - len(items))
        for i in range(n):
            j = len(seq) // 2 if n == 1 else round(i * (len(seq) - 1) / (n - 1))
            items.append(seq[j])
    return [(r["id"], r["B"]["svg"]) for r in items]


def check_batch(db, state, r, pick):
    from n2s_judge import delivery, rounds

    start = time.monotonic()
    tasks = []
    outcomes = {}
    items = model.cohorts(state.study)
    for key, sha in pick:
        try:
            if r:
                job = db.read(solver.case_key(r, key))
                source = solver.source(state.study, items[key])
                files = [solver.decoded(x) for x in job["native"]]
            else:
                item = items[key]
                source, *files = delivery.read_zip(rounds.base_of(state.study, item), key, "incumbent")
                check(digest(source) == item["netlist"], "wrong input")
            check(digest(files[1]) == sha, "not a paired result")
            tasks.append(payload(key, source, files, db.home))
        except (OSError, ValueError, RuntimeError, TypeError, KeyError, IndexError, ImportError) as exc:
            outcomes[key] = dict(id=key, ok=False, engine=sha, phase="export", error=str(exc)[:260])
    if tasks:
        try:
            seconds = state.policy["limits"]["web_seconds"] - (time.monotonic() - start)
            results = batch(tasks, seconds)
            outcomes.update((row["id"], row) for row in results)
        except (ValueError, subprocess.SubprocessError, OSError) as exc:
            for task in tasks:
                outcomes[task["id"]] = dict(
                    id=task["id"], ok=False, engine=task["svg"], phase="runtime", error=str(exc)[:350]
                )
    return dict(
        mode="native-batch",
        seconds=round(time.monotonic() - start, 3),
        results=[outcomes[k] for k, _ in pick],
        source=digest(SCRIPT.read_bytes()),
    )


def validate(report, pick):
    check(
        report["mode"] == "native-batch" and report["source"] == digest(SCRIPT.read_bytes()),
        "different bridge checker",
    )
    records = report["results"]
    check([(t["id"], t["engine"]) for t in records] == pick, "web sample drift")
    return bool(records) and all(
        t.get("ok") is True
        and t.get("electrical") is True
        and t.get("atomic") is True
        and t.get("geometry") is True
        and t.get("pending") == 0
        and t.get("ink", 0) > 25
        and t.get("edits", 0) > 0
        for t in records
    )


def observe(db, state, trial, sample):
    """A browser failure is reportable even when the checker cannot start."""
    started = time.monotonic()
    try:
        report = check_batch(db, state, trial, sample)
        return dict(report, passed=validate(report, sample))
    except Exception as exc:
        # Limit the exception boundary to the optional web adapter. In particular, the
        # native audit and ledger checks run separately and cannot be suppressed here.
        return dict(
            mode="native-batch", passed=False, seconds=round(time.monotonic() - started, 3),
            error=type(exc).__name__,
            results=[dict(id=k, engine=sha, phase="checker", ok=False) for k, sha in sample],
        )


def quick(db, state, rid=None):
    items = model.cohorts(state.study)
    if rid:
        r = state.runs[rid]
        check(r["axis"] == "algorithm" and r["phase"] == "closed", "choose a finished algorithm round")
        rows = [db.read(solver.case_key(r, k))["row"] for k in r["done"]]
    elif getattr(state, "current", {}).get("algorithm", {}).get("basis", "study") != "study":
        # A continued or promoted baseline has its own exact delivered artifacts.
        ref = state.current["algorithm"]
        r = {"id": ref.get("native_basis", ref["basis"])}
        rows = [
            dict(db.read(r["id"] + "/cases/" + k)["row"], same=True) for k in sorted(items)
        ]
    else:
        r = None
        rows = [
            dict(id=k, n=t["n"], status="paired", same=True, B={"svg": t["bound"]["proof"]["svg"]})
            for k, t in items.items()
            if not t.get("failure")
        ]
    pick = selection(rows, state.policy["limits"])
    if state.policy["algorithm"].get("web") == "diagnostic":
        return observe(db, state, r, pick)
    result = check_batch(db, state, r, pick)
    return dict(passed=validate(result, pick), **result)
