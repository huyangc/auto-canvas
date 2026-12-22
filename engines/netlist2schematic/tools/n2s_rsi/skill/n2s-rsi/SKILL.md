---
name: n2s-rsi
description: "在本机继续 Auto-Canvas 的 Netlist2Schematic 双循环研究。用户说继续 RSI、接着改进原理图算法、校准 R3 裁判、暂停或恢复双循环、查看原理图研究进度或处理盲评时使用。区分咨询、读图与授权实验，按登记证据续跑，避免每次重新设计流程。"
---

# 原理图双循环

先明确用户要查看、讨论、继续、暂停，还是作为独立读图者答题。只询问进度时只读。只负责盲评时直接执行下文的独立读图步骤。不要先打开总报告。

## 入口

在 PowerShell 设置 `$root` 为环境变量 `N2S_RSI_ROOT` 指向的目录，未设置时本机路径为 `D:\auto-canvas-huyangc\.local\n2s-rsi`。使用以下命令，工作目录不限。

```powershell
$root = if ($env:N2S_RSI_ROOT) { $env:N2S_RSI_ROOT } else { 'D:\auto-canvas-huyangc\.local\n2s-rsi' }
$rsi = Join-Path $root 'rsi.cmd'
& $rsi brief
```

缺少入口或数据库时先找现有研究目录与备份，不能为恢复任务初始化空库。新机器的搭建步骤和完整规范在 `tracked/engines/netlist2schematic/tools/n2s_rsi/README.md`。流转以程序返回的 `next` 为准，不能通过编辑看板、配置、SQLite、历史输出或图对改变判定。

入口使用 `tracked` 与 `research-tracked`。旧版 `rsi-astra.cmd`、`rsi-v2.cmd`、`rsi-v1.cmd` 保留用于核验原记录。只看进度时用 `status` 或 `brief`，本地在线页为 `http://127.0.0.1:4180/`，离线页为 `research-tracked/index.html`。用户要求开启时用 `serve`，Windows 后台启动需隐藏窗口。关闭用 `serve --stop`。看板随实验状态发布更新，没有五秒刷新或自动实验任务。

## 继续迭代

1. 读 `brief`、`research-tracked/memory/experience.md` 和 `research-tracked/memory/rejected.md`，确认当前研究算法提交、裁判、时间和剩余空间。以用户最新边界为准。已有实验先完成，不能开展平行替换。
2. `run` 继续未完成工作。只有用户要求继续且暂停原因已解除时用 `resume`。`--max-cases N` 在电路之间暂停，`--minutes M` 是软上限。临近硬截止时预留一张图的最大时限及复核时间。退出码非零先找原因。`pause` 可由另一个终端请求。停止整轮才用 `stop --reason "具体原因"`。不得因结果不利而中断后重抽。
3. `design-algorithm` 和 `diagnose-failures` 先用 `& $rsi compare --cases X001 X002` 查看程序实际建议的图号，用浏览器或截图实际读图。每轮一个通用假设。先考虑功能分区、有源骨架、接入关系、导线追踪以及可读的稀疏交叉。只在用户授权的引擎范围内开发，从 `current.algorithm.commit` 开独立工作树与分支，遵守项目 AGENTS.md。不要动 tracked、astra、v2、framework、旧实验、主工作区、网页或算法 A。提交源码及针对性测试，只执行可信本地提交。不能按样例名称、器件号、网名特调或让生成器读取 GT 和历史结果。
4. `design-judge` 先核查错误方向、选择性弃权、工程师历史偏好及判错例。固定图和生成器，写一份全新版本的规则 JSON 到研究目录外，例如 `proposals/`。改一项可解释规则，保留直接对照。不要见到确认集后回头调权重新宣称这批数据独立。R3.3 在导线追踪中计供电边界外附加线长，在整体组织中计有把握的输入输出方向。无证据记未知。历史开发集 178 族净正确数相对 R3.1 为 −1，尚未晋级。后续可用 `{"version":"ports-study-01","base":"r33","trace_max":12}` 这类单项配置，独立登记、复测、确认，不改原标准。
5. 每个新提案先登记试跑，再 `run`。示例中的提交、假设和文件换成实际值，避免在 CMD 参数中使用 shell 元字符。
   - 从当前算法提交开独立 `rsi-work/<实验名>` 工作树，测试后只暂存明确授权的引擎源码和针对性测试。核对 `git diff --cached`，用 `& $rsi start algorithm --commit-staged $worktree --hypothesis "改动及其可检验预期"` 自动提交。若已有直接基于当前算法的单个提交，改用 `--revision <本地提交>`。
   - `& $rsi start judge --proposal <新规则JSON> --hypothesis "如何改善误判或覆盖"`
   - 当 `next.action` 为 `full-trial` 时，执行 `& $rsi expand R0003`，替换为 `next.pilot` 给出的轮次，再执行 `run`。程序复用原提案。正式算法轮覆盖全部已登记电路。裁判轮先复测固定历史图对，通过再盲评新族。数据不足就补充合法同参新图对，不能降低门槛。不得强制晋级。
6. `blind-read` 按下文处理。结论由程序从已密封的证据计算。使用 `verify --deep` 复核成品，`history` 查历史，`compare --round R0001 --cases X001` 复看已结束算法轮。程序一次抽检至多三张原生成品的网页回填和显示，用 `check-web` 或 `check-web --round R编号` 重放。不要逐张重新求解。抽检失败不换样本，不宣称全量网页验收。核对退步例及不确定结论。根据 `next` 开展下一轮，尊重本次任务时限和授权，没有明确持续要求时完成一个研究周期再总结。不要把例行自检、试跑或代理盲评说成算法已经提升。
7. 已通过的只更新研究基线。`rollback --reason "原因"` 按后进先出恢复研究指针，保留全部记录。只在需要且有授权时用。本机已经授权专用实验库的研究分支及标签同步。不要直接推送其他分支、创建产品 PR、合入 main 或新建定时任务。

## Git 版本管理

- 看 `status.remote`。本机正式入口要求 `enabled=true`。旧库仍可只读核查，不要为了切换版本改写、删除或重新初始化现有库。
- 已启用的研究库自动在登记、结束、人工校准和回退时归档。每个算法提案保留实际测试的提交，每个裁判提案保留版本与规则。正式晋级打独立 Git 标签，每五轮正式算法实验保留阶段报告，人工校准后补入汇总并标记版本。先导和失败不打晋级标签。
- 研究假设会公开在该仓库，不写凭据、用户信息、绝对路径、原始图像或答卷。禁止将实验目录、临时产物、评语或数据库加入 Git。
- 结束时核查 `remote.pending` 和 `remote.error`。若有欠账，在网络恢复后用 `& $rsi sync` 补推。不要重跑实验或重复调用 API。遇到分支、标签或源地址冲突时保留双方状态，禁止覆盖或强推。报告最后确认的提交、轮次和仍待同步的数量。仅咨询进度时不要运行 sync。

## 人工校准与空间

- `next.action=human-calibration` 时暂停，提供 `next.sheet` 给用户本人。每五个结束的正式算法轮触发，先导、中止、裁判轮不计。常规 10 题含两个控制题。不得用 AI、合成结果或测试夹具代替人工。收到本次完整人工答卷，执行 `& $rsi calibrate $reply` 再读 `brief`。每三轮正式算法实验或五次可靠误判建议复查裁判，只有独立验收通过才更换。
- 新一轮前读 `brief.storage`。实验目录 768 MiB、空闲内存 1536 MiB、磁盘剩余 2048 MiB 是检查点限制。遇到资源暂停先查原因。`tidy` 仅回收可以精确重建的过期盲评网页。不得手删研究包、数据库、历史 GT、实验凭据、已冻结工作树和备份。大批输出不要复制到仓库。

## 独立读图

`blind-read` 时 A、B、C 三份盲卷要隔离，最多 48 个变化电路族加各自控制题。禁止共享图号、方法身份、指标、GT、答案、过往偏好或期望结论。AI 读图属于代理证据。每次主任务的费用和数据授权单独核实，不能把之前获准的三次合成图测试沿用到正式请求。

1. 首选已配置的三份 API 盲评。A、B、C 均使用 `gpt-6.3-astra` 和 `reasoning.effort=max`，从 `status` 的 `visual_readers` 核对。旧模型授权不沿用。只用 `& $rsi credential` 检查是否配置，切勿打印、抄写、读取或传递密钥。需要更换时由操作者在终端运行 `& $rsi credential --set`。先执行 `& $rsi readers --round R编号` 获取剩余数量、状态未知题号和模型，此命令不发网络请求。每次只传一对盲化 PNG，独立请求且无历史上下文。
2. 只有用户已明确允许传输本批图片，并已授权对应 API 费用，才可执行 `& $rsi readers --round R编号 --allow-requests N --minutes M`。N 不能超过剩余授权。配额用完或状态未知时不自动重发。核对回执和费用，取得对应题号的重试授权后才可显式指定 `--retry B001`。不混用 API 和外部答卷。
3. 如选人工或独立会话，分给三名相互隔离、未看过结果的读图者。只给各自的一份 HTML 和读图规则。仅当用户或项目允许时安排独立子代理。每名读图者仅使用 `& $rsi sheet $form --start 1 --rows 2 --out $png` 查看像素和题号，逐页覆盖。不得读取实验库、HTML 源码、图形哈希、映射和预测。看主支路、成对关系、真实引脚、附件接入、标签、供电界外绕线及可信的信号走向。允许少量清楚的交叉换明显缩短。求证不了就选 U。L 选左，R 选右，T 相当。
4. 表单可导出 JSON，独立会话也可用实际题号填写 `{"reader":"A","formHash":"...","answers":{"A001":{"vote":"L","reason":"具体观察"}}}`。协调者用 `& $rsi submit $reply --kind AI --reader session-01` 导入。三名会话 ID 不同，三张全是真人时才用 human。不得冒充真人、复制同份投票或把测试标为实测。无法取得独立读图时保存等待状态。

完整命令、判定条款和离线复现方法见 `tracked/engines/netlist2schematic/tools/n2s_rsi/README.md`。每次交付说明算法与裁判版本、样本数、证据、结果、退步、未决事项和看板路径。
