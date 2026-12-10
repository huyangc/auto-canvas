# 第四轮进度与版本记录

基线：`3cc6b6b7`；分支：`N2Simprove-by-zsh-20261210`。本轮仍在进行，未合入 main。

## 评价口径修正

新增 `tools/rsi_comparison.py` 与 `tools/rsi_replay.py`。生产算法、选图规则及冻结 standard/decision 均未改动。

- 完整判断只调用原冻结 `decision.compare`，并始终传入不可变 round-zero；报告中的局部测量不能替代未知的完整结论。
- 部分证据也使用相同公式和起点容差。缺少归一化场景时只读取独立验收保存的 `wire_research`，使用固定 H=40，禁止把原生长度写入 `wire_length_h`。
- 单独展示完整结论、已测项变化、原生线路指标、未知项及需人工判断事项。SVG 相同不代表所有结构维度已测量。
- 原报告不覆盖。历史归档脚本维持原归档职责，新评价使用上述统一入口，不再使用局部脚本的二端比较容差。
- 冻结策略的测试副本只做 CRLF→LF 规范化，原始和副本哈希列于 `tests/fixtures/rsi-standard-v1/provenance.json`；运行时仍核验原标准及全部测量文件指纹，不使用测试副本替换正式标准。

针对性回归：`python -m unittest tests.test_rsi_comparison tests.test_rsi_summary -v`，13项通过。

已有100例复算（不是重新出图）：完整判定96例未知、4例相当；已测子集2例改善、2例退步、5例取舍、91例在容差内。未知阻断自动审美晋级，未增加人工批准。全部原始输入和结果保持不变。

本机复算页：`D:/auto-canvas-huyangc/.local/readability-round4-20261210/evaluation-replay/round3-full/index.html`。

```powershell
python tools/rsi_replay.py --experiment <冻结实验目录> --summary <待比较的summary.json> --round-zero <不可变起点summary.json> --out-dir <新的输出目录>
```

## 同次运行的双候选留证

评价修正提交：`f28d7af0`。

新增显式 `--capture-candidates`，在正常候选2/3流程中保存真实结果，不改变默认选图。候选经过同一份共享缩线后，再保存选择时快照；中途失败、未执行、未完成也有状态记录。候选1仍仅为既有失败后备。未传开关时不创建留证文件。

`tools/rsi_candidate_review.py` 在请求结束后复验保存线路，额外生成候选正式图；不运行SA、A*或缩线。独立导出时间与原生成时间分开。页面同时显示GT、候选2、候选3及真正交付图，保留选择策略与原始指标，不把程序排序称作人工审美判断。

```powershell
python run_flow.py <网表> --capture-candidates --out-dir <新的运行目录>
python tools/rsi_candidate_review.py --archive <运行目录>/candidates/manifest.json --flow-result <运行目录>/flow-result.json --gt <gt.svg> --out-dir <新的对照目录>
```

验证：`python -m unittest tests.test_candidate_archive tests.test_candidate_pipeline tests.test_rsi_layout_roster tests.test_flow -q`，36项通过，包括真实RC流程的开启/关闭坐标、线路、指标一致，以及禁止再次寻路的独立导出。

## 第一项实验：局部通道必须真实空闲

双候选工具提交：`7fa2b875`，同时作为本轮生成基线。三张先导图均通过独立验收；候选2/3的选择时快照与最终交付线路一致。原生指标和冻结研究指标分别保留。

修复 `bay_channels.py` 原实验：只量桥接附件与下方宿主的间距不足以证明有通道。v2 检查整个通道范围内的其他器件和标记，并通过原 `Scene.edge_check` 检查两条水平轨道的固定引线与真实引脚约束。无空闲通道即完整撤销；通道可用不代表整网已经接通，最终仍运行原A*及独立验收。

仍仅在候选3、原剩余1秒/64次收尾预算中尝试；保留原行列身份、朝向、列坐标与固定位置。未变更几何规则、SA、A*代价、候选选择或预算。默认仍关闭。

| 样例 | 原生线长 | 交叉 | 折角 | 生成时间（基线→实验，秒） |
|---|---:|---:|---:|---:|
| E023 | 2832→2486 | 5→2 | 23→23 | 14.455→13.749 |
| E057 | 2952→2952 | 2→2 | 28→28 | 16.597→16.567 |
| E055 | 2990→2990 | 4→4 | 10→10 | 37.105→36.993 |

单次耗时只描述此次请求，不据此声称有稳定速度提升。相关12项测试通过，包括改名/镜像/平移、其他器件/供电标记/固定段占道、拒绝后完整撤销，以及无A*试摆。三份已完成图均无bus；E023视觉方向已提交工程师确认，尚未取得答复。

同次双候选页位于 `D:/auto-canvas-huyangc/.local/readability-round4-20261210/bay-pilot-review/`；基线位于 `pilot-baseline-review/`。全部请求与指纹在 `runs/layout-routing-r4-base-pilot` 和 `runs/layout-routing-r4-bay-pilot`。

## 第二项实验：跨R/L网络的显示层次

局部通道修复提交：`95d9eda6`。

继续检查原单一供给R/L网络实验的识别边界：可见MOS体端不能被当作D/S，D=S时也只能将真实D/S记作无方向端；BJT的控制B端仍保持原含义。不扩大器件支持范围，不改变电气分层、网络或主列规则。相关79项测试通过，包括分叉、循环、控制端、供电边界、重命名、固定器件及既有行序保护。

对冻结100例只读拓扑筛查，仅E057有明确的唯一上游和多下游证据；其余记录不适用或歧义，不能称为生成或美观验收。初跑采用与基线相同参数、单独开启该实验：E057原生线长2952→2456，交叉2→2、折角28→23，时间16.597→14.179秒，选中候选3。E023/E055线路指标保持基线值。三例均完成独立连接/几何及正式图验收，无bus。独立双候选页位于 `network-pilot-review/`。

视觉限制：E057上下主关系更清楚，但辅助区仍横向展开，没有达到GT的整体区域组织。已提交工程师确认是否先保留局部改善；未取得答复前不擅自默认启用。

## 尚未完成

阶段验证、最终独立审查与启用判定。未知的完整评价不能由上述三项线路指标替代。
