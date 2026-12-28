"""Portable reports, observation cards and brief. These are never inputs to decisions."""

from __future__ import annotations

import os
from pathlib import Path
from tempfile import TemporaryDirectory

from n2s_judge.evidence import check, packed
from n2s_judge.plates import viewport

from . import gallery, guidance as g, model, solver, storage, viewer


def thumbnail(image, metrics):
    w, h = viewport(image)[2:]
    return dict(
        src="data:image/svg+xml;base64," + solver.encoded(image),
        w=w,
        h=h,
        bends=metrics["bends"],
        crossings=metrics["crossings"],
        length=metrics["wirelength"],
    )


def images(db, state, keys, trial=None):
    items = model.cohorts(state.study)
    check(len(keys) <= 12 and set(keys) <= items.keys(), "supply 1–12 registered case IDs")
    if trial:
        check(
            trial["axis"] == "algorithm"
            and trial["phase"] == "closed"
            and set(keys) <= set(trial["done"]),
            "only closed algorithm experiments have comparable finished images",
        )
    output = []
    with TemporaryDirectory(dir=db.home) as tmp:
        for k in keys:
            item = items[k]
            path = Path(tmp) / (k + ".cir")
            path.write_bytes(solver.source(state.study, item))
            ref = (trial["before"] if trial else state.current)["algorithm"]
            old = solver.baseline(db, state.study, ref, item, path)
            card = dict(key=k, devices=item["n"], a=thumbnail(old.image, old.proof["metrics"]))
            if trial:
                receipt = db.read(solver.case_key(trial, k))
                row = receipt["row"]
                card.update(status=row["status"])
                if row["status"] == "paired":
                    new = solver.recheck(path, receipt["native"])
                    card.update(
                        b=thumbnail(new.image, new.proof["metrics"]),
                        same=row["same"],
                        decision=row["comparison"]["decision"],
                    )
            output.append(card)
    gallery.populate(output)
    return output


def highlights(db, trial):
    """Predeclared selection for inspection. Keep failures and losses visible."""
    groups = {}
    for k in trial["done"]:
        row = db.read(solver.case_key(trial, k))["row"]
        if row["status"] == "paired":
            group = "same" if row["same"] else row["comparison"]["decision"]
        else:
            group = "failed"
        groups.setdefault(group, []).append(k)
    order = list(dict.fromkeys(["B", "A", "failed", *sorted(set(groups) - {"same"}), "same"]))
    return [groups[x][0] for x in order if x in groups][:3]


def baseline_stats(db, state):
    from . import archive, scoring

    seed = state.init.get("continuation")
    if seed:
        return seed["observations"]
    # No demand to rescore the entire corpus for an optional picture card.
    if not (db.home / "reference-facts.json.gz").is_file() and not os.getenv("N2S_RSI_FACTS"):
        return None
    data = archive.cache(state.study, db.home)
    catalog = model.cohorts(state.study)
    records = [
        data[k][item["bound"]["proof"]["svg"]] for k, item in catalog.items() if not item.get("failure")
    ]
    rails = [r["supply"] for r in records if r["supply"]]
    kinds = scoring.proposal()["conventions"]["support"]
    directions = [r["direction"] for r in records if r["direction"] and r["direction"]["kind"] in kinds]
    return dict(
        total=len(records),
        rails=len(rails),
        outside=sum(r["extra"] > 0 for r in rails),
        identified_io=len(directions),
        left_first=sum(d["dx_h"] > 0 for d in directions),
    )


def sample(db, state):
    """Retain three small previews, regenerated only when the algorithm pointer changes."""
    record = g.profile(db, state)
    keys = []
    for x in record["ranked"]:
        unused = [k for k in x["examples"] if k not in keys]
        if unused:
            keys.append(unused[0])
        if len(keys) == 3:
            break
    return images(db, state, keys)


def guide_text(info):
    intent = info["next"]
    what = intent["action"]
    if "guide" in intent:
        return intent["guide"]
    if what == "blind-read":
        return "三位读图者分别独立查看盲评表。收到三份答卷后，程序才核对预先记录的预测。"
    if what == "resume":
        return "暂停保留了已完成的工作。检查暂停原因，条件允许时运行 resume。"
    if what == "wait-for-checkpoint":
        return "暂停请求已登记，正在等待本张图完成。"
    return "运行 run，从第一个没有验收记录的项目继续。"


def export_memory(db, state, out):
    items = [g.report(t) for t in reversed(state.runs.values()) if t["phase"] == "closed"]
    folder = db.home / "memory"
    history = ["# RSI 实验记录", "", f"共 {len(items)} 轮已归档。试跑不能替换研究版本。", ""]
    losses = ["# 需要避免的重复尝试", "", "下列方案没有晋级。保留具体原因和对应版本。", ""]
    for t in items:
        header = f"## {t['id']} · {g.LANES[t['axis']]} · {t['name']} · {g.OUTCOMES[t['state']]}"
        reasons = "、".join(g.findings(t)) or "通过预先登记的研究条件"
        data = [header, "", t["goal"], "", reasons, ""]
        if t["axis"] == "judge" and "net_gain" in t:
            data.extend(
                [f"已见主集共 {t['primary_families']} 族，净正确数变化 {t['net_gain']:+d}。", ""]
            )
        if t["axis"] == "algorithm" and "paired" in t:
            data.extend(
                [
                    f"可比 {t['paired']}/{t['total']}，画面变化 {t['changed']}，失败 {t['errors']}。",
                    "",
                ]
            )
        history += data
        if t["state"] in ("rejected", "inconclusive", "stopped") or t.get("net_gain", 1) < 0:
            losses += data
    for name, lines in (("experience", history), ("rejected", losses)):
        storage.atomic(folder / (name + ".md"), "\n".join(lines) + "\n")
    storage.atomic(db.home / "current.json", packed(dict(tip=db.tip, **state.current)))
    storage.atomic(db.home / "next.json", packed(out))
    storage.atomic(
        folder / "NEXT.md",
        f"# {out['next']['action']}\n\n{guide_text(out)}\n\n"
        f"算法 `{state.current['algorithm']['commit']}`，裁判 `{state.current['judge']['version']}`。\n\n"
        f"用于研究。只读投影，继续前先运行 brief。当前凭据 `{db.tip}`。\n",
    )


def description(state, r):
    doc = g.report(r)
    if r["phase"] != "closed":
        # Never reveal scores, decision counts or sample IDs while votes are open.
        doc = {
            key: doc[key] for key in ("id", "axis", "scope", "name", "state", "goal", "done", "total")
        }
    doc["date"] = r["started"][:10]
    doc["adopted"] = r["id"] in state.stack
    doc["ownerDecision"] = r["id"] in getattr(state, "owner_decisions", {})
    doc["messages"] = g.findings(doc) if r["phase"] == "closed" else []
    if r["phase"] != "closed":
        return doc
    if "screen" in r:
        s = r["screen"]
        if r["axis"] == "judge":
            doc["groups"] = {
                k: {
                    t: {
                        f: x[t][f]
                        for f in ("total", "hit", "miss", "coverage", "clear", "both", "abstain")
                    }
                    for t in ("current", "proposed")
                }
                for k, x in s["panels"].items()
            }
            doc["from"] = r["before"]["judge"]["version"]
        else:
            doc["native"] = s["stats"]["native"]
            doc["from"] = r["before"]["algorithm"]["commit"][:10]
            doc["examples"] = r["done"][:6]
    return doc


def snapshot_id(out):
    return model.fingerprint([out["tip"], out["remote"]]) if out["remote"]["enabled"] else out["tip"]


def render(db, state, preview, *, target=None, caption=""):
    out = g.status(db, state)
    ledger = [description(state, r) for r in reversed(state.runs.values())]
    origin = db.read("original-check")
    data = dict(
        **out,
        snapshot_id=snapshot_id(out),
        progress=ledger,
        examples=preview,
        resources=storage.resources(db.home, state.policy["limits"]),
        observations=baseline_stats(db, state),
        snapshot_at=db.events[-1]["at"],
        guide=guide_text(out),
        caption=caption,
        phase=g.PHASES[out["next"]["phase"]],
        lane=g.LANES[out["next"]["lane"]],
        names={**g.OUTCOMES, **g.PHASES},
        origin=dict(gt=origin["gt"]),
        profile=g.profile(db, state),
        policy_details=state.policy,
        study=(state.study / "index.html").as_uri(),
        study_id=state.framework[:10],
    )
    raw = packed(data).replace(b"<", b"\\u003c").replace(b">", b"\\u003e").replace(b"&", b"\\u0026")
    page = (model.HERE / "dashboard.html").read_bytes()
    check(page.count(b"__REPORT__") == 1, "dashboard template missing")
    storage.atomic(target or db.home / "index.html", page.replace(b"__REPORT__", raw))


def snapshot(db, state, *, pictures=None):
    """Publish snapshots on research boundaries, never on a refresh timer."""
    from . import calibration, reading

    if db.events[-1]["op"] == "close":
        reading.tidy(db, state)
    if calibration.due(state):
        calibration.expose(db, state)
    out = g.status(db, state)
    export_memory(db, state, out)
    path = db.home / "preview.json"
    last = next(
        (
            r
            for r in reversed(state.runs.values())
            if r["axis"] == "algorithm" and r["phase"] == "closed" and "screen" in r and r["done"]
        ),
        None,
    )
    key = model.fingerprint(
        [
            state.current["algorithm"],
              state.current["judge"]["id"],
            last["id"] if last else None,
            bool(os.getenv("N2S_RSI_GALLERY") and os.getenv("N2S_RSI_GALLERY_INDEX")),
        ]
    )
    if pictures is None:
        if path.exists():
            from n2s_judge.release import read

            try:
                cache = read(path)
                if cache["algorithm"] == key and cache["digest"] == model.fingerprint(cache["images"]):
                    pictures = cache["images"]
            except (OSError, ValueError, KeyError, TypeError):
                pass
        if pictures is None:
            if last:
                pictures = images(db, state, highlights(db, last), last)
            else:
                pictures = sample(db, state)
            storage.atomic(
                path,
                packed(dict(algorithm=key, digest=model.fingerprint(pictures), images=pictures)),
            )
    render(db, state, pictures, caption=last["id"] + " · 最近算法实验" if last else "")
    viewer.publish(db.home, snapshot_id(out))


def compare(db, state, trial, keys):
    if trial:
        check(trial in state.runs, "unknown round")
    item = state.runs.get(trial)
    if not keys and item:
        keys = item["done"][:6]
    check(keys, "specify at least one case ID")
    cards = images(db, state, keys, item)
    title = trial + " · 完整成品对照" if item else "当前研究基线 · 成品诊断"
    dest = db.home / "comparison.html"
    render(db, state, cards, target=dest, caption=title)
    return dict(output=str(dest), cases=keys)
