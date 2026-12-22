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

缺少入口或数据库时先找现有研究目录与备份，不能为恢复任务初始化空库。新机器的搭建步骤和完整规范在 `framework/engines/netlist2schematic/tools/n2s_rsi/README.md`。流转以程序返回的 `next` 为准，不能通过编辑看板、配置、SQLite、历史输出或图对改变判定。

## 继续迭代

1. 读 `brief`、`research/memory/experience.md` 和 `research/memory/rejected.md`，确认当前研究算法提交、裁判、时间和剩余空间。以用户最新边界为准。已有实验先完成，不能开展平行替换。
2. `run` 继续未完成工作。只有用户要求继续且暂停原因已解除时用 `resume`。`--max-cases N` 在电路之间暂停，`--minutes M` 是软上限。临近硬截止时预留一张图的最大时限及复核时间。退出码非零先找原因。`pause` 可由另一个终端请求。停止整轮才用 `stop --reason "具体原因"`。不得因结果不利而中断后重抽。
3. `design-algorithm` 和 `diagnose-failures` 先用 `& $rsi compare --cases X001 X002` 查看程序实际建议的图号，用浏览器或截图实际读图。每轮一个通用假设。先考虑功能分区、有源骨架、接入关系、导线追踪以及可读的稀疏交叉。只在用户授权的引擎范围内开发，从 `current.algorithm.commit` 开独立工作树与分支，遵守项目 AGENTS.md。不要动 framework、旧实验、主工作区、网页或算法 A。提交源码及针对性测试，只执行可信本地提交。不能按样例名称、器件号、网名特调或让生成器读取 GT 和历史结果。
4. `design-judge` 先核查错误方向、选择性弃权、工程师历史偏好及判错例。固定图和生成器，写一份全新版本的规则 JSON 到研究目录外，例如 `proposals/`。改一项可解释规则，保留直接对照。不要见到确认集后回头调权重新宣称这批数据独立。
5. 每个新提案先登记试跑，再 `run`。示例中的提交、假设和文件换成实际值，避免在 CMD 参数中使用 shell 元字符。
   - `& $rsi start algorithm --revision <本地提交> --hypothesis "改动及其可检验预期"`
   - `& $rsi start judge --proposal <新规则JSON> --hypothesis "如何改善误判或覆盖"`
   - 当 `next.action` 为 `full-trial` 时，执行 `& $rsi expand R0003`，替换为 `next.pilot` 给出的轮次，再执行 `run`。程序复用原提案。正式算法轮覆盖全部已登记电路。裁判轮先复测固定历史图对，通过再盲评新族。数据不足就补充合法同参新图对，不能降低门槛。不得强制晋级。
6. `blind-read` 按下文处理。结论由程序从已密封的证据计算。使用 `verify --deep` 复核成品，`history` 查历史，`compare --round R0001 --cases X001` 复看已结束算法轮。核对退步例及不确定结论。根据 `next` 开展下一轮，尊重本次任务时限和授权，没有明确持续要求时完成一个研究周期再总结。不要把例行自检、试跑或代理盲评说成算法已经提升。
7. 已通过的只更新研究基线。`rollback --reason "原因"` 按后进先出恢复研究指针，保留全部记录。只在需要且有授权时用。未经明确授权不发布、不推送、不合入 main。不要新建定时任务。

## 独立读图

两份问卷只发给两个彼此隔离且未看过该轮结果的读图者。可在权限允许时使用独立无上下文的视觉代理。仅给各自的一份 HTML 和本节读图规则，禁止提供指标、密钥、方法名、历史偏好、其他答卷或期望结果。禁止同一上下文假装两人。无法隔离时保存等待状态，明确还缺什么。

独立读图者只用 `& $rsi sheet <表单文件> --start 1 --rows 2 --out <新PNG路径>` 查看像素和题号，逐页覆盖全部问题，必要时单行放大。不得读取工作库、HTML 源码、图形哈希、题目映射或预测。先看主结构与对应关系，再追踪信号、附件和标签。可接受少量清楚的交叉换明显缩短，不凭单个折角或固定画风决定。L 选左，R 选右，T 相当，U 无法判断。

表单可直接下载 JSON。视觉代理可用每页输出的 reader、formHash 和实际意见写 `{"reader":"A","formHash":"...","answers":{"A001":{"vote":"L","reason":"具体观察"}}}`。只在本地临时目录生成读图文件，确认入库再清理自己的临时文件。由协调者执行 `& $rsi submit <答卷JSON> --kind AI --reader <不同会话ID>`。真人用 human，程序测试用 fixture。不得将 AI 结果写成人类偏好。两份后核对最终状态，报告基线、样本、证据、失败、结论和看板路径。
