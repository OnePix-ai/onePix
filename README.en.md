<img align="right" src="resources/brand/onepix-icon.svg" alt="onePix app icon" width="52" height="52">

# onePix / 一素

[简体中文](README.md) · **English** | [Website](https://onepix-ai.github.io/onePix/?lang=en) · [Downloads](https://github.com/OnePix-ai/onePix/releases) · [User guide](docs/user-guide/onePix-User-Guide-EN.md)

**onePix is an open-source AI video workspace.** Turn a story into a shot list in chat, choose which takes to keep, preview the cut and export the finished video. An external agent such as Codex can work on the same project through the CLI. Pick up the review on your desktop.

> **Version note** — The screenshots and instructions show the development build with sample data. The published v0.1.0 release predates this workspace update. Visit [GitHub Releases](https://github.com/OnePix-ai/onePix/releases) to choose an installer for macOS (Apple Silicon or Intel) or Windows x64 and check its features and signing status.

![The onePix workspace with projects on the left, Quick Create in the center and files on the right](docs/user-guide/images/en/workspace.png)

## Make a short drama in chat

1. **Choose models.** In **Settings → Model providers**, add a provider and verify a planning model. Save defaults under **Global model settings**. Configure image, video and speech models as needed. Providers may charge for verification and generation.
2. **Start a task.** Select **New task** and choose a project. Use **+** in the composer to attach media, context, knowledge, skills or a style. To dictate a draft, click the microphone. The first use downloads SenseVoice, which transcribes your recording locally.
3. **Describe the scene.** Paste this brief into **Quick Create**.

> Make *Last Train*, episode one of *City Lights*, as a 30-second short. Two strangers stand on opposite sides of a pillar on a subway platform at dusk. A gust from the arriving train lifts an unsent letter. She recognizes her handwriting. As the doors close, he holds up the other half of the letter behind the glass. Show me the storyboard and wait for my approval before production.

The agent decides when to research, proceed directly or ask for a review. You can specify “Let me review each stage” or “Only edit existing footage. Skip web research.” An approved plan runs within the scope you agreed to. To revise a shot, tell the agent what should stay the same. For example, “Split the caption in shot 3 across two lines. Keep the original audio and video.”

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/user-guide/images/en/conversation-dark.png">
  <img src="docs/user-guide/images/en/conversation.png" alt="The Last Train storyboard in chat with the Trace button at the top right">
</picture>

- **Follow progress.** Check the current work for versions and pending reviews. Open **Trace** at the top right to filter model and tool calls. Closing the dialog returns you to your place in the conversation.
- **Set permissions.** Choose **Read only**, **Workspace**, **Auto review** or **Full access** in the composer. The default under **Settings → General** applies to new conversations. Auto review can incur extra model calls. Workspace boundaries, protected media and production approvals still apply under Full access.
- **Manage research and plugins.** Configure web research under **Settings → Search services**. Remote models may still use the network when web research is off. **Settings → Built-in plugins** controls auto review, session search within the same workspace and voice input.
- **Find past decisions.** Open **Conversation history** in the composer to browse turns or find an exact phrase. Type `@` to pick a conversation, shot or asset from the same project, or `/` to choose a skill. Select **Include archived tasks** to search older work. Check the surrounding messages before choosing **Quote message**. You can attach up to four quotes.
- **Review changes.** Compare the script and captions of two saved revisions of one work and locate the current shot. Enlarge candidate images or expand a redacted tool receipt in the trace.
- **Organize tasks.** Select **… → Archive task** on a finished task. In **Settings → Archived tasks**, filter by project, search by title or ID, and restore the original conversation, versions and files.
- **Export or recover.** Use the right sidebar to inspect runs, preview and save the video, or export a ZIP archive. If a download fails, check the original task and provider status first. Supported jobs can retrieve an existing result with its original ID.

[Practice stage reviews with a second example, *A Letter on the Last Bus*](docs/user-guide/onePix-User-Guide-EN.md#make-the-short-drama-episode)

## Reuse assets across episodes

| What you already have | How to use it |
| --- | --- |
| A script, photos or video clips | Open [Manual parameters](docs/user-guide/images/en/manual-parameters.png). Choose Script, Assets, Avatar, Motion, Transfer or Batch and fill out the form. Click **Create** to start. |
| Recurring characters, locations and visual styles | Manage media and styles in **Assets** and reference specific versions in a task. Store story notes in the knowledge library and reuse production steps as skills. |
| A shot list and existing takes | Select **Manifest** to lock takes, check how many new video calls are needed and track each episode, shot and take. Preview transitions before assembling the full episode. |

| [Assets](docs/user-guide/images/en/assets.png) | [Styles](docs/user-guide/images/en/styles.png) |
| --- | --- |
| ![Filter media in the project asset library](docs/user-guide/images/en/assets.png) | ![Choose layout and brand styles](docs/user-guide/images/en/styles.png) |

## Use onePix from Codex or another agent

Open **Settings**, then find **CLI Skill** under **About onePix** in the right sidebar. Select **Install** to choose a detected local agent, or download the ZIP for manual import. The installed app provides `onepix-cli`. Development builds provide `onepix-cli-dev`. The launcher requires Node.js and the agent needs to run local commands under the same OS account.

> Use onepix-cli to check *Last Train*, episode one of *City Lights*. List completed shots, downloads that can be recovered and missing assets. Inspect only. Don't submit any new jobs.

In development builds with production manifests, the agent can run `episode-status` for a read-only overview, then check individual shots with `status`. Each take’s `next_action` tells you how to proceed.

The CLI works with the desktop window closed. Select **Refresh projects and tasks** to see the results in the same project. By default, the CLI reads your saved model settings and credentials. Enter keys only in onePix Settings. [CLI guide](docs/agent-planning.md#third-party-agent-skill) · [Request examples](skills/onepix-cli-dev/references/requests.md)

<details>
<summary>Local data and credentials</summary>

On startup, the desktop app converts older provider and search credentials. The OS may ask for permission to decrypt them. If that fails, onePix keeps the originals and retries on the next launch. Back up `credentials.key` and the encrypted files in `~/.onepix/config` together in a secure location. Anyone with both can decrypt the credentials. Keep them private.

</details>

## Supported providers and models

Choose separate models for planning, text, vision, image, video, speech and transcription, or override them for one task. Availability depends on your build, service region and account permissions. [View model settings](docs/user-guide/images/en/model-settings.png)

<details>
<summary>Browse provider and model examples, including Model Studio, Volcengine Ark, OpenAI, ComfyUI and RunningHub</summary>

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

</details>

## Architecture

```mermaid
flowchart TB
  desktop["Desktop workspace · Electron + React"] -->|Typed IPC| engine["Shared onePix Node engine"]
  client["External agent"] -->|CLI Skill| engine
  engine --> task["Project and task services · permissions, reviews, versions"]
  task -->|Agent tasks| agent["DeepSeek Harness · conversation and tool calls"]
  agent -->|Authorized production requests| pipeline["Deterministic media pipelines"]
  task -->|Manual jobs and manifests| pipeline
  pipeline --> providers["Model and workflow adapters"]
  pipeline --> media["Native layout and FFmpeg composition"]
  task --> store["Local task JSON and artifact references"]
```

- **Desktop and agent.** `apps/desktop` uses `packages/dsh-integration` to integrate the layout, sidebar, conversation and settings components from DeepSeek Harness (DSH). DSH coordinates model and tool calls within the granted permissions. onePix handles video previews, plan approvals and delivery. No separate DSH sign-in is required.
- **Shared execution.** Desktop Utility and the local CLI use the same `packages/node-engine`. onePix persists project bindings, task JSON, resource versions and recovery records. The renderer requests operations through typed interfaces and has no direct access to credentials or arbitrary files.
- **Video production.** `packages/pipelines` and `packages/media` execute authorized jobs. A native worker draws templates and transparent text layers. FFmpeg processes the media and composites the timeline. Media rendering needs no separate browser installation. [Style system](docs/style-system.md)

## Development

### Requirements for building from source

- Node.js `>=24 <26`.
- pnpm `11.x`. The repository pins `pnpm@11.7.0`.
- Rust / Cargo `1.85.1`, installed through rustup, to compile the native filesystem guard.
- An FFmpeg runtime for your target platform, provisioned with the command below.

### Run from source

Run these commands from the repository root.

```bash
pnpm install --frozen-lockfile
pnpm electron:install
pnpm native-fs-guard:build -- --host
pnpm ffmpeg:provision -- --target darwin-arm64
pnpm dev
```

The example uses `darwin-arm64` for Apple Silicon. Use `darwin-x64` for Intel Macs and `win32-x64` for Windows x64. The `pnpm dev` pre-start hook also builds the filesystem guard for the current host.

### Common commands

The repository uses pnpm workspaces and strict TypeScript.

| Command | Purpose |
| --- | --- |
| `pnpm dev` | Start the desktop development workspace |
| `pnpm build` | Build the desktop application |
| `pnpm typecheck` | Check TypeScript types |
| `pnpm vitest run <test-path>` | Run affected tests |
| `pnpm test:agent-performance` | Check [local Agent performance](docs/development/agent-performance.md) |
| `pnpm test` | Run the Vitest suite |
| `pnpm check` | Run type checks and the Vitest suite |
| `pnpm verify:task` | Select development checks based on changed paths |
| `pnpm package:current` | Build and verify a local application package for the current host |

For localized changes, run affected tests and direct regressions first. Expand verification for cross-module risk, verification-system changes or an explicit need. See [AGENTS.md](AGENTS.md) and the [development verification guide](docs/development/verification.md).

`pnpm package:current` builds a package for local development checks. For protected candidate builds and verification, see the [release candidate runbook](docs/release/release-candidate.md).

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

Run `pnpm provider-verification:gate` and `pnpm provider-verification:audit` against a clean, committed candidate. Local success is `LOCAL_PASS`. Missing trusted CI artifacts still mean `TRUSTED_EVIDENCE_BLOCKED`.

The protected release workflow requires evidence for the same candidate on `darwin-x64`, `darwin-arm64` and `win32-x64`. A separately approved paid-media check uses the repository secret `DASHSCOPE_API_KEY`. `NO_GENERATED_MEDIA_RETAINED` means generated media and other sensitive verification content are not retained. The [protected build workflow](.github/workflows/desktop-build.yml) is authoritative.

</details>

## License

[Apache-2.0](LICENSE)

> 沧海一粟，万象一素。
