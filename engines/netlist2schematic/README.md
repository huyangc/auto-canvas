# Netlist2Schematic

将 SPICE 网表转换为可复验的布局 JSON、彩色 SVG、黑白 SVG 和正式 SVG。默认引擎从导通关系、真实引脚与附件接入点推导布局，试走线路，再按需要调整拥挤的支路。原网表保持不变，生成过程不读取参考图。

新建结构化原理图请先读[统一生成流程](docs/unified-generation.md)。[运行指南](docs/flow-guide.md)列出参数，[文档目录](docs/README.md)还收录了历史实验和复现方式。

## 运行

在仓库根目录打开 PowerShell，使用已安装依赖的 Python。

```powershell
Set-Location .\engines\netlist2schematic
python .\run_flow.py .\examples\3.cir
# 仅定义子电路时，明确选择要画的单元
python .\run_flow.py .\examples\5.cir --cell dut
# 串行处理整个目录，完成一张即进入下一张
python .\tools\run_dataset.py .\examples --out-dir .\output\example-batch
```

第一条命令的结果在 `output/3/`：

| 文件 | 用途 |
| --- | --- |
| `3-formal.svg` | 首选正式图：就近标号、统一字体、去白圈和调试框、共享同网 VDD / VSS |
| `3-placement.json` | 位置、朝向、真实线路、指标、候选及验收记录 |
| `3-layered.svg`、`3-clean.svg` | 原生彩色分析图和黑白图，保留完整信号线路 |
| `flow-result.json` | 成品路径、正式图状态和实际耗时 |
| `formal/<指纹>/` | 正式展示方案，可独立复验及重绘 |

指定子电路时目录和文件名带单元名，例如 `output/5-dut/`。同名成功运行会更新日常结果；对照时用独立 `--out-dir`。失败不会覆盖已有成功产物。正式展示插件失败时应检查其状态，不能把旧文件当作本轮新图。

## 当前默认流程

默认使用 `unified-port-plan-v1`。每张图只建立一个求解任务。先试排支路和接入点，在同一份连接关系上评估多种走法。遇到错层、拥挤、路径不通或文字无法避让时，再继续搜索。通过原始端子、几何和成品检查后交付一份图。

```text
读网表 → 提取电流层级和局部结构 → 试排与试走线
       → 按需调整支路、附件和布线通道 → 完整复验 → 正式出图
```

默认搜索共用 120 秒主预算。修复、局部救援、扩距按需各有 30 秒上限。输入不支持或预算内无法通过验证时给出诊断，默认不会再启动编号候选或自动改画总线。网页和命令行共用引擎，网页另有任务时限。

在布局 JSON 中查 `candidate_pipeline.version` 以及 `candidate_pipeline.synthesis`。适配器仍要求数字编号，单份结果沿用编号 4。用 `--composition historical` 显式复现旧调度，用 `--composition off` 复现原成对选图。

安全缩线默认 `safe`、固定5秒、`strict`，该步骤不增加交叉；可显式使用 `--simplify-seconds auto` 或 `--route-tradeoff balanced`。选图后还有独立的[轨外绕线收回](docs/power-rails.md)，可用至多两处净增的分散交叉换取内部接线。额外网标视图和独立共享电源视图默认关闭；**正式图内部的同网 VDD / VSS 合并默认开启**，用 `--formal-power-rails off` 单独关闭。完整开关表见[运行指南](docs/flow-guide.md#默认值与可选策略)。

## 安装与已有结果

已有 Python 3.12 时：

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r .\requirements.txt
```

没有可用 Python 时可运行 `setup_python.ps1`，它准备本地 Python 和虚拟环境。主算法依赖见 `requirements.txt`；符号资源已随仓库保留，不需要启动网页服务或安装 Node.js。

```powershell
# 固定位置重新布线
.\.venv\Scripts\python.exe .\run_flow.py --reroute-placement .\output\3\3-placement.json
# 保留布局，只缩短已保存的合法线路
.\.venv\Scripts\python.exe .\run_flow.py --simplify-placement .\output\3\3-placement.json
# 只复验、重绘，不运行布局或寻路
.\.venv\Scripts\python.exe .\render-clean.py .\output\3\3-placement.json .\output\3\3-redraw.svg
```

固定位置操作不会自动套用新布局策略；要应用新的支路或无源摆法，应从原网表重新运行。支持扁平网表和显式 `--cell`，不递归展开任意 X 子电路；器件与解析边界见[网表范围](docs/flow-guide.md#支持的网表)。几何验收不代替电路功能仿真，也不等同于美观验收。

## 代码与资料

- `netlist2schematic/`：主算法、恢复、后处理及插件；根目录保留兼容入口。[文件用途](docs/project-layout.md)
- `tests/fixtures/`：必要的回归输入，不能当作历史出图清理。
- `output/`：本地成品和对照页，不随 Git 提交；文档中的历史路径可能在清理后不存在。
- `agent-rsi-demo/`、`shinka-circuit-rsi/`、`ShinkaEvolve/`：独立研究项目，不参与主 flow。它们的说明与冻结引擎单独维护。
- [正式出图](docs/formal-figures.md)、[共享电源与轨外布线](docs/power-rails.md)、[网标](docs/net-labels.md)、[单文件盲测](docs/blind-evaluation.md)：展示与交付工具。

算法测试需主动执行，不会随出图自动运行：`.\.venv\Scripts\python.exe -B -m unittest discover -s .\tests -q`。最近已记录的验证见[验证状态](docs/validation-status.md)。

符号等资源来自 [Analog Canvas](https://github.com/cascode-ai/analog-canvas)，许可证和来源见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
