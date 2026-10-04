# onePix / 一素 Electron + TypeScript 迁移设计

- 状态：已批准
- 日期：2026-07-11
- 目标产品：onePix / 一素
- 参考实现：外部只读的 legacy source implementation
- 首发平台：macOS Intel、macOS Apple Silicon、Windows x64
- 后续平台：Linux
- 目标形态：无自建服务器的 Electron 桌面客户端
- 最终技术栈：React + TypeScript + Electron，不随正式安装包分发 legacy source implementation

## 0. 仓库与技术标识解释

本副本的迁移目标是 onePix。外部 legacy source implementation 仅作为历史行为来源且保持只读；当前测试、构建、打包和发布只使用 onePix 自有的 TypeScript 与冻结兼容资产。

产品拼写始终为 `onePix`。机器标识和任务数据目录均为小写 `onepix`；公开协议为 `onepix://`；内部资源协议仅为 `onepix-media://` 和 `onepix-resource://`。

## 1. 背景

legacy source implementation 以旧运行时为核心，提供 Web UI、可选 API、HTML 模板渲染与媒体合成。onePix 仅保留其已冻结、已审查的可观察行为。

onePix 迁移不是逐文件翻译，而是以现有运行时行为为契约，重新实现为无自建服务器的 Electron + React + TypeScript 桌面应用。界面布局和视觉样式可以重新设计，但用户能力、核心流程、边界行为、持久化兼容和媒体产物语义必须保持一致。

当前代码依据：

- 核心服务组装：`pixelle_video/service.py`
- 线性 Pipeline 生命周期：`pixelle_video/pipelines/linear.py`
- Standard Pipeline：`pixelle_video/pipelines/standard.py`
- Asset Pipeline：`pixelle_video/pipelines/asset_based.py`
- 扩展流程 UI 编排：`web/pipelines/`
- 帧处理：`pixelle_video/services/frame_processor.py`
- HTML 模板渲染：`pixelle_video/services/frame_html.py`
- FFmpeg 合成：`pixelle_video/services/video.py`
- 持久化与历史：`pixelle_video/services/persistence.py`
- 模型能力元数据：`pixelle_video/services/api_media.py`

## 2. 目标

### 2.1 功能目标

1. 原样保留现有视频创作、模型调用、模板渲染、媒体合成、任务进度和历史能力。
2. 将 Streamlit UI 重写为桌面工作台，保持能力对齐，不要求视觉一致。
3. 将业务逻辑从 UI 和具体厂商实现中抽离，形成可测试、可组合、可扩展的 TypeScript 核心。
4. 模型层按能力定义稳定端口，厂商通过 Adapter 注册，UI 由模型能力元数据驱动。
5. 保留固定确定性 Pipeline，同时为未来 Agent 自动规划、Memory、RAG、Tools 和 Skills 预留正式架构边界。
6. 以 legacy source implementation 旧实现为迁移期行为裁判，通过双跑、Golden、视觉和媒体测试证明等价性。
7. 首发支持 macOS Intel、macOS Apple Silicon 和 Windows x64，并具备签名、公证、安装和自动更新能力。

### 2.2 非目标

1. 首个 GA 不要求 Agent 自动执行，只要求 Agent-ready 接口和工具化边界已建立。
2. 首版不以 SQLite 替换任务目录事实源。
3. 首版不提供运行时加载任意第三方可执行代码的插件市场。
4. 不在迁移中顺便修复所有旧实现缺陷；可疑行为先固化为兼容测试，再通过版本化变更单独修复。
5. 不要求 Electron UI 复刻 Streamlit 布局。

## 3. 已批准技术决策

### 3.1 桌面运行时

采用 Electron，不采用 Tauri。原因：

- Electron 的 Main、Preload、Renderer 和 Utility Process 均可使用 TypeScript。
- 固定 Chromium 有利于复用现有 HTML 模板并获得跨平台一致渲染。
- Node Utility Process、子进程和文件系统适合长时间媒体任务与 FFmpeg。
- Tauri 的特权核心依赖 Rust，并使用平台系统 WebView，不符合纯 JS/TS 目标且增加模板渲染差异。

### 3.2 前端与构建

| 领域 | 决策 | 说明 |
|---|---|---|
| Renderer | React + TypeScript + Vite | 桌面 SPA，不需要 SSR |
| UI | Ant Design | 适合表单、上传、任务、设置和历史列表 |
| 表单 | React Hook Form + Zod | 强类型输入及运行时校验 |
| UI 状态 | Zustand | 保存局部交互和桌面会话状态 |
| 查询缓存 | TanStack Query | 将强类型 IPC 作为数据源 |
| 构建 | electron-vite | 分别处理 Main、Preload、Renderer |
| 打包 | electron-builder | FFmpeg extraResources、签名、安装器和更新链成熟 |
| 自动更新 | electron-updater | 使用 GitHub Releases 或静态对象存储，不建设业务服务器 |
| 包管理 | pnpm workspace | Monorepo 和共享包管理 |
| 单元测试 | Vitest | 与 Vite/TypeScript 共享转换链 |
| E2E | Playwright Electron | 桌面 UI 与进程行为验证 |

不采用 Next.js。桌面 Renderer 不需要 SSR、Server Actions 或 Route Handler，使用 Next.js 会增加静态导出约束而没有对应收益。

不将 XState 作为确定性核心 Pipeline 的事实模型。固定流程由自有强类型 `PipelineRunner` 表达，以最大限度保持旧行为；Agent Runtime 可以通过 Adapter 使用 LangGraph.js、Mastra 或其他框架。

### 3.3 存储

首版保持 `metadata.json + storyboard.json + frames + final.mp4` 为任务事实源。增加 `TaskIndex`、`MemoryStore`、`DocumentStore` 抽象，但 SQLite 仅作为后续索引 Adapter，不在首版替换兼容文件格式。

## 4. 功能等价范围

### 4.1 用户流程

| 能力 | 必须保留的行为 |
|---|---|
| 快速创作 | 主题生成、固定文案、标题、分镜、TTS、模板、媒体、BGM、预览和下载 |
| 固定文案 | 按段落、按行、按句子分割；`n_scenes` 被忽略 |
| 批量创作 | 每行一个主题、最多 100 条、串行、单项失败后继续、统一配置 |
| 自定义素材 | 多图片/视频、素材分析、目标时长、脚本、动画、配音和最终视频 |
| 数字人口播 | 角色图片、商品/自定义文案、图片与视频模型、TTS、多阶段工作流 |
| 图生视频 | 图片、提示词、I2V 能力筛选；保留当前多图上传仅使用第一张的行为 |
| 动作迁移 | 参考视频、角色图片、已验证模型筛选；时长向下取整且最长 30 秒 |
| 模板 | static/image/video 三类、三种画幅、自定义参数和预览 |
| 工作流 | selfhost、RunningHub、用户自定义工作流和覆盖规则 |
| 设置 | LLM、ComfyUI、RunningHub、API Provider、代理、并发、默认工作流和模板 |
| 历史 | 统计、筛选、排序、分页、详情、逐帧预览、下载和删除 |
| 国际化 | 中文和英文 |

### 4.2 高风险兼容行为

1. 静态模板必须跳过视觉 Prompt 和媒体生成。
2. RunningHub 仅在工作流以 `runninghub/` 开头且并发限制大于 1 时并行。
3. 并发结果必须按原分镜索引排序。
4. 进度在真正完成前不报告 100%。
5. `default.html` 兼容映射到 `image_default.html`。
6. 无命名前缀模板按 image 类型处理；`asset_default.html` 不作为普通可见模板。
7. 媒体结果既可能是本地路径，也可能是远程 URL。
8. 配置热更新会重建依赖配置的 Provider/ComfyUI 连接。
9. 成功生成视频但历史元数据保存失败时，任务仍成功并附带持久化警告。
10. 旧历史字段 `image_width`、`image_height`、`image_workflow` 必须兼容读取。

## 5. 目标进程架构

```text
React Renderer（不可信）
  -> Preload：逐方法、强类型、经过校验的 IPC
  -> Electron Main：窗口、权限、safeStorage、文件对话框、协议、Worker 监督
  -> Utility Process：任务协调、Pipeline、Provider、持久化、FFmpeg
  -> 沙箱化 RenderWindow：HTML 模板加载和 capturePage
  -> 外部服务：LLM、ComfyUI、RunningHub、各模型厂商 API
```

### 5.1 Renderer

负责表单、设置界面、进度、历史和预览。禁止访问 Node、任意文件系统、FFmpeg 和供应商密钥。

### 5.2 Preload

仅暴露白名单 API，例如：

- `task.start(input)`
- `task.cancel(id)`
- `task.resume(id)`
- `task.subscribe(id)`
- `history.list(query)`
- `history.get(id)`
- `resource.list(type)`
- `settings.get()`
- `settings.update(patch)`
- `dialog.selectFiles(options)`

禁止暴露原始 `ipcRenderer`、任意 Channel 或通用文件 API。

### 5.3 Main

负责：

- BrowserWindow 生命周期
- `safeStorage` 密钥加解密
- 本地协议和访问白名单
- 文件选择与导出对话框
- Utility Process 启停和故障监督
- RenderWindow 池
- 导航、权限、CSP 和外部链接限制

Main 不执行 Pipeline、不直接调用模型、不运行 FFmpeg、不进行同步大文件 I/O。

### 5.4 Utility Process

负责：

- TaskCoordinator 和 PipelineRunner
- Provider 网络请求
- 任务并发、取消、重试和恢复
- TaskStore、ArtifactStore 和 ResourceResolver
- FFmpeg/ffprobe 子进程
- 结构化日志、事件和检查点

长任务不会阻塞 Main 或 Renderer。Worker 崩溃时 Main 保持可用，并将受影响任务标记为 `interrupted`。

### 5.5 RenderWindow

使用 Electron 自带 Chromium 替代 Playwright Chromium。窗口无 Node、无 Preload、独立 Session，使用自定义协议加载模板和素材，并通过 `capturePage` 输出 PNG。

## 6. 包结构

```text
apps/
  desktop/
    main/
    preload/
    renderer/
    utility/

packages/
  contracts/
  domain/
  application/
  pipelines/
  model-ports/
  provider-adapters/
  media/
  persistence/
  resources/
  agent-contracts/
  agent-runtime/
  tools/
  skills/
  memory/
  retrieval/
  evaluation/
  testing/
```

`domain`、`application` 和 `model-ports` 不依赖 Electron、React、具体 Provider 或文件系统。Electron 只负责宿主能力，Provider、存储和 Agent Framework 均通过 Adapter 接入。

## 7. 固定 Pipeline 内核

### 7.1 线性八阶段

保持现有顺序：

1. `setupEnvironment`
2. `generateContent`
3. `determineTitle`
4. `planVisuals`
5. `initializeStoryboard`
6. `produceAssets`
7. `postProduction`
8. `finalize`

### 7.2 核心接口

```ts
interface PipelineDefinition<I, C, O> {
  readonly id: string
  readonly version: string
  readonly inputSchema: z.ZodType<I>
  readonly steps: readonly PipelineStep<C>[]

  createContext(input: I, runtime: PipelineRuntime): Promise<C>
  buildResult(context: C): Promise<O>
}

interface PipelineStep<C> {
  readonly id: string
  readonly version: string
  readonly retryPolicy: RetryPolicy

  execute(
    context: C,
    services: PipelineServices,
    signal: AbortSignal,
  ): Promise<C>
}

interface PipelineRunner {
  run<I, C, O>(
    definition: PipelineDefinition<I, C, O>,
    input: I,
    options: RunOptions,
  ): AsyncIterable<PipelineEvent>
}
```

`PipelineRunner` 统一实现：

- 输入校验
- 进度事件
- 取消和超时
- 重试和退避
- 检查点
- 日志与 Trace
- 异常短路
- 产物登记
- 版本快照

业务 Step 只实现领域行为。

### 7.3 Pipeline 实现

| Pipeline | 设计 |
|---|---|
| StandardVideoPipeline | 严格使用八阶段固定流程 |
| BatchPipeline | 包装多个 Standard Run，单项失败后继续 |
| AssetBasedPipeline | 复用分析、脚本、TTS、媒体和后期 Step |
| DigitalHumanPipeline | 组合角色图、商品、TTS 和 R2V Step |
| ImageToVideoPipeline | I2V 专用步骤组合 |
| ActionTransferPipeline | 动作迁移步骤组合 |
| Custom Pipeline | 通过注册 PipelineDefinition 扩展，不在 UI 中编排业务 |

## 8. 模型能力与 Provider Adapter

### 8.1 能力端口

不使用单个巨大 Provider 接口，按能力拆分：

```ts
interface TextGenerationPort {
  generate(request: TextRequest): Promise<TextResult>
}

interface VisionAnalysisPort {
  analyze(request: VisionRequest): Promise<VisionResult>
}

interface SpeechSynthesisPort {
  synthesize(request: SpeechRequest): Promise<AudioArtifact>
}

interface ImageGenerationPort {
  generate(request: ImageRequest): Promise<ImageArtifact>
}

interface VideoGenerationPort {
  generate(request: VideoRequest): Promise<VideoArtifact>
}

interface WorkflowExecutionPort {
  execute(request: WorkflowRequest): Promise<ArtifactSet>
}
```

### 8.2 Provider 注册

```ts
interface ProviderAdapter {
  readonly descriptor: ProviderDescriptor

  configure(
    credentials: CredentialRef,
    options: ProviderOptions,
  ): Promise<void>

  listModels(): Promise<ModelDescriptor[]>

  createCapability<T extends Capability>(
    capability: T,
    modelId: string,
  ): CapabilityPort<T>
}

interface ModelDescriptor {
  providerId: string
  modelId: string
  capabilities: Capability[]
  inputModalities: Modality[]
  outputModalities: Modality[]
  parameterSchema: JSONSchema
  constraints: ModelConstraints
  verified: boolean
}
```

UI 根据 `ModelDescriptor` 动态渲染时长、比例、分辨率、水印、原生音频等参数，而不是硬编码厂商条件。

首批 Adapter：

- OpenAI-compatible LLM
- OpenAI Image
- DashScope Image/Video/VLM
- Seedream Image
- Seedance Video
- Kling Video
- ComfyUI
- RunningHub
- Edge TTS

## 9. Agent-ready 双层架构

### 9.1 原则

Agent 负责理解目标、检索上下文、选择 Skill/Tool/Pipeline、生成计划和提出恢复策略。确定性 Workflow Engine 负责执行。Agent 不得直接操作 FFmpeg、密钥、任意文件或 Provider 底层 API。

```text
用户目标
  -> Creative Agent
  -> ContextAssembler
     -> Run/Project/User/Episodic/Artifact Memory
     -> Retrieval/RAG
  -> Skill Registry
  -> Tool Registry
  -> CreativePlan
  -> Plan Validator / Policy / Budget
  -> Deterministic Workflow Engine
```

### 9.2 CreativePlan

必须包含：

- Pipeline ID 和版本
- 目标产物
- 输入和约束
- 模型能力需求
- 预算与最大步骤数
- Step 计划
- Tool 列表
- 预计时长和费用等级
- 审批点

Plan Validator 检查注册状态、Schema、模型能力、预算、并发、Tool 白名单和审批策略。

### 9.3 Tool

```ts
interface ToolDefinition<I, O> {
  id: string
  version: string
  inputSchema: z.ZodType<I>
  outputSchema: z.ZodType<O>
  sideEffect: "none" | "local-write" | "external-cost"
  approval: "never" | "conditional" | "always"
  idempotency: "safe" | "keyed" | "unsafe"

  execute(input: I, context: ToolContext): Promise<O>
}
```

Tool 只能包装受约束的 Application Use Case。

### 9.4 Skill

```ts
interface SkillManifest {
  id: string
  version: string
  instructions: string
  allowedTools: string[]
  inputSchema: JSONSchema
  outputSchema: JSONSchema
  planTemplate?: string
  retrievalScopes?: string[]
}
```

Skill 是声明式创作策略，不携带任意 Node 可执行代码。

### 9.5 Memory 与 RAG

| Memory | 内容 | 生命周期 |
|---|---|---|
| Run Memory | 当前目标、计划、Tool 结果 | 单任务 |
| Project Memory | 分镜、素材、风格和修改记录 | 单项目 |
| User Memory | 常用比例、音色、模型和风格偏好 | 跨项目 |
| Episodic Memory | 成功/失败案例和 Provider 表现 | 可压缩、可清理 |
| Artifact Memory | 素材、模板和产物索引 | 跟随本地资产 |

密钥、敏感字段和完整原始模型响应默认不进入长期 Memory。

核心只定义 `AgentRuntimePort`。LangGraph.js、Mastra、OpenAI Agents SDK 或其他框架均作为 Adapter，框架类型不得渗入 Domain、Pipeline 或 Tool Contract。

### 9.6 Agent 演进

1. 确定性模式：UI 直接提交 PipelineRequest。
2. Agent 辅助规划：Agent 生成 CreativePlan，用户确认后执行。
3. 半自动模式：低风险 Tool 自动执行，高费用和不可逆操作需审批。
4. 自动模式：在预算、工具白名单和最大步骤数内自主规划、执行和恢复。

首个 GA 只要求确定性模式；Agent Contract、Tool 化、Trace 和版本信息从核心迁移期开始建设。

## 10. 数据与持久化

### 10.1 任务目录

```text
tasks/{taskId}/
  metadata.json
  storyboard.json
  final.mp4
  frames/
    01_audio.mp3
    01_image.png
    01_composed.png
    01_segment.mp4
  run.json
  events.ndjson
  config.snapshot.json
  artifacts.json
```

`metadata.json` 和 `storyboard.json` 保持旧格式兼容。新增文件采用显式 Schema Version。

### 10.2 配置和凭据

| 数据 | 存储 |
|---|---|
| API Key/Secret | Electron safeStorage |
| 普通设置 | `userData/settings.json` |
| Pipeline 默认值 | 版本化 JSON |
| 用户资源 | `userData/resources/` |
| 旧配置 | 支持导入/导出 `config.yaml` |
| 任务配置 | 脱敏配置快照和 Credential Reference |

Provider 执行前通过短生命周期 Credential Resolver 取得凭据。密钥不得进入 Pipeline Context、历史、Memory、Trace、日志或 Agent Prompt。

### 10.3 资源优先级

```text
用户自定义资源 > 导入的旧 data/ 资源 > 安装包内置资源
```

内置资源只读。自定义资源记录来源、版本和内容哈希。

### 10.4 原子写入和恢复

1. JSON 和产物先写临时文件，再原子替换。
2. 每个成功 Step 后写 Checkpoint。
3. 启动时将未结束任务标记为 `interrupted`。
4. 用户可从最后安全检查点恢复或重新开始。
5. 已提交的异步 Provider Task ID 必须持久化，恢复后继续轮询。
6. 不可幂等 Tool 不自动重放，必须重新审批。

## 11. 错误、重试与取消

### 11.1 错误码

```ts
type ErrorCode =
  | "INPUT_INVALID"
  | "CONFIG_MISSING"
  | "AUTH_FAILED"
  | "PROVIDER_RATE_LIMITED"
  | "PROVIDER_TRANSIENT"
  | "PROVIDER_REJECTED"
  | "WORKFLOW_FAILED"
  | "TEMPLATE_INVALID"
  | "RENDER_FAILED"
  | "MEDIA_ENCODE_FAILED"
  | "STORAGE_FAILED"
  | "TASK_CANCELLED"
  | "TASK_INTERRUPTED"
```

错误包含 `code`、`stage`、`retryable`、`providerId`、脱敏详情和原始 cause。UI 依赖错误码，不依赖供应商文案。

### 11.2 重试

- 网络超时、429 和允许重试的 5xx：指数退避、随机抖动和次数上限。
- 鉴权、Schema、非法模板和确定性媒体错误：不重试。
- Provider 创建请求尽量使用幂等键。
- 不允许 Agent 无限循环重试；受最大 Tool 次数、预算和时长限制。

### 11.3 取消

- 取消时终止本地 FFmpeg，并停止后续 Step。
- Provider 支持取消时调用远程取消接口。
- Provider 不支持取消时停止轮询和下载，并告知可能仍产生费用。
- 已完整落盘的中间产物保留，临时文件清理。

## 12. 安全设计

1. Renderer 使用 `contextIsolation: true`、`sandbox: true`、`nodeIntegration: false`。
2. 所有 IPC 请求、返回和事件使用 Zod 校验，并验证 Sender。
3. 使用 `onepix-media://` 和 `onepix-resource://`，不向 UI 暴露任意 `file://`。
4. RenderWindow 无 Node、无 Preload、限制导航和网络。
5. 自定义模板允许 HTML/CSS 和受限脚本，但禁止网络、弹窗、文件和 Electron API。
6. FFmpeg 使用参数数组执行，不拼接 Shell 命令。
7. 所有资源路径进行规范化、根目录约束和 Traversal 检查。
8. Tool、Skill、Workflow Manifest 校验 Schema、大小、来源和权限。
9. 外部费用、覆盖文件和删除历史操作经过审批策略。
10. 日志和 Trace 默认脱敏。

## 13. UI 能力设计

```text
创作
  快速创作
  自定义素材
  数字人口播
  图生视频
  动作迁移
任务中心
项目与历史
模板/工作流
模型与设置
```

必须具备：

- AI 生成和固定文案
- 三种文本分割方式
- 批量创作
- 文件上传和素材预览
- 模型、工作流、模板和动态参数选择
- BGM、TTS、比例、分辨率和并发设置
- 实时阶段进度、取消和恢复
- 最终视频和逐帧产物预览
- 历史筛选、排序、分页、详情、删除和导出
- 中英文
- 旧配置、历史和用户资源导入

未来增加模式切换：

```text
确定性模式 | Agent 辅助规划 | Agent 自动执行
```

## 14. 质量回归设计

### 14.1 原则

旧 legacy source implementation 实现是迁移期行为裁判。正式安装包不包含 legacy source implementation，但 legacy source implementation Reference Runner 至少保留到两个 Electron 发布周期结束。

### 14.2 测试分层

| 层级 | 验证内容 |
|---|---|
| Characterization | legacy source implementation 默认值、步骤、调用序列、异常和副作用 |
| Unit | Domain、Step、模板 DSL、参数、路由和错误映射 |
| Contract | IPC、持久化、Provider、Workflow、Tool 和 Skill Schema |
| Integration | 文件系统、模板渲染、FFmpeg 和资源解析 |
| E2E | 创建、进度、取消、预览、历史、重启和导出 |
| Visual | 31 个模板、文本布局和透明度 |
| Media | 视频流、帧、音频、时长和 BGM |
| Provider Smoke | 真实鉴权、提交、轮询、下载和解码 |

### 14.3 双跑

```text
Canonical Scenario
  -> legacy source implementation Reference Runner -> normalized golden/trace
  -> TypeScript Runner       -> normalized result/trace
  -> Semantic Comparator
```

比较：

- 每阶段输入输出
- 服务和 Tool 调用类型、次数与顺序
- Provider 请求参数
- Progress Event 因果顺序
- Storyboard、metadata 和产物清单
- 模板 PNG
- ffprobe 媒体摘要

路径映射为 `$ROOT/$TASK`，时间和随机 ID 归一化，JSON Key 排序，浮点统一精度。并发帧只比较帧内顺序和最终索引。

### 14.4 Canonical 场景

1. Standard generate、fixed 三种分割、空文本和单分镜。
2. static/image/video 三类模板和三种画幅。
3. 自定义模板参数、缺失 meta 和旧模板兼容。
4. Local Edge TTS、ComfyUI TTS、参考音频和语速。
5. 串行和 RunningHub 并发。
6. BGM 各模式、单段和多段拼接。
7. AssetBased 的图片、视频、混合素材和分析失败。
8. Digital Human 的数字人、商品和自定义文案模式。
9. I2V 多图只使用第一张。
10. Action Transfer 时长规则。
11. Batch 上限、串行和失败后继续。
12. 旧历史导入、排序、过滤、分页、详情和删除。
13. 鉴权失败、429、5xx、超时、取消、磁盘失败和重启。
14. 配置热更新和资源覆盖。
15. Agent Plan 非法 Tool、超预算、审批和恢复。

### 14.5 外部服务

PR 不调用收费服务。使用本地 Fixture Server 模拟 LLM、ComfyUI、RunningHub、DashScope、Kling、Seedance 和媒体下载的成功、失败、超时、断流及限流。

真实 Provider 只在 Nightly 或 Release Candidate 中冒烟，不断言生成内容一致，只验证鉴权、提交、轮询、下载和解码。

### 14.6 验收门槛

| 项目 | 门槛 |
|---|---|
| 核心兼容 | 100% 通过，连续 20 次无 flaky |
| JSON/事件 | 规范化后除 Allowlist 外深度相等 |
| 旧历史读取 | 100% |
| 视觉 | 尺寸和 Alpha 一致，SSIM >= 0.99，pHash 距离 <= 4 |
| 视频 | 分辨率/FPS/流数量一致，最终时长差 <= 200ms |
| 单段 A/V | 时差 <= 100ms 或一帧 |
| Domain/Pipeline 覆盖率 | 行 >= 90%，分支 >= 85% |
| Provider Adapter 覆盖率 | 行 >= 85%，分支 >= 80% |
| UI 覆盖率 | 行 >= 70%，分支 >= 60% |
| 性能 | 离线 Pipeline p95 不慢于 legacy source implementation 15%，FFmpeg 不慢于 10% |
| 稳定性 | Worker 崩溃不导致 UI 崩溃，可识别并恢复 interrupted 任务 |

### 14.7 Pipeline 迁移门禁

一个 Pipeline 只有同时满足以下条件才标记为已迁移：

1. Characterization 已冻结。
2. Unit 和 Contract 通过。
3. 离线全链路双跑通过。
4. Template 和 Media Golden 通过。
5. E2E 通过。
6. macOS Intel、macOS ARM 和 Windows x64 打包冒烟通过。
7. 至少一个真实 Provider 冒烟通过。

## 15. 测试目录

```text
tests/
  fixtures/
    scenarios.json
    llm-responses/
    providers/
    media/
    legacy-history/
  characterization/
    python_model_and_serialization_test.py
    python_pipeline_trace_test.py
    python_template_contract_test.py
    python_provider_mapping_test.py
  unit/
    models.test.ts
    template-dsl.test.ts
    path-and-resource-resolution.test.ts
    pipeline-planning.test.ts
    provider-routing.test.ts
    task-state-machine.test.ts
  contract/
    ipc.contract.test.ts
    persistence-v1.contract.test.ts
    comfy-workflow.contract.test.ts
    provider-http.contract.test.ts
    tool-skill.contract.test.ts
  integration/
    standard-fixed-static.test.ts
    standard-image-fixture.test.ts
    standard-video-fixture.test.ts
    asset-based.test.ts
    persistence-history.test.ts
    chromium-render.test.ts
    ffmpeg-media.test.ts
  e2e/
    quick-create.electron.spec.ts
    asset-based.electron.spec.ts
    i2v-digital-human-action.electron.spec.ts
    history-restart-cancel.electron.spec.ts
  visual/
    templates.visual.spec.ts
  media/
    output-media.spec.ts
  performance/
    offline-baseline.bench.ts
  smoke/
    providers.smoke.spec.ts
```

## 16. 迁移阶段

### 16.1 先行 Spike

| Spike | 必须证明 |
|---|---|
| Edge TTS | Node/TS 可生成兼容音频、音色和语速 |
| ComfyUI/RunningHub | 提交、进度、结果、取消和下载可由 TS 完成 |
| 模板渲染 | 31 个模板达到视觉门槛 |
| FFmpeg 打包 | 三种目标架构均可执行、签名、公证和 ffprobe |

### 16.2 阶段表

| 阶段 | 交付 | 门槛 |
|---|---|---|
| M0 | legacy source implementation characterization、Fixture、Golden、能力矩阵 | Canonical 场景可重复生成 |
| M1 | Monorepo、Electron 四进程、IPC、日志、安全存储、CI | 三种目标架构可启动与打包 |
| M2 | Domain、PipelineRunner、事件、检查点、ArtifactStore、AgentRuntimePort、Tool/Skill Contract | Unit/Contract 通过 |
| M3 | 模板、TTS、FFmpeg、资源解析 | Visual/Media Golden 通过 |
| M4 | Standard generate/fixed/batch、模板和 BGM | Standard 双跑 100% |
| M5 | LLM、VLM、图片、视频、ComfyUI、RunningHub Adapter | Contract + Smoke |
| M6 | Asset、Digital Human、I2V、Action Transfer | 五类 E2E 通过 |
| M7 | 设置、任务、历史、导入、预览和导出 UI | 旧历史兼容 100% |
| M8 | 签名、公证、安装器、更新、性能和恢复 | Release Matrix 全绿 |
| M9（GA 后） | Agent 辅助规划、CreativePlan、审批和 Memory/RAG Adapter | Agent 不绕过执行内核 |

M0-M3 是共同基础，不按 Pipeline 拆散。M4 完成后，M5、M6 和部分 UI 可并行。首个 GA 的迁移范围为 M0-M8；M9 是建立在已落地 Agent-ready Contract 上的后续产品阶段，不阻塞确定性版本发布。

## 17. 发布计划

1. Internal Alpha：Standard、模板、TTS 和 FFmpeg。
2. Closed Beta：全部 Provider、历史导入和高级 Pipeline。
3. Release Candidate：签名安装包、更新、性能和真实 Provider 冒烟。
4. GA：全部功能等价门禁通过，默认 Electron。
5. GA+1/GA+2：观察数据兼容和 Provider 稳定性，之后移除 legacy source implementation。

旧数据采用非破坏导入，不原地改写。用户可以回退旧版本读取原数据。

## 18. 工作量

预计 6-10 人月，2-3 名工程师约 4-6 个日历月：

- 核心/架构工程师：Pipeline、Provider、Agent-ready Contract
- Electron/React 工程师：进程、IPC、UI 和打包
- 媒体/质量工程师：模板、FFmpeg、Golden、E2E 和 CI

Edge TTS、ComfyUI 协议和跨平台签名是主要工期变量。

## 19. 风险与缓解

| 风险 | 缓解 |
|---|---|
| Edge TTS 缺少稳定 TS 等价实现 | 先行 Spike；保持 SpeechSynthesisPort；提供 ComfyUI TTS 备选 Adapter |
| ComfyKit 为 legacy source implementation 库 | 按实际 HTTP/WebSocket Contract 重写，不在 Domain 模拟 ComfyKit 类型 |
| 模板跨平台字体差异 | 打包字体、固定 DPR/Chromium、按平台保存 Visual Baseline |
| FFmpeg 许可证与编码器差异 | 固定受审计构建、记录配置、按平台验证 codec manifest |
| 厂商 API 漂移 | Adapter Contract、模型元数据版本和 Nightly Smoke |
| 自定义模板/工作流不可信 | 沙箱、CSP、路径限制、Manifest 校验和资源配额 |
| Agent 产生不可控动作 | Tool 白名单、结构化 Plan、预算、最大步骤、审批和 Trace |
| 迁移范围遗漏 | 功能矩阵、UI Pipeline 盘点、逐 Pipeline 门禁 |
| 媒体测试不稳定 | 固定工具版本、语义指标比较，不比较 MP4 字节 |

## 20. 完成定义

迁移只有在以下条件全部满足时完成：

1. 当前全部用户能力已覆盖。
2. 核心语义、兼容测试和 Golden 全部通过。
3. 正式 Electron 安装包不依赖 legacy source implementation。
4. 旧历史、配置和自定义资源可读取。
5. macOS Intel、macOS ARM 和 Windows x64 可签名发布。
6. 安全、性能、恢复和 Provider Smoke 门禁通过。
7. M2 中定义的 Agent-ready Contract、Tool 边界、Trace 和版本机制已落地；不要求完成 M9 的 Agent 产品功能。
8. 确定性模式不依赖 Agent Framework，Agent 不能绕过执行内核。

## 21. 后续实施原则

批准本设计后，下一步只编写详细实施计划，不立即开始大规模代码改造。实施计划必须：

- 按 M0-M8 拆分首个 GA 的可验证任务，并为 GA 后的 M9 单独编写后续路线。
- 每个任务明确文件、测试、命令和完成证据。
- 先测试后实现。
- 在每个 Pipeline 门禁通过前保留 legacy source implementation Reference Runner。
- 不将 Agent Framework、Provider SDK 或 Electron 类型泄漏进 Domain Contract。
- 不以 UI 完成为核心迁移完成的替代证据。
