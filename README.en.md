# onePix / 一素

> 沧海一粟，万象一素。

[简体中文](README.md) | **English**

onePix is a desktop video creation application built with Electron, React and TypeScript. Describe a video in conversation for an agent to plan and produce, or use forms for one-click creation. Projects, assets, creation progress and finished videos share one workspace.

The project is under active development and has not been publicly released. Some creation capabilities require configured providers, models and credentials. Availability depends on the selected services and configuration.

## Workspace preview

![onePix task details and artifact sidebar: task navigation on the left, creation conversation in the center, file context and video preview on the right](docs/images/onepix-task-workspace.png)

An interactive creation task example. Task details bring together the creation conversation and execution status. The right sidebar provides file context, run versions, video previews, and controls to save videos and export task archives.

## Features

- **Agent creation**: describe your goal in natural language and use project files, knowledge, memory and skills to guide planning and production.
- **Three execution policies**: direct completion without mandatory reviews; continuous execution after plan approval; and interactive creation with stage previews, reviews and feedback under the selected policy.
- **Manual and batch creation**: create videos from scripts or existing assets, digital humans, image-to-video jobs, action transfers and batches, while retaining one-click creation.
- **Short dramas and series**: use the agent to coordinate screenplays, character assets, dialogue, storyboards and finished videos; reuse shared assets and inspect progress and results by episode.
- **Tasks and artifacts**: inspect status, creation history and run versions; preview images, audio and video; save finished videos, export task archives and resume eligible runs.
- **Creation resources**: manage styles, assets, knowledge, memory and skills, and reference authorized files and versioned resources in tasks.
- **Project workspaces**: organize tasks and files by project and select project or global output locations.
- **Models and providers**: configure text, vision, image, video and speech capabilities, along with search connectors.

## Getting started

### Requirements

- Node.js `>=24 <26`.
- pnpm `11.x`; the repository pins `pnpm@11.7.0`.
- Rust / Cargo `1.85.1`, installed through rustup, to compile the native filesystem guard.
- An FFmpeg runtime for your target platform, provisioned with the command below.

The runtime provisioning scripts currently support macOS Apple Silicon, macOS Intel and Windows x64.

### Install and run

From the repository root:

```bash
pnpm install --frozen-lockfile
pnpm electron:install
pnpm native-fs-guard:build -- --host
pnpm ffmpeg:provision -- --target darwin-arm64
pnpm dev
```

Use `darwin-arm64` for Apple Silicon, `darwin-x64` for Intel Macs, or `win32-x64` for Windows x64. Install the Electron binary explicitly. The `pnpm dev` pre-start hook also builds the filesystem guard for the current host.

### Create your first video

1. Add the required providers in settings, choose models and configure credentials.
2. Create a task and choose agent or manual creation. Attach a project and source assets as needed.
3. Describe your goal or fill in the form. Agent tasks offer direct completion, plan approval or interactive creation; manual tasks can start production immediately.
4. Follow progress in task details, then preview and save the finished video or export a task archive from the right sidebar.

## Development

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

Local packages are unsigned and do not constitute a public release. Development checks do not replace candidate verification or trusted release evidence. See the [release candidate runbook](docs/release/release-candidate.md).

## Architecture

```text
React Renderer
  → Typed Preload IPC
  → Electron Main
  → Utility Process / shared Node engine
      → Agent planning and execution
      → Deterministic media pipelines
      → Model adapters, JSON persistence, resources and FFmpeg
  → Isolated RenderWindow: template rendering
```

- `apps/desktop`: main process, preload bridge, UI and Utility host.
- `packages/domain`, `contracts`, `agent-contracts`: domain models and versioned runtime contracts.
- `packages/application`, `pipelines`, `media`, `model-ports`: use cases, deterministic execution, media processing and model ports.
- `packages/agent-*`, `tools`, `skills`, `memory`, `retrieval`, `research`: agent orchestration and context capabilities.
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
