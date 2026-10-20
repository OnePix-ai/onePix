# onePix 共享资产空间 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 使素材和主体资产能够独立于生产任务，按全局/项目精确版本保存、发现、采用和迁移。

**Architecture:** 不可变版本清单与完整媒体发布到原文件空间，持久 owner 保留发布/引用证据。应用端口核验源和目标准入，将包内条目映射成当前任务引用；目录只是投影。

**Tech Stack:** 严格 TypeScript、Zod、Vitest、现有 task resources/artifacts/native publication、受控流式文件 I/O。

**Spec:** [共享设计](../specs/2026-10-19-media-asset-spaces-review-design.md)，执行总约束和介质数值见 [总计划](2026-10-20-production-implementation.md)。

## Global Constraints

- `global` 指本地用户空间，`project` 由稳定 `project_id` 标识；输出位置不改变资产归属。
- 保存原文件、旧产物及证据；升级、重建目录和历史删除不得清空原件。
- 发布使用 `<scope-root>/onepix-output/<publication-task-id>/media/<publication-task-id>/`；不扩改 generic Workspace copy 的单根权限。
- JSON 为事实来源，版本包不可变；索引、预览、相同 hash 和路径不是授权证明。
- 不新增第五种资源、全局资产页或媒体内核；遵守总计划的大小限制、TDD 和最终验证规则。

## Review Focus

1. 历史删除与发布保留并发：T4 验证保留先于删除且失败关闭。
2. 相同 hash 的未授权项目包：T3/T8 仍拒绝发现/采用。
3. 中断点落在发布成功而回执/目录未保存之间：T2 恢复原发布身份。
4. 相对路径穿越、软/硬链接、Unicode 重名和包文件数量炸弹：T1/T6 有界拒绝。
5. 根迁移及文件被用户替换：T5 不通过扫描相同 hash 自动恢复权限。

---

测试断言示例中的有效输入/端口 spy/媒体 observation 在对应测试文件内建立，不从未来生产结果自填成功；字段名同时固定新增合同的可观察结果。其余失败类别各自参数化覆盖。

## 文件职责

`domain/src/asset-version.ts` 定义可迁移数据合同；`application/src/assets/` 放纯闭包编译及应用端口；`persistence/src/asset-*-store.ts` 保管独立记录和引用；`node-engine/.../utility/assets/` 承担实际 owner。新增目录各有窄 `index.ts`，只从对应包现有公开入口导出必要合同/服务。此处不实现人物、对白或剧集专用逻辑。

### Task 1: 范围版本与闭包合同

**Files:** Create `packages/domain/src/asset-version.ts`、`packages/application/src/assets/contracts.ts`、`packages/application/src/assets/manifest.ts`、`packages/application/src/assets/index.ts`；Modify `packages/domain/src/index.ts`、`packages/application/src/index.ts`；Test `packages/domain/test/asset-version.test.ts`、`packages/application/test/asset-manifest.test.ts`。

**Interfaces:** Produces `AssetVersionRefV1`、`AssetVersionManifestV1`、`AssetPublicationV1`、`AssetAdoptionReceiptV1`、`AssetReferenceGraphV1`、`AssetTransferManifestV1` 及同名 camelCase schema；`validateAssetClosure(manifest: AssetVersionManifestV1, entries: readonly AssetEntryObservationV1[]): void`。`AssetEntryObservationV1` 是已读条目的 ID/path/byte_count/digest/media_type 观测，不接受绝对路径作为稳定身份。清单分 `media | subject`，subject 定义/视图以条目 ID 引用；发布清单不嵌入自己的未来回执。

- [ ] **Step 1:** 写 `rejects_incomplete_or_escaping_closure`：缺条目、重复 ID/规范化路径、`../`、绝对路径、错误 hash、未来回执循环均拒绝；普通音频清单不要求视图，项目范围缺 `project_id` 拒绝。 关键断言：`expect(() => validateAssetClosure(manifest, missingEntryObservations)).toThrow()`。
- [ ] **Step 2:** Run `pnpm exec vitest run packages/domain/test/asset-version.test.ts packages/application/test/asset-manifest.test.ts`；Expected: FAIL，尚无合同/闭包编译器。
- [ ] **Step 3:** 实现严格版本合同与 `validateAssetClosure`；每项 JSON ≤1,000,000 字节，最多 128 文件/2 GiB，区分运行必需/历史声明/可选复现材料，防止把必要媒体标为可选。
- [ ] **Step 4:** 运行 Step 2；Expected: PASS，合法媒体/主体包可解析，错误闭包在效果之前拒绝。
- [ ] **Step 5:** 仅 stage 本任务文件并 commit `feat(assets): define scoped immutable asset versions`。

### Task 2: 独立发布记录及可恢复事务

**Files:** Create `packages/application/src/assets/publication-service.ts`、`packages/persistence/src/asset-publication-store.ts`、`packages/node-engine/src/internal/utility/assets/publication-owner.ts`；Modify `packages/node-engine/src/internal/utility/project-output-publisher.ts`、`packages/node-engine/src/internal/utility/task-session/workspace-publication-owner.ts`、各包现有公开入口；Test `packages/persistence/test/asset-publication-store.test.ts`、`apps/desktop/test/utility/asset-publication-owner.test.ts`。

**Interfaces:** Consumes T1。Produces `AssetPublicationPort.publish(request: AssetPublishRequestV1, signal: AbortSignal): Promise<AssetPublicationV1>`、`AssetPublicationStore.load(operationId: string)` / `createIntent(intent: AssetPublicationIntentV1)` / `commitReceipt(operationId: string, receipt: AssetPublicationV1)`。请求绑定当前工作/原资产结果、目标范围、预期修订；intent 固定新 publication task/operation IDs、完整 payload digest 和根绑定，Store 在普通 `tasks/<id>` 生命周期之外保存记录。

- [ ] **Step 1:** 写 `reconciles_original_publish_after_each_crash_point`：payload 后、native 提交后、保存回执后、更新目录前分别中断；重启保留相同发布身份，模型调用数为 0，已完成原任务产物集合/digest 不变；同幂等 ID 换 payload 拒绝。 关键断言：`expect(resumed.publication_task_id).toBe(original.publication_task_id); expect(modelSubmit).not.toHaveBeenCalled()`。
- [ ] **Step 2:** Run `pnpm exec vitest run packages/persistence/test/asset-publication-store.test.ts apps/desktop/test/utility/asset-publication-owner.test.ts`；Expected: FAIL，缺少独立发布事务。
- [ ] **Step 3:** 实现“核验原结果→拷贝完整 payload→持久 intent→原 owner 发布→保存真实回执→CAS 目录”；复用原 native 发布检查，禁止从索引推断发布完成。普通历史任务发布检查保持严格，新增 owner 使用自己的准入和输出身份。
- [ ] **Step 4:** Run Step 2，加 `pnpm exec vitest run packages/persistence/test/project-output-intent-store.test.ts`；Expected: PASS，断点均恢复原操作且不覆盖旧输出。
- [ ] **Step 5:** Commit `feat(assets): publish complete versions with durable receipts`。

### Task 3: 跨任务及跨空间采用

**Files:** Create `packages/application/src/assets/adoption-service.ts`、`packages/persistence/src/asset-adoption-store.ts`、`packages/node-engine/src/internal/utility/assets/adoption-owner.ts`；Modify `packages/node-engine/src/internal/main/planning-workspace-resolution.ts`、`packages/node-engine/src/internal/utility/task-session/creation-source-adoption.ts`；Test `packages/application/test/asset-adoption.test.ts`、`apps/desktop/test/utility/asset-adoption-owner.test.ts`。

**Interfaces:** Consumes T1/T2。Produces `AssetAdoptionPort.adopt(request: AssetAdoptionRequestV1, signal: AbortSignal): Promise<AssetAdoptionReceiptV1>`；request 包含源 `AssetVersionRefV1`、目标 task/work、采用或显式派生目标，不接受任意绝对路径或调用者自签 grant。输出逐条 `entry_id → new ResourceRef | ArtifactRef`，JSON 内部引用经条目表重编译，历史任务 ID 仅留来源证据。

- [ ] **Step 1:** 写 `requires_both_scope_grants_and_new_task_refs`：global→project、A→B 分别验证读/写两端；复制旧 task ID 或只有相同 hash 均失败；项目成片输出 global 不新增全局资产；显式推广仅复制选定闭包并分配新资产身份。 关键断言：`expect(adoption.entries.every(entry => entry.target.task_id === targetTaskId)).toBe(true)`。
- [ ] **Step 2:** Run `pnpm exec vitest run packages/application/test/asset-adoption.test.ts apps/desktop/test/utility/asset-adoption-owner.test.ts`；Expected: FAIL。
- [ ] **Step 3:** 主机从原准入解析两端根和归属，逐项核验、物化、保存当前采用证明；跨根不走 generic copy，也不扩大其参数；派生保留新旧 ID 映射。授权撤销阻止新效果，旧快照按既有展示授权保留。
- [ ] **Step 4:** Run Step 2，加 `pnpm exec vitest run apps/desktop/test/utility/creation-source-adoption.test.ts packages/agent-execution/test/workspace-commands.test.ts`；Expected: PASS。
- [ ] **Step 5:** Commit `feat(assets): adopt exact versions across authorized scopes`。

### Task 4: 引用图与删除保留

**Files:** Create `packages/persistence/src/asset-reference-store.ts`、`packages/application/src/assets/lifecycle-service.ts`、`packages/node-engine/src/internal/utility/assets/retention-owner.ts`；Modify `packages/persistence/src/history-deletion.ts`、`packages/node-engine/src/internal/utility/assembly.ts`；Test `packages/persistence/test/asset-retention.test.ts`、`packages/persistence/test/history-deletion.test.ts`。

**Interfaces:** Consumes T2/T3。Produces `AssetRetentionPort.prepareHistoryDeletion(taskId: TaskId, signal: AbortSignal): Promise<void>`、`AssetReferenceStore.addEdges(edges: readonly AssetReferenceEdgeV1[]): Promise<void>`、`AssetLifecycleService.archive(version: AssetVersionRefV1): Promise<void>`。删除前核验唯一闭包/证明已保留；图、发布/采用证据与必要原件不能只在将被删除的任务目录。

- [ ] **Step 1:** 写 `published_asset_survives_generator_and_publisher_history_deletion`：实际删除两种历史后在新任务采用成功，全部 digest 相同；保留拷贝失败则删除不发生；发布/删除竞争不能清掉唯一原件。归档不使历史采用变为无效，也不等于真正删除。 关键断言：`expect(adoptedAfterHistoryDeletion.version.digest).toBe(published.version.digest)`。
- [ ] **Step 2:** Run `pnpm exec vitest run packages/persistence/test/asset-retention.test.ts packages/persistence/test/history-deletion.test.ts`；Expected: FAIL，新保留 owner 未接线。
- [ ] **Step 3:** 接入真实 history deletion 的锁顺序和删除前保留屏障，引用写入 CAS/幂等；被引用版本的真正删除返回影响，不自动永久回收。只在版本已存在独立闭包后允许清理普通历史数据。
- [ ] **Step 4:** Run Step 2；Expected: PASS，包括原有未发布普通历史可正常删除的回归。
- [ ] **Step 5:** Commit `feat(assets): retain reusable versions beyond task history`。

### Task 5: 根迁移与文件变化

**Files:** Create `packages/application/src/assets/location-service.ts`、`packages/node-engine/src/internal/utility/assets/location-owner.ts`；Modify `packages/persistence/src/asset-publication-store.ts`、`packages/node-engine/src/internal/main/planning-workspace-resolution.ts`；Test `apps/desktop/test/utility/asset-location-owner.test.ts`。

**Interfaces:** Consumes T2–T4。Produces `AssetLocationPort.verify(version: AssetVersionRefV1, signal: AbortSignal): Promise<AssetLocationStatusV1>` 和 `rebind(request: AssetRootRebindRequestV1, signal: AbortSignal): Promise<void>`；状态为 `available | missing | changed | damaged | root-unbound`，可信 rebind 绑定现有 root identity/revision 后核验完整闭包，逻辑版本不变。

- [ ] **Step 1:** 写 `moves_keep_identity_but_do_not_grant_hash_search`：可信迁移后采用成功且 ID/digest 不变；根不匹配、改名、改字节分别报状态，不扫描其他根、不取同名最新版、不调用模型；旧快照仍能读取。 关键断言：`expect(reboundVersion).toEqual(originalVersion); expect(modelSubmit).not.toHaveBeenCalled()`。
- [ ] **Step 2:** Run `pnpm exec vitest run apps/desktop/test/utility/asset-location-owner.test.ts`；Expected: FAIL。
- [ ] **Step 3:** 分离稳定身份与物理定位器；复用现有根重新绑定/文件身份验证，对变化返回候选新修订来源。不可写根不回退到伪已发布状态。
- [ ] **Step 4:** Run Step 2，加 `pnpm exec vitest run packages/persistence/test/native-global-root-loss.test.ts`；Expected: PASS。
- [ ] **Step 5:** Commit `feat(assets): track changed packages and trusted root moves`。

### Task 6: 完整目录包导入导出与已有媒体登记

**Files:** Create `packages/application/src/assets/transfer-service.ts`、`packages/node-engine/src/internal/utility/assets/transfer-owner.ts`；Modify `packages/application/src/assets/contracts.ts`；Test `packages/application/test/asset-transfer.test.ts`、`apps/desktop/test/utility/asset-transfer-owner.test.ts`。

**Interfaces:** Consumes T1–T5。Produces `AssetTransferPort.export(request: AssetExportRequestV1, signal: AbortSignal): Promise<AssetTransferManifestV1>` / `import(request: AssetImportRequestV1, signal: AbortSignal): Promise<AssetPublicationV1>`；export 指定受控目标，import 仅接受经 Workspace 接入的目录快照；`AssetTransferEvidenceV1` 区分本地可核验执行与外部 Provider/人工声明。

- [ ] **Step 1:** 写 `imports_without_original_tasks_and_preserves_claim_trust`：删除源安装任务后导出目录仍可导入，新任务引用和新本地身份成立；原人工 passed 仅是导入声明；缺媒体、链接、穿越、129 文件、超总量失败。登记已有历史媒体不调用模型、不改原回执。 关键断言：`expect(importedEvidence.human_assessment.trust).toBe("imported-claim"); expect(modelSubmit).not.toHaveBeenCalled()`。
- [ ] **Step 2:** Run `pnpm exec vitest run packages/application/test/asset-transfer.test.ts apps/desktop/test/utility/asset-transfer-owner.test.ts`；Expected: FAIL。
- [ ] **Step 3:** 导出必要闭包及清单，排除密钥、授权 token、绝对私有路径和过期预览；导入重新核验格式/字节/两端范围，以本地发布事务登记新身份。文件顺序不影响规范摘要。
- [ ] **Step 4:** Run Step 2；Expected: PASS，并验证用户源目录逐字节不变。
- [ ] **Step 5:** Commit `feat(assets): transfer portable packages without inherited authority`。

### Task 7: 有界大媒体采用与端到端预检

**Files:** Create `packages/application/src/assets/media-policy.ts`；Modify `packages/persistence/src/task-resource-store.ts`、`packages/node-engine/src/internal/utility/assets/adoption-owner.ts`、`packages/node-engine/src/internal/utility/task-session/creation-asset-analysis.ts`、`packages/provider-adapters/src/direct-media/materialization.ts`；Test `packages/persistence/test/task-resource-media-policy.test.ts`、`apps/desktop/test/utility/asset-media-materialization.test.ts`。

**Interfaces:** Consumes T3/T6。Produces `assertAssetMediaRoute(input: AssetMediaRouteInputV1): void`，输入包括媒体种类、实测 byte_count/格式、准入用途、存储/采用/分析或 Provider 消费者能力。新增 `TaskResourceStore.importProductionMedia(input: ProductionMediaImportInputV1, signal: AbortSignal): Promise<ResourceRef>`；`ProductionMediaImportInputV1` 在 `application/src/assets/contracts.ts` 定义 task_id、介质、byte_count、expected_digest 和受 host 核验的来源/准入定位，使用现有分块读写协议及不可变 hash。不得通过不带准入的 `putJson` 或 generic `copyInto` 放开上限。

- [ ] **Step 1:** 写 `accepts_each_limit_and_rejects_one_byte_over_before_dispatch`：JSON 1,000,000、image 16 MiB、audio 64 MiB、video 512 MiB、document 20 MiB、包 2 GiB；各测试 N−1/N/N+1，数据用流生成而不分配巨型 Buffer；消费者较小上限优先，超限 Provider submit=0。 关键断言：`expect(() => assertAssetMediaRoute(oneByteOverInput)).toThrow(); expect(providerSubmit).not.toHaveBeenCalled()`。
- [ ] **Step 2:** Run `pnpm exec vitest run packages/persistence/test/task-resource-media-policy.test.ts apps/desktop/test/utility/asset-media-materialization.test.ts`；Expected: FAIL，现有 16 MiB 媒体链无法完成这些受准入用例。
- [ ] **Step 3:** 实现分介质策略和有界流式物化，重用源读/写 owner；分析只采样其获准范围，原件可用与分析覆盖分开，解码失败拒绝；不压缩/裁音或用缩略图替代输入。大视频路线只有存储到消费者全链支持才可执行。
- [ ] **Step 4:** Run Step 2，加 `pnpm exec vitest run packages/persistence/test/task-resource-store.test.ts packages/persistence/test/task-json-resource.test.ts`；Expected: PASS，原通用资源/JSON 安全上限保持。
- [ ] **Step 5:** Commit `feat(assets): materialize admitted media with bounded streaming`。

### Task 8: 有界目录、现有文件呈现与基础接线

**Files:** Create `packages/application/src/assets/catalog-service.ts`、`packages/persistence/src/asset-catalog-store.ts`、`packages/node-engine/src/internal/utility/assets/catalog-owner.ts`；Modify `packages/contracts/src/workspace-ui.ts`、`packages/agent-contracts/src/workspace.ts`、`packages/agent-execution/src/host-workspace-commands.ts`、`packages/node-engine/src/internal/utility/assembly.ts`、`apps/desktop/src/renderer/src/features/projects/ProjectFileTree.tsx`、`apps/desktop/src/renderer/src/features/projects/ProjectFilePreview.tsx`、`apps/desktop/src/renderer/src/localization/catalogs.ts`；Test `apps/desktop/test/utility/asset-catalog-owner.test.ts`、`apps/desktop/test/renderer/project-file-tree.test.tsx`。

**Interfaces:** Consumes T1–T7。Produces `AssetCatalogPort.query(query: AssetCatalogQueryV1, signal: AbortSignal): Promise<AssetCatalogPageV1>`；query 有名称/类型/视图条件，最多返回 50 项、带 cursor，只在主机核验的当前全局/项目范围查询。状态分别表示存在、视图齐备、可采用、消费者能力、已评估和当前选用，不压成一个 ready。

- [ ] **Step 1:** 写 `catalog_never_leaks_other_projects_or_merges_duplicate_names`：A/B 同名不合并，未授权项目不可见；第 51 条分页；重建索引不建立发布权限；有三张图但未评估时 UI 显示未评估，沿用原文件点击/预览路径。 关键断言：`expect(page.items.some(item => item.version.scope.kind === "project" && item.version.scope.project_id === unauthorizedProjectId)).toBe(false)`。
- [ ] **Step 2:** Run `pnpm exec vitest run apps/desktop/test/utility/asset-catalog-owner.test.ts apps/desktop/test/renderer/project-file-tree.test.tsx`；Expected: FAIL，新目录字段/查询不存在。
- [ ] **Step 3:** 接线严格查询命令、已发布清单重建和现有文件元数据/摘要；采用/发布动作仍经 T2/T3 owner。保留导航 DOM/原选择操作，新增本地化字符串，不添加独立资产页面。
- [ ] **Step 4:** Run Step 2，加 `pnpm exec vitest run packages/agent-execution/test/workspace-commands.test.ts apps/desktop/test/renderer/workspace-navigation.test.tsx`；Expected: PASS。按总计划 G1–G14 核对基础已覆盖部分；G13 留给下一份计划。
- [ ] **Step 5:** Commit `feat(assets): expose scoped versions through existing file surfaces`，继续执行单集计划。
