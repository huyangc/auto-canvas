"""Local reference study between failure analysis and *judge* registration.

Neither selection nor observations are inputs to scoring, blind ballots or the solver.
One set survives restarts, aborted trials, revisions and pilot expansion.
"""

from __future__ import annotations

from html import escape
import json
import os
from pathlib import Path

from n2s_judge.evidence import check, digest
from n2s_judge.plates import viewport
from n2s_judge.release import read

from . import gallery, gates, gt_index, model, solver, storage, web


def conflicts(state):
    """Use completed algorithm feedback, never reveal independent judge-test cases."""
    last = next((r["id"] for r in reversed(state.runs.values())
                 if r["axis"] == "judge" and r["scope"] == "full"
                 and r.get("outcome") not in (None, "stopped")), "")
    recent, past = {}, {}
    for after, result in reversed(state.human.items()):
        target = recent if state.human_at[after] >= last else past
        for path in result["disagree"]:
            rid, _, case = path.partition("/cases/")
            if case and state.runs[rid]["axis"] == "algorithm":
                target.setdefault(case, dict(why="human", round=rid))
    for r in reversed(state.runs.values()):
        if (r["axis"] != "algorithm" or r["scope"] not in ("full", "confirm")
                or r.get("outcome") in (None, "stopped") or not gates.fresh_feedback(state, r)):
            continue
        target = recent if r["id"] > last else past
        for case in r["votes"]["by_direction"]["current"]["mistakes"]:
            target.setdefault(case, dict(why="panel", round=r["id"]))
    return ("current", recent) if recent else ("history", past) if past else ("coverage", {})


def guide(state):
    if state.gt_plan:
        return dict(action="inspect", issue=state.gt_plan["issue"], command="gt-review",
                    count=len(state.gt_plan["references"]))
    source, choices = conflicts(state)
    return dict(action="retrieve", source=source,
                choices=[dict(case=k, **v) for k, v in list(choices.items())[:12]],
                metrics=model.METRICS, command="gt-review --metric <维度> --cases <代表样例> --issue <一个问题>")


def inputs(state, cases):
    source, choices = conflicts(state)
    check(1 <= len(cases) <= 2 and len(set(cases)) == len(cases)
          and (not choices or all(k in choices for k in cases)),
          "select one or two representative cases from this review's algorithm disagreements")
    return dict(source=source, cases=cases, evidence=[choices.get(k) for k in cases])


def check_plan(state, plan, previous):
    state.check_lane("judge")
    check(state.gt_review == model.GT_REVIEW and not state.active and not state.gt_plan
          and plan["version"] == state.gt_review and plan["index"] == gt_index.INDEX
          and plan["metric"] in model.METRICS and plan["issue"] == model.explain(plan["issue"])
          and plan["previous"] == previous and plan["judge"] == state.current["judge"]["id"],
          "unexpected or stale GT review")
    cases = plan["topic"]["cases"]
    refs = plan["references"]
    check(plan["topic"] == inputs(state, cases) and 3 <= len(refs) <= 5
          and len({r["sha"] for r in refs}) == len(refs)
          and [r["case"] for r in refs if r["kind"] == "original"] == cases
          and all(r["case"] in cases for r in refs), "invalid GT study set")


def page(plan):
    """Render only selected drawings in one offline transaction. Fail before registration."""
    folder = os.getenv("N2S_RSI_GALLERY")
    check(folder, "configure the original local gallery")
    items = []
    for ref in plan["references"]:
        raw = gallery.project(Path(folder).resolve(), ref["name"])
        check(digest(raw) == ref["sha"], "GT source fingerprint changed")
        items.append(dict(id=ref["name"], raw=solver.encoded(raw)))
    cards = []
    for ref, result in zip(plan["references"], web.node_batch(items, 20, reference=True), strict=True):
        check(result.get("digest") == ref["sha"] and result.get("id") == ref["name"]
              and result.get("image"), "could not verify reference rendering")
        image = result["image"]
        w, h = viewport(solver.decoded(image))[2:]
        check(w > 0 and h > 0, "empty reference image")
        text = "同一电路原图" if ref["kind"] == "original" else "相似拓扑 · 研究分区"
        desc = "　".join(ref.get("shared", []))
        cards.append(f'<article><h2>{text}　{escape(ref["case"])} · {escape(ref["name"])}</h2>'
                     f'<img alt="电路原图" src="data:image/svg+xml;base64,{image}">'
                     f'<small>{escape(desc)}</small></article>')
    html = """<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>裁判复查 · 人工参考图</title><style>
body{font:16px/1.6 'Microsoft YaHei',sans-serif;color:#142b42;background:#f1f5f8;margin:3vw}
main{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(510px,100%),1fr));gap:18px}
h1{font-size:23px}h2{font-size:16px;margin:0 0 16px}article{padding:18px;background:white;
border-radius:10px;border:1px solid #dce3e8}img{display:block;width:100%;height:400px;object-fit:contain}
small{color:#486675}p{color:#435871}</style>"""
    return (html + f'<h1>{model.METRICS[plan["metric"]]}　{escape(plan["issue"])}</h1>'
            '<p>仅供分析评分分歧。先看同一电路，再对照其他接法。记录共同点、例外和规则的适用边界。'
            '图下列出部分共同端口关系，检索相似度不代表画图质量。</p>'
            '<main>' + "".join(cards) + '</main></html>').encode()


def template(plan):
    return dict(review=model.fingerprint(plan), observations={r["name"]: "" for r in plan["references"]},
                pattern="", gap="", change="")


def receipt(plan, notes_hash):
    return dict(version=plan["version"], count=len(plan["references"]),
                plan=model.fingerprint(plan), notes=notes_hash)


def prepare(db, state, cases=None, metric=None, issue=None):
    """Bind one problem to one local set. Reopening never resamples or erases notes."""
    state.check_lane("judge")
    check(state.gt_review and not state.active, "GT review requires the upgraded, idle lab")
    plan = state.gt_plan
    if plan:
        check((cases is None or cases == plan["topic"]["cases"])
              and (metric is None or metric == plan["metric"])
              and (issue is None or model.explain(issue) == plan["issue"]),
              "this review already has a sealed GT set; reopen with gt-review")
    else:
        check(metric and cases and issue, "specify --metric, --cases and --issue")
        topic = inputs(state, cases)
        refs = gt_index.select(gt_index.load(), cases, metric)
        plan = dict(version=state.gt_review, index=gt_index.INDEX, previous=db.tip,
                    judge=state.current["judge"]["id"], issue=model.explain(issue), metric=metric,
                    topic=topic, references=refs)
        check_plan(state, plan, db.tip)
    html = page(plan)
    folder = db.home / "gt-review"
    sheet = folder / "index.html"
    notes = folder / ("notes-" + model.fingerprint(plan)[:16] + ".json")
    if not state.gt_plan:
        db.record("gt_reference", plan)
        state.apply(db.events[-1])
    storage.atomic(sheet, html)
    if not notes.exists():
        storage.atomic(notes, json.dumps(template(plan), ensure_ascii=False, indent=2))
    return dict(page=str(sheet), notes=str(notes), issue=plan["issue"], topic=plan["topic"],
                references=plan["references"], guide="逐图查看并填写 observations、pattern、gap、change。"
                "登记裁判时传入 --gt-notes。仅限本地研究，不提交给盲评员。")


def validate(plan, note):
    check(plan and type(note) is dict, "run gt-review before registering a judge")
    blank = template(plan)
    check(note.keys() == blank.keys() and note["review"] == blank["review"]
          and type(note["observations"]) is dict
          and note["observations"].keys() == blank["observations"].keys(),
          "notes do not match this review's references")
    entries = list(note["observations"].values()) + [note[k] for k in ("pattern", "gap", "change")]
    check(all(isinstance(v, str) and 4 <= len(" ".join(v.split())) <= 640 for v in entries)
          and len({" ".join(v.split()) for v in entries}) == len(entries),
          "record distinct per-image observations, pattern, scoring gap and proposed change")
    return receipt(plan, model.fingerprint(note))


def notes(db, state, path, parent):
    check(state.gt_plan, "run gt-review before registering a judge")
    if parent:
        check(not path, "reuse the sealed pilot notes")
        return db.read(parent + "/gt-notes")
    check(path and path.is_file() and path.stat().st_size <= 32768, "supply a completed --gt-notes file")
    note = read(path)
    validate(state.gt_plan, note)
    return note


def audit(db, state):
    """Replay the retrieval and its binding to the notes, without reopening pictures."""
    index, plans = None, {}
    for event in db.events:
        if event["op"] != "gt_reference":
            continue
        plan = event["data"]
        if index is None:
            index = gt_index.load()
        expected = gt_index.select(index, plan["topic"]["cases"], plan["metric"])
        check(plan["references"] == expected, "GT retrieval changed")
        plans[model.fingerprint(plan)] = plan
    for rid, trial in state.runs.items():
        proof = trial.get("gt_review")
        if proof:
            check(validate(plans[proof["plan"]], db.read(rid + "/gt-notes")) == proof,
                  "GT observations changed")
