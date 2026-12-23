# Netlist2Schematic 可读性裁判 R3.1

用于同一电路选图、比较生成算法和研究裁判自身。工具只读网表和出图结果，默认生成器、Auto-Canvas 和生产选图器都不导入它。

**已验证的用途是给出建议、列明证据、定位误判。** 它可以直接参与双循环的实验，尚不足以独自决定一个版本是否发布。100 道随机候选题中，两轮视觉判断给出了 74 个一致方向。裁判谨慎表态 34 次，其中 29 次一致，另 40 题留待复核。跨版本实验还观察到自动判定的净胜方向与看图结论相反。[方法与证据](METHOD.md) 分开列出准确程度、覆盖率和适用场景。

## 从这里验收

本次实验的离线交付目录为 `D:\gongzuo\output\n2s-judge-r3-20261221`。先打开 `index.html`，看 X008 的正确判断，再看 X098 的误判。逐图页可按试验和结果筛选。该页本身包含图片，复制这一个文件就能阅读。评分和复验还需要实验包及独立的代码工作树。

在本机 PowerShell 中执行以下命令。每次把 JSON 输出到新路径，已有文件会受到保护。

```powershell
Set-Location -LiteralPath 'D:\gongzuo\output\n2s-judge-r3-20261221'
$py = 'D:\gongzuo\.venv\Scripts\python.exe'
& $py -B .\r3.py verify
& $py -B .\r3.py pool X008
& $py -B .\r3.py compare .\demo\inputs\X008.cir .\demo\baseline\X008 .\demo\new\X008 --strict
```

- `verify` 检查评分器、留存输入、候选库、图对和实验记录的指纹，重算 GT 统计、历史对比、盲评统计、选图示例和四例演练。返回 `verified=true` 表示封存结果可重放。它不重新运行所有生成算法。
- `pool` 只在草图中排序，再检查建议图和原成品。X008 从序号 0 到 1，`applied_to_engine=false`。`rank` 是统一生成器内部从 0 起的序号，与旧版的候选 1、2、3 无关。
- `score 原网表.cir 出图目录 --detail` 给出单图分项、机会数、风险和证据。`compare` 还报告方向、分差贡献和保留意见的理由。只拿一张任意 SVG 无法复验原始连接。
- `demo/new` 是当时真实候选的副本，选来展示判断流程。不能据此声称新生成算法取得四胜。`lab/live-repeat.json` 记录另外四次真实默认生成的同版本对照。

## 循环一　固定裁判改生成器

1. 固定网表、种子、迭代数、预算和渲染规则。`lab/pin352.json` 是常规回归清单。`lab/pin250.json` 是已有候选或跨版本图对复核的补充拓扑族。`lab/reserve49.json` 未进入这一轮两批视觉题，已做过基础观测，含一个基线失败。它和前 250 例合起来才是 `lab/pin299.json`，切勿重复计数。
2. 先小样本验证读写。用下面的命令建一个新实验。替换 `$engineB` 和 `$tag`，使用另一个工作树中待测的算法。用于评分的解释器和工作树保持原样。比较耗时时两侧还应同机交错重跑，单独测量相同的进程范围。
3. 再跑完整清单。运行后查看 `new_failures`、`results.results`、`results.review_queue`、`results.by_size` 和每例 `comparison.reasons`。先处理出图失败、不可比、硬约束问题。再检查明确退步、裁判弃权和随机抽样的改善。不能只比较裁判愿意表态的样本。

```powershell
& $py -B .\r3.py freeze --lot field --only X005 X008 X098 X174 --out next\pin.json
& $py -B .\r3.py inputs next\pin.json next\inputs
$engineB = 'D:\another-worktree\engines\netlist2schematic'
$tag = 'replace-with-tested-commit'
$env:PYTHONHASHSEED = '0'
$rows = (Get-Content -Raw -Encoding utf8 next\inputs\settings.json | ConvertFrom-Json).data
foreach ($item in $rows) {
    $dest = Join-Path (Get-Location) ("next\outputs\" + $item.id)
    $src = Join-Path (Get-Location) ("next\inputs\" + $item.file)
    $opts = @($src, '--out-dir', $dest, '--seed', $item.seed, '--iterations', $item.iterations,
              '--quality-seconds', $item.normal, '--time-seconds', $item.limit)
    if ($item.source_cell) { $opts += @('--cell', $item.source_cell) }
    & $py -B (Join-Path $engineB 'run_flow.py') @opts
    if ($LASTEXITCODE -ne 0) { Write-Warning ("生成失败，保留记录 " + $item.id) }
}
& $py -B .\r3.py algorithm-loop next\pin.json next\outputs --revision $tag --out next\round.json
```

`algorithm-loop` 的退出码 0 表示完成配对或找回了失败结果，3 表示报告中还有未配对项，2 表示执行或证据错误。即使返回 0 也不代表质量通过。历史对照可直接用 `history historic --summary` 和 `history crossover --summary` 重算。

**新网表也能用**。`freeze --cases cases.json --out pin.json` 接受 `{"baseline":"旧版提交","cases":[{"id":"p1","source":"amp.cir","base":"base/p1"}]}`。路径相对 cases.json。基线和新版都用实际出图目录，每个 ID 一个子目录。保留输入及本地依赖，直接给新生成器原网表。`inputs` 只导出内置试验集。目录支持路径仍然有效且指向本目录的 `flow-result.json`，也可直接放 `layout.json`、`view.svg`、`formal.json` 三件套。单图和双图还支持按上述顺序显式给出三个文件。

## 循环二　固定图对改裁判

1. 用 `judge-loop` 在相同图对上重试一项改动。默认裁判的权重、观察器和阈值均有指纹。每次创建新名字，禁止原地改分。`r30` 和 `r32` 是已有对照，后者未晋级。
2. 用 `bias` 看相同题、相同出手机会数、弃权组和整体方向。把多答一道和答对一道分开。保留旧题回放时的错误记录。
3. 先冻结预测再看新图，答卷与裁判独立产生。相同的题换边重复、相同图检查、平局及意见不一均保留。答题人只能看自己的 HTML 或匿名像素。不给题号映射、分数、GT 或布局来源。
4. 用 `resolve` 记录新证据。下次改规则时用 `revisit` 在原题复测，结果恒标记为已见。任何解封过的图对都只能用于回放，需要下一批未调参的拓扑族检验泛化。

```powershell
& $py -B .\r3.py judge-loop r32 --out next\r32.json
& $py -B .\r3.py bias --proposal r32 --out next\coverage.json
'{"version":"local-01","deadband":1.60}' | Set-Content -Encoding ascii next\trial.json
& $py -B .\r3.py judge-loop next\trial.json --detail --out next\replay.json
```

有不同且合格的成品图对时再执行以下步骤。封存指纹应在看图之前另存。出题按拓扑族抽样，次序独立于分数。将 `A.html` 与 `B.html` 分给两个相互隔离的读图过程。可使用两个不看评分和对方答案的 AI 读图上下文，用户无需参与。此工具不自动请求远程服务。历史人工、AI 和软件测试答卷一律分开。

```powershell
$packet = & $py -B .\r3.py blind next\pin.json next\outputs next\round.json next\deck --proposal next\trial.json --out next\key.json | ConvertFrom-Json
& $py -B .\r3.py sheet next\deck\A.html --start 1 --rows 3 --png next\q1.png
# 取得两份独立答卷后再解封。保留下面返回的答卷文件指纹。
$receipt = & $py -B .\r3.py resolve next\deck next\A.json next\B.json --seal $packet.fingerprint --kind AI --out next\resolved.json | ConvertFrom-Json
& $py -B .\r3.py revisit next\deck next\resolved.json --fingerprint $receipt.fingerprint --proposal r30 --out next\seen.json
```

`sheet` 每次最多输出 3 题。省略 `--png` 可直接消费内存中的图片。表单下载的 JSON 已符合约定。非交互读图应按 `{"reader":"A","formHash":"来自该卷","answers":{"A001":{"vote":"L","reason":"主列连续"}}}` 回传整卷。`L/R/T/U` 分别表示左、右、相当、无法判断。仅一份答卷会告警。测试用答卷必须用 `--kind fixture`。

**晋级条件**。固定旧题检查退化，在新题上检查盲评一致、有效覆盖率、平局误判、分组偏差、整体胜负方向和额外耗时。对照旧规则和简单基线，逐个复查误判。不能通过多弃权或反复调整同一验证集来晋级。所有结果保留 `release=false` 或等价字段，由独立版本操作决定是否升级。

## 复现与空间

- 本机启动器位于交付目录，使用独立工作树 `D:\gongzuo\.cache\n2s-judge3`。若迁移，设置 `N2S_LAB_ENGINE` 指向含本工具的 `engines\netlist2schematic`。也可把这个引擎目录和它的 `tools` 加入 `PYTHONPATH` 后使用 `python -B -m n2s_judge --study <交付目录> verify`。
- 使用 Python 3.12 和引擎依赖。`sheet` 和浏览器测试另需 Node、Playwright 及本机浏览器，离线对照页不需要安装依赖。实验档案只在本机保留。`runtime` 固定旧测量器和分位数，摘除它会妨碍复算。只保留分支代码无法还原图对。
- 从仓库根目录把 `JUDGE_DIR` 指向实验包，设置上述 `PYTHONPATH`，运行 `python -B -m unittest discover -s engines/netlist2schematic/tools/n2s_judge/tests -q`。`tests/check_atlas.cjs` 可用本机 Node 检查交付页。`locks` 保存代码、输入、答卷和交付指纹。不同算法的开发工作树应与冻结评分器隔离。
- 文件输出只写新路径。实验结束优先清理临时栅格图和已复核的临时重跑目录。保留原始输入、版本、试题封存、答卷、正式成品与报告。不要清空 `pools`、`transfer`、`runtime` 或 `lab`。

首轮设计见 [EXPERIMENT.md](EXPERIMENT.md)，修订取舍见 [ITERATIONS.md](ITERATIONS.md)，新增拓扑族的方案见 [DECISION31.md](DECISION31.md) 和 [TRANSFER.md](TRANSFER.md)，跨版本测试见 [CROSSOVER.md](CROSSOVER.md)。
