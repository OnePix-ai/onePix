<img align="right" src="resources/brand/onepix-icon.svg" alt="onePix 应用图标" width="52" height="52">

# onePix / 一素

**简体中文** · [English](README.en.md)　|　[项目主页](https://onepix-ai.github.io/onePix/) · [下载安装包](https://github.com/OnePix-ai/onePix/releases) · [使用手册](docs/user-guide/onePix-User-Guide-ZH.md)

**onePix 是一款开源的 AI 视频创作工作台。** 你可以用对话把一个故事拆成分镜，指定哪些镜头沿用原片，预览剪辑后导出成片。也可以让 Codex 等外部 Agent 通过 CLI 操作同一个项目，回到桌面继续审阅。

> **版本说明**　下图和操作说明展示当前开发版，使用示例数据。已发布的 v0.1.0 早于本次工作台更新。在 [GitHub Releases](https://github.com/OnePix-ai/onePix/releases) 选择适合你的 macOS（Apple 芯片或 Intel）或 Windows x64 安装包，并查看对应版本的功能与签名说明。

![onePix 快速创作工作台，左侧选择项目，中间输入需求，右侧浏览文件](docs/user-guide/images/zh/workspace.png)

## 用对话试做一集短剧

1. **选模型。** 在「设置 → 模型服务商」添加服务商并验证 Agent 规划模型。在「全局模型设置」保存默认模型，按需配置图像、视频、语音等能力。验证和生成可能产生服务商费用。
2. **新建任务。** 点「新任务」，选择一个项目。用输入栏的「＋」引用素材、上下文、知识、技能或渲染样式。也可以点麦克风口述，首次使用需下载 SenseVoice 模型，录音在本机转成可编辑的草稿。
3. **写下你想看的画面。** 以下示例可以直接粘贴到「快速创作」。

> 制作《城市微光》第 1 集《末班车》，时长 30 秒。黄昏的地铁站台上，两个陌生人被一根立柱隔开。列车进站，一封未寄出的信被风掀起。她认出了自己的笔迹。车门合上时，他隔着玻璃举起了另一半信纸。先给我看分镜，等我确认后再制作。

Agent 会根据任务决定是否检索资料、直接制作或停下来请你审阅。你也可以明确说「每个阶段都让我确认」或「只用现有素材剪辑，不要联网查资料」。方案获批后按批准的范围执行。需要改动时，在原对话中指出要保留的内容，例如「只把第 3 镜的字幕拆成两行，保留原声和视频」。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/user-guide/images/zh/conversation-dark.png">
  <img src="docs/user-guide/images/zh/conversation.png" alt="《末班车》的分镜对话，右上角的轨迹按钮可打开调用详情">
</picture>

- **查看进度。** 在「当前作品」检查版本和待审内容。点任务右上角的「轨迹」打开弹窗，筛选模型和工具调用，关闭后回到原来的阅读位置。
- **控制权限。** 输入栏可切换只读、工作区权限、自动审查或完全权限。「设置 → 通用设置」中的默认权限只影响新会话。自动审查可能额外调用模型。完全权限仍受工作区边界、受保护媒体和创作审批约束。
- **管理联网与插件。** 「设置 → 搜索服务」控制网上调研。关闭调研后，已配置的远程模型仍可能联网。「设置 → 内置插件」可管理自动授权审查、同一工作区的会话搜索和语音输入。
- **找回创作决定。** 打开输入栏的「对话历史」，在当前任务按轮次浏览或搜索原句。输入 `@` 可选同一项目的对话、镜头或素材，输入 `/` 选择技能。需要查旧稿时，勾选「包含归档任务」。确认上下文后点击「引用这条消息」，最多同时引用四条。
- **审阅改动。** 在作品区打开「对比剧本和字幕」，填入同一作品的两个已保存版本号。可以展开差异并定位当前分镜。候选图片支持放大查看，轨迹可展开已脱敏的调用摘要。
- **整理任务。** 在已结束任务的「…」菜单中选择「归档任务」。在「设置 → 归档管理」按项目筛选，用名称或 ID 搜索并恢复。原对话、版本和文件都会保留。
- **交付与恢复。** 在右栏查看生成版本，预览并保存成片，或导出 ZIP 归档包。下载中断时先查原任务和云端状态，支持恢复的任务可以用原编号取回结果。

[用另一个示例《末班车来信》练习分阶段审阅](docs/user-guide/onePix-User-Guide-ZH.md#制作末班车来信)

## 复用素材，制作系列视频

| 已经准备好的内容 | 推荐操作 |
| --- | --- |
| 文案、照片或一段视频 | 打开[手动参数](docs/user-guide/images/zh/manual-parameters.png)，选择文案、素材、数字人、图生视频、动作迁移或批量，填写参数后一键创建。 |
| 要跨集复用的人物、场景和视觉风格 | 在「资产」里管理素材与样式，在任务中引用具体版本。用知识保存设定，用技能复用制作步骤。 |
| 分镜表和已拍好的片段 | 在「清单」中锁定已有镜头，预检需要新增的视频调用，按集、镜号和候选版本查看进度。先预览接缝，再合成整集。 |

| [素材库](docs/user-guide/images/zh/assets.png) | [样式](docs/user-guide/images/zh/styles.png) |
| --- | --- |
| ![在素材库筛选项目素材](docs/user-guide/images/zh/assets.png) | ![选择版式和品牌样式](docs/user-guide/images/zh/styles.png) |

## 从 Codex 等外部 Agent 调用

在「设置」右栏的「关于 onePix」中找到 **CLI Skill**。点击「安装」选择检测到的本地 Agent，也可以下载 ZIP 手动导入。安装版提供 `onepix-cli`，开发版提供 `onepix-cli-dev`。启动器需要 Node.js，Agent 须能以同一系统账户在本机执行命令。

> 用 onepix-cli 查看「城市微光」第 1 集《末班车》的制作进度。列出已经完成的镜头、可以恢复下载的片段和缺失的素材。只检查，不提交新任务。

在支持制作清单的开发版中，Agent 可先用 `episode-status` 只读查询分集，再用 `status` 检查具体镜头。判断能否恢复时，查看每个片段的 `next_action`。

桌面窗口关闭时也能运行 CLI。在同一项目中点「刷新项目和任务」即可查看结果。CLI 默认读取 onePix 已保存的模型设置和凭据，密钥只填在设置里。[CLI 工程指南](docs/agent-planning.md#third-party-agent-skill) · [请求示例](skills/onepix-cli-dev/references/requests.md)

<details>
<summary>本地数据与凭据</summary>

桌面端启动时会自动转换旧版服务商和搜索凭据。系统可能要求授权解密。失败时原文件会保留，下次启动会重试。请将 `~/.onepix/config` 中的 `credentials.key` 与加密凭据文件一起备份到安全位置。拿到两者就能解密，请勿上传或分享。

</details>

## 支持的服务商与模型

可以为规划、文本、视觉、图像、视频、语音和转写分别选择模型，也可为单个任务指定模型。实际可用范围取决于版本、服务区域和账户权限。[查看模型设置](docs/user-guide/images/zh/model-settings.png)

<details>
<summary>展开服务商与模型示例，包括百炼、火山方舟、OpenAI、ComfyUI 与 RunningHub</summary>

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

</details>

## 架构

```mermaid
flowchart TB
  desktop["桌面工作台 · Electron + React"] -->|类型化 IPC| engine["onePix 共享 Node 引擎"]
  client["外部 Agent"] -->|CLI Skill| engine
  engine --> task["项目与任务服务 · 授权、审阅、版本"]
  task -->|智能创作| agent["DeepSeek Harness · 对话与工具调用"]
  agent -->|获准的制作请求| pipeline["确定性媒体流水线"]
  task -->|手动创建与制作清单| pipeline
  pipeline --> providers["模型与工作流适配器"]
  pipeline --> media["原生排版与 FFmpeg 合成"]
  task --> store["本地任务 JSON 与产物引用"]
```

- **桌面与 Agent。** `apps/desktop` 通过 `packages/dsh-integration` 接入 DeepSeek Harness（DSH）的布局、侧栏、会话和设置组件。DSH 在授权范围内调度模型与工具，onePix 负责视频预览、方案审批和作品交付。无需单独登录 DSH。
- **共享执行。** 桌面 Utility 和本地 CLI 共用 `packages/node-engine`。项目绑定、任务 JSON、资源版本和恢复记录由 onePix 保存。界面通过类型化接口请求操作，无法直接读取凭据或任意文件。
- **视频制作。** `packages/pipelines` 和 `packages/media` 执行获准的制作请求。原生工作进程绘制模板和透明文字图层，FFmpeg 处理音视频并合成时间线。媒体渲染无需另装浏览器。[样式系统](docs/style-system.md)

## 开发

### 源码开发环境

- Node.js `>=24 <26`。
- pnpm `11.x`，仓库固定使用 `pnpm@11.7.0`。
- Rust / Cargo `1.85.1`，通过 rustup 安装，用于编译原生文件系统保护模块。
- 对应目标平台的 FFmpeg 运行时，通过下方命令准备。

### 从源码启动

进入仓库根目录，执行下列命令。

```bash
pnpm install --frozen-lockfile
pnpm electron:install
pnpm native-fs-guard:build -- --host
pnpm ffmpeg:provision -- --target darwin-arm64
pnpm dev
```

上例使用 Apple Silicon 的 `darwin-arm64`。Intel Mac 使用 `darwin-x64`，Windows x64 使用 `win32-x64`。`pnpm dev` 启动前也会自动构建当前平台的文件系统保护模块。

### 常用命令

项目采用 pnpm workspaces 和严格 TypeScript。

| 命令 | 用途 |
| --- | --- |
| `pnpm dev` | 启动桌面开发工作台 |
| `pnpm build` | 构建桌面应用 |
| `pnpm typecheck` | TypeScript 类型检查 |
| `pnpm vitest run <测试路径>` | 运行受影响的测试 |
| `pnpm test:agent-performance` | 运行 [Agent 本地执行性能回归](docs/development/agent-performance.md) |
| `pnpm test` | 运行 Vitest 测试集 |
| `pnpm check` | 类型检查与 Vitest 测试集 |
| `pnpm verify:task` | 按变更范围选择开发检查 |
| `pnpm package:current` | 生成并验证当前宿主平台的本地应用包 |

局部修改优先运行受影响的测试和直接回归检查。只有跨模块风险、验证系统变更或明确需要时才扩大范围。具体规则见 [AGENTS.md](AGENTS.md) 和[开发验证说明](docs/development/verification.md)。

`pnpm package:current` 用于生成本机开发验证包。受保护的候选版本构建和验证见[发布候选运行手册](docs/release/release-candidate.md)。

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

在干净且已提交的候选版本上运行 `pnpm provider-verification:gate` 和 `pnpm provider-verification:audit`。本地成功为 `LOCAL_PASS`。缺少可信 CI 产物时仍为 `TRUSTED_EVIDENCE_BLOCKED`。

受保护的发布流程需要同一候选版本的 `darwin-x64`、`darwin-arm64` 和 `win32-x64` 证据。单独批准的付费媒体验证通过仓库 secret `DASHSCOPE_API_KEY` 获取凭据。`NO_GENERATED_MEDIA_RETAINED` 表示不保留生成媒体等敏感验证内容。以仓库中的[受保护构建工作流](.github/workflows/desktop-build.yml)为准。

</details>

## 许可证

[Apache-2.0](LICENSE)

> 沧海一粟，万象一素。
