# onePix 资产、单集与剧集生产 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 将已确认的通用多视图、全局/项目资产、单集短剧和多集制作方案接入真实执行链，保持现有界面和一键生成。

**Architecture:** 共享资产版本发布/采用是基础，单集配方复用其资源及现有媒体内核，剧集协调器通过原准入派发单集。工作文档、来源、预算、回执和质量证据各有唯一 owner，三个部分不建立独立运行时。

**Tech Stack:** pnpm 11 workspaces、严格 TypeScript、Zod 4、Vitest、现有 React/Electron host、受控文件发布与 FFmpeg 内核。

**Spec:** [共享素材与资产](../specs/2026-10-19-media-asset-spaces-review-design.md)、[单集闭环](../specs/2026-10-19-short-drama-single-episode-design.md)、[多集制作](../specs/2026-10-19-short-drama-series-design.md)。共享空间稿对范围、发布和生命周期的增补优先。

## Global Constraints

- 产品名称 `onePix` / `一素`，沿用原导航、布局、预览和反馈入口；不增加独立资产库或短剧工作台。
- 保留一键生成无强制审阅、计划批准后范围内连续执行，以及交互模式的既有审阅策略。
- Agent 位于确定性内核之上；Renderer 无 Node、任意 IPC、密钥、FFmpeg 或文件权限。
- JSON 任务产物为事实来源；原稿、生成媒体及旧证据保留，不运行旧内核兼容分支。
- runtime TDD；每个任务运行最小失败用例及直接回归；最终检查遵循 2026-10-21 用户更新的 AGENTS.md，按实际跨模块风险扩展，不默认运行 `pnpm verify:task`。
- 受控模型证明请求和执行正确性；真实模型样片及人工完整播放另存证据，不互相替代。

## Review Focus

1. 删除生成/发布历史或移动根目录后，已发布版本仍可核验采用；资产计划 T4/T5。
2. 锁定原稿、用户实拍图、多主体设定表不能被自动改写或重生成；单集计划 T1/T3。
3. 非整帧声音与显式时长不能丢样本或导致口型固定偏移；单集计划 T5/T7。
4. 派发、计费、发布中断及迟到结果不能重复收费或覆盖当前选择；三份计划的恢复测试。
5. 只做 E2、改措辞但状态不变、同名角色及未来事实不能扩大生产范围或泄露上下文；剧集计划 T1/T2/T6。

---

## 基线与执行顺序

2026-10-20 已运行 `git fetch origin`、`git pull --ff-only origin main`；本地和远端均为 `5a7ff146`，更新前工作区干净。该提交的 measured narration/final timing、Provider 恢复及资源编辑修复是集成基线，不重新实现，也不套用其允许 Standard 静默补时的规则到讲话视频。

计划准备时运行基线 `pnpm exec vitest run packages/domain/test/creation.test.ts packages/application/test/final-production-timing.test.ts packages/persistence/test/history-deletion.test.ts`，3 文件、50 测试通过。已核验计划本地链接、现有/拟建文件路径、任务顺序与步骤；此时没有运行代码修改，不把基线结果当作新功能或 release 验证。

按以下顺序执行完整计划；每份的 T 编号只在本文件内有意义：

1. [共享资产基础：T1–T8](2026-10-20-asset-spaces-implementation.md)。交付全局/项目版本包、受控采用、独立生命周期、迁移与有界发现。
2. [通用资产与单集闭环：T1–T10](2026-10-20-short-drama-implementation.md)。交付完整工作类型、资产准备、对白/分镜/口型/合成/评估及现有入口接线。
3. [多集制作：T1–T8](2026-10-20-series-production-implementation.md)。交付规范剧情状态、有限上下文、持久串行协调和局部修改。

前一部分完成后立即继续下一部分，不逐任务征求继续许可。纯剧集合同/状态可以先开发，但真实多集媒体执行须通过单集产品验收的启用检查。没有真实样片证据时保留不可用原因，不能把软件测试登记成真实效果通过。

## 固定实施决策

- 计划中新增的 `*InputV1`、`*RequestV1`、`*ReceiptV1`、`*Port` 在首次产出它的任务所列合同/服务文件定义并窄导出；复用已有领域类型，不复制同义合同。请求携带精确工作/计划/操作绑定，grant 由 host 解析而非模型自签。
- 创作阶段与 Pipeline 内部 step 分开。资产准备内部 steps 为 `setup_environment → plan_visuals → produce_assets → finalize`，投影到 brief/storyboard/final。短剧和剧集使用现有九个内部 step ID，按各配方投影到现有七个创作阶段；注册、runner 及阶段适用性须一起接通。
- `CreationDocumentV2` 的视频、资产准备、剧集工作共用信封；视频消费者明确接收 `VideoCreationDocumentV2`，不为资产或剧集填造时间线。
- 一次升级影响的会话/Agent/IPC/分析/质量合同显式升版。旧 V1 按原 schema/原字节核验后只读投影；不能续跑不兼容状态或重写原授权摘要。
- 资产版本包实际发布到 `<scope-root>/onepix-output/<publication-task-id>/media/<publication-task-id>/`，包内主清单名为 `asset-manifest.v1.json`。可迁移目录包另含 `asset-transfer.v1.json`；首期不新增压缩包依赖。
- 介质策略新增 `production-media-v1`：单项 JSON 1,000,000 字节；图像 16 MiB；音频 64 MiB；视频 512 MiB；PDF/DOCX 20 MiB；可迁移包最多 128 个文件、总字节不超过 2 GiB。所有值还须与所选消费者的较小上限取交集。普通 JSON 与无准入通用资源上限不放宽。
- 图像维持完整原件；大型音视频经已有有界分块能力物化。分析抽样与解码单独受限，不通过缩略图冒充完整参考输入。
- 第一阶段仅人物轮流对白、单个可见说话人口型、固定场景；对象多视图通用，物品/动物说话必须有独立能力登记。
- 首期剧集每次 1–12 集，真实样片验证 3 集；媒体子执行串行，共用资产也占用名额；不扩改普通 Batch 单活动子项合同。
- 一次单集或剧集运行默认最多 2 次本地修复、1 轮付费修复且最多 3 个重生成媒体节点；未授予付费修复时为 0。根/子双重约束，同一预算不按集数或重启增殖。

## 验收责任与状态

每项测试结果记录到执行 ledger，代码中的 capability 仅反映已接通的可调用路线。真实样片通过应用的正常准入和预算执行；没有已授权的模型配置/样片额度时先完成全部不依赖它的软件工作，再通过现有授权机制获得具体样片预算。人工“通过”只能来自绑定确切输出的用户检查记录。

| 验收集合 | 实施任务 | 交付证据 |
| --- | --- | --- |
| G1–G4、C1/C2 | 资产 T1–T3、T8 | 版本闭包、两端授权、输出/资产范围分离、隔离测试 |
| G5/G7/G11、C3 | 资产 T2/T4 | 发布故障注入、独立保留、真实历史删除回归 |
| G6/G8/G9/G14、C4/C5 | 资产 T5/T6 | 根重新绑定、完整包迁移、已有产物无生成接入 |
| G10/G12、C6/C7 | 资产 T7/T8 | 边界值、真实流式物化、有界目录和就绪投影 |
| G13、C8 | 单集 T1、剧集 T1/T2 | 原稿到分集/场次/句 ID 的映射、锁定与拆分证明 |
| A1–A5、A13–A17、R1–R3 | 单集 T1–T4/T6/T9 | 同一服务的人物/物品/场景、工作分支、真实参考与屏障 |
| A6–A8/A19、R5 | 单集 T5/T7/T8 | 实测声音、驱动静音、正式视频和最终单份对白 |
| A9/A18/A20、R4/R7 | 单集 T3/T8/T10 | 分析授权、选定 CAS、质量及人工当前性 |
| A10–A12/A21、R6 | 单集 T2/T6–T10 | 样式消费者、局部依赖、三种策略、预算/恢复 |
| M1–M4/M16 | 剧集 T1/T2/T4/T7 | 稳定身份、状态检查点、实际上下文、选定集数 |
| M5–M12/M17 | 剧集 T3–T5/T7 | 共享资产、严格父子推导、同一账本、持久协调与发布 |
| M13–M15/M18 | 剧集 T6–T8 | 局部修改、报告过期、策略和真实三集验收 |

## 完成条件

- [x] 三份计划的软件实现、定向测试和直接回归完成；外部真实样片验收仍按下项单独待验。
- [x] 新入口从现有 Agent 请求到真实注册执行、产物预览、发布和恢复可达，不能只交付 schema/工具描述。
- [x] 新鲜上下文 reviewer 审视全分支，5 项 Important 已按测试先行修复；无 Critical/单独 Minor；完整判断见最终复审记录。
- [x] 最后源码提交 `79943311` 前的最终受影响检查、严格类型和开发构建通过；执行/省略原因及分批结果见最终复审记录。
- [x] 在 `docs/quality/2026-10-20-production-capability-review.md` 汇总 A1–A21/R1–R7/M1–M18/G1–G14：代码证据、真实效果证据、限制、待建能力及依赖。
- [ ] 真实单集及三集样片有正常预算/回执和人工完整播放结论；若外部条件未具备，明确列为未完成的产品验收，不宣称整体通过。

本计划不新增自动合并或推送授权；当前请求先完成主干同步及实现，最终按用户明确的集成指令处理。

## 实施中的事实修正

最新 native `fs_guard.rs` 的 `OUTPUT_DIRECTORY_NAME` 为 `onepix-output`，当前路径为 `<root>/onepix-output/<output-owner-task-id>/media/<run-task-id>`。资产发布分配独立 owner/run 身份，故为 `<root>/onepix-output/<publication-task-id>/media/<publication-task-id>`。原设计“复用现有发布 owner”继续执行；早稿中的“生成结果”是过时的路径描述，不作为改写协议或搬移用户文件的要求。

## 计划自审记录

已对照三份 spec 的 A/R/M/G 与 C1–C8 建立上表，覆盖源到执行、来源/准入、原始回执、文件空间和生命周期，不只列模型 schema。自审补入 Pipeline step 与 UI 阶段分离、严格规划入口/Skill 注册、大媒体精确导入签名及 V2 消费者清单。实施前仍需按实际开始时的代码状态核对文件清单；若上游发生新变更，保留原数据并更新最小接口决策，不跳过受影响回归。

## 2026-10-21 用户追加：样式归入素材管理

用户明确要求样式作为素材管理子类、减少独立入口及设置。沿用原侧栏样式所在位置与内部目的地，把显示入口收拢为“素材”；页内“素材文件 / 样式”复用当前受控全局/项目文件树、原生预览、样式版本编辑及一键使用。只保留一份当前范围选择，不另建设置页、存储副本或权限 owner。素材文件仍由文件空间 owner 管理，样式内容仍由已实现的资源/样式 owner 管理，分类合并不将 JSON 文件当作可执行样式或已授权资产。

这是原已批准实现的追加范围，用户“不逐项确认、连续实施”仍适用；不增加新的设计确认关卡。最后检查两种子类切换、范围隔离、旧详情清理、侧栏顺序、样式使用与一键生成入口。最新 AGENTS.md 改为按实际跨模块风险选择最终检查；局部修改不默认触发全量任务门禁，本分支仍需在完整收尾时评估其跨模块验证范围。

## 最终软件交付

实现保留在独立分支 `codex/production-loop`，当前运行时提交 `79943311`。详见 [最终验证与完整决策](../../quality/2026-10-22-production-review-rulings.md) 和 [60 项能力矩阵](../../quality/2026-10-20-production-capability-review.md)。真实单集/三集 SDK 与人工感知验收仍待外部条件，不填作已通过；当前计划不包含自动合并/推送授权。
