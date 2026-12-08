# 100 例实验复核与复现

本任务只修改 Netlist2Schematic 引擎。实验分支为 `N2Simprove-by-zsh`，生产默认行为未改变；PR 保持未合并。运行代码冻结在 `cb404033`，后续提交只加固评测工具、测试及文档。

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
