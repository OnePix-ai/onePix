# onePix 多集短剧制作 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在同一任务体系中完成三集共享资产、规范剧情状态、独立成片、精确恢复与局部修改的制作闭环。

**Architecture:** series 根工作固定不可变执行计划，应用协调器按状态/资产/媒体/评估四类依赖串行派发原准入子操作。每集沿用完整 short-drama，累计预算与原调用身份由同一 owner 管理；根日志和交付清单不替代子集事实来源。

**Tech Stack:** 严格 TypeScript、Zod、Vitest、现有任务/Agent/模型/媒体/JSON 存储与原 native 发布 owner。

**Spec:** [多集设计](../specs/2026-10-19-short-drama-series-design.md)、[共享增补](../specs/2026-10-19-media-asset-spaces-review-design.md)；依赖 [资产计划](2026-10-20-asset-spaces-implementation.md) 和 [单集计划](2026-10-20-short-drama-implementation.md)，继承 [总计划](2026-10-20-production-implementation.md)。

## Global Constraints

- 首期每次 1–12 集，三集真实样片；两人物、同一场景、每集三镜头两句对白，不增加动作交接或同镜多嘴。
- 一个媒体子操作运行，共用资产也占同一名额；不改变普通 Batch 的单活动子项或“已结算”语义。
- 稳定 series/episode/entity ID 独立于标题、集号、文件名和排序；每集选择自己的状态检查点。
- 共享资产采用精确全局/项目版本与当前任务新引用，成片全局输出不自动推广项目资产。
- 根/共享/子集同一累计账本；UNKNOWN 保留预留，重启/反馈/运行 ID 不重置调用/费用/修复额度。
- 现有入口与三种策略保持；产出、发布、规范状态、真实画面验收分别报告。

## Review Focus

1. 只做 E2 缺前置状态、重名/重编号：T1/T4 不顺带制作其他集，不改稳定身份。
2. E2 读到最终状态或完整根对话：T2 校验实际模型 body，未来地点不能泄露。
3. 多层 reserve/settle 竞争或 UNKNOWN 重启：T3/T4 不双算/少算/释放不确定预留。
4. E1 视频失败但后集仅依赖剧本状态：T4 不错误整组阻断；尾帧真实依赖仍阻断。
5. 台词措辞变化但状态相同、仅改字幕、只改显示标题：T6 以实际输入判断失效，不把全包总修订当媒体依赖。

---

测试断言示例中的有效输入/端口 spy/媒体 observation 在对应测试文件内建立，不从未来生产结果自填成功；字段名同时固定新增合同的可观察结果。其余失败类别各自参数化覆盖。

## 文件职责

`domain/src/series.ts` 只定义层级、状态与版本合同，`application/src/series/` 分离状态/上下文/准入推导/协调/影响。`series-production` 是注入这些服务的薄 Pipeline；`node-engine/.../utility/series/` 使用原 owner，持久日志由 persistence 管理，不建立另一套队列。包内新增窄 index 并从现有包入口导出必要内容。

### Task 1: 剧集合同、稳定身份与规范状态

**Files:** Create `packages/domain/src/series.ts`、`packages/application/src/series/contracts.ts`、`packages/application/src/series/story-state.ts`、`packages/application/src/series/index.ts`；Modify `packages/domain/src/index.ts`、`packages/application/src/index.ts`；Test `packages/domain/test/series.test.ts`、`packages/application/test/series-story-state.test.ts`。

**Interfaces:** Consumes V2 工作、ScreenplayV1、ScreenplaySourceMapV1、AssetVersionRefV1。Produces `SeriesManifestV1`、`SeriesBibleV1`、`EpisodeOutlineV1`、`StoryStateSnapshotV1`、`StoryStateCommitV1`、`EpisodeContextPackV1`、`EpisodeInputSnapshotV1`、`SeriesExecutionPlanV1`、`SeriesRunJournalV1`、`SeriesImpactReportV1`、`SeriesDeliveryV1` 和严格 schema；`applyStoryState(input: ApplyStoryStateInputV1): StoryStateCommitV1` 接收原状态/精确剧本及可追溯结构化变化，纯计算且无模型写权。

- [ ] **Step 1:** 写 `stable_ids_and_per_episode_checkpoints_survive_renumbering`：同项目多剧集、可选分组、同款不同实体、改标题/集号 ID 不变，0/13 集拒绝。写 E1 约定明天、E2 九点、E3 东门分别产生检查点；机器日期不改变故事锚点；未知/false/未揭示不同，缺前置/角色提前知道信息拒绝。措辞变化但事实相同可共享状态内容摘要，commit 证据变化。 关键断言：`expect(wordingOnlyCommit.output_state.digest).toBe(originalCommit.output_state.digest); expect(wordingOnlyCommit.digest).not.toBe(originalCommit.digest)`。
- [ ] **Step 2:** Run `pnpm exec vitest run packages/domain/test/series.test.ts packages/application/test/series-story-state.test.ts`；Expected: FAIL。
- [ ] **Step 3:** 实现规范状态与变更证明，完整台词仍只在 Screenplay；别名不能自动合并“男主”。原稿拆集/合并需保存 stable ID 映射、锁定和状态链，读入分集文件优先采用，不自动覆盖原稿。倒叙/分支缺时间关系时拒绝按集号推断。
- [ ] **Step 4:** Run Step 2，加 `pnpm exec vitest run packages/application/test/screenplay-source-map.test.ts`；Expected: PASS。
- [ ] **Step 5:** Commit `feat(series): model stable episodes and canonical story states`。

### Task 2: 有限实际上下文与分集输入封存

**Files:** Create `packages/application/src/series/context-pack.ts`、`packages/application/src/series/episode-input.ts`、`packages/node-engine/src/internal/utility/series/script-owner.ts`；Modify `packages/agent-runtime/src/creation-adapter.ts`；Test `packages/application/test/series-context-pack.test.ts`、`apps/desktop/test/utility/series-script-context.test.ts`。

**Interfaces:** Consumes T1、共享资产采用/来源、单集剧本合同。Produces `compileEpisodeContext(input: EpisodeContextInputV1): EpisodeContextPackV1`、`sealEpisodeInput(input: EpisodeInputSealInputV1): EpisodeInputSnapshotV1`；上下文预算 `max_input_bytes` 为 1,024–65,536，默认 32,768 UTF-8 字节，冻结进计划；`SeriesScriptPort.prepare(input: SeriesScriptInputV1, signal: AbortSignal): Promise<SeriesPreparedScriptsV1>` 在媒体之前生成/核验本范围剧本和状态链。

- [ ] **Step 1:** 写 `actual_e2_model_body_excludes_future_gate_and_root_transcript`：捕获模型实际 body，E2 有明天约定和当前允许目标，不能附加 E3“车站东门”或完整根对话；必要片段超限报缺失而非静默截断。写 E2 固定 E1 后状态，不使用 E3 head；所有实际附加片段进入 digest/依赖。 关键断言：`expect(actualE2ModelBody).not.toContain("车站东门"); expect(actualE2ModelBody).not.toContain(rootTranscriptSentinel)`。
- [ ] **Step 2:** Run `pnpm exec vitest run packages/application/test/series-context-pack.test.ts apps/desktop/test/utility/series-script-context.test.ts`；Expected: FAIL。
- [ ] **Step 3:** 实现按源片段/事实选择的 body 编译和实际输入记录，侧证与模型文本分开。媒体前封存剧本与规范状态；child script 阶段只采用/检查原输入，不重新调研/重写。要改剧本先按原允许准备范围重封存状态与依赖。entity→本集 instance/role 映射及选定资产/声音/样式都固定精确版本。
- [ ] **Step 4:** Run Step 2，加 `pnpm exec vitest run packages/application/test/series-story-state.test.ts`；Expected: PASS，未来规划与当前角色知识/观众揭示不混用。
- [ ] **Step 5:** Commit `feat(series): seal bounded episode contexts before media`。

### Task 3: 严格父子推导与统一累计账本

**Files:** Create `packages/application/src/series/child-admission.ts`、`packages/application/src/creation/allowance-ledger.ts`、`packages/persistence/src/creation-allowance-store.ts`、`packages/node-engine/src/internal/utility/task-session/creation-series-proof.ts`；Modify `packages/application/src/creation/operation-service.ts`、`packages/application/src/creation/contracts.ts`、`packages/node-engine/src/internal/utility/task-session/creation-provider-accounting.ts`、`packages/agent-execution/src/creation-auxiliary-model-calls.ts`；Test `packages/application/test/series-child-admission.test.ts`、`packages/persistence/test/creation-allowance-ledger.test.ts`、`apps/desktop/test/utility/creation-series-proof.test.ts`。

**Interfaces:** Consumes T1/T2 及现有原准入。Produces `deriveSeriesChildRequest(input: SeriesChildDerivationInputV1): SeriesChildRequestV1`、`verifySeriesChildProof(input: SeriesChildProofInputV1): void`；child 只允许 `asset-preparation | short-drama`，根为 `series-production`，绑定 immutable plan/node/selected input/adoption receipts/model snapshot。`CreationAllowanceLedgerPort.reserve(input: AllowanceReservationV1)` / `settle(input: AllowanceSettlementV1)` 按原 owner/call_id/request_digest 幂等，所有层只观察同一笔调用。

- [ ] **Step 1:** 写 `parent_plan_uniquely_derives_child_requests`：额外集数、模型、来源、声音、修复范围及伪 Standard 身份均拒绝；保留原文档/admission 匹配检查。写并发预留、重复结算、UNKNOWN、nested Workflow 原调用及模型/研究费用统一计入；同一实际调用父子不双算；重启不重置修复 2/1/3，未授予付费为 0。 关键断言：`expect(new Set(settledCalls.map(call => call.call_id)).size).toBe(settledCalls.length)`。
- [ ] **Step 2:** Run `pnpm exec vitest run packages/application/test/series-child-admission.test.ts packages/persistence/test/creation-allowance-ledger.test.ts apps/desktop/test/utility/creation-series-proof.test.ts`；Expected: FAIL。
- [ ] **Step 3:** 复用 CreationOperationService 的 CAS/Provider reserve 原身份，账本写入持久根 owner；子上限只是视图。费用有可信上界才满足 bounded，UNKNOWN 保留估计预留；真实超估费用照实记录并阻止后续超额。恢复先核验原调用，不发新身份。根进度不改原批准文档摘要，派发时由真实结果补充证明而非回填批准字节。
- [ ] **Step 4:** Run Step 2，加 `pnpm exec vitest run packages/application/test/creation-operations.test.ts apps/desktop/test/utility/creation-provider-accounting.test.ts apps/desktop/test/utility/creation-batch-proof.test.ts`；Expected: PASS，既有非剧集计账和 Standard Batch 证明保持。
- [ ] **Step 5:** Commit `feat(series): derive child admissions under one durable allowance`。

### Task 4: 持久依赖图、串行派发、取消与恢复

**Files:** Create `packages/application/src/series/execution-graph.ts`、`packages/application/src/series/coordinator.ts`、`packages/persistence/src/series-run-store.ts`、`packages/node-engine/src/internal/utility/series/execution-owner.ts`；Modify `packages/node-engine/src/internal/utility/agent/recovery.ts`；Test `packages/application/test/series-coordinator.test.ts`、`packages/persistence/test/series-run-store.test.ts`、`apps/desktop/test/utility/series-recovery.test.ts`。

**Interfaces:** Consumes T1–T3 及单集真实执行 owner。Produces `validateSeriesGraph(plan: SeriesExecutionPlanV1): void`、`SeriesCoordinator.run(input: SeriesRunInputV1, signal: AbortSignal): Promise<SeriesDeliveryV1>` / `cancel(input: SeriesCancelInputV1): Promise<void>`；`SeriesRunStore.compareAndSwap(expectedRevision: number, journal: SeriesRunJournalV1)`。四类 edges：story/script、asset、media、quality；日志 planned/ready/dispatched/running/succeeded/failed/blocked/cancelled/unknown。

- [ ] **Step 1:** 写 `persists_identity_before_dispatch_and_never_resubmits_unknown`：每个效果前已有 node/work/task/operation IDs 及输入摘要；派发/提交/结果保存之间逐断点重启，同一媒体 submit≤1。写 DAG 环/缺前置拒绝、max active media=1（含共享准备）；E1 视频失败仅阻断真实媒体/quality 后继，只有状态依赖的 E2 可继续。 关键断言：`expect(maxActiveMedia).toBe(1); expect(submitCountAfterUnknownRecovery).toBe(submitCountBeforeRecovery)`。
- [ ] **Step 2:** Run `pnpm exec vitest run packages/application/test/series-coordinator.test.ts packages/persistence/test/series-run-store.test.ts apps/desktop/test/utility/series-recovery.test.ts`；Expected: FAIL。
- [ ] **Step 3:** 协调器以日志为权威，派发经过 T3 和原执行入口；只做 E2 必须有明确前置状态/准备授权，不自动生成 E1/E3 媒体。取消组停止新派发、协调在途；取消单集按真实边传播。根输入变化或失去 owner 停止后续效果；迟到结果保留原工作/费用，不 CAS 覆盖当前选择。
- [ ] **Step 4:** Run Step 2，加 `pnpm exec vitest run apps/desktop/test/utility/creation-cancellation.test.ts`；Expected: PASS，恢复只查原操作、共享结果与已完成集保留。
- [ ] **Step 5:** Commit `feat(series): coordinate serial episodes with durable recovery`。

### Task 5: 剧集 Pipeline、共享资产屏障与真实交付

**Files:** Create `packages/pipelines/src/series-production/contracts.ts`、`packages/pipelines/src/series-production/services.ts`、`packages/pipelines/src/series-production/definition.ts`、`packages/pipelines/src/series-production/index.ts`、`packages/node-engine/src/internal/utility/series/services.ts`；Modify `packages/pipelines/src/index.ts`、`packages/pipelines/src/definition.ts`、`packages/pipelines/src/runner.ts`、`packages/domain/src/pipeline.ts`、`packages/node-engine/src/internal/utility/task-session/creation-output.ts`、`packages/node-engine/src/internal/utility/assembly.ts`；Test `packages/pipelines/test/series-production.test.ts`、`apps/desktop/test/utility/series-publication.test.ts`。

**Interfaces:** Consumes T1–T4、共享发布/采用、单集 Pipeline。Produces `createSeriesProductionDefinition()`；根九个内部 step 映射现有创作阶段 brief/research/script/storyboard/assets/rough_cut/final。script 封存全部选定剧本/状态，storyboard 完成共享资产发布和本集采用，assets 协调独立单集完整流程，final 交付 `SeriesDeliveryV1` 精确引用子集真实输出和发布位置。

- [ ] **Step 1:** 写 `shared_assets_generate_once_and_each_child_adopts_new_refs`：共用 6 人物视图+1 场景仅一次，各子任务都有新引用/采用证明，缺发布回执/变化字节不可命中。写任一集失败/unknown/cancelled/必要发布失败时根为 partial，不能借 Batch completed 语义报告全部通过；只做 E2 的完成范围只有 E2。 关键断言：`expect(delivery.status).toBe("partial"); expect(delivery.requested_episode_ids).toEqual([e2Id])`。
- [ ] **Step 2:** Run `pnpm exec vitest run packages/pipelines/test/series-production.test.ts apps/desktop/test/utility/series-publication.test.ts`；Expected: FAIL。
- [ ] **Step 3:** 薄定义调用已实现服务，现有 owner 发布子集与根清单到各自 `onepix-output/<output-owner-task-id>/media/<run-task-id>`；根工作无假视频时间线。CAS 保存最终选择/交付，根修订冲突保留原运行结果。项目根变化/不可写报告发布失败，旧媒体保留；单集真实产品验收未具备时禁止宣告真实多集路线通过。
- [ ] **Step 4:** Run Step 2，加 `pnpm exec vitest run packages/pipelines/test/short-drama.test.ts apps/desktop/test/utility/asset-publication-owner.test.ts`；Expected: PASS。
- [ ] **Step 5:** Commit `feat(series): publish exact episode deliveries with shared assets`。

### Task 6: 跨集影响、局部修改与验收当前性

**Files:** Create `packages/application/src/series/impact-service.ts`、`packages/application/src/series/assessment-service.ts`；Modify `packages/application/src/creation/production-dependencies.ts`、`packages/node-engine/src/internal/utility/task-session/creation-phase-feedback.ts`；Test `packages/application/test/series-impact.test.ts`、`packages/application/test/series-assessment.test.ts`。

**Interfaces:** Consumes T1/T2/T4/T5。Produces `deriveSeriesImpact(input: SeriesImpactInputV1): SeriesImpactReportV1`、`assessSeriesDelivery(input: SeriesAssessmentInputV1): SeriesAssessmentV1`；确定数据依赖与潜在剧情语义影响分开，impact 不是新授权。当前 report 固定选定 episode outputs/state/asset/voice digests，任一输出变化则相应人工评估 stale。

- [ ] **Step 1:** 写 `caption_only_and_state_preserving_edits_keep_unread_media`：E2 字幕修改 model delta=0；E2 不影响状态的措辞变更不生成资产/E1/E3，state content digest 相同、commit proof 不同；如果其他集实际 body 曾读取该句，则必须失效。只改标题/组名不重做媒体；改叙事顺序核验链。E1 日期改变报告 E2/E3 依赖及预算，不自动重写。 关键断言：`expect(captionEditModelCalls).toBe(0); expect(originalE1Output.digest).toBe(retainedE1Output.digest)`。
- [ ] **Step 2:** Run `pnpm exec vitest run packages/application/test/series-impact.test.ts packages/application/test/series-assessment.test.ts`；Expected: FAIL。
- [ ] **Step 3:** 从真实 compiled input digests、引用和 T2 body 依赖传播最小子图，跨集新采用需新回执，保留原生成身份。新衣服/声音版本不影响未选它的旧集；变化超过根修复限额只报影响。规范意图与画面观察分开，model uncertain 不升级确定失败或人工通过。
- [ ] **Step 4:** Run Step 2，加 `pnpm exec vitest run packages/application/test/production-assessment.test.ts packages/application/test/series-story-state.test.ts`；Expected: PASS。
- [ ] **Step 5:** Commit `feat(series): scope episode edits and stale affected assessments`。

### Task 7: Agent 可达性、根子摘要及最小 UI

**Files:** Modify `packages/agent-planning/src/execution-request.ts`、`packages/agent-planning/src/execution-request-normalizer.ts`、`packages/agent-planning/src/execution-capability-projection.ts`、`packages/agent-contracts/src/creative-plan.ts`、`packages/agent-execution/src/pipeline-command.ts`、`packages/agent-execution/src/managed-start-port.ts`、`packages/agent-execution/src/creation-view.ts`、`packages/contracts/src/task-session.ts`、`packages/node-engine/src/internal/utility/agent/execution-start-port.ts`、`packages/node-engine/src/internal/utility/agent/planning-schemas.ts`、`packages/node-engine/src/internal/utility/agent/service.ts`、`packages/node-engine/src/internal/utility/task-session/creation-intent.ts`、`apps/desktop/src/renderer/src/features/tasks/CreationWork.tsx`、`apps/desktop/src/renderer/src/features/tasks/TaskWorkspace.tsx`、`resources/skills/video-production-planning/SKILL.md`、`resources/skills/screenplay-writing/SKILL.md`、`scripts/compile-agent-skills.mjs`、`apps/desktop/src/renderer/src/localization/catalogs.ts`；Create `resources/skills/series-production/SKILL.md`、`resources/skills/series-production/skill.json`；Test `packages/agent-planning/test/series-execution-request.test.ts`、`apps/desktop/test/utility/series-creation-flow.test.ts`、`apps/desktop/test/renderer/series-work.test.tsx`。

**Interfaces:** Consumes T1–T6。Produces 严格 `series-production` execution request 和现有 task-session detail 内的 bounded series/root/episode progress 投影；根摘要固定目标集数、当前子步骤、缺失项、共享费用/原剩余额度，预览使用已有 current-task media handles/任务跳转。

- [ ] **Step 1:** 写 `existing_entry_runs_three_policies_and_specific_episode_scope`：一键不多确认，批准计划后连续执行，交互只按原策略审阅；第 2/3 集与“镜头 2 口型”来自真实日志；只做 E2 不生成其他集。根和子工作预览/恢复可达，位置与原导航入口不变，不泄漏路径/秘密。 关键断言：`expect(confirmStage).not.toHaveBeenCalled(); expect(unselectedEpisodeSubmit).not.toHaveBeenCalled()`。
- [ ] **Step 2:** Run `pnpm exec vitest run packages/agent-planning/test/series-execution-request.test.ts apps/desktop/test/utility/series-creation-flow.test.ts apps/desktop/test/renderer/series-work.test.tsx`；Expected: FAIL。
- [ ] **Step 3:** 将严格 schema、能力可见性、工具执行和宿主注册接通；更新现有 Skills 的故事状态/资产采用指导，添加受 reviewedSkills/creative-plan/managed start 验证的 series-production 方法包和必要编译产物（使用单集 T9 的编译命令）。现有 CreationWork 的素材/执行/质量摘要内添加分集选择与状态，沿用播放器和反馈，不新增编辑器/资源入口；补现有 locale。方法指导没有独立执行或预算权限。
- [ ] **Step 4:** Run Step 2，加 `pnpm exec vitest run apps/desktop/test/renderer/workspace-navigation.test.tsx apps/desktop/test/renderer/creation-work-locale.test.tsx`、`pnpm agent-skills:check`；Expected: PASS。
- [ ] **Step 5:** Commit `feat(series): expose episode production in existing task surfaces`。

### Task 8: 三集闭环、真实效果与最终复审

**Files:** Create `apps/desktop/test/utility/series-production-pilot.test.ts`；Modify `packages/testing/src/production-fixtures.ts`、`docs/quality/2026-10-20-production-capability-review.md`；Test 新 pilot 及共享/单集闭环测试。

**Interfaces:** Consumes 全部实际服务。Produces M1–M18/A1–A21/R1–R7/G1–G14 覆盖矩阵和运行证据定位；软件回归证明执行，真实样片/人工证明感知效果，分别保存。

- [ ] **Step 1:** 写 `three_episode_pilot_is_reusable_bounded_and_recoverable`：共用 6 视图+1 场景、9 分镜+6 规范对白+9 视频+3 成片/报告（后处理另 6 口型）；真实本地媒体可 probe；每集消费自身状态与新采用引用。合并 root/child 调用记录按原 ID 无重复；删除生成/发布历史后新集仍可采用。故障重启 submit 无增量；只改 E2 字幕模型 delta=0；当前输出更换后旧人工通过 stale。 关键断言：`expect(sharedImageGeneration).toHaveBeenCalledTimes(7); expect(storyboardGeneration).toHaveBeenCalledTimes(9); expect(canonicalSpeechGeneration).toHaveBeenCalledTimes(6)`。
- [ ] **Step 2:** Run `pnpm exec vitest run apps/desktop/test/utility/series-production-pilot.test.ts`；Expected: FAIL，整链尚无该验证。
- [ ] **Step 3:** 对闭环缺口先失败回归再修复；在正常已授权配置/费用预算下制作三集示例台词，不截正文，人工完整播放核对剧情承接、人物/服装/场景、声音与嘴型。缺少外部预算/配置或真实人工记录则明确待验，不能自填通过。复审标注尚不支持并行、倒叙、复杂动作、多嘴和高级自动感知等能力。
- [ ] **Step 4:** Run Step 2，加 `pnpm exec vitest run apps/desktop/test/utility/short-drama-pilot.test.ts apps/desktop/test/utility/series-creation-flow.test.ts apps/desktop/test/utility/asset-adoption-owner.test.ts`；Expected: PASS；矩阵每项链接真实测试/产物/人工状态，不以“有字段”记完成。
- [ ] **Step 5:** Commit `test(series): prove durable three episode production`。按总计划进行一次新鲜上下文的全分支 review，影响目标的问题先补失败测试再修复；完成所有代码修复后运行一次 `pnpm verify:task` 并记录结果。不运行无关全 E2E、打包、Release Hardening、性能/供应链门禁，除非 verifier 要求升级。
