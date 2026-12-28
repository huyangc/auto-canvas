"""Local entry point, runnable from any working directory."""

from __future__ import annotations

import argparse
from contextlib import ExitStack
import math
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
from time import monotonic
import zlib

if __package__ in ("", None):
    tools = Path(__file__).resolve().parent.parent
    sys.path[:0] = [str(tools), str(tools.parent)]

from n2s_judge.evidence import check, packed
from n2s_judge.release import read
from n2s_rsi import admission, controller, dashboard, guidance, model, reading, storage, versioning


def parser():
    cli = argparse.ArgumentParser(
        description="双循环研究。Codex 盲评由技能派发。旧 API 库或显式 API 轮会发出付费图对请求。"
    )
    cli.add_argument("--home", default=os.getenv("N2S_RSI_HOME"), type=Path, help="独立实验目录")
    s = cli.add_subparsers(dest="command", required=True)
    draft = s.add_parser("judge-draft", help="导出一份可编辑的裁判公式，禁止覆盖原文件")
    draft.add_argument("--out", type=Path, required=True)
    draft.add_argument("--from-round", help="从某次已结束的裁判实验取回公式，不改变正式版本")
    preview = s.add_parser("judge-check", help="只在已结束的开发证据上试算，不使用独立题")
    preview.add_argument("--proposal", required=True)
    preview.add_argument("--diagnose", action="store_true", help="另对当前已验收的成品按新公式统计子项")
    upgrade = s.add_parser("upgrade", help="复核旧账本、备份并登记协议或请求重试规则")
    mode = upgrade.add_mutually_exclusive_group()
    mode.add_argument("--judge-source", action="store_true", help="独立登记裁判源码与匿名配对验证")
    mode.add_argument("--codex-subagents", action="store_true", help="登记原生 Codex 子 Agent 盲评")
    mode.add_argument("--gt-review", action="store_true", help="为裁判改进登记本地 GT 参考步骤")
    mode.add_argument("--retry-api", action="store_true",
                         help="授权原 XHigh API 库持续重试未确认请求，可能重复计费")
    upgrade.add_argument("--from-tip", required=True, help="升级前已核验的账本标识")
    upgrade.add_argument("--seed-history", type=Path, help="可选。仅从原始继承账本补齐回退基线的历史耗时")
    upgrade.add_argument("--backup", type=Path, required=True, help="实验库外的新备份文件")
    adopt = s.add_parser("adopt", help="独立登记负责人明确批准并已合入主线的候补算法，保留自动裁决")
    adopt.add_argument("--round", required=True)
    adopt.add_argument("--review", required=True)
    adopt.add_argument("--algorithm", required=True)
    adopt.add_argument("--release", required=True)
    adopt.add_argument("--from-tip", required=True)
    adopt.add_argument("--backup", required=True, type=Path)
    adopt.add_argument("--owner-approved", required=True, action="store_true")
    init = s.add_parser("init", help="登记原始研究和版本")
    init.add_argument("--study", type=Path, required=True)
    init.add_argument("--gt-review", action="store_true", help="登记裁判提案前的本地 GT 研究步骤")
    init.add_argument("--from-lab", type=Path, help="只读承接上一库最后晋级的算法及其已验收成品")
    init.add_argument("--from-tip", help="旧库 status 返回的完整 tip，防止取错起点")
    init.add_argument("--reserve", type=Path, help="已封存、未标注的独立验证补充库")
    init.add_argument("--reserve-sha", help="补充库 seal.json 的 SHA-256")
    init.add_argument("--track-origin", action="store_true", help="为本库启用独立的 GitHub 研究分支")
    enrollment = init.add_mutually_exclusive_group()
    enrollment.add_argument("--codex-subagents", action="store_true", help="由 Codex 派发独立图对")
    enrollment.add_argument(
        "--api-only", action="store_true", help="授权两类盲评自动付费调用，未成功的请求会持续重试，可能重复计费"
    )
    s.add_parser("sync", help="核对并补推本库已登记的研究版本，不运行实验")
    for name, msg in (
        ("status", "进度和下一步"),
        ("brief", "下一轮任务和历史经验"),
        ("history", "所有实验"),
        ("report", "重建本地看板"),
        ("tidy", "回收可逐字节重建的旧盲评网页，保留原始证据"),
    ):
        s.add_parser(name, help=msg)
    watch = s.add_parser("serve", help="仅本机查看，随研究报告发布而更新")
    watch.add_argument("--port", type=int, default=4180)
    watch.add_argument("--stop", action="store_true", help="停止本实验目录的本机看板")
    cred = s.add_parser("credential", help="本机凭据状态，--set 通过安全终端设置")
    cred.add_argument("--set", action="store_true")
    remote = s.add_parser("readers", help="只读查询进度。--allow-requests N 用于受控发送或核准补发")
    remote.add_argument("--round", required=True)
    remote.add_argument("--allow-requests", type=int, default=0)
    remote.add_argument("--retry", nargs="*", default=[])
    remote.add_argument("--minutes", type=float)
    dispatch = s.add_parser("codex-dispatch", help="封存下一批匿名图片并返回独立子 Agent 调度参数")
    dispatch.add_argument("--round", required=True)
    dispatch.add_argument("--replace-unfinished", action="store_true",
                          help="确认先前的子 Agent 均已结束，仅重新派发缺票")
    start = s.add_parser("start", help="登记一种改动，不在登记时运行")
    start.add_argument("axis", choices=("algorithm", "judge"))
    start.add_argument("--scope", choices=("pilot", "full"), default="pilot")
    start.add_argument("--hypothesis", required=True, help="一项可检验的假设")
    source = start.add_mutually_exclusive_group()
    source.add_argument("--revision", help="本地生成算法的 Git SHA")
    source.add_argument("--commit-staged", type=Path, help="提交独立算法工作树已暂存的引擎源码与测试")
    start.add_argument("--cases", nargs="+", help="算法试跑的样本，默认分层选择")
    start.add_argument("--target", choices=admission.TARGETS, help="预先登记结构适用范围，正式轮仍跑全量")
    start.add_argument("--focus", choices=model.METRICS, help="记录本轮算法主要研究的问题，不改变采样或验收")
    confirm = s.add_parser("confirm", help="登记一次原图对独立复核，不执行出图")
    confirm.add_argument("round")
    start.add_argument("--proposal", help="裁判公式 .py、规则 JSON 或 r30、r31、r32、r33")
    start.add_argument("--pairs", type=Path, help="裁判完整验证的未读图对清单")
    start.add_argument("--gt-notes", type=Path, help="裁判研究的逐图记录和改进依据")
    gt = s.add_parser("gt-review", help="按当前评分问题查看少量人工原图，再次执行复用已登记清单")
    gt.add_argument("--metric", choices=model.METRICS)
    gt.add_argument("--issue", help="本次复查的一个具体问题")
    gt.add_argument("--cases", nargs="+", help="一至两个有代表性的评分分歧")
    follow = s.add_parser("expand", help="复用已登记的先导提案，转入正式实验")
    follow.add_argument("round", help="例如 R0003")
    follow.add_argument("--pairs", type=Path, help="可选的全新独立确认集")
    for action in (start, follow, confirm):
        action.add_argument("--reader-mode", choices=(model.CODEX, "api"),
                            help="新协议默认使用独立 Codex 评审。显式 api 授权本轮付费调用及持续重试")
    for name, msg in (("run", "从当前进度继续"), ("resume", "解除暂停后继续")):
        runner = s.add_parser(name, help=msg)
        runner.add_argument("--max-cases", type=int, help="完成指定数量后暂停")
        runner.add_argument("--minutes", type=float, help="软上限，在电路之间检查")
    pause = s.add_parser("pause", help="请求在当前电路完成后暂停")
    pause.add_argument("--reason", default="operator requested pause")
    s.add_parser("stop", help="中止当前轮并保留记录").add_argument("--reason", required=True)
    s.add_parser("rollback", help="回退最近一次研究晋级，保留全部历史").add_argument(
        "--reason", required=True
    )
    s.add_parser("check-web", help="抽检已保存的成品，不重跑布局").add_argument("--round")
    verify = s.add_parser("verify", help="检查固定依赖、记录和判定")
    verify.add_argument("--deep", action="store_true", help="额外复验每份算法成品的电气和几何")
    s.add_parser("backup", help="备份研究记录到新文件").add_argument("target", type=Path)
    compare = s.add_parser("compare", help="查看基线或已结束算法轮的图对")
    compare.add_argument("--round", help="例如 R0001")
    compare.add_argument("--cases", nargs="+")
    view = s.add_parser("sheet", help="独立显示盲评表，只需要指定表单文件")
    view.add_argument("html", type=Path)
    view.add_argument("--start", type=int, default=1)
    view.add_argument("--rows", type=int, choices=(1, 2, 3), default=2)
    view.add_argument("--out", type=Path, help="输出到新的 PNG 文件，省略则输出 base64")
    s.add_parser("calibrate", help="导入每六轮人工校准的完整答卷").add_argument("file", type=Path)
    submit = s.add_parser("submit", help="提交一份完整的盲评答卷，三份后自动结算")
    submit.add_argument("file", type=Path)
    submit.add_argument("--kind", choices=("AI", "human", "fixture"), required=True)
    submit.add_argument("--reader", required=True, help="不含个人信息的读图者或独立会话标识")
    return cli


def project(db, state):
    """Cheap boundary for per-case updates. The underlying journal is authoritative."""
    storage.atomic(db.home / "progress.json", packed(guidance.status(db, state)))


def do_pause(home, reason):
    with ExitStack() as handles:
        try:
            handles.enter_context(storage.writer(home))
        except ValueError:
            with storage.Ledger(home, readonly=True) as db:
                state = model.State(db)
                return dict(
                    result=controller.request_pause(home, state, reason), round=state.active["id"]
                )
        with storage.Ledger(home) as db:
            state = model.State(db)
            check(state.active, "nothing running")
            if not state.paused:
                controller.suspend(db, state, model.explain(reason))
            project(db, state)
            dashboard.snapshot(db, state)
            return guidance.status(db, state)


def step(db, state, options):
    minutes = getattr(options, "minutes", None)
    count = getattr(options, "max_cases", None)
    check(minutes is None or math.isfinite(minutes) and 0 < minutes <= 24 * 60, "invalid minutes")
    check(count is None or count > 0, "invalid case limit")
    if options.command == "resume":
        controller.resume(db, state)
    if not state.active or state.paused:
        return

    def checkpoint():
        project(db, state)

    deadline = None if not minutes else monotonic() + 60 * minutes
    controller.step(db, state, deadline, count, checkpoint)
    if state.api_only and state.active and state.active["phase"] == "reading" and not state.paused:
        from n2s_rsi import readers

        dashboard.snapshot(db, state)
        readers.automatic(db, state, deadline)


def execute(o):
    cmd = o.command
    if cmd == "credential":
        from n2s_rsi import credentials

        return credentials.configure() if o.set else credentials.status()
    if cmd == "sheet":
        from n2s_rsi.readers import sheet

        return sheet(o.html, o.start, o.rows, o.out)
    check(o.home is not None, "set --home or N2S_RSI_HOME")
    home = o.home.resolve()
    check(not home.is_relative_to(model.ROOT), "keep experiments outside the framework checkout")
    if cmd == "serve":
        from n2s_rsi import viewer

        return viewer.stop(home) if o.stop else viewer.serve(home, o.port)
    if cmd == "pause":
        return do_pause(home, o.reason)
    readonly = cmd in ("status", "brief", "history", "verify", "backup", "judge-draft", "judge-check")
    with ExitStack() as handles:
        if cmd == "init":
            check(
                not home.exists()
                or not any(x.name not in {"writer.lock", "journal.sqlite3"} for x in home.iterdir()),
                "use an empty lab directory",
            )
        else:
            check((home / "journal.sqlite3").is_file(), "init --study is required")
        if cmd not in ("status", "brief", "history"):
            handles.enter_context(storage.writer(home))
        db = handles.enter_context(storage.Ledger(home, new=cmd == "init", readonly=readonly))
        if cmd == "init":
            framework = controller.preflight()
            check(
                not storage.resources(home, read(model.CONFIG)["limits"])["risks"],
                "insufficient resources",
            )
            tracking = versioning.register(home) if o.track_origin else None
            model.initialize(
                db, o.study, framework, tracking=tracking, api_only=o.api_only,
                previous=o.from_lab, tip=o.from_tip, reserve_folder=o.reserve, reserve_sha=o.reserve_sha,
                gt_review=o.gt_review, codex=o.codex_subagents,
            )
        state = model.State(db)
        if cmd in ("status", "brief"):
            return guidance.status(db, state, brief=cmd == "brief")
        if cmd == "history":
            return [guidance.report(r) for r in state.runs.values()]
        if cmd == "backup":
            return db.backup(o.target.resolve())
        if cmd in ("upgrade", "adopt"):
            from n2s_rsi import adoption, protocol

            framework = controller.preflight()
            if cmd == "adopt":
                receipt = adoption.transition(db, state, framework, o)
            else:
                receipt = protocol.transition(db, state, framework, o.from_tip, o.backup, o.seed_history,
                                              retry_api=o.retry_api, gt_review=o.gt_review,
                                              codex=o.codex_subagents, judge_source=o.judge_source)
            versioning.sync(db, state)
            project(db, state)
            dashboard.snapshot(db, state)
            return dict(**guidance.status(db, state), backup=receipt)
        if cmd not in ("init", "stop"):
            controller.preflight()
            state.compatible()
        if cmd in ("judge-draft", "judge-check"):
            from n2s_rsi import judge_lab

            if cmd == "judge-draft":
                check(not o.out.resolve().is_relative_to(home), "keep draft outside the formal laboratory")
                return judge_lab.template(state, o.out, from_round=o.from_round)
            return judge_lab.preview(db, state, o.proposal, diagnose=o.diagnose)
        if cmd == "sync":
            check(state.init.get("tracking"), "this lab was initialized without remote tracking")
            result = versioning.sync(db, state, force_check=True)
            project(db, state)
            dashboard.snapshot(db, state)
            return result
        if cmd == "tidy":
            return dict(
                **reading.tidy(db, state), resources=storage.resources(home, state.policy["limits"])
            )
        if cmd == "verify":
            return controller.verify_all(db, state, deep=o.deep)
        if cmd == "check-web":
            from n2s_rsi import web

            return web.quick(db, state, o.round)
        if cmd == "compare":
            return dashboard.compare(db, state, o.round, o.cases)
        if cmd == "gt-review":
            from n2s_rsi import gt_review

            check(not storage.resources(home, state.policy["limits"])["risks"], "insufficient resources")
            return gt_review.prepare(db, state, o.cases, o.metric, o.issue)
        if cmd == "start":
            check(
                not storage.resources(home, state.policy["limits"])["risks"],
                "insufficient resources",
            )
            controller.begin(
                db,
                state,
                o.axis,
                o.scope,
                o.hypothesis,
                revision=o.revision,
                staged=o.commit_staged,
                proposal=o.proposal,
                cases=o.cases,
                pairs=o.pairs,
                target=o.target,
                focus=o.focus,
                gt_notes=o.gt_notes,
                reader_mode=o.reader_mode,
            )
        elif cmd == "confirm":
            check(not storage.resources(home, state.policy["limits"])["risks"], "insufficient resources")
            controller.confirm(db, state, o.round, reader_mode=o.reader_mode)
        elif cmd == "expand":
            check(
                not storage.resources(home, state.policy["limits"])["risks"],
                "insufficient resources",
            )
            controller.expand(db, state, o.round, pairs=o.pairs, reader_mode=o.reader_mode)
        elif cmd == "codex-dispatch":
            from n2s_rsi import codex_readers

            result = codex_readers.dispatch(db, state, o.round, replace=o.replace_unfinished)
            project(db, state)
            dashboard.snapshot(db, state)
            return result
        elif cmd == "readers":
            from n2s_rsi import readers

            try:
                result = readers.run(
                    db, state, o.round, o.allow_requests, retry=o.retry, minutes=o.minutes
                )
            finally:
                if o.allow_requests:
                    if not state.active:
                        versioning.sync(db, state)
                    project(db, state)
                    dashboard.snapshot(db, state)
            return dict(**result, next=guidance.advice(db, state), remote=versioning.status(db, state))
        elif cmd == "calibrate":
            from n2s_rsi import calibration

            check(o.file.stat().st_size <= 1024 * 1024, "oversized calibration")
            calibration.submit(db, state, read(o.file))
        elif cmd == "submit":
            check(o.file.stat().st_size <= 1024 * 1024, "oversized ballot")
            reading.submit(db, state, read(o.file), o.kind, o.reader)
            step(db, state, o)
        elif cmd in ("run", "resume"):
            step(db, state, o)
        elif cmd == "stop":
            check(state.active, "no active trial")
            trial = state.active
            state.write(db, "close", outcome="stopped", reasons=[model.explain(o.reason)])
            if trial.get("codex_wave"):
                from n2s_rsi import codex_packets

                codex_packets.cleanup(db.home, trial["codex_wave"])
            controller.request_path(home, trial).unlink(missing_ok=True)
        elif cmd == "rollback":
            state.rollback(db, o.reason)
        elif cmd == "report" and not state.api_only and state.active and state.active["phase"] == "reading":
            reading.expose(db, state.active)
        if cmd != "report":
            versioning.sync(db, state)
        project(db, state)
        dashboard.snapshot(db, state)
        return guidance.status(db, state)


def main(args=None):
    o = parser().parse_args(args)
    try:
        result = execute(o)
    except KeyboardInterrupt:
        print(
            "Interrupted. Use status then run to resume the last durable checkpoint.",
            file=sys.stderr,
        )
        return 130
    except (
        OSError,
        ValueError,
        KeyError,
        TypeError,
        RuntimeError,
        sqlite3.Error,
        subprocess.SubprocessError,
        zlib.error,
    ) as exc:
        sys.stderr.buffer.write(packed(dict(error=str(exc), type=type(exc).__name__)) + b"\n")
        return 2
    sys.stdout.buffer.write(packed(result) + b"\n")
    return 3 if o.command == "sync" and (result["error"] or result["pending"]) else 0


if __name__ == "__main__":
    raise SystemExit(main())
