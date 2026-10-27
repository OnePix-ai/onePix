# 供应商中英文名称梳理与实现

2026-10-27：检查当前全部 37 个供应商模板。15 个服务名称随 zh-CN / en-US 切换；其余 22 个保留统一品牌写法。服务说明可本地化，但不编造中文音译，也不按 API 所在地区判断品牌归属。

## 完整名称清单

| 模板 ID | 中文界面 | 英文界面 | 策略 |
| --- | --- | --- | --- |
| `aihubmix` | AiHubMix | AiHubMix | 统一品牌名 |
| `aimlapi` | AIMLAPI | AIMLAPI | 统一品牌名 |
| `alibaba-qwen` | 阿里云通义千问 | Alibaba Qwen | 随语言切换 |
| `aliyun-token-plan-personal` | 阿里云百炼 Token Plan 个人版 | Alibaba Cloud Model Studio Token Plan Personal | 随语言切换 |
| `azure-ai-speech` | Azure AI Speech | Azure AI Speech | 统一品牌名 |
| `azure-openai` | Azure OpenAI | Azure OpenAI | 统一品牌名 |
| `chatterbox-local` | Chatterbox Local | Chatterbox Local | 统一品牌名 |
| `cloudflare-workers-ai` | Cloudflare Workers AI | Cloudflare Workers AI | 统一品牌名 |
| `comfyui-local` | Local ComfyUI | Local ComfyUI | 统一品牌名 |
| `dashscope-media` | 阿里云百炼多媒体 | DashScope Direct Media | 随语言切换 |
| `deepseek` | 深度求索 | DeepSeek | 随语言切换 |
| `edge-speech` | Edge Speech | Edge Speech | 统一品牌名 |
| `elevenlabs` | ElevenLabs | ElevenLabs | 统一品牌名 |
| `evolink` | EvoLink | EvoLink | 统一品牌名 |
| `google-gemini` | Google Gemini | Google Gemini | 统一品牌名 |
| `google-gemini-tts` | Google Gemini TTS | Google Gemini TTS | 统一品牌名 |
| `groq` | Groq | Groq | 统一品牌名 |
| `kling-video` | 可灵视频 | Kling Video | 随语言切换 |
| `litellm-proxy` | LiteLLM Proxy | LiteLLM Proxy | 统一品牌名 |
| `minimax` | MiniMax | MiniMax | 统一品牌名 |
| `minimax-tts` | MiniMax 语音 | MiniMax TTS | 随语言切换 |
| `modelscope` | 魔搭社区 | ModelScope | 随语言切换 |
| `moonshot` | 月之暗面 | Moonshot AI | 随语言切换 |
| `ollama` | Ollama | Ollama | 统一品牌名 |
| `oneapi` | OneAPI | OneAPI | 统一品牌名 |
| `openai` | OpenAI | OpenAI | 统一品牌名 |
| `openai-compatible` | OpenAI-compatible Text | OpenAI-compatible Text | 统一品牌名 |
| `openai-image` | OpenAI Image | OpenAI Image | 统一品牌名 |
| `pollinations` | Pollinations | Pollinations | 统一品牌名 |
| `runninghub` | RunningHub 工作流 | RunningHub Workflows | 随语言切换 |
| `siliconflow-speech` | 硅基流动语音 | SiliconFlow Speech | 随语言切换 |
| `volcengine-agent-plan` | 火山方舟 Agent Plan | Volcengine Ark Agent Plan | 随语言切换 |
| `volcengine-ark` | 火山方舟文本 | Volcengine Ark Text | 随语言切换 |
| `volcengine-ark-media` | 火山方舟多媒体 | Volcengine Ark | 随语言切换 |
| `xai` | xAI | xAI | 统一品牌名 |
| `xiaomi-mimo` | 小米 MiMo | Xiaomi MiMo | 随语言切换 |
| `xiaomi-mimo-tts` | 小米 MiMo 语音 | Xiaomi MiMo TTS | 随语言切换 |

## 展示规则与实现

- 集中映射位于 `apps/desktop/src/renderer/src/localization/provider-names.ts`，只作用于 Renderer 展示，供应商/模板/模型 ID、接口、凭据和存储名称保持原值。
- 设置新增菜单、供应商行与操作按钮、全局默认模型组、直接模型选择器、Agent 模型选择、计划复核及过程详情共用规则。语言切换立即刷新标签，不触发供应商保存或清除模型选择。
- 默认别名与自动编号（如 DeepSeek 2）按语言显示；自定义别名（如 My studio、我的专线）保留。新增表单的未修改建议名随语言更新，手动编辑的别名和连接参数不被语言切换重置。
- 未知供应商保留自己的名称；即使自定义供应商取名 DeepSeek，也不会冒充已知 deepseek 身份后被翻译。没有供应商 ID 的历史过程标签仅匹配已知完整标准名称，不修改历史记录。
- MiniMax、AiHubMix、EvoLink、RunningHub 保留品牌拼写；MiniMax 语音、RunningHub 工作流的服务说明随语言翻译。本地工具与通用协议模板保留统一名称。

## 名称依据

模板身份和已有标准名来自当前仓库目录。涉及品牌写法，核对了 [MiniMax 中文官网](https://www.minimaxi.com/)、[AiHubMix 官网](https://aihubmix.com/) 和 [月之暗面官网](https://www.moonshot.cn/)；不将第三方托管页面当成官方译名。

## 验证记录

最终代码修改后：10 个受影响测试文件共 **181/181 通过**；`node_modules/.bin/tsc -p tsconfig.json --noEmit --pretty false` 退出 0，无诊断；`git diff --check` 通过。独立复查修复了未知供应商同名碰撞问题，复跑 11/11 通过，无未解决的重要问题。此前先观察默认中文名称、实时语言切换、Agent 分组、自定义供应商名称碰撞测试失败，再实现并验证。

验证过程中修正了一处 locale Hook 变量接入错误；另将既有 Renderer 中文导航测试的“项目”断言限定到项目侧栏，避免与任务表单中同名字段冲突。未修改页面布局来规避测试。

不运行全量 E2E、打包、发布加固、性能或供应链门禁：此次为显示层局部变更，按 AGENTS.md 执行相关测试和直接回归。不是 Candidate 或可信发布证据。先前 Agent Plan 工作完整保留；开发阶段改动保留在工作树；后续用户已授权合并主干并推送。

受影响测试范围：provider-display-names、provider-display-names.ui、capability-profile-select、provider-form-state、provider-settings、renderer/agent-model-settings、renderer/global-model-settings、renderer/agent-planning-workspace、localization、renderer-localization。

## 合并前验证

用户授权合并主干并推送后，再次运行两项改动的相关测试并集：28 个文件，596/596 通过；TypeScript 检查与暂存差异检查通过。按仓库规则未运行全量 E2E、打包或发布证据门禁。整合提交与远端状态以 Git 记录为准。
