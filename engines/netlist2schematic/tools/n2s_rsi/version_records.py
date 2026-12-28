"""Allowlisted, replayable snapshots of research decisions. Raw evidence stays local."""

from __future__ import annotations

import json
import re
from datetime import datetime

from n2s_judge.evidence import packed

from . import model, vision
from .version_git import public, require, valid

BOUNDARIES = {"init", "start", "close", "rollback", "calibrate", "protocol", "adopt"}
FOLDER = model.ENGINE_PATH + "/docs/rsi-history"


def journal(db):
    return [event for event in db.events if event["op"] in BOUNDARIES]


def rule_file(ref):
    require(ref == model.judge_ref(ref["spec"]), "unrecognized_judge")
    doc = {"spec": ref["spec"], "resolved": model.rule(ref["spec"])}
    public(packed(doc))
    return {"rules/" + ref["id"] + ".json": doc}


def pair(versions):
    judge = versions["judge"]
    sha = versions["algorithm"]["commit"]
    require(valid(sha), "invalid_algorithm")
    return {"algorithm": sha, "judge": judge["version"], "judge_id": judge["id"]}


def measure(trial):
    out = {"completed_cases": len(trial["done"])}
    screen = trial.get("screen")
    if screen and trial["axis"] == "algorithm":
        out.update(
            paired=screen["paired"],
            changed=screen["changed"],
            errors=len(screen["errors"]),
            gains=screen["stats"]["decision"]["counts"],
            timing_ratio=screen["timing"]["ratio"],
            web_passed=(screen.get("web") or {}).get("passed"),
        )
        if trial.get("protocol") == "dual-3.2":
            out.update(timing=screen["timing"], warnings=screen.get("warnings", []),
                       target=screen.get("target"))
        if trial.get("protocol") == "dual-3.1" and screen.get("web"):
            web = screen["web"]["results"]
            out.update(
                web_passed=bool(web) and "browser_sample_failed" not in screen["reasons"],
                warnings=screen.get("warnings", []), target=screen.get("target"),
            )
    elif screen:
        out.update(net_gain=screen["net_gain"], primary_families=screen["primary_families"])
        if "controls" in screen:
            out["measurement_controls"] = screen["controls"]
    if "votes" in trial:
        out.update(visual=trial["votes"]["counts"], kind=trial["reader_kind"])
        if "paired_confirmation" in trial["votes"]:
            out["paired_confirmation"] = trial["votes"]["paired_confirmation"]
        if trial.get("protocol") == "dual-3.2" and trial["axis"] == "algorithm":
            out.update(win_rate=trial["votes"]["win_rate"], decisive=trial["votes"]["clear"],
                       required_share=trial["votes"]["required_share"])
    if trial.get("api"):
        from .readers import usage

        out["api"] = usage([trial])
    if trial.get("codex"):
        from .codex_readers import usage

        out["codex"] = usage([trial])
    return out


def checkpoint(number, rounds, current, human=None):
    name = f"C{number:04}"
    info = {"name": name, "after": rounds[-1]["id"], "active": pair(current), "rounds": list(rounds)}
    lines = [
        "# " + name + " · 正式算法轮阶段报告",
        "",
        f"算法版本 {info['active']['algorithm']}，量化裁判 {info['active']['judge']}。",
        "",
        "| 轮次 | 结果 | 完成 | 成品有变化 | 异常 | 用时比 |",
        "| --- | --- | ---: | ---: | ---: | ---: |",
    ]
    for row in rounds:
        m = row["metrics"]
        ratio = m.get("timing_ratio")
        t = "—" if ratio is None else f"{ratio:.3f}"
        lines.append(
            f"| [{row['id']}](../rounds/{row['id']}.json) | {row['outcome']} | {m['completed_cases']} "
            f"| {m.get('changed', '—')} | {m.get('errors', '—')} | {t} |"
        )
    lines += ["", "用时比为新版本耗时除以参照版本耗时。成品有变化只统计差异，不代表视觉改善。", ""]
    if any(r["metrics"].get("timing", {}).get("mode") == "full_history" for r in rounds):
        lines += [
            "全量时间按相同电路与历史成品对应。胜率只统计明确胜负。网页抽检仅记录。",
            "",
            "| 轮次 | 历史均值 (秒) | 本轮均值 (秒) | 新胜 / 旧胜 | 胜率 | 网页抽检 |",
            "| --- | ---: | ---: | ---: | ---: | --- |",
        ]
        for row in rounds:
            m = row["metrics"]
            t = m.get("timing", {})
            if t.get("mode") != "full_history":
                continue
            means = ["—" if t[k]["mean"] is None else f"{t[k]['mean']:.3f}" for k in ("history", "current")]
            counts = m.get("visual")
            votes = f"{counts.get('B', 0)} / {counts.get('A', 0)}" if counts else "—"
            rate = "—" if m.get("win_rate") is None else f"{m['win_rate']:.1%}"
            web = {True: "通过", False: "未通过", None: "—"}[m.get("web_passed")]
            lines.append(f"| {row['id']} | {means[0]} | {means[1]} | {votes} | {rate} | {web} |")
        lines.append("")
    if human is None:
        info["human"] = "pending"
        lines.append("等待人工校准。")
    else:
        n = len(human["disagree"])
        info["human"] = {"pairs": human["count"], "controls": human["controls"], "disagreements": n}
        lines.append(
            f"已完成 {human['count']} 组人工校准，另含 {human['controls']} 道控制题。有 {n} 组明确分歧。"
        )
    return {f"calibration/{name}.json": info, f"calibration/{name}.md": "\n".join(lines) + "\n"}


def overview(current, checkout, rows, calibrations, at):
    ref = pair(current)
    lines = [
        "# Netlist2Schematic 研究版本",
        "",
        (
            f"最近一次研究事件发生于 {at}。当前研究基线为 `{ref['algorithm']}`。"
            f" [量化裁判配置](rules/{ref['judge_id']}.json) · [框架和初始版本](study.json) · [当前指针](current.json)"
        ),
        "",
    ]
    if checkout != ref["algorithm"]:
        lines += [f"当前目录展示待评算法 `{checkout}`，正式验收前继续保留原基线。", ""]
    if rows:
        lines += [
            "## 最近 20 轮",
            "",
            "| 轮次 | 方向 | 范围 | 候选算法 | 候选裁判 | 结论 |",
            "| --- | --- | --- | --- | --- | --- |",
        ]
        labels = {
            "pilot": "试跑完成",
            "candidate": "保留候补",
            "promoted": "通过",
            "rejected": "未通过",
            "stopped": "中止",
            "inconclusive": "证据不足",
            None: "已登记",
        }
        for rid, item in list(rows.items())[-20:][::-1]:
            v = item["proposed"]
            axis = "算法" if item["axis"] == "algorithm" else "裁判"
            scope = {"full": "正式", "pilot": "先导", "confirm": "复核"}[item["scope"]]
            result = "已回退" if item.get("reverted") else labels[item.get("outcome")]
            if item.get("owner_review") and not item.get("reverted"):
                result += f" · [人工选用](owner/{rid}.json)"
            lines.append(
                f"| [{rid}](rounds/{rid}.json) | {axis} | {scope} | `{v['algorithm'][:10]}` "
                f"| [{v['judge_id'][:10]}](rules/{v['judge_id']}.json) | {result} |"
            )
        lines += [
            "",
            (
                "[全部轮次](rounds/) 保留每次假设、原始提交号、规则和汇总指标。"
                "可用轮次记录中的 proposed.algorithm 提取当时测试的算法代码。"
            ),
            "",
        ]
    else:
        lines += ["基线已登记，尚无实验轮次。", ""]
    if calibrations:
        key = f"C{calibrations:04}"
        lines += [f"[最近一次阶段报告](calibration/{key}.md) · [全部阶段报告](calibration/)", ""]
    lines += ["研究分支独立于 main。完整电路、个人意见和实验数据库仅在本机保存。", ""]
    return "\n".join(lines)


def snapshots(db, state):
    """Rebuild historical boundaries as they were then, never leaking later votes into a start."""
    current = state.init["initial"]
    framework = state.init["framework"]
    interval = state.policy["visual"]["calibration_interval"]
    batch, number = [], 1
    rows, checkpoints = {}, 0
    for event in journal(db):
        op, d = event["op"], event["data"]
        rid = d.get("round", d.get("after", d.get("id")))
        require(rid is None or re.fullmatch(r"R[0-9]{4,}", rid), "unexpected_round")
        tag, change = None, None
        files = {}
        subject = "initialize"
        if op == "init":
            files.update(rule_file(current["judge"]))
            files["study.json"] = {
                "framework": state.init["framework"],
                "registration": state.env["registration"],
                "policy": state.init["env"]["policy"]["version"],
                "initial": pair(current),
                "readers": dict(**vision.profile(state.init["env"]["policy"]), seats=list(vision.READERS)),
                "api_only": state.api_only and state.init.get("transport") != model.CODEX_TRANSPORT,
                "review_interval": state.policy["judge"]["due_after_rounds"],
                "error_trigger": state.policy["judge"]["due_after_errors"],
                "human_interval": interval,
            }
            if state.init.get("transport"):
                files["study.json"]["transport"] = state.init["transport"]
            if state.init.get("gt_review"):
                files["study.json"]["gt_review"] = state.init["gt_review"]
            if state.init.get("continuation"):
                previous = state.init["continuation"]
                files["study.json"]["predecessor"] = {
                    k: previous[k] for k in ("tip", "round", "cases", "algorithm")
                }
            if state.init.get("reserve"):
                files["study.json"]["reserve"] = {
                    k: state.init["reserve"][k] for k in ("original", "extra", "sha256")
                }
        elif op == "adopt":
            trial = state.runs[rid]
            require(current == trial["before"], "wrong_research_baseline")
            change = (current["algorithm"]["commit"], trial["candidate"]["commit"], False)
            current = {**current, "algorithm": trial["candidate"]}
            framework = d["framework"]
            tag = f"owner/{rid}"
            subject = f"{rid} owner selection after {d['review']}"
            files[f"owner/{rid}.json"] = d
            require(rid in rows and d["review"] in rows, "missing_adoption_history")
            rows[rid] = dict(rows[rid], owner_review=d["review"])
        elif op == "protocol":
            name = d["policy"]["version"]
            if "reasoning_effort" in d["policy"]["visual"]:
                name += "-" + d["policy"]["visual"]["reasoning_effort"]
            if "transport" in d:
                name += "-" + d["transport"]
            if "gt_review" in d:
                name += "-" + d["gt_review"]
            if "judge_protocol" in d:
                name += "-" + d["judge_protocol"]
            subject = "adopt " + name
            change = (framework, d["framework"], False)
            framework = d["framework"]
            files["protocols/" + name + ".json"] = d
        elif op in ("start", "close"):
            trial = state.runs[rid]
            before = trial["before"]
            require(before == current, "wrong_research_baseline")
            axis = trial["axis"]
            proposed = {**before, axis: trial["candidate"]}
            summary = {
                "id": rid,
                "axis": axis,
                "scope": trial["scope"],
                "hypothesis": trial["goal"],
                "before": pair(before),
                "proposed": pair(proposed),
                "registration": trial["seal"],
                "from_pilot": trial["meta"].get("from_pilot"),
                "started": trial["started"],
                "total_cases": len(trial["cases"]),
            }
            if trial.get("protocol") in ("dual-3.1", "dual-3.2"):
                summary.update(
                    protocol=trial["protocol"], confirm=trial["meta"].get("confirm"),
                    target=trial["meta"].get("target", {}).get("name"),
                )
            if "gt_review" in trial:
                summary["gt_review"] = trial["gt_review"]
            if "reader_mode" in trial:
                summary["reader_mode"] = trial["reader_mode"]
            if trial.get("policy", {}).get("judge", {}).get("protocol"):
                summary["judge_protocol"] = trial["policy"]["judge"]["protocol"]
            if trial["meta"].get("focus"):
                summary["focus"] = trial["meta"]["focus"]
            if op == "start":
                subject = f"{rid} {axis} {trial['scope']} proposal"
                if axis == "algorithm":
                    change = (pair(before)["algorithm"], pair(proposed)["algorithm"], False)
                else:
                    files.update(rule_file(trial["candidate"]))
            else:
                current = trial["after"]
                outcome = trial["outcome"]
                subject = f"{rid} {axis} {outcome}"
                # The operator's free text, including a stop/rollback reason, stays on device.
                summary.update(
                    finished=event["at"],
                    outcome=outcome,
                    metrics=measure(trial),
                    reasons=[] if outcome == "stopped" else trial["reasons"],
                    after=pair(current),
                )
                if outcome == "promoted":
                    require(
                        trial["scope"] in {"full", "confirm"}
                        and trial["reader_kind"] in ("AI", "human")
                        and not trial["reasons"]
                        and current == proposed,
                        "invalid_promotion",
                    )
                    tag = axis + "/" + rid
                elif axis == "algorithm":
                    change = (pair(before)["algorithm"], pair(proposed)["algorithm"], True)
                if axis == "algorithm" and trial["scope"] == "full" and outcome != "stopped":
                    batch.append({"id": rid, "outcome": outcome, "metrics": summary["metrics"]})
                if (
                    len(batch) == interval
                    and trial["scope"] == "full"
                    and outcome != "stopped"
                    and (axis == "judge" or not state.policy["judge"].get("fixed_checkpoints"))
                ):
                    files.update(checkpoint(number, batch, current))
                    checkpoints = number
            files[f"rounds/{rid}.json"] = rows[rid] = summary
        elif op == "calibrate":
            require(
                len(batch) == interval and d["number"] == number and d["after"] == batch[-1]["id"],
                "invalid_calibration",
            )
            files.update(checkpoint(number, batch, current, d))
            tag = f"calibration/C{number:04}"
            subject = f"{rid} {tag} complete"
            number += 1
            batch = []
        elif op == "rollback":
            previous = current
            current = state.runs[rid]["before"]
            subject = f"{rid} rollback"
            rows[rid] = dict(rows[rid], reverted=True)
            files[f"rounds/{rid}.json"] = rows[rid]
            change = (pair(current)["algorithm"], pair(previous)["algorithm"], True)
            files[f"rollbacks/{event['n']}.json"] = {
                "round": rid,
                "before": pair(previous),
                "after": pair(current),
            }
        tree = change[1] if change and not change[-1] and op != "protocol" else pair(current)["algorithm"]
        files["current.json"] = {
            "event": op,
            "round": rid,
            "created": event["at"],
            "framework": framework,
            "active": pair(current),
            "checkout": tree,
            "evidence": model.fingerprint(event),
        }
        files["README.md"] = overview(current, tree, rows, checkpoints, event["at"])
        timestamp = int(datetime.fromisoformat(event["at"]).timestamp())
        yield timestamp, subject, tag, change, files


def serialize(value):
    if not isinstance(value, str):
        value = json.dumps(value, sort_keys=True, ensure_ascii=False, indent=2, allow_nan=False) + "\n"
    raw = value.encode("utf-8")
    public(raw)
    return raw
