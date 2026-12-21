<img align="right" src="resources/brand/onepix-icon.svg" alt="onePix 应用图标" width="42" height="42">

# onePix / 一素

> 沧海一粟，万象一素。

**简体中文** | [English](README.en.md)

onePix 是基于 Electron、React 和 TypeScript 的桌面视频创作应用。你可以通过对话让智能体规划和制作视频，也可以使用表单一键创建，在同一个工作台中管理项目、素材、创作过程和成片。

onePix 通过 GitHub Releases 分发预发布版本。部分创作能力需要在设置中配置相应的模型、服务商和凭据。 [下载 onePix](https://github.com/OnePix-ai/onePix/releases)

## 界面预览

![onePix 新任务工作台，左侧为项目和任务，中间为快速创作，右侧为全局文件](docs/user-guide/images/zh/workspace.png)

在快速创作中描述视频需求、选择创作方式，或打开「手动参数」填写表单。

## 主要功能

- **智能体创作**：用自然语言描述目标，结合项目文件、知识和技能完成规划与制作。
- **三种执行策略**：直接完成无需强制审阅；计划审批在批准后连续执行；交互创作按所选策略提供阶段预览、确认和反馈修改。
- **手动与批量创建**：支持文稿成片、素材成片、数字人、图生视频、动作迁移和批量任务，保留一键创建路径。
- **短剧与剧集制作**：通过智能体串联剧本、角色素材、对白、分镜与成片，复用共享素材并按剧集查看制作进度和结果。
- **任务与产物管理**：查看任务状态、创作记录和运行版本，预览图像、音频与视频，保存成片、导出任务归档，并恢复可继续的运行。
- **创作资源**：管理样式、素材、知识和技能，在任务中引用经过授权的文件与版本化资源。
- **项目工作区**：按项目组织任务和文件，选择项目或全局产物位置。
- **模型与服务配置**：配置文本、视觉、图像、视频和语音等能力的服务提供方，以及搜索连接器。

## 快速开始

### 创建第一个视频

1. 在设置中添加所需的服务提供方，选择模型并配置凭据。
2. 新建任务，选择智能体创作或手动创作，按需关联项目和素材。
3. 输入创作目标或填写表单。智能体任务可选择直接完成、计划审批或交互创作，手动任务可直接开始制作。
4. 在任务详情中查看进度，在右栏预览和保存成片，或导出任务归档。

模型配置、创作参数和短剧制作步骤见 [onePix 中文使用手册](docs/user-guide/onePix-User-Guide-ZH.md)。

### 从第三方 Agent 调用 onePix

1. 在 onePix 设置中配置模型和凭据。
2. 打开「设置 → CLI Skill」，安装到检测到且支持一键安装的 Agent，或下载 ZIP 手动导入。安装包提供 `onepix-cli`，开发版提供 `onepix-cli-dev`，两者分别绑定本机对应的 CLI。
3. 在能运行本机命令的 Agent 中调用该 Skill。它可以查找项目、引用本地素材、预检并生成视频。任务会出现在 onePix 的同一项目里。桌面已打开时，可点项目栏的「刷新项目和任务」查看。

CLI 使用 onePix 本地保存的凭据，任务可沿用全局模型或指定自己的模型。缺少配置时，Skill 会提示用户打开 onePix 设置。[调用示例与支持范围](docs/agent-planning.md#third-party-agent-skill)

桌面端首次启动时会自动转换旧版的服务商和搜索凭据。旧密文解密时系统可能要求授权，失败时原文件会保留，下一次启动再试。转换成功后，应用和桌面 CLI 直接读取本地文件。请保护好 `~/.onepix/config`，其中的 `credentials.key` 与加密的凭据文件一起即可解密。备份和还原时请将它们一起保管，不要上传或分享。

## 支持的服务商与模型

| 供应商 | 模型（示例） |
| --- | --- |
| 阿里云百炼（OpenAI 兼容 / DashScope） | `qwen4-max`、`qwen3.8-max`、`qwen3.8-flash`、`qwen3.7-max-2026-06-08`、`qwen-plus`、`qwen3-coder-plus`、`deepseek-v4.1-flash-1214`、`glm-5.4`、`kimi-k3.1-pro`、`MiniMax/MiniMax-M4` |
| 阿里云百炼多媒体 | `qwen4-max`、`deepseek-v4.1-flash`、`glm-5.4`、`qwen-image-3.0-pro`、`qwen-image-3.0`、`qwen-image-2.1-pro`、`qwen-image-2.1-turbo`、`happywan`、`happywan-prime`、`happywan-prime-us`、`wan3.0-video`、`wan3.0-video-prime`、`wan2.7-image-pro`、`wan2.7-i2v`、`wan2.7-r2v`、`wan2.7-videoedit` |
| 阿里云百炼多媒体（北京 · 第三方视频） | `kling/kling-v3-turbo-video-generation`、`kling/kling-v3-video-generation`、`kling/kling-v3-omni-video-generation`、`kling/kling-v4-video-generation`、`kling/kling-v4-omni-reference-video-generation`、`MiniMax/MiniMax-H3`、`pixverse/pixverse-v7-t2v`、`pixverse/pixverse-v7-it2v`、`pixverse/pixverse-v7-r2v`、`vidu/viduq4-preview_img2video`、`vidu/viduq4-preview_reference2video` |
| 阿里云百炼多媒体（语音与转写） | `qwen-audio-3.1-tts-plus`、`qwen-audio-3.1-tts-flash`、`qwen-audio-3.0-tts-plus`、`qwen-audio-3.0-tts-flash`、`cosyvoice-v3.5-plus`、`cosyvoice-v3.5-flash`、`cosyvoice-v3-plus`、`cosyvoice-v3-flash`、`cosyvoice-v2`、`qwen-audio-3.1-asr-flash`、`qwen-audio-3.0-asr-flash`、`qwen3-asr-flash`、`fun-asr-flash-2026-06-15` |
| 阿里云百炼 Token Plan（个人版） | `qwen4-max`、`qwen3.8-max`、`qwen3.8-flash`、`deepseek-v4.1-flash`、`deepseek-v4.1-flash-1017`、`glm-5.4`、`happywan`、`wan3.0-video`、`qwen-image-3.0-pro`、`qwen-audio-3.0-tts-plus`、`qwen-audio-3.0-asr-flash` |
| 火山方舟 | `doubao-seedream-5-0-260128`、`doubao-seedance-2-0-260128`、文本和视觉接入点 |
| 火山方舟 Agent Plan（个人版、企业版） | `glm-5.4`、`minimax-m4`、`deepseek-v4.1-flash`、`deepseek-v4.1-flash-1214`、`kimi-k3.1-pro`、`doubao-seed-2.1-pro`、`doubao-seedream-5.5`、`doubao-seedance-2.0`、`doubao-seedance-2.5`、`doubao-seed-tts-2.0`、`doubao-seed-asr-2.0` |
| OpenAI | `gpt-image-2.6-sunburst`、`gpt-image-2.6-flare`、账号可用的文本和视觉模型 |
| 可灵 | `kling-v3`、`kling-v2-6` |
| WaveSpeed | `wavespeed-ai/longcat-avatar-1.5/multi`、`wavespeed-ai/infinitetalk/multi` |
| Google Gemini | `gemini-3.1-flash-tts-preview`、账号可用的文本和视觉模型 |
| MiniMax | `speech-2.8-hd`、账号可用的文本和视觉模型 |
| 小米 MiMo | `mimo-v2.5-tts`、账号可用的文本和视觉模型 |
| Microsoft Azure | `azure-neural-tts`、Azure OpenAI 部署的模型 |
| Microsoft Edge | `edge-read-aloud` |
| ElevenLabs | `eleven_multilingual_v2` |
| 硅基流动 | `fnlp/MOSS-TTSD-v0.5` |
| Chatterbox | `chatterbox` |
| AiHubMix、DeepSeek、Groq、Moonshot AI、Pollinations、xAI | 账号可用的文本和视觉模型 |
| AIMLAPI、Cloudflare Workers AI、EvoLink、魔搭 | 按模型 ID 接入的文本和视觉模型 |
| OpenAI 兼容端点、Ollama、LiteLLM Proxy、OneAPI | 端点已配置的模型 |
| ComfyUI、RunningHub | 工作流使用的模型 |

## 开发

### 源码开发环境

以下工具用于从源码构建和运行 onePix。

- Node.js `>=24 <26`。
- pnpm `11.x`；仓库固定使用 `pnpm@11.7.0`。
- Rust / Cargo `1.85.1`，通过 rustup 安装，用于编译原生文件系统保护模块。
- 对应目标平台的 FFmpeg 运行时，通过下方命令准备。

### 从源码启动

在仓库根目录运行：

```bash
pnpm install --frozen-lockfile
pnpm electron:install
pnpm native-fs-guard:build -- --host
pnpm ffmpeg:provision -- --target darwin-arm64
pnpm dev
```

上例使用 Apple Silicon 的 `darwin-arm64`。Intel Mac 使用 `darwin-x64`，Windows x64 使用 `win32-x64`。`pnpm dev` 启动前也会自动构建当前平台的文件系统保护模块。

### 常用命令

项目采用 pnpm workspaces 和严格 TypeScript。常用命令：

| 命令 | 用途 |
| --- | --- |
| `pnpm dev` | 启动桌面开发工作台 |
| `pnpm build` | 构建桌面应用 |
| `pnpm typecheck` | TypeScript 类型检查 |
| `pnpm vitest run <测试路径>` | 运行受影响的测试 |
| `pnpm test` | 运行 Vitest 测试集 |
| `pnpm check` | 类型检查与 Vitest 测试集 |
| `pnpm verify:task` | 按变更范围选择开发检查 |
| `pnpm package:current` | 生成并验证当前宿主平台的本地应用包 |

局部修改优先运行受影响的测试和直接回归检查；只有跨模块风险、验证系统变更或明确需要时才扩大范围。具体规则见 [AGENTS.md](AGENTS.md) 和[开发验证说明](docs/development/verification.md)。

`pnpm package:current` 用于生成本机开发验证包。受保护的候选版本构建和验证见[发布候选运行手册](docs/release/release-candidate.md)。

## 架构

![onePix 架构。桌面 UI 和第三方 Agent 从各自入口接入共享 Node 引擎。知识和创作技能支持 Agent 编排，授权素材和样式进入媒体流水线。下方是模型适配、隔离渲染、FFmpeg 和本地持久化。](docs/images/onepix-cli-architecture-color.png)

桌面 UI 经 React Renderer、类型化 Preload IPC 和 Electron Main 连接到 Desktop Utility。第三方 Agent 通过 CLI Skill 启动本地 CLI，桌面窗口关闭时也可运行。两个宿主共用 Node 引擎，由项目与任务服务处理项目绑定、状态和审阅。

知识为 Agent 提供检索参考，onePix 创作技能提供方法和工具约束。经授权引用的素材既可作为 Agent 的上下文，也可作为生产管线的输入。样式绑定到任务所选版本，为视觉生成提供适用的指导，并决定本地渲染的排版与品牌元素。一键生产请求和获准执行的 Agent 请求都使用确定性媒体流水线。[样式系统](docs/style-system.md)

运行层通过模型适配器和本机凭据访问服务商，用隔离窗口渲染模板，用 FFmpeg 处理和合成媒体，并保存任务 JSON 和项目产物。

- `apps/desktop`：桌面主进程、预加载桥接、界面和 Utility 宿主。
- `packages/domain`、`contracts`、`agent-contracts`：领域模型与版本化运行时契约。
- `packages/application`、`pipelines`、`media`、`model-ports`：应用用例、确定性执行、媒体处理和模型端口。
- `packages/agent-*`、`tools`、`skills`、`retrieval`、`research`：智能体编排与上下文能力。
- `packages/provider-adapters`、`persistence`、`resources`、`library-management`：服务适配、存储和资源管理。
- `packages/node-engine`：桌面 Utility 与 CLI 共用的执行宿主。
- `resources`：内置样式、模板、技能和媒体资源；`tests`：单元、契约、集成与界面检查。

所有创作方式共享任务、产物、资源契约和确定性媒体内核。智能体不能绕过内核；渲染界面不能直接访问 Node.js、服务凭据、FFmpeg 或任意文件系统路径。JSON 任务文件是首发版本的事实来源，升级须保留用户源文件和生成媒体。

## 进一步阅读

- [智能体创作与资源](docs/agent-planning.md)
- [样式系统](docs/style-system.md)
- [开发验证](docs/development/verification.md)
- [标准流水线验证](docs/development/standard-pipeline-verification.md)
- [发布候选运行手册](docs/release/release-candidate.md)
- [签名与公证](docs/release/signing-and-notarization.md)
- [更新通道](docs/release/update-channels.md)

<details>
<summary>Provider 发布验证边界</summary>

在干净且已提交的候选版本上运行 `pnpm provider-verification:gate` 和 `pnpm provider-verification:audit`。本地成功为 `LOCAL_PASS`；缺少可信 CI 产物时仍为 `TRUSTED_EVIDENCE_BLOCKED`。

受保护的发布流程需要同一候选版本的 `darwin-x64`、`darwin-arm64` 和 `win32-x64` 证据。单独批准的付费媒体验证通过仓库 secret `DASHSCOPE_API_KEY` 获取凭据；`NO_GENERATED_MEDIA_RETAINED` 表示不保留生成媒体等敏感验证内容。以仓库中的[受保护构建工作流](.github/workflows/desktop-build.yml)为准。

</details>

## 许可证

[Apache-2.0](LICENSE)
