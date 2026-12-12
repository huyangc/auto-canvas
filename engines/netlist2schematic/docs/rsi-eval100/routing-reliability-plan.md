# 布线与无源模块可靠性实验

分支 `N2Simprove-by-zsh-routing-20261212`，独立工作区 `D:/ac-reliability-1212`。
从 `416f7d7180a3674e90689c46e71567464cbccea4` 出发，仅修改
`engines/netlist2schematic/`。保留 #261，不合并 main，不调整原生 TypeScript 测试。

## 基线

冻结上轮 merge-v17 的 721 份引擎文件、100 例回归与 50 例补充集的输入、
GT、参数及最终实验记录。清单 `.local/n2s-reliability-20261212/frozen.json`
的 SHA-256 为 `1eadc48baa8819a917df37bdadabfce6be5f4b3d4ba2f81eefba0dbb9feaacc4`。
单进程顺序执行，每次限时 120 秒，种子 20261029，退火 20000 次，正式出图及供电合并 auto，
网标 off，保存同次候选。两个集合均已看过。诊断性重放不计入正式回归。

## 步骤与验收

1. 从失败诊断与冻结布局复现 V001、V002、V003、V004、V009、V010、V018、V050，
   分别核对插入、端口预检、逐网搜索、修复、验收及超时。先检查重复工作和误拒，
   再决定是否改变几何处理。原始连接与几何验收始终独立保留。
2. 依真实接入端口处理内部模块与端部附件，保留串并联关系、主列、行序和真实引脚对齐。
   增加正反例和回滚测试，分别提交。无图号、网名及 GT 坐标特判。
3. 在引擎目录运行 `python -m unittest discover -s tests` 及针对性重放，冻结版本后，
   分别对两个 protocol 运行 `python tools/rsi_layout_routing.py run --experiment ROOT --engine ENGINE --label LABEL --cases all --capture-candidates --production-defaults`，
   用 `tools/rsi_coupled_review.py` 校验成品。记录实际参与候选、恢复、合法性、
   时间、线长、交叉、折角和可验证的组织指标。不以候选 1 或总线替代 2/3 成功，
   不把缺失数据计为零。
4. 发布 GT、基线、同次候选 2/3 与实际选图对照。新增失败或结构损伤单列排查，
   明显视觉取舍交工程师复核。只将通过验收的策略保留为分支默认，提供独立关闭方式。
