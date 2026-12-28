"""Seal predictions before a reader sees anything. Reports open only after three submissions."""

from __future__ import annotations

from pathlib import Path
import re
from collections import Counter
from .vision import READERS
from tempfile import TemporaryDirectory

from n2s_judge import ballot, delivery, fresh
from n2s_judge.evidence import check, digest, packed

from . import admission, evidence, gates, solver, scoring
from .model import fingerprint
from .storage import _ordinary, atomic


def select(pairs, salt, limit):
    """Select by immutable image identity, one pair per family, independent of scores."""
    best = {}
    for key, pair in pairs:
        a, b = pair["inputs"]
        check(
            a["family"] == b["family"] and a["stage"] == b["stage"] == "final",
            "requires two final drawings of one family",
        )
        check(len(pair["images"]) == len(pair["pictures"]) == 2, "requires two images")
        sa, sb = [solver.decoded(p) for p in pair["pictures"]]
        check(
            [digest(sa), digest(sb)] == pair["images"]
            and delivery.displayed(sa) != delivery.displayed(sb),
            "changed or indistinguishable inputs",
        )
        tag = a["family"]
        order = fingerprint([salt, tag, key])
        if tag not in best or order < best[tag][0]:
            best[tag] = (order, key, pair)
            # Keep only a bounded sample of potentially large SVG snapshots.
            if len(best) > limit:
                del best[max(best, key=lambda t: fingerprint([salt, t]))]
    return {best[t][1]: best[t][2] for t in sorted(best, key=lambda t: fingerprint([salt, t]))}


def predict(key, pair, configs, *, policy=None):
    def score(views):
        return scoring.coded("new", dict(id=key, target=""), views, configs, policy=policy)

    views = pair["inputs"]
    result = score(views)
    if any(cfg.get("schema") == scoring.rubric.SCHEMA for cfg in configs.values()):
        reverse = score(views[::-1])
        identical = [score([o, o]) for o in views]
        for name in configs:
            decision, delta = name + "_decision", name + "_delta"
            swapped = {"A": "B", "B": "A"}.get(result[decision], result[decision])
            check(reverse[decision] == swapped
                  and reverse[delta] == (None if result[delta] is None else -result[delta]),
                  "judge is sensitive to anonymous side assignment")
            check(all(q[decision] not in delivery.DIRECT and q[delta] in (0, None) for q in identical),
                  "identical drawings acquired a winner")
    return result


def _algorithm_form(entries, who, seed, config):
    """Keep the ordinary ballot order and add distinct, score-blind reliability controls."""
    original = fresh.balanced(entries, who, seed)
    raw = [q for q in original.values() if not q.get("repeat") and not q.get("identical")]
    ordered = sorted(raw, key=lambda q: fresh.sortkey("controls-" + who + seed, q["id"]))
    controls = [
        dict(q, repeat=True, swap=not q["swap"], left=q["right"], right=q["left"],
             images=q["images"][::-1])
        for q in ordered[:config["repeat_questions"]]
    ]
    for q in ordered[-config["identity_questions"]:]:
        i = q["left"]
        controls.append(dict(q, identical=True, a=i, b=i, right=i, images=[q["images"][0]] * 2))
    mixed = fresh.separate_controls(raw, controls, "form-" + who + seed)
    return {f"{who}{i:03}": q for i, q in enumerate(mixed, 1)}


def forms(questions, seed, config=None):
    entries = [dict(id=k, images=v["images"]) for k, v in questions.items()]
    def build(who, salt):
        if config is False:
            # Keep the original, balanced permutations. Do not issue or bill controls.
            deck = fresh.balanced(entries, who, salt)
            primary = [q for q in deck.values() if not q.get("repeat") and not q.get("identical")]
            check(len(primary) == len(entries), "missing primary comparison")
            return {f"{who}{i:03}": q for i, q in enumerate(primary, 1)}
        if config and len(entries) >= config["repeat_questions"]:
            return _algorithm_form(entries, who, salt, config)
        return fresh.balanced(entries, who, salt)

    keys = {form: build(form, seed) for form in "AB"}
    # Third permutation uses a separate shuffle, but the same hidden experiment IDs.
    # Keep the canonical ordinal so the replay can verify all three image orders.
    ordinals = {v["id"]: v["ordinal"] for v in keys["A"].values()}
    keys["C"] = build("C", "reader-c-" + seed)
    for entry in keys["C"].values():
        entry["ordinal"] = ordinals[entry["id"]]
    # A one-pair deck can otherwise have the same key after another registration.
    for index in keys.values():
        for entry in index.values():
            entry["round_seal"] = seed
    return keys


def _controls(trial):
    if trial.get("policy", {}).get("visual", {}).get("controls") is False:
        return False
    return trial["admission"] if admission.formal(trial) else None


def prepare(db, state):
    trial = state.active
    policy = state.policy
    check(trial["phase"] == "screened", "screen this round first")
    check(not admission.formal(trial) or not trial["screen"]["reasons"], "ineligible algorithm")
    check(
        trial["axis"] == "algorithm" or (trial["scope"] == "full" and not trial["screen"]["reasons"]),
        "pilot or rejected judge cannot use new readings",
    )
    pairs = select(
        evidence.questions(db, state, trial), policy["sample_salt"], policy["limits"]["review_size"]
    )
    if not pairs or trial["axis"] == "judge" and len(pairs) < policy["judge"]["min_visual"]:
        return False
    configs = evidence.rules(trial)
    questions = {
        k: dict(pair, prediction=predict(k, pair, configs, policy=trial["policy"]))
        for k, pair in pairs.items()
    }
    if trial["scope"] == "confirm":
        old = panel_for(db, state.runs[trial["meta"]["confirm"]])
        check(fingerprint(questions) == fingerprint(old["questions"]), "confirmation pairs changed")
    keys = forms(questions, trial["seal"], _controls(trial))
    bundle = dict(questions=questions, keys=keys)
    receipt = dict(
        size=len(questions),
        controls=len(keys["A"]) - len(questions),
        form_hashes={k: fingerprint(v) for k, v in keys.items()},
        sealed=fingerprint(bundle),
    )
    families = sorted(v["inputs"][0]["family"] for v in questions.values())
    state.write(db, "review", receipt=receipt, families=families, evidence={"panel": bundle})
    return True


def panel_for(db, trial):
    bundle = db.read(trial["id"] + "/panel")
    check(
        trial["review"]["sealed"] == fingerprint(bundle)
        and bundle["keys"] == forms(bundle["questions"], trial["seal"], _controls(trial)),
        "changed blind panel",
    )
    return bundle


def pictures_for(bundle):
    return {
        k: solver.decoded(b)
        for q in bundle["questions"].values()
        for k, b in zip(q["images"], q["pictures"], strict=True)
    }


def expose(db, trial):
    """Derived forms are safe to regenerate. They contain no key, IDs, GT or scores."""
    bundle = panel_for(db, trial)
    pictures = pictures_for(bundle)
    dest = db.home / "rounds" / trial["id"] / "blind"
    with TemporaryDirectory(dir=db.home) as folder:
        for who, key in bundle["keys"].items():
            if who in trial["raters"]:
                continue
            name = who + ".html"
            src = Path(folder) / name
            fresh.masked_html(src, key, pictures, who)
            atomic(dest / name, src.read_bytes())
    return dest


def tidy(db, state):
    """Only unlink a closed deck we can reconstruct byte for byte from its sealed panel."""
    keep = state.policy["limits"]["preview_rounds"]
    finished = [r for r in state.runs.values() if r["phase"] == "closed" and "review" in r]
    removed = kept = saved = 0
    for trial in finished[: max(0, len(finished) - keep)]:
        check(re.fullmatch(r"R[0-9]{4,}", trial["id"]), "invalid round path")
        base = db.home / "rounds"
        folder = base / trial["id"] / "blind"
        if not folder.exists() or not all(_ordinary(p) for p in (base, folder.parent, folder)):
            continue
        if folder.resolve() != folder or not folder.is_relative_to(db.home.resolve()):
            continue
        names = [x for x in READERS if (folder / (x + ".html")).is_file()]
        if not names:
            continue
        bundle = panel_for(db, trial)
        pictures = pictures_for(bundle)
        with TemporaryDirectory(dir=db.home) as tmp:
            for name in names:
                path = folder / (name + ".html")
                if not _ordinary(path) or path.resolve() != path:
                    kept += 1
                    continue
                fresh_path = Path(tmp) / path.name
                fresh.masked_html(fresh_path, bundle["keys"][name], pictures, name)
                if (
                    path.stat().st_size != fresh_path.stat().st_size
                    or path.read_bytes() != fresh_path.read_bytes()
                ):
                    kept += 1
                    continue
                try:
                    path.unlink()
                except OSError:
                    kept += 1
                else:
                    removed += 1
                    saved += fresh_path.stat().st_size
    return dict(removed=removed, preserved=kept, bytes_saved=saved, recent_panels=keep)


def checked_answer(bundle, data):
    check(
        type(data) is dict and set(data) == {"reader", "formHash", "answers"},
        "expected form export",
    )
    who = data["reader"]
    check(who in READERS and len(who) == 1 and who in bundle["keys"], "unknown form")
    key = bundle["keys"][who]
    check(data["formHash"] == fingerprint(key), "ballot belongs to a different deck")
    answers = data["answers"]
    check(type(answers) is dict and set(answers) == set(key), "one answer required per question")
    lines = []
    for n in sorted(answers):
        r = answers[n]
        check(
            type(r) is dict and set(r) <= {"vote", "reason"} and r.get("vote") in ("L", "R", "T", "U"),
            "invalid answer on " + n,
        )
        reason = r.get("reason", "")
        check(isinstance(reason, str) and len(reason) <= 2000, "invalid note on " + n)
        lines.append(n + " " + r["vote"] + " " + " ".join(reason.split()))
    return "\n".join(lines)


def submit(db, state, data, kind, reader, *, automated=False):
    from . import codex_readers

    trial = state.active
    check(trial and trial["phase"] == "reading" and not state.paused, "not accepting ballots")
    if codex_readers.native(trial):
        check(automated and state.api_only and kind == "AI" and trial.get("codex")
              and not trial.get("api"), "only the registered native Codex panel may submit")
    elif state.api_only:
        check(automated and kind == "AI" and trial.get("api"), "use the registered API panel")
    check(kind in ("human", "AI", "fixture"), "identify reader type")
    check(kind != "fixture" or trial["scope"] == "pilot", "fixtures are permitted only in pilots")
    check(re.fullmatch(r"[A-Za-z0-9_.@-]{2,96}", reader), "use a short anonymous reader/session ID")
    if trial.get("api"):
        check(automated and kind == "AI", "finish the isolated API panel; no mixed channels")
    bundle = panel_for(db, trial)
    checked_answer(bundle, data)
    who = data["reader"]
    if codex_readers.native(trial):
        check(reader == codex_readers.reader_id(trial, who)
              and data == codex_readers.assemble(db, trial, bundle, who), "different Codex reply")
    for prior in trial["raters"]:
        past = db.read(trial["id"] + "/answer-" + prior)
        check(past["reader_id"].casefold() != reader.casefold(), "distinct readers required")
        check(past["kind"] == kind, "do not pool human and AI evidence")
    record = dict(kind=kind, reader_id=reader, reply=data)
    channel = trial.get("reader_mode", "api") if automated else "external"
    state.write(db, "reader", form=who, kind=kind, channel=channel, evidence={"answer-" + who: record})


def resolve(db, trial, policy):
    check(set(trial["raters"]) == set(READERS), "three ballots required")
    bundle = panel_for(db, trial)
    if trial.get("reader_mode") == "codex-subagent":
        from . import codex_readers

        codex_readers.verify(db, trial, bundle)
    kind = trial["reader_kind"]
    configs = evidence.rules(trial)
    with TemporaryDirectory(dir=db.home) as folder:
        root = Path(folder)
        dest = root / "reading" / "pair"
        dest.mkdir(parents=True)
        ids = set()
        for who in READERS:
            feedback = db.read(trial["id"] + "/answer-" + who)
            data = feedback["reply"]
            ids.add(feedback["reader_id"].casefold())
            check(feedback["kind"] == kind and data["reader"] == who, "changed provenance")
            (dest / (who + "-key.json")).write_bytes(packed(bundle["keys"][who]))
            (dest / (who + ".txt")).write_bytes(checked_answer(bundle, data).encode())
        check(len(ids) == 3, "duplicate reader")
        votes, receipt = ballot.panel(root, "pair", READERS)
    for v in votes:
        counts = Counter(s["vote"] for s in v["readers"].values())
        v["unanimous"] = len(counts) == 1
        v["target"] = next((k for k, n in counts.items() if n >= 2), "split")
    receipt["opinions"] = dict(Counter(v["target"] for v in votes))
    receipt["unanimous"] = sum(v["unanimous"] for v in votes)
    receipt["pair_hash"] = fingerprint(votes)
    rows = []
    for v in votes:
        v["human"] = kind == "human"
        pair = bundle["questions"][v["id"]]
        check(v["readers"]["A"]["images"] == pair["images"], "wrong displayed images")
        check(
            packed(pair["prediction"]) == packed(predict(v["id"], pair, configs, policy=policy)),
            "prediction changed since exposure",
        )
        rows.append(
            {
                **pair["prediction"],
                **v,
                **{"reader_" + t: r["vote"] for t, r in v["readers"].items()},
            }
        )
    return gates.review_stats(rows, receipt, kind, trial["axis"], policy, scope=trial["scope"]), votes
