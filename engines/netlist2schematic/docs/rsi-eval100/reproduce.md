# 100 例实验复核与复现

本任务只修改 Netlist2Schematic 引擎。实验分支为 `N2Simprove-by-zsh`，生产默认行为未改变；PR 保持未合并。第一阶段运行代码冻结在 `cb404033`；用户随后授权的布局阶段冻结在 `6abbe864`，详见[布局阶段记录](layout-followup.md)。两阶段报告分别保留，不覆盖首次结果。以下先列第一阶段复核方法，再列新布局方法。

## 实验改动怎样触发

两个实验条件相互独立，缺省均为 `off`：

| 环境变量 | 开启值 | 通用触发条件 |
| --- | --- | --- |
| `NETLIST2SCHEMATIC_RSI_RECOVERY` | `keep-normal-success` | 已有正常候选完整成功，另一个正常候选失败时，跳过后者的多余恢复；两个正常候选仍比较 |
| `NETLIST2SCHEMATIC_RSI_POWER` | `directional` | 受限 MOS/BJT 或显式固定器件的竖向引脚，原供电短线与真实出口方向相反；用完整显式供电线连接同类标记 |

仅有恢复成功、不存在正常成功结果时，第一项不会取消原恢复链。第二项不旋转或移动器件，不改变几何容限，也不将未知电源、任意坏朝向或普通布线失败都视为可修复。最终仍须通过原始完整验收。

## 只复验现有成品，不重跑算法

在本任务 worktree 的 `engines/netlist2schematic` 中执行。以下路径是本次实验的实际位置；旧记录引用这些位置，请保留该工作区与实验目录。

```powershell
$rsiPython = 'D:\gongzuo\.venv\Scripts\python.exe'
$rsiExperiment = 'D:\auto-canvas-huyangc\.local\readability-rsi-eval100-20261208'
$rsiValidator = Join-Path $rsiExperiment 'baseline\engines\netlist2schematic'

foreach ($rsiLabel in @('baseline-pilot', 'final-baseline', 'final-current')) {
  & $rsiPython -X utf8 -B tools\rsi_measure.py --experiment $rsiExperiment --validator-engine $rsiValidator --label $rsiLabel
}
& $rsiPython -X utf8 -B tools\rsi_summary.py --experiment $rsiExperiment --out-dir (Join-Path $rsiExperiment 'final-report')
& $rsiPython -X utf8 -B tools\rsi_report.py --experiment $rsiExperiment --baseline baseline-pilot,final-baseline --candidate final-current --out-dir (Join-Path $rsiExperiment 'final-report\pictures')
```

复验会检查冻结请求、源文件、依赖、原生布局、正式 SVG 和评价器哈希。旧审计文件按哈希归档；不修改运行记录、网表、布局或图片。失败和超时不会因为目录里已有部分成品而改记成功。重测耗时属于研究审计，不混入原请求端到端时间。

## 新增一次明确标记的复跑

以下命令仅演示如何新增独立记录，**不是本轮最终 100 例分母的一部分**。不要删除旧目录或改写 `final-plan.json` 来替换较慢、失败或不满意的结果。

```powershell
& $rsiPython -X utf8 -B tools\rsi_experiment.py run --experiment $rsiExperiment --engine . --label manual-repeat --cases E083 --recovery-experiment keep-normal-success --power-experiment directional
```

执行器会分配新的 `attempt-XX`，以外层进程截止落实 120 秒端到端上限，提前完成即结束。基线复跑需使用冻结基线目录作为 `--engine`，并将两个实验选项都设为 `off`。保留集本轮已经用于收尾评估，不再根据它修改策略或参数。

## 证据位置与统计口径

- [实验记录](report.md)：实际改动、失败探索、验收与局限。
- [复现清单](reproducibility-index.json)：100 例与 6 例独立补充集的来源、输入/GT 哈希、划分和协议标识。图片、原始网表及完整日志留在 `.local`，不提交应用仓库。
- 实验目录中的 `final-plan.json`：首次成对请求清单；基线首批 8 例复用第一次结果，其余基线 92 例和新版 100 例各执行一次。
- `final-report/summary.json`：全部样例、分规模及开发/保留集统计。共同成功的同一集合计算速度分位数，失败花费计入总成本。
- `final-report/pictures/index.html`：GT、冻结基线、实验版；只有完整验收通过的成品展示为成功。

多目标标准和工程容差保持冻结。局部关系的测量不等于完整功能识别准确率，复杂区域、歧义附件及标注清晰度仍有未知项。图像字节相同只证明没有视觉变化；新出图成功与计时下降分别报告，不冒称整体审美提高。

## 新布局阶段

新增两个独立环境开关，生产缺省仍是 `off`：

| 环境变量 | 开启值 | 触发范围 |
| --- | --- | --- |
| `NETLIST2SCHEMATIC_RSI_BRIDGE` | `two-ended` | 双端模块原插入失败时，在原试案额度内试用端点感知姿态；不移动有源框架 |
| `NETLIST2SCHEMATIC_RSI_PARTIAL` | `known-modules` | 有源框架中只有部分无源模块识别成功时，保留这些模块；未识别器件仍参与原核心布局 |

普通 flow 不读取实验目录、历史图或 GT；这些开关只看当前拓扑、原始端口和几何。没有命中条件就保留原路径。第二项不把未识别器件算进识别覆盖率，也不新增电气连接。

完整复算已保存的本阶段统计（不运行 SA/A*）：

```powershell
& $rsiPython -X utf8 -B tools\rsi_layout_final.py summary --experiment $rsiExperiment
```

本阶段清单为 `layout-followup/final-plan.json`，同时绑定原始基线和上一阶段记录。页面输出到 `layout-followup/final-report/index.html`，100例均称为回归集；独立补充集及冻结后迁移例单列。阶段尚未跑完或验收记录过期时，汇总明确显示未完成。

需自行新增明确标记的定向复跑时，可用下列命令；该请求不会替换已冻结的最终结果：

```powershell
& $rsiPython -X utf8 -B tools\rsi_experiment.py run --experiment $rsiExperiment --engine . --label manual-layout-repeat --cases E029 --recovery-experiment keep-normal-success --power-experiment directional --bridge-experiment two-ended --partial-experiment known-modules
```

原生产基线比较仍须用冻结基线引擎；只关闭本轮两个布局开关，对应的是上一阶段策略，不等于关闭此前恢复及供电实验。

## 从3acd9b87开始的布局续轮

[续轮记录](continuation.md)保留原有四个实验配置，再增加三个独立环境开关，缺省全部关闭：

| 环境变量 | 开启值 | 作用 |
| --- | --- | --- |
| `NETLIST2SCHEMATIC_RSI_INLINE` | `capacitive-taps` | 唯一R/L主支路的两个导通端存在电容旁挂时，保留有证据的显示顺序 |
| `NETLIST2SCHEMATIC_RSI_DEFERRED` | `flexible-core` | 已识别模块照常插入；核心里未识别的多端无源器件复用已有flexible动作 |
| `NETLIST2SCHEMATIC_RSI_ISLANDS` | `separate` | 纯无源／源器件的独立信号连通组混排时，最多试两种静态分区事务 |

不重新运行算法，仅复验和重新生成续轮报告：

```powershell
& $rsiPython -X utf8 -B tools\rsi_continuation_final.py summary --experiment $rsiExperiment
```

页面位于`layout-continuation/final-report/index.html`。报告始终绑定独立冻结计划、Git运行时快照、100例首次请求、原生产版和3acd9b87参照；原100例全部已见，只作回归。四份独立反例另列，未找到独立真实正例的事实也记录在报告中。

另行明确标记的定向复跑（不会替换本轮最终100例）：

```powershell
& $rsiPython -X utf8 -B tools\rsi_experiment.py run --experiment $rsiExperiment --engine . --label manual-continuation-repeat --cases E029 --final --recovery-experiment keep-normal-success --power-experiment directional --bridge-experiment two-ended --partial-experiment known-modules --inline-experiment capacitive-taps --deferred-experiment flexible-core --islands-experiment separate
```

每个请求仍为120秒端到端上限。一般用户启动`run_flow.py`不会读取实验数据或自动启用这些环境变量；固定布局重布和独立重绘不会重新组织器件。

## 从7f5b4be7开始的无源组内协调

[本轮记录](attachment-coordination.md)保留上一轮实验设置，再增加一个缺省关闭的环境变量：`NETLIST2SCHEMATIC_RSI_PURE=source-nodes`。它仅在纯无源／独立源电路中，依据同一真实源节点及完整串并联树调整组内无源的位置、朝向；源和其他独立组不移动。有源混合电路、多源或浮动源歧义继续走原路径。

对已交付的最终100例，只复验和汇总，不重新生成算法图：

```powershell
& $rsiPython -X utf8 -B tools\rsi_attachment_final.py verify --experiment $rsiExperiment
& $rsiPython -X utf8 -B tools\rsi_attachment_final.py report --experiment $rsiExperiment
```

页面为`attachment-coordination-20261209/final-report/index.html`；计划和源码指纹由[独立冻结记录](attachment-freeze.json)绑定。已发布结果的`run`入口也只复验：证据丢失或变化时拒绝，不自动重跑或重新审计。确需重复实验时必须使用独立标签，不能替换第一次请求。

另行定向运行的示例（每张120秒，使用新标签）：

```powershell
& $rsiPython -X utf8 -B tools\rsi_experiment.py run --experiment $rsiExperiment --engine . --label manual-passive-group-repeat --cases E094 --final --recovery-experiment keep-normal-success --power-experiment directional --bridge-experiment two-ended --partial-experiment known-modules --inline-experiment capacitive-taps --deferred-experiment flexible-core --islands-experiment separate --pure-experiment source-nodes
```

E094仅是复现命令的样例编号；运行时代码不读取该编号、GT或旧图。若只对比本轮组内策略，上一轮一侧保留其余七个开关、去掉`--pure-experiment`。全部关闭才是普通生产默认行为。
