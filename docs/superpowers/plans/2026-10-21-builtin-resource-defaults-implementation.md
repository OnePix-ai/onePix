# 内置资源默认生效 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 内置知识、技能、样式默认启用并实际可用；显式选择进入创作上下文，未选择时 Agent 可以自主发现、读取和采用。

**Architecture:** 在现有共享资源源头建立主机校验后的内置就绪状态，知识在初始化阶段自动准备本地索引。区分源可用、任务执行授权、样片缓存；复用资源工具、当前作品的 `resource_bindings` 和 `revise_document`，不新增第二套采用记录或运行器。

**Tech Stack:** pnpm workspaces、严格 TypeScript、Zod、Vitest、React，现有 JSON 存储和 Native 文件操作边界。

**Spec:** `docs/superpowers/specs/2026-10-21-builtin-resource-defaults-design.md`（用户已确认）。用户已于 2026-10-21 确认计划，选择当前会话顺序实现。

## Global Constraints

- 项目未发布，直接实现当前理想契约，不保留旧格式兼容、迁移或两套并行生效规则。
- 素材和生成媒体始终保留。不操作本机真实用户数据，不读取或使用会话中曾提供的 API 密钥。
- 保留一键成片、规划批准后连续执行和选定的阶段审阅策略；不新增强制确认。
- 资源列表、详情等只读请求不隐式执行校验、索引、渲染或模型调用。
- 包来源证明不冒充某个用户任务完成过技能试用，也不构成工具、网络、文件或付费调用授权。
- 自定义资源继续使用其自己的保存、校验和试用流程。
- 采用 TDD，先运行最小失败用例，再实现并运行直接回归。不运行全量验证、E2E、打包、性能、稳定性或发布证据门禁，不调用外部模型；最终执行受影响类型检查。
- 使用已统一的 `.onepix/config`、`data`、`cache`；保留现有五份未跟踪的 2026-10-20 计划文件，不混入提交。

## Review Focus

1. 新安装、重启及索引缓存损坏：有效源可自动就绪，损坏索引不能伪报 ready，恢复只涉及派生缓存。（任务 1）
2. 伪造内置身份、摘要或跨项目引用：不能获得包信任或读取别的项目资源。（任务 1、2、4）
3. 已选资源过大、分页、集合、依赖闭包：不能静默丢失选择，也不能把元数据或节选当成全文。（任务 2、4）
4. 读取时及执行前撤销权限：可读取方法说明，未授权动作仍失败，不能污染原任务授权或重复派发。（任务 2、3、6）
5. 恢复时目录增量为空、自主采用后再次修改样式：仍可发现资源，显式选择和锁定始终优先，其他资源绑定不能被样式重绑删除。（任务 3、4、6）

## 文件职责与顺序

- `resources/packaged-resource-readiness.ts`：新增，主机内部管理精确包来源的校验及就绪；不暴露启用或任意写状态的 Agent 工具。
- `resources/sources.ts`、`creation-access.ts`、`assembly.ts`：共享一次显式初始化及只读源，Desktop/CLI 使用同一结果。
- `skill-guidance.ts`、`creation-resources.ts`、`planning-guidance.ts`：真实方法/知识内容集成，指导内容与执行授权分离。
- `system-style-preparation.ts`、`style-preview-cases.ts`、`settings-service.ts`：实际渲染的原任务准备与独立样片缓存。
- `creation-resource-discovery.ts`、`creation-runner-factory.ts`：当前目录摘要和作品绑定重读，不新增采用存储。
- 现有资源 Workbench、选择器及相关单测：展示真实可用性和独立预览状态。

所有下述新文件路径均相对于仓库根目录；任务按 1→2→3→4→5→6 执行。接口强相关，推荐由同一个实现者顺序执行，最后独立审查。

### Task 1: 共享初始化、包来源就绪与真实知识索引

**Files:**
- Create: `packages/node-engine/src/internal/utility/resources/packaged-resource-readiness.ts`
- Modify: 同目录的 `packaged-inventory.ts`、`sources.ts`、`system-availability.ts`、`creation-access.ts`；`packages/node-engine/src/internal/utility/assembly.ts`
- Modify: `packages/persistence/src/knowledge-projection-store.ts`
- Create tests: `apps/desktop/test/utility/packaged-resource-readiness.test.ts`、`packages/persistence/test/knowledge-projection-readiness.test.ts`
- Modify tests: `apps/desktop/test/utility/creation-resource-sources.test.ts`、`system-resource-availability.test.ts`

**Interfaces:** 新模块导出 `createPackagedResourceReadiness()`，返回 `initialize(options):Promise<void>`、`read(ref:ResourceRevisionRef):Promise<ResourceState|undefined>`、`assert(ref:ResourceRevisionRef):Promise<void>`。`initialize` 的具名 options 包含现有 `inventory`、`knowledge:KnowledgeResourceOwner`、`index:Pick<FileKnowledgeProjectionStore,"ensure">`、`styles:Pick<ResourceOwnerRepository<StyleSourceBody>,"readRevision">`、`files:ResourceAttachmentStore`、`resourcesRoot:string`、`policyKeys:DesktopCreationResourceSourcesOptions["policyKeys"]`、`now:()=>string`、`signal:AbortSignal`。`sources.ts` 在构建 repositories 后初始化，完成前不返回源集合；返回值只暴露 `readiness:{read,assert}`，不暴露 initialize 或内部 Map。库存的 state 回调连接该控制器，替换旧内置 availability/trial 回执覆盖。

`FileKnowledgeProjectionStore.ensure(context:ResourceMutationContext,content:KnowledgeDocumentRevision,guard?:ResourceVersionEffectGuard):Promise<ResourceResult<ResourceProjectionOutcome>>` 校验或重建真实索引；不修改来源、启用状态或用户文件。`DesktopCreationResourceSourcesOptions` 增加必需的 `now:()=>string`、`signal:AbortSignal`，生产传入已有 clock/creatorResourcePublication.signal，测试传入受控时钟和测试信号。`createDesktopCreationResourceAccess` 增加 `initialize():Promise<Sources>`；`sources():Promise<Sources>` 只返回已经初始化的结果，未初始化则拒绝，失败重试也只能由 initialize 发起。assembly 将当前 sources 初始化调用改为 initialize，避免失败后只读请求触发写入。

- [x] **Step 1 — 写 RED 用例。** `builtin readiness: fresh and restarted sources are enabled and usable` 使用真实 resources 及临时 root，逐项断言 `requested_enabled===true`、`effective_ref===ref`、`validation.state==="passed"`。知识文档必须真实搜索到已知正文及 citation；集合/技能/样式的 source projection 为 `not_required`，知识文档索引为 `ready`。第二次初始化不调用模型、FFmpeg 或技能试用，读取列表不新增写操作。

```ts
for (const item of page.items) {
  expect(item.status.requested_enabled).toBe(true);
  expect(item.status.effective_ref).toEqual(item.ref);
  expect(item.status.validation.state).toBe("passed");
}
expect(search.indexed).toBe(true);
expect(search.items[0]?.citation.resource_ref).toEqual(documentRef);
```
- [x] **Step 2 — 增加失败边界并运行。** 测试名统一 `builtin readiness:`：缺字体/附件、来源摘要变化、伪造 custom/system 身份均不能获得有效状态；损坏派生索引不能复用为 ready；初始化中取消必须拒绝且不向调用者返回部分就绪的源集合。运行 `pnpm exec vitest run apps/desktop/test/utility/packaged-resource-readiness.test.ts -t 'builtin readiness:'`，确认因缺少真实就绪能力失败。
- [x] **Step 3 — 实现初始化。** 使用 `StyleSourceValidator` 及真实字体/附件读取；技能必须对应 `loadCompiledAgentSkills` 的精确 bundle、说明和依赖；知识集合先校验，文档验证正文/附件后调用 ensure。按依赖顺序执行，不添加无界并发；取消时等待所有已启动工作收束后拒绝。只发布实际检查通过的精确版本；资源失败保留 issues，依赖失败影响其依赖者。初始化使用现有主机受控写生命周期，禁止伪造用户任务或借用另一任务授权。assembly 在接受资源请求前显式 await 初始化；读入口仅使用已初始化结果。
- [x] **Step 4 — 实现并验证缓存恢复。** ensure 验证真实 manifest/chunks；有效缓存只读复用。仅受管派生索引的缺失或内容损坏允许保留诊断后重建，仍使用原生记录锁和身份验证；权限、symlink、目录身份变化等错误原样失败。新增 persistence 用例 `builtin index: reuse, rebuild and preserve source files`，同时校验 root 外哨兵文件字节不变。运行 `pnpm exec vitest run apps/desktop/test/utility/packaged-resource-readiness.test.ts packages/persistence/test/knowledge-projection-readiness.test.ts -t 'builtin readiness:|builtin index:'`，期望 PASS；不要重置整棵用户目录。
- [x] **Step 5 — 提交。** 检查差异只涉及包就绪、知识索引和相关测试，`git diff --check` 后提交 `feat: initialize builtin resources as usable sources`。

### Task 2: 选中的知识和技能进入对话及规划

**Files:**
- Create: `packages/library-management/src/skill-guidance.ts`、`packages/library-management/test/skill-guidance.test.ts`
- Modify: `packages/library-management/src/index.ts`、`skill-runtime.ts`；`packages/node-engine/src/internal/utility/task-session/creation-resources.ts`
- Modify: `packages/node-engine/src/internal/utility/resources/planning-guidance.ts`、`planning-methods.ts`、`planning-knowledge.ts`、`skill-invocation-sources.ts`、`creator-commands.ts`、`host.ts`
- Test: `apps/desktop/test/utility/creation-resources.test.ts`、`planning-methods.test.ts`、`planning-shared-knowledge.test.ts`、`skill-invocation-sources.test.ts`；`packages/library-management/test/skill-runtime.test.ts`

**Interfaces:** 新增窄导出 `readSkillGuidance(context:ResourceAccessContext,refs:readonly ResourceRevisionRef[],sources:Pick<SkillResourceOwner,"readEffectiveSource">):Promise<readonly SkillEffectiveSource[]>`，解析精确依赖闭包并重检来源，不解析运行权限或执行工具。保持 `TaskBoundSkillRuntime.snapshot(context,required)`、`requireSkillRuntimeGrants` 的实际执行语义；将可共享的精确依赖遍历放入同一模块，禁止复制一套不同的身份规则。`CreationResolvedResources` 继续返回真实 pages/diagnostics；规划继续使用现有 method_metadata/planning_methods 投影。

主机内部的 `skillInvocationSources(owner,builtin)` 增加必需参数 `builtin:{isSystemId(kind:ResourceIdentity["kind"],id:string):boolean;assert(ref:ResourceRevisionRef):Promise<void>}`，只从任务 1 的 inventory/readiness 接入。真实内置来源校验通过后，运行资格不再要求 effect example 的试用 controlled_input；自定义来源保留现有验证门槛。同步修改 host.ts、planning-methods.ts 和 creation-resources.ts 的调用，不能传一个无来源证明的 `trusted:true`。

- [x] **Step 1 — 写 RED 用例。** `builtin integration: selected skill guidance survives missing execution grants` 选择真实内置 effect skill，无网络/写权限时模型上下文仍含其真实 SKILL.md 和精确依赖；diagnostics 说明缺失能力。调用相应真实命令授权入口则拒绝，断言工具派发次数为 0。

```ts
expect(result.pages.find(page => page.ref.kind === "skill")?.ref).toEqual(selectedSkill);
expect(result.pages.find(page => page.ref.kind === "skill")?.text).toBe(skillText);
expect(toolDispatch).not.toHaveBeenCalled();
expect(collectionPages.some(page => page.source.kind === "knowledge_section")).toBe(true);
```

其中 skillText 是临时库中实际完整读取的小型已选说明文件，collectionPages 来自真实已选集合的加载结果；不得用假方法正文替代。
- [x] **Step 2 — 写知识及边界用例并运行。** `builtin integration: selected collection exposes documents and citations` 选择集合后存在集合描述、真实文档页与可继续读取的引用。测试多选、UTF-8 分页、32 层/128 节点技能依赖上限、跨项目引用和上下文溢出；溢出明确 `context_limit`，不能静默删项。运行 `pnpm exec vitest run apps/desktop/test/utility/creation-resources.test.ts packages/library-management/test/skill-guidance.test.ts -t 'builtin integration:'`，确认预期失败。
- [x] **Step 3 — 实现指导内容集成。** 对话、初始化和规划选择均使用 readSkillGuidance；正文采用现有资源 reader 的摘要/页范围校验，保持节选标记。集合解析其当前精确文档集合，初始正文按既有上下文边界读取，剩余部分保留分页工具入口。移除内置技能使用前的 creator trial/prove 门槛和 effect example controlled-input 门槛；这些试用机制只服务自定义资源验证，不把“读取说明”视作执行许可。
- [x] **Step 4 — 直接回归。** 上述新增用例 PASS；运行 `pnpm exec vitest run packages/library-management/test/skill-runtime.test.ts apps/desktop/test/utility/skill-invocation-sources.test.ts apps/desktop/test/utility/planning-methods.test.ts apps/desktop/test/utility/planning-shared-knowledge.test.ts`。保留执行前权限重检、自定义技能试用及来源变更拒绝覆盖，替换旧内置不可用断言。
- [x] **Step 5 — 提交。** `git diff --check` 后提交 `feat: integrate builtin knowledge and skill guidance`。

### Task 3: 样式可用、实际渲染准备与样片缓存解耦

**Files:**
- Modify: `packages/node-engine/src/internal/utility/resources/system-style-preparation.ts`、`system-knowledge-preparation.ts`、`style-preview-cases.ts`、`settings-service.ts`、`creation-access.ts`
- Modify: `packages/node-engine/src/internal/utility/task-session/creation-resources.ts`
- Test: `apps/desktop/test/utility/system-style-preparation.test.ts`、`system-knowledge-preparation.test.ts`、`creation-resource-access.test.ts`；`apps/desktop/test/utility/creation-composition-service.test.ts`

**Interfaces:** 保持现有 `prepareCreator`、`verifyCreator` 和确定性管线接入签名。内置源状态从任务 1 的 readiness.assert 读取；原任务 owner、request/checkpoint digest、取消和原生生命周期校验仍由现有执行准备承担。代表样片统一使用已有 `DesktopStylePreviewCases.prepare/read`，默认 sample 为 `{schema_version:1,id:"scene-long-zh",aspect:"9:16"}`；保留另两个现有样例与比例选项。内置 preview 查询不依赖 `ResourceState.status.projection.manifest_ref`。

- [x] **Step 1 — 写 RED 用例。** `builtin style: effective source does not require a preview`：真实源有效且无样片时可选用；对话采用/普通读取不会调用 render。`builtin style: selected rules reach actual composition inputs`：使用现有本地媒体 fixture，断言选定 layout/brand 精确 ref、字体、排版规则进入真实 composition 输入与其产物描述，不以 UI 标签代替实际绑定。

```ts
expect(style.state.status.effective_ref).toEqual(selectedStyle);
expect(style.state.status.projection.state).toBe("not_required");
expect(renderPreview).not.toHaveBeenCalled();
expect(composition.document.resource_bindings.some(binding =>
  JSON.stringify(binding.ref) === JSON.stringify(selectedStyle))).toBe(true);
```
- [x] **Step 2 — 运行最小失败集。** `pnpm exec vitest run apps/desktop/test/utility/system-style-preparation.test.ts apps/desktop/test/utility/creation-composition-service.test.ts -t 'builtin style:'`，确认旧预览前置门槛失败。
- [x] **Step 3 — 实现解耦。** 内置源就绪与 per-task rendering admission 分离；首次真实渲染仍在原 pipeline owner 内准备必需的确定性输入。样片仅在显式预览请求下建立原缓存操作/manifest，失败不撤销已校验的源可用性。内置知识准备入口改为重检初始化索引，移除每任务重复索引的门槛。自定义资源自身流程不借此跳过验证。
- [x] **Step 4 — 直接回归。** 运行 `pnpm exec vitest run apps/desktop/test/utility/system-style-preparation.test.ts apps/desktop/test/utility/system-knowledge-preparation.test.ts apps/desktop/test/utility/creation-resource-access.test.ts`，期望 PASS。保留原任务身份、request digest、取消和篡改 manifest 的负例；未授权生成、撤销后的派发和另一任务借用准备结果仍失败。不执行整条外部视频生成。
- [x] **Step 5 — 提交。** `git diff --check` 后提交 `refactor: decouple builtin style readiness from previews`。

### Task 4: 未选择时的资源发现与自主采用

**Files:**
- Create: `packages/node-engine/src/internal/utility/resources/creation-resource-discovery.ts`
- Modify: `packages/agent-contracts/src/creation.ts`；`packages/node-engine/src/internal/utility/task-session/creation-runner-factory.ts`、`creation-resources.ts`、`creation-resource-commands.ts`、`creation-phase-feedback.ts`
- Modify: `packages/node-engine/src/internal/utility/resources/creation-access.ts`、`planning-guidance.ts`；`packages/agent-runtime/src/creation-adapter.ts`
- Test: `apps/desktop/test/utility/creation-runner-factory.test.ts`、`creation-resource-commands.test.ts`、`creation-resource-access.test.ts`；`packages/agent-execution/test/creation-runner.test.ts`；`packages/agent-contracts/test/creation.test.ts`

**Interfaces:** `readCreationResourceDirectory(sources:Awaited<ReturnType<typeof createDesktopCreationResourceSources>>,access:ResourceAccessContext,signal:AbortSignal):Promise<ResourceCatalogPage>` 使用真实 catalog，查询 knowledge/skill/style，`limit:16`，保留 next_cursor、目录版本及可用状态，不读正文。在 `creationExecutionInputsSchema` 添加可选 `resource_directory:resourceCatalogPageSchema`，当前 Desktop/CLI 的 turn 每次提供；纯内核无资源宿主时无需伪造目录。保持现有 resource_catalog 变更通知，不把摘要当成采用证明。

`CreationResourceBoundary.boundResources?:CreationDocumentV1["resource_bindings"]` 替代仅传 boundStyleRefs 的内部调用。显式选择优先；没有对应显式选择时读取作品已采用绑定，再考虑当前默认。Agent 使用已有资源 read/search 工具取得内容，通过已有 revise_document 把采用的精确 ref/dependencies 写入 resource_bindings；不新增 adopt 工具、sidecar store 或第二份 journal 真相。

- [x] **Step 1 — 写 RED 用例。** `builtin autonomy: empty catalog delta still exposes discoverable resources`：新对话和恢复后 catalog changes 为空时，捕获的模型 turn 仍含真实目录摘要和分页工具；未选资源正文不自动全量注入。新增 `builtin autonomy: discover read bind and reuse`：受控模型按真实返回 ref 执行发现→读取→revise_document，下一轮收到实际采用的知识/技能页；样式 ref 进入实际生成输入。

```ts
expect(turn.execution_inputs?.resource_directory?.items.length).toBeGreaterThan(0);
expect(turn.execution_inputs?.resource_directory?.items.length).toBeLessThanOrEqual(16);
expect(initialAppliedResources.filter(page =>
  page.ref.kind === "knowledge" || page.ref.kind === "skill")).toEqual([]); // 未配置默认或显式资源
expect(nextAppliedResources.some(page => page.ref.digest === adoptedRef.digest)).toBe(true);
```
- [x] **Step 2 — 写优先级/恢复负例并运行。** `builtin autonomy: explicit selection and scope win` 覆盖试图替换显式样式、跨项目绑定、过期 ref、读取中取消、越界目录页；恢复后保持相同绑定与来源。运行 factory/commands/access 文件中的 `-t 'builtin autonomy:'`，确认失败。
- [x] **Step 3 — 实现目录与采用。** 资源目录每轮只读取得，取消后不发布。模型指令明确“显式资源优先；否则可按用途发现读取并采用；样式可保留干净画面”，目录只包含元数据。对 revise_document 中新增/变更绑定执行 host 精确来源、依赖与作用域重检，继续走原 session mutation/CAS。`rebindCreationStyles` 必须保留非样式 bindings；选择变化按现有新一轮语义替换，不在已授权动作中暗换来源。规划入口复用相同源与只读目录能力。
- [x] **Step 4 — 直接回归。** 运行 `pnpm exec vitest run apps/desktop/test/utility/creation-resource-commands.test.ts packages/library-management/test/resource-selection.test.ts packages/agent-contracts/test/creation.test.ts`，期望 PASS。scope/CAS/ref 负例保留；phase feedback 与恢复入口也提供目录，大目录保留 cursor，32 页既有正文预算不因目录摘要被绕过。模型/工具预算仍按现有记账。
- [x] **Step 5 — 提交。** `git diff --check` 后提交 `feat: let agents discover and adopt builtin resources`。

### Task 5: 资源页面与选择器使用真实可用状态

**Files:**
- Modify: `apps/desktop/src/renderer/src/features/libraries/TypedResourceEditor.tsx`、`ResourceSettingsEditor.tsx`、`SkillWorkbench.tsx`、`ResourceSettingsWorkbench.tsx`
- Modify: `apps/desktop/src/renderer/src/features/render-styles/RenderStyleWorkbench.tsx`；`apps/desktop/src/renderer/src/features/tasks/AgentSkillPicker.tsx`；`apps/desktop/src/renderer/src/localization/catalogs.ts`
- Modify: `packages/node-engine/src/internal/utility/resources/task-selection-service.ts`、`settings-service.ts`；`packages/contracts/src/settings-resources.ts`（只在独立预览请求需要时修改对应 typed branch）
- Test: `apps/desktop/test/renderer/settings-style-skill-workbench.test.tsx`、`agent-skill-picker.test.tsx`、`settings-resource-data.test.tsx`；`apps/desktop/test/utility/task-resources.test.ts`

**Interfaces:** 保持现有 taskResource/settings 请求入口及精确 ref 选择。样片明确使用任务 3 的 sample 请求与独立结果；内置资源无需启用/验证按钮即可选用。缺少执行依赖显示为诊断，不改成 source ineffective，也不伪报该动作可执行。

- [x] **Step 1 — 写 RED 用例。** `builtin UI: ready builtins can be selected before preview` 覆盖知识集合/文档、技能和样式，断言选择发出的 ref 与后台实际 ref 相同；样片 missing/failed 时“用于任务”仍可用。`builtin UI: source failures remain explicit` 断言实际校验失败仍禁用并展示具体 issues。

```ts
expect(within(selectedCard).getByRole("button", { name: "用于任务" })).toBeEnabled();
await user.click(within(selectedCard).getByRole("button", { name: "用于任务" }));
expect(onUseStyle).toHaveBeenCalledWith(selectedStyle);
expect(screen.queryByText("已保存候选，当前不可用")).toBeNull();
```
- [x] **Step 2 — 运行最小集。** 三个 renderer 文件与 task-resources 文件使用 `-t 'builtin UI:'`，确认旧界面把 source 状态与 preview 门槛耦合时失败。
- [x] **Step 3 — 实现。** 去掉对内置资源的手动启用/逐任务证明提示；使用源状态显示“已启用/可用”，预览区独立显示“尚未生成/生成失败”。保留自定义资源草稿、保存、校验和试用入口；不重新布局导航或添加强制弹窗。
- [x] **Step 4 — 直接回归。** 运行 `pnpm exec vitest run apps/desktop/test/renderer/settings-style-skill-workbench.test.tsx apps/desktop/test/renderer/agent-skill-picker.test.tsx apps/desktop/test/renderer/settings-resource-data.test.tsx`，期望 PASS。保留取消、分页、选择失效与编辑草稿冲突覆盖；英文/中文状态文案均使用现有本地化体系。
- [x] **Step 5 — 提交。** `git diff --check` 后提交 `fix: expose ready builtins across resource selectors`。

### Task 6: 贯通验证、审查及合并推送

**Files:**
- Create: `apps/desktop/test/utility/builtin-resource-integration.test.ts`
- Modify: 本计划执行记录；仅在测试发现实际遗漏时修改其所属任务代码并重跑相应用例。

**Interfaces:** 使用真实 packaged sources、临时 JSON stores、现有 creation service/runner 及受控 decision port；只替代外部模型与外部媒体请求。采用真实 reader、索引、权限判断及本地 composition 输入，不 mock 核心生效判断。

- [x] **Step 1 — 写贯通用例。** `builtin flow: selected resources reach model and pipeline` 和 `builtin flow: autonomous adoption survives restart` 覆盖设计的 7 项验收；捕获真实对话/规划 turn、applied_resources、执行前权限拒绝、绑定与最终本地 composition 描述。初始化断言外部模型、FFmpeg 和试用派发次数都为 0；只有显式本地预览/渲染阶段才允许对应调用。

```ts
expect(capturedAppliedResources.map(page => page.ref.kind)).toEqual(
  expect.arrayContaining(["knowledge", "skill", "style"]));
expect(restartedDocument.resource_bindings).toEqual(adoptedDocument.resource_bindings);
expect(externalRequests).toHaveLength(0);
```
- [x] **Step 2 — RED→GREEN。** `pnpm exec vitest run apps/desktop/test/utility/builtin-resource-integration.test.ts -t 'builtin flow:'`。若失败，按所属任务修复；不得仅放宽断言、延长超时或伪造 effective_ref。
- [x] **Step 3 — 最终聚焦验证。** 在最终代码上运行新增文件以及任务 1–5 已确定的直接回归集合一次；`pnpm exec tsc --noEmit --pretty false` 与 `git diff --check` 必须通过。报告实际用例数量及省略全量/E2E/打包/外部模型调用的原因；不运行 `pnpm verify:task`。
- [x] **Step 4 — 独立审查。** 审查默认生效是否来自真实来源、正文是否进模型、采用是否进管线、权限是否仍有效、自定义资源是否受影响，以及是否误改用户文件。仅针对发现的问题追加验证。
- [x] **Step 5 — 集成并核实推送。** 按用户此前授权提交代码，合并至 main 后普通推送；若远端有新提交先整合并重跑受影响单测，禁止 force push。核对远端 main SHA 与本地一致。保留所有用户资料和无关未跟踪文件。

## 自审与执行交接

设计覆盖映射：默认状态/本地索引→任务 1；显式知识技能/规划→任务 2；样式/预览/原任务授权→任务 3；自主发现采用/恢复→任务 4；现有页面→任务 5；实际模型与管线贯通→任务 6。五项 Review Focus 均已落到具体用例。

执行方式：当前会话顺序实现，末尾一次独立审查。任务 1–5 已提交；任务 6 的真实源/JSON stores/runner/管线输入贯通用例通过，独立审查发现的两处样式问题已完成 RED→GREEN 修复。最终记录见下方。


## 2026-10-22 执行与审查记录

- 内置初始化、真实正文/索引、技能依赖闭包及运行权限分离、独立样片、每轮目录与自主采用、现有界面均已接通。
- 相关验证分模块执行：初始化及索引核心 8 项；运行时/技能说明/调用源 35 项；规划与共享引用 7 项；资源命令/选择/契约/规划装配 58 项；界面与 task-resource 35 项。资源上下文完整直接回归为 26 项通过，加替换过时样片前置要求后的 2 项通过，共 28 项。数字为对应直接回归组，包含交叉覆盖，不作无重复总数累加。
- 明确的本地 Chromium → FFmpeg 样片及重启缓存用例通过；源可用/准备验证不会隐式生成样片。该重型用例的实现未再变更，未重复执行。
- 新贯通用例使用真实 packaged sources、索引、JSON stores、资源工具、runner、确定性样式编译及实际 entry/controller preparation；不把模型或媒体测试替身当作外部服务成功证据。
- 独立只读审查：gpt-6-astra；无 Critical、无待处理 Minor。两项 Important（自主组件选择丢失于执行准入、根与 preset 矛盾）均先复现失败，再修复并通过聚焦回归。没有安排二次审查。
- 按用户要求，不运行 verify:task、全套单测、E2E、打包或 Release/性能/供应链证据门禁；不调用外部模型。不重复已在最终相关代码上通过的无关昂贵用例。

### 执行取舍与代价

- Ruling: verification uses only affected unit tests/direct regressions and TypeScript, overriding skill-wide suite defaults — user/AGENTS explicitly bound verification — cost if wrong: unrelated regressions outside this scope remain undetected.
- Task 1: Ruling: ensure deterministically ingests source and compares exact derived record bytes under native namespace lock; valid records read-only, corrupt regular records quarantined and recreated — immutable authority rules remain on custom rebuild, cache is derived — cost if wrong: extra startup CPU; no user source is replaced.
- Task 1: Ruling: add resource-knowledge-index-v1 to native record namespace allowlist — derived cache repair needs the real native lock, existing allowlist denied it in RED — cost if wrong: expands native record surface only to the fixed managed index namespace; source paths remain excluded.
- Task 2: Ruling: use one bounded execution-unavailable context diagnostic in the existing strict contract rather than dynamic runtime errors — avoids leaking arbitrary errors and preserves four-diagnostic boundary; actual method manifest/tool inventory describes required actions — cost if wrong: less detailed initial capability explanation.
- Task 2: Ruling: planning method metadata retains execution eligibility/deferred proof and original-owner checks; actual guidance pages now use shared readSkillGuidance even when execution deferred — method guidance is not a grant — cost if wrong: Agent must read execution eligibility before attempting unavailable commands.
- Task 2: Ruling: retain optional explicit Skill trial/prove diagnostic commands but remove their invocation gate for actual verified builtins; their old receipts are never read as source readiness — the design replaces proof as a prerequisite, while optional diagnostics grant nothing — cost if wrong: an Agent may request an unnecessary optional trial; directory/model instructions will state it is unnecessary.
- Task 3: Ruling: add a narrow current-package source branch instead of deleting preparation machinery — automatic review rejected wholesale removal as risking original effect lifetimes/custom validation; exact host readiness plus original task/request checks now apply, existing effect and custom/historical source branches remain intact — cost if wrong: some unused preparation complexity remains until a separate cleanup.
- Task 3: Ruling: replace obsolete implicit-preview and per-task-index-activation tests with source-only original-request/index-read cancellation tests; retain the actual explicit preview/cache test — source readiness no longer renders or activates indexes — cost if wrong: historical implicit activation behavior is deliberately not guaranteed.
- Task 4: Ruling: optional host validateDocument port wraps original mutation admission and CAS; directory also flows through planning context. Phase feedback receives the same directory but retains the existing sealed production prohibition on resource-pin changes — an in-flight approved pipeline cannot silently switch adopted sources — cost if wrong: adopting another resource requires a new intent outside that sealed phase.
- Task 4: Ruling: internal boundary also passes document style_selection with adopted roots, preserving exact component/shot choices; no second resource truth is stored — binding refs alone cannot express component overrides — cost if wrong: one extra optional host field to maintain.
- Task 5: Ruling: retain existing pickers/task-selection service unchanged because real effective-source filtering already permits ready builtins; add regressions for all three kinds. Retain optional original trial evidence as diagnostics, remove builtin manual activation/validation controls — custom draft/validation stays intact — cost if wrong: a failed installed source needs repair/restart rather than a misleading per-task activation button.
- Task 6: Ruling: replace the two obsolete tests that used old preview receipts to suppress current verified package sources; retain explicit original-owner revocation and receipt immutability assertions — source readiness no longer depends on old previews — cost if wrong: the obsolete preview prerequisite is deliberately unsupported. The other 26 resource-context direct regressions passed unchanged.
- Task 6: Ruling: reuse affected checks already run after each module's final change instead of repeating an aggregate of unchanged expensive fixtures — developer/user verification scope and no gratuitous repeats take precedence — cost if wrong: no new broad combined-suite evidence; final integration, type check and each fix regression still run.
- Task 6: Ruling: update direct-entry source preparation regressions from implicit render counts to authenticated preparation checks, keep original default/cancel/shutdown and immutable-operation assertions; explicit native preview already separately verified — defaults must be usable without preview — cost if wrong: old automatic preview side effects no longer tested or promised.
- Final: Ruling: reviewer set aside external models/full media/release behavior, old runtime compatibility, and ongoing verification totals — honor user-bounded local verification and unreleased contract policy; report actual scoped results only — cost if wrong: no external-provider or release assurance, incompatible historical runtime remains unsupported.

最终修复验证：贯通及精确绑定 4/4、runner/重启直接回归 2/2、原始执行准入及取消边界 7/7、旧样片回执替换用例 2/2 均通过；严格 TypeScript 与 git diff --check 通过。没有待处理审查项。代码提交 `e2257a3be325e1ac6cff9b56adae0c21a3c9f463` 已 fast-forward 合并至 main 并普通推送；git ls-remote 核实远端 main 与本地一致。5 个无关未跟踪计划文件完整保留。
