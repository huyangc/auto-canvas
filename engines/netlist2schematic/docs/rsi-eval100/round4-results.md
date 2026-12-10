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

## 尚未完成

针对性布局/布线改进及其阶段验证。现阶段不能把评价和展示工具修正宣称为算法美观收益，也尚未启用新的算法策略。
