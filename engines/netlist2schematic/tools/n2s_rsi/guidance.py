"""Deterministic next action and concise cross-session memory. No model calls."""

from __future__ import annotations

from collections import Counter

from . import admission, controller, gates, model, storage

OUTCOMES = {
    "promoted": "研究基线已更新",
    "rejected": "未通过预检",
    "inconclusive": "证据不足",
    "candidate": "保留候补",
    "stopped": "已中止",
    "pilot": "试跑完成",
}
LANES = {"human": "人工复核", "judge": "裁判", "algorithm": "算法"}
PHASES = {
    "work": "采集证据",
    "screened": "检查准入",
    "reading": "等待独立盲评",
    "calibration": "等待人工校准",
    "decision": "复核结论",
    "closed": "已归档",
    "idle": "可开新一轮",
    "paused": "已暂停",
    "pending": "等待当前电路结束",
}
NOTES = {
    "browser_sample_failed": "原生成品无法通过网页抽检，检查电路导入、器件尺寸和回填记录",
    "development_gain_too_small": "历史图对的净正确数没有达到要求",
    "reduced_coverage": "明确偏好中的作答覆盖率下降",
    "more_forced_ties": "平局题出现更多强行选边",
    "preference_regression": "该组净正确数下降过多",
    "lost_historical_engineer_preference": "漏掉原本能判对方向的工程师偏好",
    "incomplete_or_invalid_delivery": "存在生成失败、总线降级或未通过验收的图",
    "no_changed_drawing": "未改变成品画面",
    "too_few_changed_families": "涉及的独立电路族过少",
    "low_decision_coverage": "变化图中可作出判断的比例不足",
    "too_many_adverse_families": "退步的电路族过多",
    "weak_family_evidence": "按电路族统计的收益不足以排除波动",
    "negative_cohort": "有数据集整体退步",
    "negative_size_band": "有器件规模组整体退步",
    "negative_family_net": "量化裁判按族汇总偏向原版",
    "no_decisive_pairs": "没有得出明确胜负的图对，无法计算胜率",
    "low_visual_win_rate": "新版在明确胜负的图对中未达到所需胜率",
    "missing_history_timing": "当前或历史基线计时不完整，无法比较全量平均耗时",
    "missing_paired_timing": "缺少完整的同机耗时对照",
    "runtime_regression": "耗时超过预定上限",
    "identity_control": "未通过同图对照",
    "reversal_control": "左右交换后意见不稳定",
    "reader_disagreement": "三份读图意见的一致性不足",
    "too_many_unresolved": "分歧或无法判断的题目过多",
    "small_blind_sample": "盲评有效样本不足",
    "no_visual_majority": "盲评优势不足以排除波动",
    "unresolved_can_reverse": "未决题足以抵消优势",
    "visual_regressions": "盲评退步过多",
    "visual_algorithm_conflict": "裁判和视觉判断的整体方向不一致",
    "insufficient_confirmation_agreement": "在独立确认集上的一致率不足",
    "no_confirmed_gain": "独立确认集未证实净改进",
    "insufficient_paired_gain": "同一批明确题中，新纠正的判断还不足以超过新产生的误判",
    "weak_common_agreement": "共同可判题的正确率区间尚不能排除随机二选一",
    "more_mistakes": "错误或强行选边增加",
    "direction_bias": "裁判与读图方向有偏差",
    "no_new_review_pairs": "没有足够的未使用图对，需要补充新的独立电路族",
    "pilot_no_promotion": "试跑不更新研究基线",
    "fixture_only": "模拟答卷仅用于测试",
}
ASK = {
    "trace": "查明哪些通路反复折返或绕出供电范围。先看端口方向和可通行空间，再决定是否改布局或寻路。",
    "access": "检查中间 RC、串并联模块是否靠近其真实接入端，保护已有 MOS/BJT 主列。",
    "axis": "核对串联的真实引脚和尾管位置，区分真正串接与折叠、分叉。",
    "order": "跨层追踪左右对应关系，查找支路交替换序的位置。",
    "block": "核对一组器件是否被无关支路分开。不要为了紧凑把辅助器件并成刚体。",
    "label": "检查器件标签和所属符号的距离、重叠及字号。",
    "organization": "检查核心与辅助区是否互相挤占、是否存在大块无效留白。有可靠信号端口证据时核对输入在左、输出在右。",
}


def reason(key):
    k, sep, where = key.partition(".")
    if k not in NOTES:
        return key
    where = {
        "C": "跨版本成品",
        "field": "随机成品",
        "human": "工程师历史题",
        "T": "开发题",
        "sketch": "布局草图",
    }.get(where, where)
    return NOTES[k] + ("（" + where + "）" if sep else "")


def title(r):
    c = r["candidate"]
    return c["version"] if r["axis"] == "judge" else c["commit"][:10]


def report(r):
    entry = dict(
        id=r["id"],
        axis=r["axis"],
        scope=r["scope"],
        name=title(r),
        goal=r["goal"],
        state=r.get("outcome", r["phase"]),
        reasons=r.get("reasons", []),
        done=len(r["done"]),
        total=len(r["cases"]),
    )
    s = r.get("screen", {})
    if r.get("reader_mode"):
        entry["reader_mode"] = r["reader_mode"]
    if "gt_review" in r:
        entry["gt_review"] = r["gt_review"]
    if r.get("meta", {}).get("focus"):
        entry["focus"] = r["meta"]["focus"]
    if s and r["axis"] == "algorithm":
        entry.update(
            warnings=s.get("warnings", []),
            target=s.get("target"),
            confirmation_of=r.get("meta", {}).get("confirm"),
            protocol=r.get("protocol"),
            replay=r["candidate"]["commit"] == r["before"]["algorithm"]["commit"],
            paired=s["paired"],
            changed=s["changed"],
            errors=len(s["errors"]),
            gains=s["stats"]["decision"]["counts"],
            timing_ratio=s["timing"]["ratio"],
            web=s.get("web"),
            conventions=s.get("conventions"),
        )
        if r.get("protocol") == "dual-3.2":
            entry.update(timing=s["timing"], web_passed=(s.get("web") or {}).get("passed"))
    elif s:
        entry.update(net_gain=s["net_gain"], primary_families=s["primary_families"])
        if "controls" in s:
            entry["controls"] = s["controls"]
    if "votes" in r:
        entry.update(visual=r["votes"]["counts"], source=r["reader_kind"])
        if "paired_confirmation" in r["votes"]:
            entry["paired_confirmation"] = r["votes"]["paired_confirmation"]
        if r["axis"] == "algorithm":
            v = r["votes"]
            clear = v.get("clear", 0)
            entry["win_rate"] = v["counts"].get("B", 0) / clear if clear else None
            if r.get("protocol") == "dual-3.2":
                entry.update(required_share=v.get("required_share"), decisive=clear)
                return entry
            entry["repeat_checks"] = {
                name: [stats["stable"], stats["repeats"]]
                for name, stats in v.get("readers", {}).items() if name in ("A", "B", "C")
            }
    return entry


def findings(entry):
    if entry.get("state") == "stopped":
        return entry["reasons"]
    if "browser_sample_failed" in entry.get("reasons", []):
        return [reason(k) for k in entry["reasons"]]
    if entry.get("replay") and not entry.get("errors") and entry.get("changed") == 0:
        return ["原版本复现一致。此轮检查执行历史和恢复能力，不计为算法收益"]
    if entry.get("scope") == "pilot" and entry.get("axis") == "algorithm" and not entry.get("errors"):
        observed = ["观察项 · " + reason(k) for k in entry.get("warnings", [])]
        return ["先导只做诊断，不进入研究基线", *observed] + [
            reason(t)
            for t in entry["reasons"]
            if t
            not in (
                "pilot_no_promotion",
                "missing_paired_timing",
                "weak_family_evidence",
                "too_few_changed_families",
                "small_blind_sample",
                "no_visual_majority",
            )
        ]
    result = [reason(k) for k in entry["reasons"]]
    for warning in entry.get("warnings", []):
        if warning not in entry["reasons"]:
            result.append("观察项 · " + reason(warning))
    return result


def profile(db, state):
    basis = state.current["algorithm"]["basis"]
    for rid in reversed(getattr(state, "stack", [])):
        trial = state.runs[rid]
        if (trial["axis"] == "judge" and trial["after"] == state.current
                and trial["policy"]["judge"].get("protocol") == model.JUDGE_PROTOCOL):
            data = db.read(rid + "/diagnosis")
            if data["basis"] != basis or data["judge"] != state.current["judge"]["id"]:
                raise ValueError("stale judge diagnosis")
            return data
    return db.read(("" if basis == "study" else basis + "/") + "diagnosis")


def recommend(ranked, completed, previous):
    """Reserve two discovery slots for measured layout problems. No effect on the gate."""
    viable = [v for v in ranked if v["priority"] > 0]
    layout = [v for v in viable if v["axis"] not in ("trace", "label")]
    topics = layout if completed % 3 != 1 and layout else viable or ranked
    # If a topic has been explored in this block try a different one when possible.
    used = set(previous)
    return next((v for v in topics if v["axis"] not in used), topics[0])


def advice(db, state):
    active = state.active
    if active:
        phase = active["phase"]
        if state.paused or controller.pending(db, state):
            phase = "paused" if state.paused else "pending"
        act = {
            "action": "run",
            "phase": phase,
            "round": active["id"],
            "lane": active["axis"],
            "goal": active["goal"],
            "done": len(active["done"]),
            "size": len(active["cases"]),
        }
        if phase == "paused":
            act.update(action="resume", reason=active["last_pause"])
        elif phase == "pending":
            act.update(action="wait-for-checkpoint")
        if active["phase"] == "reading" and active.get("reader_mode") == "codex-subagent":
            from . import codex_readers

            plan = codex_readers.plan(active)
            act.update(codex=plan, pairs=active["review"]["size"],
                       purpose="independent-validation" if active["axis"] == "judge" else "algorithm-review")
            if phase == "reading" and plan["remaining"]:
                if active.get("codex_wave"):
                    act.update(action="codex-wait", guide="等待独立子 Agent 交卷后执行 run 收票。不要重复派发。")
                else:
                    act.update(action="codex-dispatch", command="codex-dispatch --round " + active["id"],
                               guide="使用 n2s-rsi 技能按返回参数派发独立 Codex 子 Agent，禁止主会话代答。")
            return act
        if phase == "reading" and len(active["raters"]) < 3:
            from .readers import plan

            act["api"] = plan(active)
            missing = [k for k in "ABC" if k not in active["raters"]]
            folder = db.home / "rounds" / active["id"] / "blind"
            act.update(
                action="blind-read",
                missing=missing,
                sheets={k: str(folder / (k + ".html")) for k in missing},
                pairs=active["review"]["size"],
                provenance=active.get("reader_kind"),
            )
        elif phase == "work" and len(active["done"]) < len(active["cases"]):
            act["next_case"] = active["cases"][len(active["done"])]
        if state.api_only and active["phase"] == "reading":
            from .readers import plan

            api = plan(active)
            act.pop("sheets", None)
            act.update(
                api=api,
                missing=[k for k in "ABC" if k not in active["raters"]],
                pairs=active["review"]["size"],
                purpose="independent-validation" if active["axis"] == "judge" else "algorithm-review",
            )
            if phase == "reading":
                act.update(action="run", guide="只发送未完成的脱敏图对，每题三份独立 API 读图。")
            if state.retry_enabled:
                if phase == "paused" and active["last_pause"] == "api_invalid_receipt":
                    act["guide"] = "回执重复或读图身份不符。请先检查回执完整性再恢复。"
                elif phase == "paused" and active["last_pause"] == "api_connection_config":
                    act["guide"] = "请先检查代理配置与 TLS 证书。"
                elif phase in ("reading", "paused"):
                    act["guide"] = ("恢复后" if phase == "paused" else "运行时") + (
                        "持续重试未收票的请求，已确认票不会重发。回执丢失时补发可能重复计费。"
                    )
                if api["declined"]:
                    act["api_error"] = active["api"][api["declined"][0]]["error"]
            elif api["unknown"]:
                act.update(
                    action="check-api-receipts",
                    guide="有请求尚未确认。请先核查回执和计费，只对明确批准的题号补发。",
                )
            elif phase == "paused" and api["declined"]:
                act["api_error"] = active["api"][api["declined"][0]]["error"]
                act["guide"] = "服务拒绝了请求。检查账户额度、模型权限或限流，恢复后再用 resume。"
        return act
    from . import calibration

    if calibration.due(state):
        return dict(
            phase="calibration",
            lane="human",
            action="human-calibration",
            sheet=str(db.home / calibration.PAGE),
            command="calibrate <exported.json>",
            guide=f"本阶段 {calibration.interval(state)} 轮正式算法和到期裁判复审均已结束。请独立答题，导出 JSON 后用 calibrate 导入。后续实验已暂停。",
        )
    past = list(state.runs.values())
    if past and past[-1]["before"] == state.current and gates.can_expand(past[-1]):
        r = past[-1]
        return dict(
            phase="idle",
            lane=r["axis"],
            action="full-trial",
            pilot=r["id"],
            command="expand " + r["id"],
            guide="先导结果有支持。用原封存提案登记正式实验，保留原验收条件。",
        )
    if state.due():
        from . import gt_review

        misses = Counter()
        for r in reversed(past):
            if r["axis"] == "judge" and r["scope"] == "full" and r.get("outcome") != "stopped":
                break
            if (
                r["scope"] in ("full", "confirm")
                and r["axis"] == "algorithm"
                and r.get("outcome") != "stopped"
                and gates.fresh_feedback(state, r)
            ):
                misses.update(r["votes"]["by_direction"]["current"]["mistakes"])
        return dict(
            phase="idle",
            lane="judge",
            action="design-judge",
            triggers=[k for k in ("periodic", "error_trigger") if state.review_clock()[k]],
            mistakes=misses.most_common(8),
            gt_review=gt_review.guide(state) if state.gt_review else None,
            **(dict(source_steps=["judge-draft --out <new.py>", "judge-check --proposal <new.py>"],
                    source_guide="先用分歧和 GT 明确误判原因。可以改写评分函数、组合证据或新增维度。历史复测不改变正式裁判。")
               if state.policy["judge"].get("protocol") == model.JUDGE_PROTOCOL else {}),
            guide=("分析分歧，选一个问题，用 gt-review 查看人工图并记录证据，再提议裁判规则。"
                   if state.gt_review else "固定成品，先解释误判与弃权，再登记一份新的裁判规则。不要调生成器。"),
        )
    waiting = admission.waiting(state)
    if waiting:
        rid = waiting[0]
        return dict(
            phase="idle", lane="algorithm", action="confirm-candidate", candidate=rid,
            command="confirm " + rid,
            guide=f"{rid} 保留为候补。对同一批原图重新打乱顺序，另收三份独立答卷，只允许复核一次。",
        )
    algo = [
        r
        for r in past
        if r["axis"] == "algorithm"
        and r.get("outcome") not in ("stopped", "promoted")
        and r["before"] == state.current
    ]
    if algo and algo[-1].get("screen", {}).get("errors"):
        return dict(
            phase="idle",
            lane="algorithm",
            action="diagnose-failures",
            cases=sorted(algo[-1]["screen"]["errors"])[:8],
            guide="先复现失败类别和电气验收问题，再试新提交。",
        )
    ranked = profile(db, state)["ranked"]
    if not ranked:
        return dict(
            phase="idle",
            lane="judge",
            action="inspect-coverage",
            guide="没有足够的可比测量，先检查覆盖范围。",
        )
    # Repeated failed attempts on a topic prompt a different line of inquiry.
    losing = [
        t for t in algo if t["scope"] == "full" and t.get("outcome") in ("rejected", "inconclusive")
    ]
    rotation = (len(losing) // 2) % len(ranked)
    pick = ranked[rotation]
    if state.policy["judge"].get("protocol") == model.JUDGE_PROTOCOL:
        done = [r for r in past if r["axis"] == "algorithm" and r["scope"] == "full"
                and r.get("outcome") != "stopped"]
        used = [r["meta"].get("focus") for r in done[-(state.completed % 3):]] if state.completed % 3 else []
        pick = recommend(ranked, state.completed, used)
    return dict(
        phase="idle",
        lane="algorithm",
        action="design-algorithm",
        metric=pick["metric"],
        axis=pick["axis"],
        dimension=pick.get("focus_dimension"),
        focus_argument="--focus " + pick["axis"],
        cases=pick["examples"],
        guide=ASK[pick["axis"]],
    )


def status(db, state, *, brief=False):
    from . import versioning

    result = {
        "remote": versioning.status(db, state),
        **state.digest(),
        "tip": db.tip,
        "framework": state.framework,
        "pending_confirmations": admission.waiting(state),
        "policy": state.policy["version"],
        "home": str(db.home),
        "next": advice(db, state),
    }
    closed = [r for r in state.runs.values() if r["phase"] == "closed"]
    if closed:
        result["last"] = report(closed[-1])
    if brief:
        result["storage"] = storage.resources(db.home, state.policy["limits"])
        result["research_only"] = True
        result["priorities"] = profile(db, state)
        result["recent"] = [report(t) for t in closed[-8:]]
        result["pinned_inputs"] = state.env["registration"]
        result["contract"] = model.fingerprint(state.env)
    return result
