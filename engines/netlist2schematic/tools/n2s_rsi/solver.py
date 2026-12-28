"""Run trusted local commits without changing a checkout or invoking a network client."""

from __future__ import annotations

import base64
from contextlib import contextmanager
from io import BytesIO
import os
from pathlib import Path, PurePosixPath
import re
import subprocess
import sys
from tempfile import TemporaryDirectory
from time import monotonic
from zipfile import ZipFile

from n2s_judge import aggregate, delivery, rounds
from n2s_judge.evidence import check, digest
from dataclasses import replace
from . import conventions, scoring, signals
from .scoring import card, paired

from .model import ENGINE_PATH, ROOT, fingerprint, rule

ENTRY = "run_flow.py"


def git(*args):
    env = dict(os.environ, GIT_TERMINAL_PROMPT="0", GIT_NO_LAZY_FETCH="1")
    result = subprocess.run(
        [os.environ.get("RSI_GIT", "git"), "--no-replace-objects", "-C", str(ROOT), *args],
        stdin=subprocess.DEVNULL,
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        timeout=60,
    )
    check(result.returncode == 0, result.stderr.decode(errors="replace")[-300:])
    return result.stdout


def checkout_id():
    return git("rev-parse", "HEAD").decode().strip()


def revision(value):
    check(re.fullmatch("[a-fA-F0-9]{7,40}", value), "use a committed local Git SHA")
    sha = git("rev-parse", "--verify", value + "^{commit}").decode().strip()
    check(re.fullmatch("[0-9a-f]{40}", sha), "unknown commit")
    return sha


def tree(sha):
    """Tools, examples and docs are deliberately outside the synthesis input."""
    check(re.fullmatch("[0-9a-f]{40}", sha), "expected a full revision")
    entries = git("ls-tree", "-rz", sha + ":" + ENGINE_PATH).split(b"\0")
    members = {}
    for entry in entries:
        if not entry:
            continue
        header, name = entry.split(b"\t", 1)
        name = name.decode("utf-8")
        mode, kind, ref = header.split()
        if name.split("/", 1)[0] in {"tools", "tests", "docs", "examples"}:
            continue
        path = PurePosixPath(name)
        check(
            kind == b"blob"
            and mode in (b"100644", b"100755")
            and not path.is_absolute()
            and not set(path.parts) & {"..", ".", ""}
            and not any(c in name for c in ("\\", ":", "\r", "\n"))
            and not Path(name).is_reserved(),
            "unexpected archive member",
        )
        members[name] = ref.decode()
    check(
        ENTRY in members and len(members) == len({s.casefold() for s in members}),
        "ambiguous engine tree",
    )
    return members


def engine_id(sha):
    return fingerprint(tree(sha))


def candidate_ref(sha, scope, previous, round_id):
    sha = revision(sha)
    version = engine_id(sha)
    if scope == "full":
        check(version != engine_id(previous["commit"]), "same engine, run a pilot replay instead")
    return dict(commit=sha, basis=round_id, source=version)


@contextmanager
def checkout(sha, folder):
    """Materialize exactly the registered blobs under an automatically retired directory."""
    files = tree(sha)
    with TemporaryDirectory(prefix="n2s-code-", dir=folder) as tmp:
        root = Path(tmp)
        payload = git("archive", "--format=zip", sha + ":" + ENGINE_PATH)
        with ZipFile(BytesIO(payload)) as z:
            check(
                sum(i.file_size for i in z.infolist() if i.filename in files) <= 80 * 1024 * 1024,
                "oversized engine",
            )
            import hashlib

            for name, ref in files.items():
                blob = z.read(name)
                expected = hashlib.sha1(b"blob " + str(len(blob)).encode() + b"\0" + blob).hexdigest()
                check(expected == ref, "different source for " + name)
                f = root / name
                check(f.resolve().is_relative_to(root.resolve()), "bad path")
                f.parent.mkdir(exist_ok=True, parents=True)
                with f.open("xb") as stream:
                    stream.write(blob)
        yield root


def source(study, item):
    raw = rounds.circuit(study, item)
    check(digest(raw) == item["netlist"], "registered input changed")
    return raw


def encoded(raw):
    return base64.b64encode(raw).decode("ascii")


def decoded(blob):
    return base64.b64decode(blob, validate=True)


def actual(home, path, runner, settings, grace):
    """Use the production command's own tree-bounded budget, plus an outer safety timeout."""
    from netlist2schematic.flow.process_budget import run_bounded, WORKER_ENV

    check(settings["limit"] > 0 and settings["normal"] > 0, "require bounded trials")
    with TemporaryDirectory(prefix="n2s-result-", dir=home) as tmp:
        root = Path(tmp)
        folder = root / "result"
        cmd = [
            sys.executable,
            "-X",
            "utf8",
            "-B",
            str(runner / ENTRY),
            str(path),
            "--out-dir",
            str(folder),
            "--seed",
            str(settings["seed"]),
            "--iterations",
            str(settings["iterations"]),
            "--time-seconds",
            str(settings["limit"]),
            "--quality-seconds",
            str(settings["normal"]),
        ]
        if settings.get("source_cell"):
            cmd.extend(["--cell", settings["source_cell"]])
        # No inherited scorer/solver overrides; the CLI sees the input and its own tree.
        allowed = {
            "PATH",
            "PATHEXT",
            "SYSTEMDRIVE",
            "SYSTEMROOT",
            "WINDIR",
            "COMSPEC",
            "USERPROFILE",
            "APPDATA",
            "LOCALAPPDATA",
            "LANG",
            "LC_ALL",
            "HOME",
            "TZ",
        }
        env = {k: v for k, v in os.environ.items() if k.upper() in allowed and k != WORKER_ENV}
        env.update(
            PYTHONDONTWRITEBYTECODE="1",
            PYTHONHASHSEED="0",
            PYTHONUTF8="1",
            TMP=str(root),
            TEMP=str(root),
            TMPDIR=str(root),
        )
        with (root / "log").open("wb") as stream:
            start = monotonic()
            status = run_bounded(
                cmd,
                seconds=settings["limit"] + grace,
                cwd=runner,
                env=env,
                stdout=stream,
                stderr=subprocess.STDOUT,
                stdin=subprocess.DEVNULL,
            )
            elapsed = monotonic() - start
        check(
            not folder.is_symlink() and folder.resolve().is_relative_to(root),
            "external result path",
        )
        if status:
            with (root / "log").open("rb") as stream:
                stream.seek(max(0, stream.seek(0, 2) - 400))
                reason = stream.read().decode(errors="replace").replace(tmp, "[scratch]")
            return (
                dict(
                    status="timeout" if status == 124 else "solver_failure",
                    returncode=status,
                    seconds=elapsed,
                    issue=reason,
                ),
                None,
                None,
            )
        try:
            finished = delivery.audit(path, folder, scene=True)
            blob = [encoded(p.read_bytes()) for p in delivery.locate(folder)]
            check(
                [digest(decoded(x)) for x in blob]
                == [finished.proof[k] for k in ("placement", "svg", "formal")],
                "artifacts changed after audit",
            )
            return dict(status="ok", seconds=elapsed), finished, blob
        except Exception as exc:
            why = str(exc)[:420].replace(tmp, "[scratch]")
            return (
                dict(
                    status="bus" if "bus fallback" in why.lower() else "audit_error",
                    seconds=elapsed,
                    issue=why,
                ),
                None,
                None,
            )


def extend(artifact, source, files):
    from n2s_judge.evidence import from_bytes

    v = from_bytes(source, files)
    check(
        v.proof["svg"] == artifact.proof["svg"] and v.proof["topology"] == artifact.proof["topology"],
        "different convention image",
    )
    return replace(artifact, observation={**artifact.observation, "conventions": conventions.facts(v),
                                          "spatial": signals.geometry(v)})


def from_pool(base, k, tag):
    rec = delivery.load_pool_image(base, k, tag, scene=True)
    source, *files = delivery.read_zip(base, k, tag)
    return extend(rec, source, files)


def recheck(path, files):
    check(len(files) == len(delivery.FILES), "incomplete receipt")
    with TemporaryDirectory(prefix="n2s-frozen-", dir=path.parent) as tmp:
        for key, data in zip(delivery.FILES, files, strict=True):
            (Path(tmp) / key).write_bytes(decoded(data))
        return extend(
            delivery.audit(path, Path(tmp), scene=True),
            path.read_bytes(),
            [decoded(x) for x in files],
        )


def case_key(trial, key):
    """A recheck references the sealed full run without duplicating its native files."""
    return trial.get("meta", {}).get("confirm", trial["id"]) + "/cases/" + key


def baseline(db, study, ref, item, path):
    key = item["id"]
    if ref["basis"] == "study":
        a = rounds.incumbent(study, item, scene=True)
        snap = rounds.snapshot(a)
        snap["measures"] = fingerprint({k: x for k, x in a.observation.items() if k != "page"})
        check(snap == item["bound"], "source or frozen evidence drift for " + key)
        src, *data = delivery.read_zip(rounds.base_of(study, item), key, "incumbent")
        return extend(a, src, data)
    saved = db.read(f"{ref.get('native_basis', ref['basis'])}/cases/{key}")
    a = recheck(path, saved["native"])
    check(
        a.proof["netlist"] == item["netlist"] and a.proof["svg"] == saved["row"]["B"]["svg"],
        "frozen algorithm changed",
    )
    return a


def pair(key, a, b, cfg, *, policy=None):
    delivery.check_run(a, b, experiment=True)
    before, after = [card(x.observation, cfg) for x in (a, b)]
    d = paired(before, after, cfg, policy=policy)
    check(
        d["audited"] and before["policy"] == after["policy"] == cfg["id"],
        "incompatible or unverified result",
    )
    exact = a.proof["svg"] == b.proof["svg"]
    same = exact or delivery.displayed(a.image) == delivery.displayed(b.image)
    check(not same or d["decision"] not in delivery.DIRECT, "equivalent output acquired a winner")
    row = dict(
        id=key,
        status="paired",
        family=before["family"],
        n=before["scope"]["devices"],
        same=same,
        metadata_only=same and not exact,
        comparison=d,
        conventions=scoring.report(a.observation, b.observation, policy=policy),
    )
    for side, score, artifact in (("A", before, a), ("B", after, b)):
        row[side] = aggregate.reduced(
            score, artifact.proof["metrics"], artifact.proof["svg"], artifact.params["stage"]
        )
        if "dimensions" in score:
            row[side].update({k: score[k] for k in ("dimensions", "effective", "groups")})
    return row


def proof_pair(a, b, *, legacy=False):
    inputs = [a.observation, b.observation]
    if legacy:
        inputs = [{k: v for k, v in obs.items() if k != "spatial"} for obs in inputs]
    return dict(
        images=[a.proof["svg"], b.proof["svg"]],
        inputs=inputs,
        pictures=[encoded(a.image), encoded(b.image)],
    )


def generate(db, state, item, runner, old_runner=None):
    trial = state.active
    key = item["id"]
    env = item["bound"]["params"]["controls"]
    grace = state.policy["limits"]["case_grace_s"]
    cfg = rule(trial["before"]["judge"]["spec"])
    with TemporaryDirectory(prefix="n2s-job-", dir=db.home) as temp:
        root = Path(temp)
        path = root / (key + ".cir")
        path.write_bytes(source(state.study, item))
        base = baseline(db, state.study, trial["before"]["algorithm"], item, path)
        timings = {}
        old_first = int(fingerprint(["timing", key])[:4], 16) % 2 == 0
        if old_runner is not None and old_first:
            timings["A"] = actual(root, path, old_runner, env, grace)[0]
        result, other, files = actual(root, path, runner, env, grace)
        timings["B"] = result
        if old_runner is not None and not old_first:
            timings["A"] = actual(root, path, old_runner, env, grace)[0]
        failure = dict(id=key, n=item["n"], status="candidate_" + result["status"])
        if other is None:
            return dict(row={**failure, "issue": result["issue"]}, duration=timings)
        try:
            other = extend(other, path.read_bytes(), [decoded(x) for x in files])
            row = pair(key, base, other, cfg, policy=trial["policy"])
        except (ValueError, KeyError, TypeError) as exc:
            return dict(
                row={**failure, "status": "incomparable", "issue": str(exc)[:360]}, duration=timings
            )
        # Keep the three exact signed artifacts. Reuse these as the next baseline after promotion.
        receipt = dict(row=row, duration=timings, native=files)
        if not row["same"]:
            receipt["left"] = encoded(base.image)
            receipt["inputs"] = [base.observation, other.observation]
        return receipt


def case_evidence(receipt):
    t = receipt["row"]
    check(t["status"] == "paired" and not t["same"], "no distinct pair")
    return dict(
        images=[t["A"]["svg"], t["B"]["svg"]],
        inputs=receipt["inputs"],
        pictures=[receipt["left"], receipt["native"][1]],
    )
