# 共享电源轨与信号通道规划

默认流程在布局、寻路、选图时考虑供电边界。正式出图时仍使用原有电源轨规划器连接同网引脚。网页 B 和生成器使用同一个入选结果。

## 怎样减少外围绕线

1. **布局时留路。** 两条独立信号都从同一侧接入远处的功能块时，尝试移动整个功能块。只有跨区总跨度缩短且最繁忙的断面不增加跨线需求，才把这个顺序交给原布局器比较。无源模块选位置时同时考虑相对的真实出口和中间的障碍。
2. **从真实接点确定边界。** 正供电最高出线点给出上界。下界优先取最低 VSS 或 VEE 出线点，缺少负供电时用地。只有一侧供电时只约束该侧。若某网络的端子本身伸出边界，按这些端子扩大该网的可用范围。带转弯的供电引线使用末端接点，固定整条引线，不再尝试扩距。无可信边界或不适用的网格均跳过通道规划。
3. **从端子生成线路。** 常规寻路考虑同层出线与供电入口之间的局部通道。原始方案有明显外围绕行时，候选 2、3、4 可以用另一组轨道和网络顺序独立构造连接树。长距离走在电源轨外、绕到左右两端、远离端点范围，都会增加代价。绕行仍可用于避障。必要时允许将相邻两行间距加大至多 5 倍交叉净区（默认 60），保持行列顺序、朝向和无源模块内部几何。存在固定器件时跳过扩距。
4. **先保布局，再选线路。** 原路线和备选路线分别经过安全缩线。布局之间按原规则比较，同一布局内再比较线长、折角、交叉、轨外距离及供电通道占用。允许用分散的交叉换取明显缩短，邻近交叉对数不能增加。若将大圈转移到另一侧或另一条信号网上，方案会被拒绝。发布前复验电气、几何和文字归属。试案超时或不合格时，原合法方案仍可入选。
5. **限制额外开销。** 新增的连接树搜索限时 0.9 秒。候选 4 的通道比较共享 1 秒，候选 2、3 在常规尝试之后分别最多分配 1.15 秒生成备选。均受原请求总预算与导出预留限制。完整复验和文件读写另计。

同一信号的多个相邻端口分摊离开通道的代价。仅在同时消除上下和左右两类绕行、节省至少五分之一线长、折角不增且每处新增交叉节省至少两倍交叉代价时，允许跨越多条竖直支路的内部干线使用更宽的交叉预算。仍需通过整图的交叉密度、局部绕行和几何检查。

生成新图时，搜索器和独立验收同时检查 VDD、VEE 横杠和竖线的笔画，允许导线经过符号四周的空白。VSS 的接点在独立绘图和网页中相同，网页可用向下的电源横杠。规划时给最小可显示横杠留位，尺寸与网页 `fitSupplyInk` 一致。旧布局按保存的 `protect_supply_caps` 恢复，缺省为关闭。

## 哪些电源可以共轨

1. 仅在同一个真实网络内处理。正电源符号要求引脚向上出线。下方共享只接受向下出线、由引擎识别为地形符号的显式 `VSS` 或 `VSS!`。VEE、GND、0 保持各自的网络与标记。名称相似或使用相同符号都不能作为并网依据。
2. 按供电网、出线方向和横坐标找至少两个可直达同一条水平线的接点，允许接点高度不同。遇到器件、信号、文字或过大空隙就分段。先试长轨，再试局部段，剩余引脚保留单独标记。侧向出线和已带自定义 `power_connections` 的布局保留原接法。
3. 每条分支都从原供电引脚出发，实际接到共享线和真实的符号引脚上。检查每个端子的归属与连通、引脚出口、线间距、节点净区、文字和标记。供电合并不能增加信号交叉，也不重排器件。网页 B 回填使用同一份供电几何并复核原生工程的连接。
4. 共享规划在有限的轨道、接点与时间预算内进行。拥挤处校验符号实际笔画，必要时缩短下方标记的伸出部分，保持电气接点与引线不动。无安全位置时保留已验收的状态。

## 怎么用

独立额外视图 `--power-rails` **默认关闭**。但默认正式图已经在内部调用共享电源轨规划，不需要加此开关；只关正式图中的合并用 `--formal-power-rails off`。下列开关用于在原有成品之外再生成独立共享电源版：

```powershell
Set-Location engines/netlist2schematic
python .\run_flow.py .\examples\7.cir --power-rails auto
```

输出顺序是：原布局、SA、布线、恢复及安全缩线全部结束，原JSON和两种SVG保存成功，然后才运行插件。额外文件位于本次输出目录的 `power-rails/<输入与策略指纹>/`，包含彩色SVG、黑白SVG和记录JSON。插件失败不会影响原来的成功结果。

对已有合法JSON操作，可以完全跳过布局、A*和缩线：

```powershell
python -m netlist2schematic.plugins.power_rails.power_rails `
  --placement .\output\7\7-placement.json --out-dir .\output\power-rails\7

# 用上一步打印的JSON路径代替“共享记录.json”；只复验和重绘，不重新选位置
python -m netlist2schematic.plugins.power_rails.power_rails `
  --redraw 共享记录.json --out-dir .\output\power-rails\7-redraw
```

`--net-labels auto` 与这个开关可以一起使用，但分别基于完整成品生成两个独立展示版本，第一版不把两种展示变换叠在同一张图里。

### 单独回退策略

默认使用 `COMMON_RAILS=project`、`PORT_SPAN=nearby`、`INTERIOR_ROUTING=channels`、`SIGNAL_CORRIDOR=off`。`--formal-power-rails off` 只关闭正式图的电源合并。以下命令可在当前 PowerShell 会话中复现上一版默认策略。

```powershell
$env:NETLIST2SCHEMATIC_RSI_PORT_SPAN = 'off'
$env:NETLIST2SCHEMATIC_RSI_INTERIOR_ROUTING = 'off'
$env:NETLIST2SCHEMATIC_RSI_SIGNAL_CORRIDOR = 'interior'
```

将最后一项也设为 `off` 可对照旧版未经末尾重接的布线。清除上述变量后恢复默认策略。独立重绘不会因当前默认值变化重新选轨道。

## 文件与指标

- `netlist2schematic/plugins/organization/port_span.py` 按真实接口提出功能块顺序。
- `netlist2schematic/routing/` 中的 `interior.py`、`channel_search.py` 和 `channel_window.py` 计算信号通道、生成独立连接树及评估可用行间距。
- `netlist2schematic/flow/route_family.py` 比较同一布局的不同线路。`candidate_pipeline.route_generation.proposals` 记录尝试、轨外代价及拒绝或采用原因。请以 `accepted` 和成品线路核对实际采用的结果。
- `netlist2schematic/flow/finish_corridor.py` 与 `netlist2schematic/routing/supply_corridor.py` 保留旧版选图后重接与历史结果复验能力。
- `netlist2schematic/plugins/power_rails/common_rails.py` 用实际坐标寻找上、下电源轨。
- `tools/measure_supply_corridor.py` 从成品坐标独立测量供电分组和轨外绕行。
  `length`、`depth` 保留整段轨外连通区域的长度与最大伸出距离。
  `through_length`、`through_depth` 则从轨外树上逐层剔除没有返回边界的末端支线，
  只度量连接各出入口的部分。两项统计均不改变生成结果。

- `netlist2schematic/plugins/power_rails/rail_core.py`：通用分组、线路构造和独立几何／连接复验。
- `netlist2schematic/plugins/power_rails/power_rails.py`：保存结果读取、输入指纹、独立输出和重绘。
- `run_flow.py` 对应包内入口：只在原图成功保存后调用可选插件，默认绕过。
- `sa_render.py`：增加可选文字位置输入；原调用不传入时行为保持。
- `tools/compare_power_rails.py`：对保存结果生成GT／原图／共享版对照，不跑SA或A*。

共享记录内保留原布局和完整信号线路快照、根网表及include哈希、实际符号资源哈希、分组端子、真实标记接点、共享线路及文字位置。独立重绘重新验证依赖和几何；删线、错网、错标、悬空标记或输入变化会被拒绝。

电源合并不改写已完成的信号线路及质量分。共享版单独统计标记前后数量、合并组、实际供电线长、耗时和跳过原因；增加一条真实的共享横线通常会增加可见供电线长，不能宣传成信号布线优化。

额外SVG采用干净的文字标注，省去原分析图中的结构框和指标标题；比较器件和信号几何时应以实际坐标为准。

## 旧版仅合并局部 VDD 时的历史对照

`output/power-rail-comparison/index.html` 保存六份已有合法结果的GT／原图／共享版对照。四份发生合并，共减少八个标记：

对照页中的SVG图片直接内嵌在HTML内，仍保持矢量清晰度，点击可放大；单独复制HTML即可查看，不依赖原图片路径。`tools/compare_power_rails.py` 后续生成的对照页也使用这种方式。

完整test_data2对照位于 `output/test-data2-power-rails/index.html`：21组、63张图片全部内嵌，14张成功合并、7张保留原标记，共减少25个标记。

| 样例 | 全部供电标记，前→后 | 合并组数 |
|---|---:|---:|
| 两级Miller补偿运放（c27） | 7→5 | 1 |
| BiCMOS（c28） | 5→3 | 1 |
| 折叠共源共栅（c33） | 6→6 | 0 |
| folded（c38） | 7→4 | 1 |
| 带噪声分析的折叠运放（c45） | 5→4 | 1 |
| StrongARM（c46） | 7→7 | 0 |

未合并的两份被现有信号线的接触、交叉净区或间距挡住，保留独立标记。虽然StrongARM的GT适合共用顶端横线，当前生成布局并不一定留有同样的通道；本插件不为模仿GT而改布局。

首批六图的后处理总用时约4秒，不含此前布局布线。原输入JSON保持不变；两种额外SVG使用同一份复验后的电源线路。

主项目完整回归2306项通过；之后补充的旧式网表路径恢复、资源指纹和主flow成功挂接检查也通过。测试日志位于 `output/power-rail-comparison/tests.log`。对照工具还逐张比较原图与两种新SVG的信号几何、器件平移坐标，确认没有因后处理改线或挪动器件。
