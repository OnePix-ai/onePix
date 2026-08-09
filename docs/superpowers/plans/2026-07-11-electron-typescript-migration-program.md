# onePix / 一素 Electron + TypeScript Migration Program Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 将 legacy source implementation 的全部兼容行为在 M0-M8 内迁移到 onePix，使其成为不依赖旧运行时或自建业务服务器的 Electron + React + TypeScript 桌面应用，并在 M9 接入不能绕过确定性执行内核的 Agent 规划能力。

**Architecture:** React Renderer 只通过窄化、强类型 Preload IPC 调用 Electron Main；Main 管理桌面权限、凭据和 Utility Process；Utility Process 承载确定性 Pipeline、Provider、媒体和持久化；无 Node 的 RenderWindow 负责模板截图。Domain、Application、Model Ports 与 Agent Contracts 保持框架无关，具体 Electron、Provider、存储和 Agent Runtime 通过 Adapter 接入。

**Tech Stack:** Electron, React, TypeScript, Vite, electron-vite, Ant Design, React Hook Form, Zod, Zustand, TanStack Query, pnpm workspace, Vitest, Playwright Electron, electron-builder, electron-updater, FFmpeg/ffprobe, legacy-source runtime.11 reference runner during migration.

## Global Constraints

- 设计事实源是 `docs/superpowers/specs/2026-07-11-electron-typescript-migration-design.md`；本计划不得放宽其中的兼容、安全和发布门槛。
- 首个 GA 范围是 M0-M8。M9 只在 GA 后启用 Agent 产品能力，但 M2 必须先落地 Agent-ready Contract。
- 正式 Electron 安装包不得包含或调用 legacy source implementation；legacy source implementation 仅作为迁移期 Reference Runner，保留至两个 Electron 发布周期结束。
- `metadata.json`、`storyboard.json`、`frames/` 和 `final.mp4` 是首版兼容事实源；SQLite 只能作为可替换索引 Adapter。
- Renderer 不得接触 Node、任意文件系统、FFmpeg 或供应商密钥；Main 不得执行 Pipeline 或同步大文件工作。
- Domain、Application、Model Ports 不得依赖 Electron、React、Provider SDK、文件系统实现或 Agent Framework 类型。
- 每个功能先冻结 legacy source implementation 行为，再以测试驱动迁移；未通过对应双跑和平台门禁的 Pipeline 不得标记为已迁移。
- PR 测试不得调用收费 Provider；真实 Provider 只用于 Nightly 或 Release Candidate 冒烟。
- macOS Intel、macOS Apple Silicon、Windows x64 是首个 GA 的发布矩阵；Linux 不阻塞首个 GA。

---

## 1. Program Shape

### 1.1 Plan hierarchy

本文件是跨阶段 Program Plan，锁定依赖顺序、目标目录、阶段输入输出和退出条件。每个阶段开始前，从当时已合并的仓库状态生成一份阶段实施计划；阶段计划必须逐任务列出测试、预期失败、最小实现、验证命令和提交点。

阶段计划命名固定为：

```text
docs/superpowers/plans/2026-07-11-m0-characterization-baseline.md
docs/superpowers/plans/YYYY-MM-DD-m1-electron-foundation.md
docs/superpowers/plans/YYYY-MM-DD-m2-deterministic-core.md
docs/superpowers/plans/YYYY-MM-DD-m3-media-and-rendering.md
docs/superpowers/plans/YYYY-MM-DD-m4-standard-pipeline.md
docs/superpowers/plans/YYYY-MM-DD-m5-provider-adapters.md
docs/superpowers/plans/YYYY-MM-DD-m6-advanced-pipelines.md
docs/superpowers/plans/YYYY-MM-DD-m7-desktop-ui-and-data.md
docs/superpowers/plans/YYYY-MM-DD-m8-release-hardening.md
docs/superpowers/plans/YYYY-MM-DD-m9-agent-assisted-creation.md
```

M0 的详细计划与本文件同时交付。M1-M9 的详细计划在前置阶段退出审查后编写，因为目录、类型名和测试入口必须引用已落地代码，不能以尚不存在的实现细节作为执行依据。

### 1.2 Dependency graph

```text
M0 Characterization
  -> M1 Electron Foundation
      -> M2 Deterministic Core + Agent Contracts
          -> M3 Media and Rendering
              -> M4 Standard Pipeline
                  -> M5 Provider Adapters
                  -> M6 Advanced Pipelines
                  -> M7 Desktop UI and Data
                      -> M8 Release Hardening -> GA
                          -> M9 Agent-assisted Creation
```

M5、M6 和 M7 可在 M4 的稳定 Contract 合并后并行推进，但 M6 的真实能力冒烟依赖 M5，M7 的高级流程 E2E 依赖 M6。

### 1.3 Target repository map

```text
apps/
  desktop/
    src/main/
    src/preload/
    src/renderer/
    src/utility/
    src/render-window/
    electron.vite.config.ts
    electron-builder.yml

packages/
  contracts/src/
  domain/src/
  application/src/
  pipelines/src/
  model-ports/src/
  provider-adapters/src/
  media/src/
  persistence/src/
  resources/src/
  agent-contracts/src/
  agent-runtime/src/
  tools/src/
  skills/src/
  memory/src/
  retrieval/src/
  evaluation/src/
  testing/src/

tests/
  fixtures/
  golden/
  characterization/
  unit/
  contract/
  integration/
  e2e/
  visual/
  media/
  performance/
  smoke/

scripts/
  characterization/
  release/
```

根配置由 `package.json`、`pnpm-workspace.yaml`、`tsconfig.base.json`、`vitest.workspace.ts` 和锁文件统一管理。legacy source implementation 源码在迁移期间保持原路径，不在 M0-M8 中进行与兼容无关的重构。

---

## 2. Cross-Phase Contracts

### 2.1 Deterministic execution boundary

M2 起所有 Pipeline 都通过以下稳定边界运行：

```text
PipelineDefinition
  -> PipelineRunner
  -> ordered PipelineStep[]
  -> CheckpointStore + ArtifactStore
  -> ProgressEvent + TraceEvent
  -> PipelineResult | PipelineError
```

固定步骤顺序为：

1. `setup_environment`
2. `generate_content`
3. `determine_title`
4. `plan_visuals`
5. `initialize_storyboard`
6. `produce_assets`
7. `post_production`
8. `finalize`

取消、重试、恢复、进度和错误映射只能由 `PipelineRunner` 与 Step Contract 实现。UI、Provider Adapter 和 Agent Runtime 不得直接拼接步骤或改写任务状态。

### 2.2 Model and provider boundary

`packages/model-ports` 定义 LLM、VLM、Image、Video、Speech、Workflow Execution 能力；`packages/provider-adapters` 实现 ComfyUI、RunningHub、DashScope、Kling、Seedance 等协议。Provider SDK 类型不得出现在 Port 输入输出中。

每个 Adapter 必须交付：

- Zod 配置 Schema 和凭据引用。
- 请求映射 Contract Test。
- 成功、鉴权失败、429、5xx、超时、取消和下载错误映射。
- 能力元数据、模型筛选和版本标识。
- 本地 Fixture Server 测试；至少一个真实 Provider RC 冒烟。

### 2.3 Persistence boundary

`TaskStore` 管任务 JSON，`ArtifactStore` 管媒体文件，`TaskIndex` 管列表查询，`ResourceResolver` 管内置与用户资源优先级。所有写入使用临时文件、`fsync` 和原子替换；崩溃后无法确认完成的任务标记为 `interrupted`。

兼容读取至少覆盖：

- `image_width` -> `media_width`
- `image_height` -> `media_height`
- `image_workflow` -> `media_workflow`
- 缺失字段使用 legacy source implementation 当前默认值
- `data/{resource}` 覆盖根目录内置资源

### 2.4 Agent boundary

M2 定义 `CreativePlan`、`ToolDefinition`、`SkillManifest`、`MemoryStore`、`DocumentStore`、`Retriever`、`AgentRuntimePort` 和 `ApprovalPolicy`。M9 的 Agent Framework 只能输出经过 Schema 校验的 Plan，并调用 Tool 白名单；所有产生媒体或改变任务状态的动作仍进入确定性 Pipeline。

Agent Trace 必须记录模型、Prompt 版本、Skill 版本、Tool 参数、预算消耗、审批结果和对应 Pipeline Task ID。禁用 Agent 时，全部确定性流程仍可运行。

### 2.5 Typed IPC boundary

`packages/contracts` 是 Main、Preload、Renderer、Utility 共享的唯一 IPC 事实源。每个方法包含请求、响应、错误和事件 Schema；Preload 只暴露逐方法 API。Main 必须校验 Sender、路径和权限，不允许动态 Channel 或通用文件 API。

---

## 3. Phase Gates

### M0: legacy source implementation Characterization Baseline

**Input:** 当前 legacy source implementation 0.2.0 实现、31 个模板、29 个工作流和现有资源。

**Deliverables:**

- Canonical 场景清单、归一化规则和 Reference Runner。
- Model、持久化、资源、模板、Pipeline、Provider 请求和媒体行为特征测试。
- Legacy History Fixture、Template/Workflow Inventory 和媒体摘要 Golden。
- 可重复生成、比较和更新 Golden 的命令文档。

**Exit gate（已由当前门禁取代）:** `pnpm test:compatibility` 通过；兼容性运行器连续两次生成相同归一化 Manifest；所有外部服务均由 Fake 或 Fixture Server 代替。

**Detailed plan:** `docs/superpowers/plans/2026-07-11-m0-characterization-baseline.md`。

### M1: Electron Foundation

**Input:** M0 Golden 与场景清单。

**Primary files:** 根 workspace 配置；`apps/desktop/src/main/**`、`preload/**`、`renderer/**`、`utility/**`；`packages/contracts/**`；`tests/contract/ipc.contract.test.ts`；`tests/e2e/app-launch.electron.spec.ts`。

**Deliverables:**

- pnpm workspace、TypeScript 严格模式、electron-vite、Vitest 和 Playwright Electron。
- Main/Preload/Renderer/Utility 四进程启动、健康检查、结构化日志和 Worker 故障监督。
- `contextIsolation: true`、`sandbox: true`、`nodeIntegration: false`、CSP、导航限制、Sender 校验。
- `safeStorage` 凭据服务、文件对话框和最小任务 IPC 契约。
- electron-builder 三目标架构未签名安装包和 CI 构建矩阵。

**Exit gate:** 三种目标架构可启动并完成打包冒烟；Renderer 无 Node 全局；Utility 崩溃不关闭主窗口；IPC Contract Test 全绿。

### M2: Deterministic Core and Agent-ready Contracts

**Status (2026-07-16):** 本地退出门禁完成。macOS x64 已完成构建、原生打包和启动冒烟；macOS arm64 与 Windows x64 仍需在后续 CI 中记录独立证据。

**Input:** M1 进程与 IPC 基础。

**Primary files:** `packages/domain/**`、`application/**`、`pipelines/**`、`persistence/**`、`agent-contracts/**`、`tools/**`、`skills/**`、`memory/**`、`retrieval/**`；`tests/unit/**`；`tests/contract/persistence-v1.contract.test.ts` 和 `tool-skill.contract.test.ts`。

**Deliverables:**

- Storyboard、Frame、Config、Progress、Task State、Artifact 和 Error 的版本化 Schema。
- 八阶段 `PipelineRunner`、取消令牌、重试策略、检查点、恢复和结构化 Trace。
- JSON TaskStore、ArtifactStore、TaskIndex、ResourceResolver 和旧历史读取 Adapter。
- AgentRuntimePort、CreativePlan、Tool/Skill Contract、预算和审批策略；Null Agent Adapter。

**Exit gate:** Domain/Pipeline 行覆盖率 >= 90%、分支覆盖率 >= 85%；JSON/事件与 M0 Golden 除显式 Allowlist 外深度相等；无 Electron、Provider SDK 或 Agent Framework 类型泄漏。

**Completion audit:**

- 八份 M0 fixture 均先按冻结索引重新计算原始字节 SHA-256，再对 M2 所有五个投影执行无 Allowlist、无容差、保持列表顺序的精确语义回环。
- Domain/Pipeline V8 覆盖率为 96.18% lines、96.24% statements、100% functions、86.66% branches。
- TypeScript compiler scanner 与 package manifest 双重检查覆盖静态、动态、type-only 和 re-export 导入；Domain、Application、Pipeline 与 Agent-ready 模块边界全绿。
- `pnpm check`、M2 coverage、四入口 build、Renderer layout、真实 Electron E2E、当前架构 package verifier/smoke 与 `pnpm test:compatibility` 均从同一候选工作树通过。

### M3: Media and Template Rendering

**Input:** M2 Pipeline、Artifact 和 Resource Contract。

**Primary files:** `packages/media/**`、`resources/**`；`apps/desktop/src/render-window/**`；`tests/integration/chromium-render.test.ts`、`ffmpeg-media.test.ts`；`tests/visual/templates.visual.spec.ts`；`tests/media/output-media.spec.ts`。

**Deliverables:**

- FFmpeg/ffprobe 二进制发现、进程监督、取消和错误诊断。
- Edge TTS 与 ComfyUI Speech Port Spike；音频时长、语速和参考音频契约。
- 沙箱 RenderWindow、自定义只读资源协议、字体和固定 DPR。
- 31 个模板 DSL、`default.html` 映射、static/image/video 分类和参数预览。
- 分段视频、拼接、BGM loop/truncate/none 与媒体下载。

**Exit gate:** 31 个模板尺寸/Alpha 一致，SSIM >= 0.99 且 pHash 距离 <= 4；最终视频时长差 <= 200ms，单段 A/V 时差 <= 100ms 或一帧；三目标架构可执行打包后的 FFmpeg。

### M4: Standard Pipeline

**Input:** M3 视觉和媒体门禁通过。

**Primary files:** `packages/pipelines/src/standard/**`、`application/src/batch/**`；`tests/integration/standard-*.test.ts`；`tests/e2e/quick-create.electron.spec.ts`。

**Deliverables:**

- Generate 与 Fixed 模式；按段落、行、句子分割。
- 静态、图片、视频模板；标题、文案、视觉 Prompt、TTS、媒体、BGM 和输出。
- 批量最多 100、严格串行、单项失败后继续和统一配置。
- RunningHub 并发条件、最大并发和结果按原索引排序。

**Exit gate:** Standard Canonical 场景双跑 100%；连续 20 次无 flaky；进度在完成前不报告 100%；成功视频在元数据保存失败时返回持久化警告而非任务失败。

### M5: Provider Adapters

**Input:** M4 稳定 Model Ports 和 Standard 调用路径。

**Primary files:** `packages/provider-adapters/**`、`model-ports/**`、`testing/src/fixture-server/**`；`tests/contract/provider-http.contract.test.ts`；`tests/smoke/providers.smoke.spec.ts`。

**Deliverables:**

- LLM、VLM、Image、Video、Speech 和 Workflow Execution Adapter。
- ComfyUI HTTP/WebSocket、RunningHub 提交/轮询/下载/取消。
- DashScope、Kling、Seedance 及当前仓库直接 API 模型映射。
- 配置热更新、Provider Registry、能力筛选、代理与并发设置。

**Exit gate:** Adapter 行覆盖率 >= 85%、分支覆盖率 >= 80%；Fixture Server 错误矩阵全绿；RC 至少一个真实 Provider 完成鉴权、提交、轮询、下载和解码。

**M5B local candidate rule:** M5B 仅在同一受控 checkout 中，干净且已提交的精确
`HEAD` 通过唯一 consolidated 入口 `pnpm m5b:gate` 后 locally complete。该入口以单一
generation claim 编排并保留 `pnpm check`、`pnpm test:m5b`、desktop build 和
`pnpm package:current` 四层语义；单独运行 component 或 `pnpm m5b:audit` 不得把
pre-package 证据提升为 `LOCAL_PASS`。M5B 证据绑定 commit、safe snapshot 和 generation，
全量回归阶段因包含子进程与网络守卫自身的 contract，仅记录 bounded/candidate-bound
结果而不宣称网络计数；受守卫的 M5B 阶段提供零外网证据。
只有 package verification/native smoke 完成后才写入 `LOCAL_PASS`。这不代表 trusted
GitHub CI；跨平台 GitHub Actions 继续延后。M5 整体仍未完成，直到 M5E 与延期可信证据
全部通过。

**M5C local candidate rule:** M5C direct-media 只接受唯一入口 `pnpm m5c:gate`
从干净、已提交的精确 `HEAD` 生成的本地证据。该入口按顺序隔离记录 check、legacy source implementation
provider characterization、provider contracts、focused tests、coverage、20 次 async
lifecycle repeat、Electron settings E2E、desktop build、package verification、native
smoke 与 production scan。每个 phase JSON、日志和 repeat machine report 都绑定同一
candidate、safe snapshot、generation、SHA-256 与 24 小时新鲜度；任一缺失、额外、过期、
软链、错序或不同 SHA 证据都失败。覆盖率不得低于 Adapter 行 85% 与分支 80%，生产扫描
拒绝 legacy source implementation/runtime、vendor SDK、fixture/test grant、凭据、signed URL 及兄弟仓库路径。
`pnpm m5c:audit` 只可报告 `LOCAL_PASS / DEFERRED_NOT_RUN`，M5C gate 不执行 push、workflow
dispatch 或 GitHub Actions；跨平台 CI 继续按本地开发全部完成后集中运行的策略延后。

**M5D local candidate rule:** M5D Speech runtime 只接受 `pnpm m5d:gate` 从干净、
已提交的精确 `HEAD` 生成的本地证据。该入口依次记录 check、speech contracts、focused
tests、coverage、20 次 repeat、Provider settings 与 Quick Create E2E、desktop build、
package verification、native smoke 和 production scan。覆盖率不得低于分支 80% 及函数、
行、语句 85%；每次 repeat 必须记录零外部连接、零付费操作和同一安全结果摘要。证据绑定
candidate、safe snapshot、generation、阶段顺序、输出 SHA-256 和 24 小时新鲜度，并拒绝
缺失、额外、过期、软链、错序、dirty 或不同候选证据。`pnpm m5d:audit` 只可报告
`LOCAL_PASS / DEFERRED_NOT_RUN`，不得执行 push、workflow dispatch 或 GitHub Actions。
M5 仍需完成 M5E 和延期可信证据。

**M5E release evidence rule:** M5A-M5D 的实现与本地候选门禁已经完成；M5E
负责把完整离线 Provider 矩阵、当前平台打包和三目标可信发布证据收敛为最终 M5
退出门禁。M5E 只接受 `pnpm m5e:gate` 为干净且已提交的精确 `HEAD` 生成的本地证据，
再由 `pnpm m5e:audit` 独立判定。最终本地门禁尚未运行前，M5E implementation 保持
in progress；即使本地结果为 `LOCAL_PASS`，缺少同候选可信证据时仍必须报告
`TRUSTED_EVIDENCE_BLOCKED`。可信完成需要一次手动 Release Candidate workflow、
`darwin-x64`、`darwin-arm64`、`win32-x64` 三个 package subject、一个显式预算批准的
真实媒体 smoke，以及所有 subject 和 wrapper 的 GitHub attestation。远端可信 lane
继续延后到全部本地开发完成后统一执行，M6-M9 的范围与状态不变。

### M6: Advanced Pipelines

**Input:** M4 Pipeline 内核和 M5 Provider 能力。

**Primary files:** `packages/pipelines/src/asset-based/**`、`digital-human/**`、`image-to-video/**`、`action-transfer/**`；对应 Integration 与 E2E 文件。

**Deliverables:**

- AssetBased 图片、视频、混合素材、素材分析、目标时长和分析失败路径。
- Digital Human 的角色、商品和自定义文案模式。
- I2V 能力筛选及多图只使用第一张的兼容行为。
- Action Transfer 已验证模型筛选、时长向下取整和最长 30 秒。

**Exit gate:** 四类高级 Pipeline 各自完成 Characterization、Unit、Contract、离线双跑、Visual/Media、E2E、三平台打包冒烟和真实 Provider 冒烟。

### M7: Desktop UI and Data Migration

**Input:** M4-M6 用户流程和 M2 数据契约。

**Primary files:** `apps/desktop/src/renderer/features/**`、`preload/api/**`、`main/ipc/**`；`tests/e2e/**`；`tests/contract/ipc.contract.test.ts`。

**Deliverables:**

- 快速创作、批量、自定义素材、数字人、I2V、动作迁移的完整表单和任务视图。
- 设置、凭据、Provider/工作流/模板选择、代理、并发和中英文。
- 历史统计、筛选、排序、分页、详情、逐帧预览、下载、删除和非破坏导入。
- 任务重启恢复、取消、失败诊断、持久化警告和导出。

**Exit gate:** 旧历史读取 100%；UI 行覆盖率 >= 70%、分支覆盖率 >= 60%；全部桌面 E2E 在 macOS ARM 与 Windows x64 通过，macOS Intel 完成打包冒烟。

### M8: Release Hardening

**Input:** M0-M7 全部功能门禁。

**Primary files:** `apps/desktop/electron-builder.yml`、`scripts/release/**`、CI workflow、`tests/performance/**`、`tests/smoke/**`。

**Deliverables:**

- macOS Intel/ARM 签名与公证、Windows x64 签名安装器。
- FFmpeg 许可清单、第三方依赖清单、自动更新和回滚策略。
- Worker 崩溃、磁盘失败、断网、更新中断和任务恢复演练。
- 离线性能基线、包体积、启动时间和长任务稳定性报告。

**Exit gate:** Release Matrix 全绿；离线 Pipeline p95 不慢于 legacy source implementation 15%，FFmpeg 不慢于 10%；安装、升级、回滚、卸载和数据保留验证通过；正式包扫描确认无 legacy source implementation 运行时。

### M9: Agent-assisted Creation after GA

**Input:** GA 后稳定的 M2 Agent Contract、M4-M7 Tool 能力和 M8 运维基线。

**Primary files:** `packages/agent-runtime/**`、`evaluation/**`、`memory/**`、`retrieval/**`、`skills/**`；Renderer Agent 规划与审批视图；Agent Contract/Evaluation/E2E 测试。

**Deliverables:**

- 可替换 Agent Runtime Adapter；首个实现从 LangGraph.js、Mastra 或 OpenAI Agents SDK TypeScript 中按 Spike 结果选择。
- CreativePlan 生成、校验、预算、最大步骤、审批、暂停、恢复和 Trace。
- Session/Project Memory、文档导入、Chunk、Embedding、Retriever 和引用。
- 内置 Skill Manifest、Tool 白名单、版本固定和 Evaluation Dataset。

**Exit gate:** 非法 Tool、超预算、未审批副作用和直接状态写入全部被拒绝；Agent 关闭时确定性流程仍通过；Agent Plan 可重放并关联唯一 Pipeline Task；Memory/RAG 可替换 Adapter Contract 全绿。

---

## 4. Program Verification

每个阶段退出审查必须附上：

1. 该阶段详细实施计划的全部复选框状态。
2. 测试命令、退出码、覆盖率和 Golden 差异摘要。
3. 新增或变更的 Contract 版本与迁移说明。
4. 未解决风险、显式 Allowlist 和下阶段输入。
5. 对设计规格第 4、12、14、16、20 节的覆盖映射。

首个 GA 候选必须运行：

```bash
pnpm lint
pnpm typecheck
pnpm test
pnpm test:contract
pnpm test:integration
pnpm test:e2e
pnpm test:visual
pnpm test:media
pnpm test:performance
pnpm build
pnpm release:verify
pnpm test:compatibility
```

任何命令失败都阻止对应阶段退出。平台签名和真实 Provider 凭据不可用时，该阶段保持未完成并记录外部阻塞，不以本地模拟结果替代发布门禁。
