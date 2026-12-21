<img align="right" src="resources/brand/onepix-icon.svg" alt="onePix app icon" width="42" height="42">

# onePix / 一素

> 沧海一粟，万象一素。

[简体中文](README.md) | **English**

onePix is a desktop video creation application built with Electron, React and TypeScript. Describe a video in conversation for an agent to plan and produce, or use forms for one-click creation. Projects, assets, creation progress and finished videos share one workspace.

onePix distributes prereleases through GitHub Releases. Some creation capabilities require configured providers, models and credentials. [Download onePix](https://github.com/OnePix-ai/onePix/releases)

## Workspace preview

![onePix New task workspace with projects and tasks on the left, Quick Create in the center, and Global files on the right](docs/user-guide/images/en/workspace.png)

In Quick Create, describe your video and choose a creation mode, or turn on Manual parameters to fill out a form.

## Features

- **Agent creation**: describe your goal in natural language and use project files, knowledge and skills to guide planning and production.
- **Three execution policies**: direct completion without mandatory reviews; continuous execution after plan approval; and interactive creation with stage previews, reviews and feedback under the selected policy.
- **Manual and batch creation**: create videos from scripts or existing assets, digital humans, image-to-video jobs, action transfers and batches, while retaining one-click creation.
- **Short dramas and series**: use the agent to coordinate screenplays, character assets, dialogue, storyboards and finished videos; reuse shared assets and inspect progress and results by episode.
- **Tasks and artifacts**: inspect status, creation history and run versions; preview images, audio and video; save finished videos, export task archives and resume eligible runs.
- **Creation resources**: manage styles, assets, knowledge and skills, and reference authorized files and versioned resources in tasks.
- **Project workspaces**: organize tasks and files by project and select project or global output locations.
- **Models and providers**: configure text, vision, image, video and speech capabilities, along with search connectors.

## Getting started

### Create your first video

1. Add the required providers in settings, choose models and configure credentials.
2. Create a task and choose agent or manual creation. Attach a project and source assets as needed.
3. Describe your goal or fill in the form. Agent tasks offer direct completion, plan approval or interactive creation. Manual tasks can start production immediately.
4. Follow progress in task details, then preview and save the finished video or export a task archive from the right sidebar.

For model setup, creation parameters, and a step-by-step short drama tutorial, see the [onePix User Guide](docs/user-guide/onePix-User-Guide-EN.md).

### Call onePix from a third-party Agent

1. Configure models and credentials in onePix Settings.
2. Open **Settings → CLI Skill**. Install to a detected Agent that supports one-click installation, or download the ZIP for manual import. The installed app provides `onepix-cli` and the development app provides `onepix-cli-dev`. Each Skill launches its matching local CLI.
3. Ask an Agent with local shell access to use the Skill. It can find projects, reference local media, preflight and produce videos. Its tasks appear in the same onePix project. If the desktop is open, use **Refresh projects and tasks** in the project sidebar.

The CLI uses credentials saved locally by onePix. Agent tasks can inherit global model settings or select their own models. The Skill points users to onePix Settings when setup is missing. [Command examples and supported workflows](docs/agent-planning.md#third-party-agent-skill)

On startup, the desktop app automatically converts older provider and search credentials. The OS may ask for access to decrypt old files. If access fails, onePix keeps the original and retries on the next launch. After conversion, both the app and the desktop CLI read local files. Protect `~/.onepix/config`, as anyone with both `credentials.key` and the encrypted credential files can decrypt them. Back up and restore them together and keep them private.

## Supported providers and models

| Provider | Models (examples) |
| --- | --- |
| Alibaba Cloud Model Studio (OpenAI Chat / DashScope) | `qwen4-max`, `qwen3.8-max`, `qwen3.8-flash`, `qwen3.7-max-2026-06-08`, `qwen-plus`, `qwen3-coder-plus`, `deepseek-v4.1-flash-1214`, `glm-5.4`, `kimi-k3.1-pro`, `MiniMax/MiniMax-M4` |
| Alibaba Cloud Model Studio (media) | `qwen4-max`, `deepseek-v4.1-flash`, `glm-5.4`, `qwen-image-3.0-pro`, `qwen-image-3.0`, `qwen-image-2.1-pro`, `qwen-image-2.1-turbo`, `happywan`, `happywan-prime`, `happywan-prime-us`, `wan3.0-video`, `wan3.0-video-prime`, `wan2.7-image-pro`, `wan2.7-i2v`, `wan2.7-r2v`, `wan2.7-videoedit` |
| Alibaba Cloud Model Studio (Beijing, partner video) | `kling/kling-v3-turbo-video-generation`, `kling/kling-v3-video-generation`, `kling/kling-v3-omni-video-generation`, `kling/kling-v4-video-generation`, `kling/kling-v4-omni-reference-video-generation`, `MiniMax/MiniMax-H3`, `pixverse/pixverse-v7-t2v`, `pixverse/pixverse-v7-it2v`, `pixverse/pixverse-v7-r2v`, `vidu/viduq4-preview_img2video`, `vidu/viduq4-preview_reference2video` |
| Alibaba Cloud Model Studio (speech and transcription) | `qwen-audio-3.1-tts-plus`, `qwen-audio-3.1-tts-flash`, `qwen-audio-3.0-tts-plus`, `qwen-audio-3.0-tts-flash`, `cosyvoice-v3.5-plus`, `cosyvoice-v3.5-flash`, `cosyvoice-v3-plus`, `cosyvoice-v3-flash`, `cosyvoice-v2`, `qwen-audio-3.1-asr-flash`, `qwen-audio-3.0-asr-flash`, `qwen3-asr-flash`, `fun-asr-flash-2026-06-15` |
| Alibaba Cloud Token Plan (Personal) | `qwen4-max`, `qwen3.8-max`, `qwen3.8-flash`, `deepseek-v4.1-flash`, `deepseek-v4.1-flash-1017`, `glm-5.4`, `happywan`, `wan3.0-video`, `qwen-image-3.0-pro`, `qwen-audio-3.0-tts-plus`, `qwen-audio-3.0-asr-flash` |
| Volcengine Ark | `doubao-seedream-5-0-260128`, `doubao-seedance-2-0-260128`, text and vision endpoints |
| Volcengine Ark Agent Plan (Personal and Enterprise) | `glm-5.4`, `minimax-m4`, `deepseek-v4.1-flash`, `deepseek-v4.1-flash-1214`, `kimi-k3.1-pro`, `doubao-seed-2.1-pro`, `doubao-seedream-5.5`, `doubao-seedance-2.0`, `doubao-seedance-2.5`, `doubao-seed-tts-2.0`, `doubao-seed-asr-2.0` |
| OpenAI | `gpt-image-2.6-sunburst`, `gpt-image-2.6-flare`, text and vision models in the account catalog |
| Kling | `kling-v3`, `kling-v2-6` |
| WaveSpeed | `wavespeed-ai/longcat-avatar-1.5/multi`, `wavespeed-ai/infinitetalk/multi` |
| Google Gemini | `gemini-3.1-flash-tts-preview`, text and vision models in the account catalog |
| MiniMax | `speech-2.8-hd`, text and vision models in the account catalog |
| Xiaomi MiMo | `mimo-v2.5-tts`, text and vision models in the account catalog |
| Microsoft Azure | `azure-neural-tts`, Azure OpenAI model deployments |
| Microsoft Edge | `edge-read-aloud` |
| ElevenLabs | `eleven_multilingual_v2` |
| SiliconFlow | `fnlp/MOSS-TTSD-v0.5` |
| Chatterbox | `chatterbox` |
| AiHubMix, DeepSeek, Groq, Moonshot AI, Pollinations, xAI | Text and vision models in each provider’s account catalog |
| AIMLAPI, Cloudflare Workers AI, EvoLink, ModelScope | Text and vision models by provider model ID |
| OpenAI-compatible endpoints, Ollama, LiteLLM Proxy, OneAPI | Models configured on the endpoint |
| ComfyUI, RunningHub | Models used by the workflow |

## Development

### Requirements for building from source

Use these tools to build and run onePix from source.

- Node.js `>=24 <26`.
- pnpm `11.x`; the repository pins `pnpm@11.7.0`.
- Rust / Cargo `1.85.1`, installed through rustup, to compile the native filesystem guard.
- An FFmpeg runtime for your target platform, provisioned with the command below.

### Run from source

From the repository root:

```bash
pnpm install --frozen-lockfile
pnpm electron:install
pnpm native-fs-guard:build -- --host
pnpm ffmpeg:provision -- --target darwin-arm64
pnpm dev
```

The example uses `darwin-arm64` for Apple Silicon. Use `darwin-x64` for Intel Macs and `win32-x64` for Windows x64. The `pnpm dev` pre-start hook also builds the filesystem guard for the current host.

### Common commands

The repository uses pnpm workspaces and strict TypeScript. Common commands:

| Command | Purpose |
| --- | --- |
| `pnpm dev` | Start the desktop development workspace |
| `pnpm build` | Build the desktop application |
| `pnpm typecheck` | Check TypeScript types |
| `pnpm vitest run <test-path>` | Run affected tests |
| `pnpm test` | Run the Vitest suite |
| `pnpm check` | Run type checks and the Vitest suite |
| `pnpm verify:task` | Select development checks based on changed paths |
| `pnpm package:current` | Build and verify a local application package for the current host |

For localized changes, run affected tests and direct regressions first. Expand verification for cross-module risk, verification-system changes or an explicit need. See [AGENTS.md](AGENTS.md) and the [development verification guide](docs/development/verification.md).

`pnpm package:current` builds a package for local development checks. For protected candidate builds and verification, see the [release candidate runbook](docs/release/release-candidate.md).

## Architecture

![onePix architecture. The desktop UI and third-party Agents enter the shared Node engine through separate paths. Knowledge and creation Skills inform Agent orchestration. Authorized media and styles feed the pipeline. Model adapters, isolated rendering, FFmpeg and local persistence support execution.](docs/images/onepix-cli-architecture-color.png)

The desktop UI uses the React renderer, typed Preload IPC and Electron Main to reach Desktop Utility. A third-party Agent uses the CLI Skill to launch the local CLI, which can run with the desktop window closed. Both hosts share the Node engine and its project and task services for project binding, status and review.

Knowledge supplies retrieved references, and onePix creation Skills provide methods and tool constraints. Authorized media can inform Agent planning or serve as a production input. Versioned styles guide supported visual generation and define layout and branding for local rendering. One-click jobs and authorized Agent requests run through the same deterministic media pipelines. [Style system](docs/style-system.md)

At runtime, model adapters use locally stored credentials, an isolated window renders templates, and FFmpeg processes and composes media. The engine persists task JSON and project outputs.

- `apps/desktop`: main process, preload bridge, UI and Utility host.
- `packages/domain`, `contracts`, `agent-contracts`: domain models and versioned runtime contracts.
- `packages/application`, `pipelines`, `media`, `model-ports`: use cases, deterministic execution, media processing and model ports.
- `packages/agent-*`, `tools`, `skills`, `retrieval`, `research`: agent orchestration and context capabilities.
- `packages/provider-adapters`, `persistence`, `resources`, `library-management`: service adapters, storage and resource management.
- `packages/node-engine`: the shared execution host for desktop Utility and CLI.
- `resources`: built-in styles, templates, skills and media; `tests`: unit, contract, integration and UI checks.

All creation workflows share task, artifact and resource contracts and the deterministic media kernel. Agents cannot bypass the kernel. The renderer has no direct access to Node.js, provider credentials, FFmpeg or arbitrary filesystem paths. JSON task files are the first-release source of truth; upgrades must preserve user source files and generated media.

## Further reading

- [Agent creation and resources](docs/agent-planning.md)
- [Style system](docs/style-system.md)
- [Development verification](docs/development/verification.md)
- [Standard pipeline verification](docs/development/standard-pipeline-verification.md)
- [Release candidate runbook](docs/release/release-candidate.md)
- [Signing and notarization](docs/release/signing-and-notarization.md)
- [Update channels](docs/release/update-channels.md)

<details>
<summary>Provider release verification boundaries</summary>

Run `pnpm provider-verification:gate` and `pnpm provider-verification:audit` against a clean, committed candidate. Local success is `LOCAL_PASS`; missing trusted CI artifacts still mean `TRUSTED_EVIDENCE_BLOCKED`.

The protected release workflow requires evidence for the same candidate on `darwin-x64`, `darwin-arm64` and `win32-x64`. A separately approved paid-media check uses the repository secret `DASHSCOPE_API_KEY`. `NO_GENERATED_MEDIA_RETAINED` means generated media and other sensitive verification content are not retained. The [protected build workflow](.github/workflows/desktop-build.yml) is authoritative.

</details>

## License

[Apache-2.0](LICENSE)
