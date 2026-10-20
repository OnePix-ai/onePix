# onePix 通用多视图与单集短剧 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 从现有入口完成独立资产多视图，或两人物、一场景、三镜头的单集短剧，交付真实媒体与可核验评估。

**Architecture:** 新工作使用共同的 V2 判别信封；共享资产服务管理定义、视图与选择，短剧服务编译对白、分镜、声音时钟和冻结快照。薄 Pipeline 使用原生成/合成/准入/恢复 owner，不复制 Standard 或 Digital Human 完整流程。

**Tech Stack:** pnpm、严格 TypeScript、Zod、Vitest、现有模型端口、媒体内核及 React 预览。

**Spec:** [单集设计](../specs/2026-10-19-short-drama-single-episode-design.md)、[共享增补](../specs/2026-10-19-media-asset-spaces-review-design.md)；依赖 [共享资产计划](2026-10-20-asset-spaces-implementation.md)，继承 [总计划](2026-10-20-production-implementation.md)。

## Global Constraints

- 默认 9:16、1080×1920、30 fps；尊重用户明确输出及锁定，不以目标时长授权裁对白。
- 样片是两个虚构成年人物、一套服装、同一窗边桌子、三个镜头、两句轮流对白；可见说话人每镜只有一位。
- 人物配方为正面/主体左侧面/背面；独立杯子配方为正面/左侧面/顶面。物品没有隐含人脸、声音或口型要求。
- 技术多视图消费美术与技术视角，正式分镜/视频消费镜头风格，排版进入合成；资产锁定不可被样式覆盖。
- 一键不增加强制审阅；已批准范围连续执行；现有导航和布局保持。
- 原任务与源媒体保留；JSON、精确引用、真实请求/回执、原预算 owner 为权威。

## Review Focus

1. 多主体图/设定表的主体、EXIF 方向与裁切区域不明确：T4 拒绝自动认定，保留原图及转换回执。
2. 29.97 fps、非 48 kHz 源声音、零/不安全整数样本及显式短时长：T5 验证共享有理数时钟及冲突。
3. 同款不同实例、缺角度和非人主体说话：T3/T6 不合并实例、不镜像、不降级成旁白。
4. 旧请求在改选/取消后返回：T4/T8 仅归档原媒体/费用，当前选定和人工结果不回退。
5. 生成成功但分析无能力/额度/覆盖，或导入声称已通过：T8/T10 保持未评估，不伪造 Agent 视觉或人工验收。

---

测试断言示例中的有效输入/端口 spy/媒体 observation 在对应测试文件内建立，不从未来生产结果自填成功；字段名同时固定新增合同的可观察结果。其余失败类别各自参数化覆盖。

## 文件职责与迁移策略

`domain` 放资产/剧本/工作纯合同，`application/src/creation/production-*` 处理纯编译和服务接口；涉及 FS、模型执行、媒体派生的 owner 位于 node-engine/media。包内按职责拆文件，assembly 只负责注入。

V2 工作升级是整体合同变更。修改当前类型引用的精确文件清单保存到同目录 `2026-10-20-work-v2-migration-files.txt`；T2 必须逐项分类“共同工作/仅视频/只读历史”，不得全局将视频类型强转为 union。新增生产功能在 host/结果检查接通前不对 Agent 宣告可执行。

### Task 1: 通用生产、剧本及原稿映射合同

**Files:** Create `packages/domain/src/production-assets.ts`、`packages/domain/src/screenplay.ts`、`packages/domain/src/episode-production.ts`、`packages/application/src/creation/screenplay-source-map.ts`；Modify `packages/domain/src/index.ts`、`packages/application/src/creation/index.ts`；Test `packages/domain/test/production-assets.test.ts`、`packages/domain/test/screenplay.test.ts`、`packages/application/test/screenplay-source-map.test.ts`。

**Interfaces:** Produces `AssetDefinitionV1`、`AssetSourceBindingV1`、`AssetViewSetV1`、`AssetViewV1`、`AssetPackageV1`、`AssetInstanceV1`、`CharacterBindingV1`、`SceneLayoutV1`、`InstanceStateV1`、`ScreenplayV1`、`DialogueUtteranceV1`、`DialogueAudioBindingV1`、`ShotPerformanceV1`、`ProductionSnapshotV1`、`AssetPreparationPlanV1`、`EpisodeProductionV1`，均提供严格 schema。`mapScreenplaySources(input: ScreenplaySourceMapInputV1): ScreenplaySourceMapV1` 消费已接入文档/文本定位，输出导入/改编模式、锁定和稳定 ID 映射，不维护第二份规范台词。

- [ ] **Step 1:** 写 `separates_asset_instance_role_and_dialogue_authority`：两杯共享资产但实例不同；声音修订不改外观；声音结果不能回写规范台词；缺主体、重复句/角色 ID、非法视角拒绝。写 `preserves_locked_imported_lines_and_source_locations`，锁定原稿不可改写，分集/场次/句 ID 可回溯原段落/文件摘要。 关键断言：`expect(mapped.utterances.map(row => row.utterance_id)).toEqual(originalUtteranceIds); expect(firstCup.instance_id).not.toBe(secondCup.instance_id)`。
- [ ] **Step 2:** Run `pnpm exec vitest run packages/domain/test/production-assets.test.ts packages/domain/test/screenplay.test.ts packages/application/test/screenplay-source-map.test.ts`；Expected: FAIL，缺少生产合同。
- [ ] **Step 3:** 实现合同/映射，资产文件不反向依赖剧本；定义不变量、视图来源和具名方向，场景初始状态与镜头开始/结束状态分工；未生成结果只引用计划节点，不编造 digest。
- [ ] **Step 4:** Run Step 2；Expected: PASS，包括声音/外观/规范台词各自独立修订及 G13 来源定位。
- [ ] **Step 5:** Commit `feat(production): define generic assets and canonical screenplays`。

### Task 2: V2 工作、会话、Agent 与只读旧记录

**Files:** Modify `packages/domain/src/creation.ts`、`packages/domain/src/creation-edit.ts`、`packages/domain/src/creation-composition.ts`、`packages/agent-contracts/src/creation.ts`、`packages/agent-contracts/src/creation-view.ts`、`packages/contracts/src/task-session.ts`、`packages/application/src/creation/contracts.ts`、`packages/application/src/creation/session-service.ts`、`packages/persistence/src/creation-session-store.ts`、`packages/agent-execution/src/creation-controller.ts`、`packages/agent-runtime/src/creation-adapter.ts`、`packages/node-engine/src/internal/utility/task-session/creation-entry.ts`、`packages/node-engine/src/internal/utility/task-session/creation-output.ts` 及迁移清单中其余消费者；Create `packages/domain/src/creation-history.ts`；Test `packages/domain/test/creation-work-v2.test.ts`、`packages/application/test/creation-work-kinds.test.ts`、`packages/persistence/test/creation-v1-readonly.test.ts`、`packages/agent-contracts/test/creation-work-v2.test.ts`。

**Interfaces:** Consumes T1。Produces `CreationDocumentV2 = VideoCreationDocumentV2 | AssetPreparationDocumentV2 | SeriesCreationDocumentV2`、`creationDocumentSchema`（V2 union）、`videoCreationDocumentSchema`（仅视频）、`readHistoricalCreation(rawBytes: Uint8Array): HistoricalCreationProjectionV1`。series 分支暂只保存精确清单/计划/运行/交付 `ResourceRef`，具体 series 规范在后续计划定义；不能伪造根时间线。共同工作 fields 独立 schema，不能再调用 union 的 `.shape`。

- [ ] **Step 1:** 写 `asset_work_finishes_without_video_fields_but_cannot_replace_video_goal`：资产无 fps/shots/timeline/audio，视频仍需完整视频；Agent 改 `work_kind` 绕过原目标失败；阶段适用性来自注册。写旧 V1 原字节/摘要不变、先核验后只读投影、旧活动任务不可自动续跑、无法解析记录保留。 关键断言：`expect(creationDocumentSchema.safeParse(assetWorkWithoutTimeline).success).toBe(true); await expect(changeVideoGoalToAsset()).rejects.toThrow()`。
- [ ] **Step 2:** Run `pnpm exec vitest run packages/domain/test/creation-work-v2.test.ts packages/application/test/creation-work-kinds.test.ts packages/persistence/test/creation-v1-readonly.test.ts packages/agent-contracts/test/creation-work-v2.test.ts`；Expected: FAIL。
- [ ] **Step 3:** 整体升级受影响工作/会话/turn/decision/IPC 信封到 V2；视频合成、时钟、音轨编辑参数显式收窄到 `VideoCreationDocumentV2`。operation outcome 支持真实资产 JSON 结果引用，视频完成检查不放宽；原版本只读 parser 不参与运行。按迁移清单逐项处理，不用 `as VideoCreationDocumentV2` 隐藏分支。
- [ ] **Step 4:** Run Step 2，再 `pnpm exec vitest run packages/domain/test/creation.test.ts packages/application/test/creation-session.test.ts packages/agent-execution/test/creation-controller.test.ts apps/desktop/test/renderer/creation-work-controls.test.tsx`；Expected: PASS。该轮 `pnpm typecheck` 确认整体合同迁移无遗漏；相应旧断言改为当前产品行为，安全/来源检查保留。
- [ ] **Step 5:** Commit `feat(creation): support typed asset video and series works`。

### Task 3: 完整能力路线与样式消费者

**Files:** Create `packages/model-ports/src/generation/production-capability.ts`、`packages/application/src/creation/production-capability-plan.ts`、`packages/application/src/creation/production-style.ts`；Modify `packages/model-ports/src/generation/index.ts`、`packages/provider-adapters/src/openai-image/registration.ts`、`packages/provider-adapters/src/dashscope/registration.ts`、`packages/provider-adapters/src/core/style-execution.ts`、`packages/node-engine/src/internal/utility/digital-human/services.ts`；Test `packages/application/test/production-capability-plan.test.ts`、`packages/application/test/production-style.test.ts`、`packages/provider-adapters/test/production-capability-mapping.test.ts`。

**Interfaces:** Consumes T1、共享 `assertAssetMediaRoute`。Produces `ProductionCapabilityPlanV1`、`compileProductionCapabilityPlan(input: ProductionCapabilityInputV1): ProductionCapabilityPlanV1`、`compileProductionStyle(input: ProductionStyleInputV1): ProductionStyleProjectionV1`。语义记录条件输入数量/组合、支持主体、声音、时长档位、driving 路线、实际消费者和 mapping version；机制区分 `metadata | prompt-guidance | conditional-input | native-parameter | not-applicable`。

- [ ] **Step 1:** 写 `rejects_incomplete_recipe_before_first_paid_media`：建立镜头三参考容量不足、不能参考派生、缺两声音/口型、对象人脸路线不支持均拒绝；资产准备不要求 Speech/video；规划费仍保留。写 `camera_change_does_not_recompile_technical_views`、`locked_material_survives_brand_palette`：多视图不消费运镜/景深，分镜/视频消费镜头，字幕只进合成。 关键断言：`expect(() => compileProductionCapabilityPlan(twoReferenceOnlyRecipe)).toThrow(); expect(providerSubmit).not.toHaveBeenCalled()`。
- [ ] **Step 2:** Run `pnpm exec vitest run packages/application/test/production-capability-plan.test.ts packages/application/test/production-style.test.ts packages/provider-adapters/test/production-capability-mapping.test.ts`；Expected: FAIL。
- [ ] **Step 3:** 按真实 adapter/codec 请求映射登记已测试路线；OpenAI image 多图和 DashScope 首帧+driving 音频只声明其真实语义及限制，条件参考不等于身份/几何质量保证。先验证全配方再媒体派发；未测试的 Workflow/主体路线保持不可用，不因 schema 接受字段而登记能力。
- [ ] **Step 4:** Run Step 2；Expected: PASS，捕获适配器实际请求证明字段确实送出；技术视角/资产锁定优先，不适用字段有原因记录。
- [ ] **Step 5:** Commit `feat(production): preflight semantic routes and scoped style consumers`。

### Task 4: 来源整理、共享视图生产与独立资产交付

**Files:** Create `packages/application/src/creation/asset-preparation.ts`、`packages/application/src/creation/asset-selection.ts`、`packages/media/src/node/asset-image-transform.ts`、`packages/node-engine/src/internal/utility/assets/preparation-owner.ts`、`packages/pipelines/src/asset-preparation/contracts.ts`、`packages/pipelines/src/asset-preparation/definition.ts`、`packages/pipelines/src/asset-preparation/services.ts`、`packages/pipelines/src/asset-preparation/index.ts`；Modify `packages/node-engine/src/internal/utility/task-session/creation-preview.ts`、`packages/domain/src/pipeline.ts`、`packages/domain/src/index.ts`、`packages/pipelines/src/definition.ts`、`packages/pipelines/src/runner.ts`、`packages/pipelines/src/index.ts`；Test `packages/application/test/asset-preparation.test.ts`、`packages/media/test/asset-image-transform.test.ts`、`packages/pipelines/test/asset-preparation.test.ts`、`apps/desktop/test/utility/asset-selection-owner.test.ts`。

**Interfaces:** Consumes T1–T3 及共享发布/采用。Produces `AssetPreparationPort.prepare(input: AssetPreparationInputV1, signal: AbortSignal): Promise<AssetPackageV1>`、`AssetSelectionPort.select(command: AssetSelectionCommandV1): Promise<AssetViewSetV1>`、`createAssetPreparationDefinition()`。prepare 由原 admitted operation 驱动，逐节点保存选定主图、派生请求/回执和原始引用；select 带 expected work/view-set revision。

- [ ] **Step 1:** 写 `same_service_prepares_human_and_cup_profiles`：人物 front→left/back、杯子 front→left/top，两者调用同一服务；已有三张实拍全部直接采用，缺一张只生成一张。写设定表显示方向归一 ROI 裁切、多人图显式选择、变换回执；不明确主体/角度时拒绝。写迟到/取消/CAS 冲突不替换当前选定，保留结果费用。 关键断言：`expect(image.generate).toHaveBeenCalledTimes(2); expect(originalImageDigestAfterCrop).toBe(originalImageDigest)`。
- [ ] **Step 2:** Run `pnpm exec vitest run packages/application/test/asset-preparation.test.ts packages/media/test/asset-image-transform.test.ts packages/pipelines/test/asset-preparation.test.ts apps/desktop/test/utility/asset-selection-owner.test.ts`；Expected: FAIL。
- [ ] **Step 3:** 实现共享服务和受控 crop/rotate/resize，不镜像补视角；保存 EXIF/原始尺寸/坐标系/参数/输出 digest，联系表只为展示。同步注册资产准备的四个内部 step（见总计划），validator/runner 按注册配方检查，不能套用 Standard 的九步强制检查。资产 Pipeline 适用阶段固定 `brief→storyboard→final`；其余不适用，结果核验完整包/真实媒体而非视频。源/结果选择经原 owner、预算、幂等及恢复路径，按目标才发布版本。
- [ ] **Step 4:** Run Step 2，加 `pnpm exec vitest run apps/desktop/test/utility/creation-artifact-verifier.test.ts`；Expected: PASS，生成与本地派生/用户原图证据区分，资产包可发布并在新任务采用。
- [ ] **Step 5:** Commit `feat(assets): prepare reusable generic multi-view packages`。

### Task 5: 多人对白与实测统一时钟

**Files:** Create `packages/application/src/creation/dialogue-production.ts`、`packages/application/src/creation/dialogue-clock.ts`、`packages/media/src/planning/measured-speech-clock.ts`、`packages/media/src/node/dialogue-driving-audio.ts`；Modify `packages/domain/src/creation.ts`、`packages/application/src/creation/final-production-timing.ts`、`packages/application/src/creation/final-narration.ts`、`packages/node-engine/src/internal/utility/composition/final-production-timing.ts`、`packages/node-engine/src/internal/utility/speech/artifacts.ts`；Test `packages/application/test/dialogue-clock.test.ts`、`packages/media/test/dialogue-driving-audio.test.ts`、`apps/desktop/test/utility/dialogue-production.test.ts`。

**Interfaces:** Consumes T1–T3。Produces `DialogueProductionPort.synthesize(input: DialogueProductionInputV1, signal: AbortSignal): Promise<DialogueAudioBindingV1>`、`deriveDialogueClock(input: DialogueClockInputV1): DialogueClockV1`、`DialogueDrivingAudioPort.prepare(input: DialogueDrivingAudioInputV1, signal: AbortSignal): Promise<DialogueDrivingAudioReceiptV1>`。抽出供 Standard/对白共用的 `samplesToFramesCeil(samples: number, sampleRate: number, fps: OutputSpecV1["fps"]): number`；不调用 Standard 专用最终时钟策略强行放大已审阅对白镜头。

- [ ] **Step 1:** 写 `places_canonical_and_driving_speech_at_same_offset`：30 fps，A 115,200/B 172,800 samples@48k，前后各 9 帧，S1=60、S2=90、S3=126，总 276；驱动 A=144,000/B=201,600，前静音各 14,400；最终音轨只放原台词一次。写 30000/1001 fps、非 48k 重采样实测、非法样本整数，以及锁定/显式不足时长返回冲突。 关键断言：`expect(clock.shots.map(shot => shot.duration_frames)).toEqual([60, 90, 126]); expect(clock.output.duration_frames).toBe(276)`。
- [ ] **Step 2:** Run `pnpm exec vitest run packages/application/test/dialogue-clock.test.ts packages/media/test/dialogue-driving-audio.test.ts apps/desktop/test/utility/dialogue-production.test.ts`；Expected: FAIL。
- [ ] **Step 3:** 新增 `dialogue` 音轨角色并接入既有 ducking/声音锁定；句 ID→精确声音→实测 canonical audio，48k 驱动派生另存静音/舍入回执，音乐不进 driving input。两声音规范身份相同则不满足样片不同声音要求；语气指导/原生能力分开。复用基线样本/帧的 BigInt 有理数计算，普通 Standard 补时行为保持自己的适用范围。
- [ ] **Step 4:** Run Step 2，加 `pnpm exec vitest run packages/application/test/final-production-timing.test.ts packages/domain/test/creation-audio.test.ts apps/desktop/test/utility/final-production-timing.test.ts`；Expected: PASS，不裁台词、不循环讲话、不重写规范剧本。
- [ ] **Step 5:** Commit `feat(drama): bind speaker dialogue to measured audio clocks`。

### Task 6: 镜头状态、正式分镜及冻结屏障

**Files:** Create `packages/application/src/creation/production-references.ts`、`packages/application/src/creation/production-snapshot.ts`、`packages/application/src/creation/production-dependencies.ts`；Modify `packages/application/src/creation/continuity-generation.ts`、`packages/application/src/creation/production-phase.ts`、`packages/node-engine/src/internal/utility/composition/production-phase.ts`、`packages/node-engine/src/internal/utility/composition/production-plan-owner.ts`；Test `packages/application/test/production-references.test.ts`、`packages/application/test/production-snapshot.test.ts`、`apps/desktop/test/utility/drama-storyboard-barrier.test.ts`。

**Interfaces:** Consumes T1/T3–T5。Produces `compileProductionReferences(input: ProductionReferenceInputV1): ProductionReferenceProjectionV1`、`sealProductionSnapshot(input: ProductionSnapshotInputV1): ProductionSnapshotV1`、`diffProductionDependencies(before: ProductionSnapshotV1, after: ProductionSnapshotV1): ProductionImpactV1`。projection 保存实例/视图/用途→实际 Provider slot 与输入 bytes；镜头仍是现有 `shots` 唯一权威。

- [ ] **Step 1:** 写 `freezes_three_real_storyboards_and_exact_consumed_refs`：S1=A+B+scene、S2=A+scene、S3=B+scene；缺角度、容量不足、占位图、说话人与可见实例不符均在视频前拒绝。写前后镜头位置/轴线/持物状态矛盾、同款两实例及镜像 Logo 防护；状态一致不标为视觉通过。 关键断言：`expect(() => sealProductionSnapshot(withPlaceholderStoryboard)).toThrow()`。
- [ ] **Step 2:** Run `pnpm exec vitest run packages/application/test/production-references.test.ts packages/application/test/production-snapshot.test.ts apps/desktop/test/utility/drama-storyboard-barrier.test.ts`；Expected: FAIL。
- [ ] **Step 3:** 从资产/角色/布局/表演编译 continuity，核验投影摘要而非允许第二份编辑；storyboard 内先准备资产/TTS，再真实分镜，最后封存精确声音时钟/样式/模型映射。依赖按实际字段/请求记录：新增未消费视图或声音子修订不重画资产；完整对象若进入提示则保守记录完整依赖。
- [ ] **Step 4:** Run Step 2，加 `pnpm exec vitest run packages/application/test/creation-continuity.test.ts packages/application/test/production-phase.test.ts`；Expected: PASS，普通工作占位规则不被短剧冒用或无故移除。
- [ ] **Step 5:** Commit `feat(drama): seal real storyboards and exact performance inputs`。

### Task 7: 镜头视频、口型与原异步恢复

**Files:** Create `packages/application/src/creation/drama-video.ts`、`packages/node-engine/src/internal/utility/short-drama/video-owner.ts`；Modify `packages/node-engine/src/internal/utility/digital-human/services.ts`、`packages/node-engine/src/internal/utility/task-session/creation-provider-recovery.ts`、`packages/node-engine/src/internal/utility/task-session/creation-provider-accounting.ts`；Test `apps/desktop/test/utility/drama-video-owner.test.ts`、`apps/desktop/test/utility/drama-video-recovery.test.ts`。

**Interfaces:** Consumes T3/T5/T6。Produces `DramaVideoPort.produce(input: DramaVideoInputV1, signal: AbortSignal): Promise<DramaVideoReceiptV1>`；input 固定快照/shot/route，receipt 固定实际 storyboard、speaker、driving audio、native duration、输出及原生成回执。Digital Human 仅提取共享 talking-video 调用，不复用其完整合成逻辑或伪装其工作身份。

- [ ] **Step 1:** 写 `uses_frozen_native_or_postprocess_route_without_duplicate_voice`：无对白 S1、A/B 单可见讲话各自正确输入；native 首帧+driving、后处理两路线受控测试；provider 音频不混入最终 canonical 音轨。写档位向上选择、输出太短拒绝且不循环讲话；提交成功保存前崩溃/UNKNOWN/取消迟到均只协调原 ID。 关键断言：`expect(providerSubmit).toHaveBeenCalledTimes(1); expect(loopSpeakingVideo).not.toHaveBeenCalled()`。
- [ ] **Step 2:** Run `pnpm exec vitest run apps/desktop/test/utility/drama-video-owner.test.ts apps/desktop/test/utility/drama-video-recovery.test.ts`；Expected: FAIL。
- [ ] **Step 3:** 调用原 provider reserve/submit/query/collect owner，保留已发生费用和在途预留；不静默切路线、模型、说话人或改旁白。前后留白使用 T5 驱动派生，合成安全裁尾不截正文；旧工作修订返回仅归档，不更新当前快照。
- [ ] **Step 4:** Run Step 2，加 `pnpm exec vitest run apps/desktop/test/utility/creation-provider-recovery.test.ts apps/desktop/test/utility/creation-provider-artifact-replay.test.ts`；Expected: PASS，已接受调用重启 submit 次数不增加。
- [ ] **Step 5:** Commit `feat(drama): generate speaker-bound clips with exact recovery`。

### Task 8: 生成来源分析、类型化评估与有界修复

**Files:** Modify `packages/application/src/creation/asset-analysis.ts`、`packages/domain/src/creation-analysis.ts`、`packages/domain/src/creation-quality.ts`、`packages/application/src/creation/quality-service.ts`、`packages/application/src/creation/quality-contracts.ts`、`packages/application/src/creation/quality-inputs.ts`、`packages/application/src/creation/repair-service.ts`、`packages/node-engine/src/internal/utility/task-session/creation-asset-analysis.ts`、`packages/node-engine/src/internal/utility/task-session/creation-image-analysis.ts`、`packages/node-engine/src/internal/utility/task-session/creation-quality-commands.ts`；Create `packages/application/src/creation/production-assessment.ts`；Test `apps/desktop/test/utility/generated-asset-analysis.test.ts`、`packages/application/test/production-assessment.test.ts`、`packages/application/test/production-repair-budget.test.ts`。

**Interfaces:** Consumes T1/T4–T7。Produces V2 分析/质量合同及 `ProductionAssessmentV1`；分析来源新增 `generated-publication`，含原 admitted operation、原生成/变换回执、记录与当前选定证明；multi-input 固定角色/对照语义，仍使用现有 VisionAnalysisPort。评估 subject 判别 `asset-package | video`，分别固定 `asset_input_digest` 或 `render_input_digest`。`recordHumanProductionAssessment(input: HumanProductionAssessmentInputV1)` 仅接受主机解析的真实用户记录定位与精确输出。

- [ ] **Step 1:** 写 `analyzes_real_generated_outputs_without_workspace_impersonation`：主参考/候选对照、分镜/片段成功；错误任务/修订/回执拒绝；不能将生成图伪装 Workspace。写 `selection_change_stales_human_pass`、`model_concern_never_becomes_deterministic_fail`，无模型/预算时 not-assessed。修复累计 2 local、1 paid round、最多 3 media nodes；未授予付费为 0；重启/反馈不重置。 关键断言：`expect(report.perceptual.status).toBe("not-assessed"); expect(oldHumanAssessment.current).toBe(false)`。
- [ ] **Step 2:** Run `pnpm exec vitest run apps/desktop/test/utility/generated-asset-analysis.test.ts packages/application/test/production-assessment.test.ts packages/application/test/production-repair-budget.test.ts`；Expected: FAIL。
- [ ] **Step 3:** 核验生成来源/当前选定并按限额物化多输入；资产质量不伪造 render 身份，targets 增加 asset/view/instance/utterance。保留模型 uncertainty/coverage，不让 Agent 自评成为人工结果。只在原账本和冻结受影响图内修复，改资产波及 >3 媒体节点则报影响；原输出/费用保留。
- [ ] **Step 4:** Run Step 2，加 `pnpm exec vitest run packages/domain/test/creation-quality.test.ts packages/application/test/creation-quality.test.ts packages/application/test/creation-repair.test.ts`；Expected: PASS，过期报告保留历史但不能显示为当前通过。
- [ ] **Step 5:** Commit `feat(production): assess generated assets with bounded repairs`。

### Task 9: 薄短剧 Pipeline、完整 host 与现有入口

**Files:** Create `packages/pipelines/src/short-drama/contracts.ts`、`packages/pipelines/src/short-drama/services.ts`、`packages/pipelines/src/short-drama/definition.ts`、`packages/pipelines/src/short-drama/index.ts`、`packages/node-engine/src/internal/utility/short-drama/services.ts`；Modify `packages/pipelines/src/index.ts`、`packages/pipelines/src/definition.ts`、`packages/pipelines/src/runner.ts`、`packages/domain/src/pipeline.ts`、`packages/pipelines/src/full-pipeline-composition.ts`、`packages/pipelines/src/composition-source-contracts.ts`、`packages/agent-planning/src/execution-request.ts`、`packages/agent-planning/src/execution-request-normalizer.ts`、`packages/agent-planning/src/execution-capability-projection.ts`、`packages/agent-contracts/src/creative-plan.ts`、`packages/agent-execution/src/pipeline-command.ts`、`packages/agent-execution/src/managed-start-port.ts`、`packages/agent-execution/src/creation-view.ts`、`packages/node-engine/src/internal/utility/agent/execution-start-port.ts`、`packages/node-engine/src/internal/utility/agent/planning-schemas.ts`、`packages/node-engine/src/internal/utility/agent/service.ts`、`packages/node-engine/src/internal/utility/task-session/creation-intent.ts`、`packages/node-engine/src/internal/utility/assembly.ts`、`apps/desktop/src/renderer/src/features/tasks/CreationWork.tsx`、`resources/skills/screenplay-writing/SKILL.md`、`resources/skills/video-production-planning/SKILL.md`、`resources/skills/video-production-planning/templates/shot-plan.json`、`scripts/compile-agent-skills.mjs`、`apps/desktop/src/renderer/src/localization/catalogs.ts`；Create `resources/skills/asset-preparation/SKILL.md`、`resources/skills/asset-preparation/skill.json`、`resources/skills/short-drama/SKILL.md`、`resources/skills/short-drama/skill.json`；Test `packages/pipelines/test/short-drama.test.ts`、`packages/agent-planning/test/production-execution-request.test.ts`、`apps/desktop/test/utility/drama-creation-flow.test.ts`、`apps/desktop/test/renderer/production-work.test.tsx`。

**Interfaces:** Consumes T1–T8。Produces `createShortDramaDefinition()`；严格 execution request 新分支 `short-drama | asset-preparation`，shared plan/phase/full composition 来源使用真实 pipeline ID。九个内部 step 对应现有创作阶段 brief/research/script/storyboard/assets/rough_cut/final，storyboard barrier 使用 T6，assets 使用 T7，rough_cut 使用原 compose + T8，final 核验真实交付。

- [ ] **Step 1:** 写 `all_policies_reach_real_production_from_existing_entry`：direct 无新确认、plan 批准后继续、interactive 按适用阶段；同入口独立杯子完成且无剧本/声音/视频假产物；视频不能改成资产逃避交付。写已封存剧本采用不重写、生成来源不伪装 Standard、Renderer 只收预览句柄，原导航/布局/入口保留。 关键断言：`expect(confirmStage).not.toHaveBeenCalled(); expect(assetOnlyVideoSubmit).not.toHaveBeenCalled()`。
- [ ] **Step 2:** Run `pnpm exec vitest run packages/pipelines/test/short-drama.test.ts packages/agent-planning/test/production-execution-request.test.ts apps/desktop/test/utility/drama-creation-flow.test.ts apps/desktop/test/renderer/production-work.test.tsx`；Expected: FAIL，入口尚不可达。
- [ ] **Step 3:** 贯通工具 schema、能力目录、host 注册/准入/结果验证/阶段反馈与恢复；更新原方法指导、严格 creative-plan/managed start/规划输入 schema 及 compiler reviewedSkills 注册；增加实际执行方法包但不增加页面入口，不授予超出原准入的新权限。原指导里的必需批准与字符串估时不得阻塞 direct 或覆盖实测时钟；生成 JSON Schema 不再以数组下标猜分支。修改 repo Skills 前按 writing-skills 技能核对编译/测试约束。原 CreationWork 内增加具名视图、对白、真实分镜和状态，拆纯投影 helper 控制文件职责；补现有中英文 locale，不改页面结构。更新所改 Skills 对应编译产物，不整体刷新其他 golden。
- [ ] **Step 4:** Run Step 2，加 `pnpm exec vitest run apps/desktop/test/renderer/workspace-navigation.test.tsx apps/desktop/test/renderer/creation-work-locale.test.tsx apps/desktop/test/utility/creation-mixed-source-flow.test.ts`、`pnpm agent-skills:check`；Expected: PASS。编译前明确检查源改动，再运行 `node --import ./scripts/register-typescript-relative-loader.mjs scripts/compile-agent-skills.mjs --write --accept-reviewed-output` 生成必要清单；编译 diff 仅包含预期 Skills。
- [ ] **Step 5:** Commit `feat(drama): connect complete production to existing creation flows`。

### Task 10: 单集受控闭环、真实样片及能力复审

**Files:** Create `apps/desktop/test/utility/short-drama-pilot.test.ts`、`packages/testing/src/production-fixtures.ts`、`docs/quality/2026-10-20-production-capability-review.md`；Modify `packages/testing/src/index.ts`；Test 新 pilot 及 T4/T9 的原闭环测试。

**Interfaces:** Consumes 全部已实现服务。Produces 带规范断言的 fixture 与 A1–A21/R1–R7/G1–G14 证据矩阵；真实样片记录通过既有任务 JSON/回执/人工评价保存，文档仅引用可核验证据，不保存密钥/私有绝对路径。

- [ ] **Step 1:** 写 `pilot_produces_exact_three_shots_and_partial_edits`：6 人物视图+1 场景+3 真分镜+2 台词+3 视频+1 成片；分离式路线另 2 口型；受控真实本地媒体可 probe，fixture 精确 276 帧。只改字幕模型调用增量 0；只改 B 声音不生成资产/场景；删除源任务后仍能新任务采用。受控人工/视觉状态必须未评估。 关键断言：`expect(captionEditModelCalls).toBe(0); expect(finalProbe.frame_count).toBe(276)`。
- [ ] **Step 2:** Run `pnpm exec vitest run apps/desktop/test/utility/short-drama-pilot.test.ts`；Expected: FAIL，先暴露整链尚未覆盖的实际断点，不以 fixture 自填成功代替生产。
- [ ] **Step 3:** 修复闭环接线缺口，若出现实现缺陷先增加针对其根因的失败测试。通过现有授权/预算制作真实单集样片并记录 A/B 原定台词；用户完整播放人物/服装/场景/声音/嘴型/轴线检查。外部配置/预算/人工缺失时明确保留待验，不伪造通过或将其作为一键用户必需审阅。
- [ ] **Step 4:** Run Step 2，加 `pnpm exec vitest run packages/pipelines/test/asset-preparation.test.ts apps/desktop/test/utility/drama-creation-flow.test.ts`；Expected: PASS。逐项复审 A/R/G，分别记录执行证据、未评估真实效果、不支持和待建能力；当前目标漏洞先补齐，高级动作/多人嘴型/CAD 不隐含启用。
- [ ] **Step 5:** Commit `test(drama): prove single episode and generic asset workflows`。继续多集计划，不在此处运行最终 `verify:task`；真实单集产品验收未具备时可继续纯剧集合同/受控测试，但禁止宣告真实多集生产已启用。
