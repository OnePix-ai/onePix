# onePix M3 Media and Template Rendering Design

- **Date:** 2026-07-16
- **Status:** Approved design
- **Product:** onePix / 一素
- **Milestone:** M3 Media and Template Rendering
- **Depends on:** M2 deterministic core at `fc0f60b`

## 1. Purpose

M3 gives the TypeScript/Electron application a deterministic local media and
template runtime without moving Pipeline work, FFmpeg, arbitrary files, or
provider credentials into the UI process. It delivers the reusable foundation
for M4 Standard Pipeline rather than implementing the Standard Pipeline itself.

The milestone covers:

- audited FFmpeg/ffprobe discovery, execution, cancellation, and diagnostics;
- sandboxed Chromium template rendering through Electron RenderWindow;
- a versioned, Agent-readable Template Bundle format;
- 31 localized onePix production templates and reviewed visual baselines;
- deterministic segment, concat, BGM, probe, and download operations;
- a stable speech port with an offline reference adapter and optional Edge TTS
  and ComfyUI Speech spikes;
- packaged runtime evidence on macOS x64, macOS arm64, and Windows x64.

The frozen legacy source implementation remains a migration referee. It is not shipped and
does not define the visual identity of the onePix production templates.

## 2. Approved Decisions

The following decisions were approved during design review and are normative:

1. Use a contract-first, vertically sliced implementation.
2. Keep frozen legacy templates only as compatibility evidence. Production
   templates are localized onePix copies with local fonts and assets.
3. Use versioned Template Bundles: manifest, HTML/CSS, and local assets.
4. Production templates contain no JavaScript. Only the app-owned render host
   may execute code inside RenderWindow.
5. Use the "微光编辑" visual system: bright negative space, a clear editorial
   grid, real imagery, restrained high-chroma accents, and a small pixel motif.
6. Maintain reviewed production baselines per operating system: macOS and
   Windows. macOS x64 and arm64 share one baseline.
7. Pin audited FFmpeg/ffprobe 8.0.1 executables per target architecture and
   package them as separate `extraResources`.
8. Do not widen `pnpm-workspace.yaml` `allowBuilds`; it remains limited to
   `electron`, `electron-winstaller`, and `esbuild`.
9. Use MP4, H.264 through `libx264`, AAC, `yuv420p`, constant 30 fps, and 48 kHz
   audio as the canonical output contract. Software encoding is the production
   and Golden baseline. Hardware encoding is out of M3.
10. Ship a stable `SpeechSynthesisPort` and deterministic offline adapter. Edge
    TTS and ComfyUI Speech are optional capability-probed experimental adapters;
    CI does not depend on either service.
11. Expose Render, Media, and Speech to future Agents only through typed,
    budgeted Tools. Agents never supply raw paths, URLs, templates, or FFmpeg
    arguments.

## 3. Considered Approaches

### 3.1 Contract-first vertical slices (selected)

Freeze public contracts first, then build independently verifiable slices for
binary supply, media execution, rendering, templates, speech, and packaging.
This has more up-front schema and test work but preserves M2 boundaries and
produces stable Tool surfaces for future Agent planning.

### 3.2 Legacy-first equivalent port (rejected)

Porting legacy source implementation templates and `VideoService` directly would show early parity,
but it would carry remote resources, comment-based DSL parsing, distributed
encoding defaults, and unsafe assumptions into the new runtime. The system
would then require a second migration.

### 3.3 Visual-first implementation (rejected)

Building 31 templates before the resource, timing, and RenderWindow contracts
would produce an early demo but force template rework after media and security
requirements stabilize.

## 4. Scope Boundaries

### 4.1 In scope

- Pure TypeScript contracts and Node/Electron adapters needed by M3.
- A three-platform binary manifest and deterministic provisioning process.
- Real subprocess execution using argv arrays and no shell.
- Stable media probes and semantic output verification.
- Sandboxed template rendering and content-addressed resource access.
- Legacy template import for the frozen 31-template inventory.
- 31 production Template Bundles, including the hidden asset template.
- Preview rendering and template parameter metadata.
- Offline speech reference behavior and adapter protocol spikes.
- Visual, integration, media, security, package, and regression gates.

### 4.2 Out of scope

- M4 Standard generate/fixed/batch orchestration and complete BGM UI.
- M5 model, image, video, RunningHub, or general ComfyUI provider adapters.
- M6 specialized Pipelines and M7 production workflow UI.
- A visual template editor or arbitrary template JavaScript.
- Multiple output containers/codecs or hardware encoding.
- Live Edge TTS or ComfyUI availability as a required CI dependency.
- Linux packaging.
- Signing, notarization, auto-update, and installer lifecycle work owned by M8.
- New Agent planners, Memory stores, or RAG ingestion. M3 only emits stable
  metadata and typed Tool-compatible contracts for those later systems.

## 5. Sources of Truth

M3 uses these sources in descending order:

1. This approved M3 design.
2. The migration program and its explicit M3 exit gate.
3. The approved overall Electron/TypeScript migration design.
4. Frozen legacy source implementation characterization tests and fixture manifests.
5. Legacy source implementation, only where the tests do not freeze behavior.

Production onePix visual baselines are a new reviewed source of truth. Legacy
pixel output is not a production baseline because the approved templates are
rebranded and use localized assets.

## 6. Runtime Architecture

### 6.1 Renderer and Preload

Renderer owns parameter entry, template selection, preview presentation,
progress, cancellation, diagnostics, and export intents. It does not receive
real file paths, provider credentials, raw subprocess output, or arbitrary IPC.

Preload exposes versioned, narrow operations such as preview intent, media task
control, and resource selection. It does not expose `ipcRenderer`, a generic
filesystem API, or an arbitrary channel function.

### 6.2 Electron Main

Main owns Electron-only capabilities:

- RenderWindow pool and lifetime;
- custom scheme registration and read-only protocol handlers;
- per-render capability grants;
- navigation, popup, permission, CSP, and network denial;
- Utility supervision and typed message forwarding;
- export and file-selection dialogs already assigned to Main.

Main does not run Pipelines, providers, speech adapters, or FFmpeg. It does not
persist business artifacts. It performs only the work required by Electron's
`capturePage` API and transfers bounded PNG bytes to Utility.

### 6.3 Utility Process

Utility owns deterministic work and artifact lifecycle:

- Template Bundle validation and resolution;
- media planning, probing, composition, and download policy;
- speech adapter selection and execution;
- FFmpeg/ffprobe child process supervision;
- task-scoped temporary workspaces;
- hash, decode, duration, and stream verification;
- checkpoints and atomic ArtifactStore commits;
- stable diagnostics and cancellation propagation.

### 6.4 RenderWindow

RenderWindow uses Electron's bundled Chromium with:

- `nodeIntegration: false`;
- `contextIsolation: true`;
- `sandbox: true`;
- no preload;
- an independent, ephemeral Session;
- fixed device scale factor/DPR of 1;
- an exact viewport derived from the Template Bundle manifest;
- denied permissions, downloads, popups, navigation, and external network.

Template bundles contain no executable code. The only JavaScript allowed in
RenderWindow is the versioned app-owned render host loaded from packaged app
resources under a strict CSP. It resolves an opaque render request, inserts the
validated template DOM, waits for local fonts and media readiness, and exposes
no general IPC or Electron API.

### 6.5 Render result transfer

Main calls `capturePage`, converts the bounded image to PNG, and transfers an
`ArrayBuffer` to Utility. Utility validates dimensions and PNG semantics, then
writes or caches it through ArtifactStore. Main never writes the PNG to a
business path. Renderer receives an opaque `PreviewRef`, not the bytes or path.

## 7. Package and File Ownership

The implementation follows the existing workspace style and introduces only
the boundaries required by M3:

```text
packages/
  media/
    src/contracts/
    src/planning/
    src/probe/
    src/node/
  model-ports/
    src/speech/
  resources/
    src/template-bundle/
    src/legacy-template-import/
    src/resource-policy/

apps/desktop/src/
  main/render-window/
  main/protocols/
  render-window/
  utility/media/
  utility/speech/

resources/
  templates/builtin/
  fonts/
  visual-baselines/macos/
  visual-baselines/windows/
  runtime/ffmpeg/manifest.json
  third-party/

scripts/
  provision-ffmpeg.mjs
  verify-ffmpeg-runtime.mjs
```

`packages/resources` owns schemas and pure policy. Node filesystem adapters may
live under its explicit Node entry point or Utility, but browser-safe exports
must not import Node/Electron. Existing persistence resource resolution is
adapted to the new port rather than duplicated.

`packages/media` may contain explicit Node adapters, but Domain, Application,
Pipelines, Agent Contracts, Tools, and Skills cannot import those adapter types.
The M2 TypeScript boundary scanner is extended to enforce these rules.

## 8. Public Contracts

### 8.1 Template Bundle manifest

Every bundle has a validated `manifest.json` with these semantic fields:

| Field | Requirement |
|---|---|
| `schemaVersion` | Exact value `1` for M3 |
| `id` | Stable onePix identifier; legacy IDs remain mappable |
| `version` | Immutable semantic version |
| `digest` | Domain-separated SHA-256 over the canonical manifest with this field omitted and the exhaustive sorted file records |
| `displayName` | Localized UI label, separate from stable ID |
| `category` | `static`, `image`, or `video` |
| `hidden` | Hides internal templates such as `asset_default` |
| `canvas` | Exact width, height, and DPR 1 |
| `entry` | Relative HTML entry constrained to the bundle root |
| `parameters` | Supported JSON Schema subset and defaults |
| `files` | Exhaustive relative path, media type, SHA-256, size, and license ref for every bundled file |
| `assets` | Semantic input/decoration roles referencing records in `files` |
| `fonts` | Local family, weights, and styles referencing records in `files` |
| `capabilities` | Declared input/media behavior; deny by default |
| `agentMetadata` | Summary, tags, visual traits, and compatible inputs |

Paths are normalized structured values, not concatenated strings. Absolute
paths, traversal, symlink escapes, unsupported media types, remote URLs,
scripts, event-handler attributes, and undeclared files are rejected.

The bundle digest is `SHA-256` over the UTF-8 domain marker
`onepix-template-bundle-v1`, a NUL byte, canonical JSON of the manifest with
`digest` omitted, then each `files` record in normalized-path byte order framed
as NUL, UTF-8 path, NUL, and the lowercase file SHA-256. Duplicate normalized
paths are invalid. This framing is the only valid M3 bundle digest algorithm.

The Agent metadata is descriptive and retrievable. It never grants runtime
capability and cannot override Tool policy.

### 8.2 Legacy import

The importer reads frozen comment DSL and produces an in-memory or generated
versioned bundle. It preserves the characterized contract:

- all 31 inventory records;
- the three legacy aspect directories;
- `default.html` mapping to `image_default`;
- `static_`, `image_`, and `video_` category mapping;
- unknown legacy category fallback to `image`;
- supported text, number, color, and boolean parameter types;
- frozen default and preset-exclusion semantics;
- hidden `asset_default` behavior;
- media meta width/height and characterized fallback behavior.

The importer is a compatibility boundary, not the production authoring format.

### 8.3 Render contracts

`RenderRequest` contains:

- request and correlation IDs;
- immutable bundle ID, version, and digest;
- validated parameter values;
- parameter-to-`ResourceRef` grants;
- purpose: `preview` or `frame`;
- expected canvas assertion matching the manifest;
- timeout and byte budget selected from policy, not Agent input.

`RenderResult` contains:

- PNG bytes as a transferable `ArrayBuffer` between Main and Utility;
- exact width and height;
- Alpha presence and stable image summary;
- render timing and structured diagnostics.

Renderer-facing APIs return `PreviewRef`. No Renderer or Agent API returns a
real template, asset, cache, or artifact path.

### 8.4 Media contracts

`MediaJob` is a discriminated union. M3 supports only:

- `probe`;
- `segment`;
- `concat`;
- `mixBgm`;
- `download`.

No variant accepts raw FFmpeg arguments, a shell command, or an unvalidated
path/URL. Inputs use `ResourceRef` or `ArtifactRef`; outputs use an intended
artifact descriptor owned by Utility.

The normalized probe projection keeps stable media semantics: duration, format,
stream type, codec, dimensions, frame rate, sample rate, and channels. It omits
machine paths, encoder tags, creation times, and unstable metadata.

### 8.5 Canonical video contract

Canonical M3 video uses:

- MP4 container;
- H.264 via `libx264` software encoding;
- `yuv420p` pixel format;
- constant 30 fps;
- AAC at 48 kHz;
- deterministic channel policy recorded in the plan: speech-only media may stay
  mono; a stereo BGM mix is normalized to stereo;
- fixed, reviewed encoder settings, initially `preset=medium`, `crf=23`, and
  `+faststart`.

A single already-canonical segment with no BGM may be copied byte-for-byte after
probe verification, preserving the frozen optimization. Other inputs are
normalized before concat. Media quality tests compare semantics and decoded
signals, not MP4 bytes.

### 8.6 BGM contract

| Mode | Behavior |
|---|---|
| `none` | Do not mix BGM |
| `truncate` | Play once from timeline start; trim at final duration; use silence if it ends early |
| `loop` | Loop to cover final duration, then trim exactly at the final boundary |

`truncate` is the production name for the characterized legacy `once` behavior.
The final video timeline is authoritative; BGM cannot extend it.

### 8.7 Speech contract

`SpeechSynthesisPort` accepts text, voice ID, normalized speed, optional
reference-audio `ResourceRef`, requested format, cancellation, and policy
budget. It returns an audio `ArtifactRef`, measured duration, sample rate,
channels, adapter identity/version, and diagnostics.

Adapters are:

- deterministic offline fixture adapter for required tests;
- optional Edge TTS adapter behind explicit network capability;
- optional ComfyUI Speech adapter behind an explicitly configured local-service
  capability.

Generic downloads deny loopback and private networks. The ComfyUI adapter may
connect to an explicitly configured loopback/private endpoint only through its
separate local-service capability; it cannot turn that endpoint into a generic
download proxy.

No adapter silently substitutes another voice or engine. An unavailable
selected adapter returns a stable capability diagnostic.

### 8.8 Tool and Agent boundary

Future Agents may call typed Render, Media, and Speech Tools. Each Tool validates
schema, capability, task ownership, maximum steps, bytes, duration, and timeout
before calling Application ports. The Tool implementation creates `MediaJob`
values; an Agent cannot create FFmpeg argv, choose a filesystem root, bypass
Template Bundle validation, or approve its own network capability.

Template `agentMetadata` can be indexed by later RAG work. M3 does not add a RAG
store or modify Memory; it provides stable documents and identifiers for them.

## 9. Data Flows

### 9.1 Template preview

1. Renderer submits a preview intent with a Bundle ref and parameter values.
2. Main authenticates sender and forwards the typed request to Utility.
3. Utility resolves the immutable bundle, validates parameters/assets/budget,
   and issues a render request bound to a short-lived capability.
4. Main validates the capability and configures an isolated RenderWindow
   Session with only the approved render, template, and resource routes.
5. The app-owned render host loads local fonts/assets, waits for readiness, and
   Main captures the exact viewport at DPR 1.
6. Main transfers PNG bytes to Utility.
7. Utility verifies the PNG and stores a temporary content-addressed preview.
8. Renderer receives an opaque Preview ref served through a read-only protocol.

### 9.2 Segment and final video

1. Utility synthesizes or resolves audio and records measured duration.
2. Utility requests the template frame or resolves the approved input media.
3. The media planner derives a canonical, typed segment plan.
4. FFmpeg creates the segment; ffprobe validates stream and timing semantics.
5. Utility commits the verified segment and its summary to a checkpoint.
6. Verified segments are normalized if needed and concatenated in source order.
7. BGM applies `none`, `truncate`, or `loop` against the final timeline.
8. ffprobe and decoded-signal checks validate the candidate final file.
9. ArtifactStore atomically promotes it and records its digest and summary.

### 9.3 Media download

1. A Provider port or approved user intent creates a `DownloadJob`.
2. Utility validates scheme, host policy, redirect budget, expected media,
   maximum bytes, and timeout.
3. It streams to a task-scoped temporary file while hashing and limiting size.
4. It validates MIME plus actual image decode or ffprobe semantics.
5. Only a valid candidate is atomically promoted to a Resource ref.

Generic download rejects `file:`, non-HTTP(S), credentials in URL, loopback,
link-local, private-network targets, DNS rebinding across redirects, and paths
outside the task workspace.

## 10. Protocol and Resource Security

Custom schemes are standard, secure, read-only schemes registered before app
ready:

- `onepix-render://` for the packaged render host and short-lived requests;
- `onepix-template://` for immutable validated bundle content;
- `onepix-resource://` for content-addressed local assets;
- `onepix-media://` for approved previews/media shown by the normal Renderer.

Each request carries or resolves a short-lived opaque grant scoped to one task,
bundle digest, resource set, purpose, and expiry. Handlers normalize URL parts,
reject encoded traversal and separators, reject symlinks escaping approved
roots, and verify the expected digest before first use.

RenderWindow CSP permits only packaged app-owned scripts and granted custom
scheme resources. It denies inline scripts, eval, HTTP(S), WebSocket, workers,
forms, framing, navigation, popups, clipboard, notifications, media capture,
geolocation, and downloads.

## 11. Template Migration and Visual System

### 11.1 Production inventory

M3 creates 31 versioned production bundles with stable mappings to the frozen
inventory. `asset_default` remains in the inventory but is hidden from normal
selection. The three supported canvases remain 1080x1920, 1920x1080, and
1080x1080. Category and `default.html` compatibility are explicit manifest or
importer data rather than filename guessing at runtime.

### 11.2 Local assets

Production bundles cannot reference Google Fonts, remote default images, or
legacy file paths. Fonts are vendored with license records. Images are
project-owned, generated for onePix, or explicitly redistribution-cleared.
Every asset has a digest, byte limit, media type, and license reference.

The frozen legacy template files remain unchanged under `<removed-legacy-source>` or
the read-only legacy source implementation. They are not copied into the packaged app.

### 11.3 Visual direction

The shared visual language is "微光编辑":

- bright neutral surfaces and deliberate negative space;
- strong but flexible editorial grids;
- real, inspectable imagery rather than atmospheric decoration;
- high-legibility Chinese and Latin typography;
- restrained coral/green or equivalent high-chroma accents;
- a small one-pixel signature where appropriate;
- category-specific composition so 31 templates do not become cosmetic clones.

The system may borrow the pixel signature from the rejected "像素诗意" option,
but it does not adopt that option's dark, effects-led composition as the common
template language.

### 11.4 Baselines

Production screenshots are reviewed and committed separately for macOS and
Windows. macOS x64 and arm64 must match the same baseline. Baseline updates
require an explicit review-only command and matching operating system; normal
tests never rewrite expected files.

Legacy comparison verifies inventory, mapping, manifest projection, canvas,
parameter defaults, and category. It does not compare production pixels to
legacy pixels.

## 12. FFmpeg Supply Chain and Packaging

### 12.1 Binary manifest

`resources/runtime/ffmpeg/manifest.json` contains one approved record for:

- `darwin-x64`;
- `darwin-arm64`;
- `win32-x64`.

Each record includes FFmpeg and ffprobe version, archive URL, archive SHA-256,
individual executable SHA-256, expected executable names, build/configuration
string, required codec/filter manifest, effective license, source archive URL
and SHA-256, build scripts/patch digest, and third-party notices.

The manifest is reviewed source. Provisioning downloads to a gitignored cache,
verifies every digest before extraction, rejects extra unsafe archive entries,
and atomically installs only the expected executables. It does not use npm
install scripts and does not change `allowBuilds`.

### 12.2 Runtime resolution

Development resolves the provisioned cache by manifest. A system FFmpeg may be
used only when both explicit development override paths are set and the app is
not packaged. The override is still version/codec probed and is labeled in
diagnostics.

Packaged builds resolve only the current target's executable under
`process.resourcesPath`. Missing, mismatched, non-executable, quarantined, or
codec-incomplete binaries are hard failures. A packaged app never searches
`PATH` and never silently uses a system binary.

electron-builder includes the current target executable, manifest subset,
license texts, notices, build configuration, and source-offer metadata as
`extraResources` outside `app.asar`. Package verification executes both
FFmpeg and ffprobe from that exact location.

### 12.3 Codec capability

The required manifest proves at least the selected `libx264` encoder, H.264/AAC
decode and encode paths needed by fixtures, concat, overlay/scale/pad, audio
mix/loop/trim/pad, image input, and ffprobe JSON output. Tests validate the
capability, not only the version string.

### 12.4 License and patent release gate

FFmpeg's official legal page states that enabling GPL parts makes the resulting
FFmpeg build GPL, and it calls out `libx264` as a GPL library. The GNU GPL FAQ
describes command-line arguments and ordinary process communication as typical
separate-program mechanisms, while noting that the final aggregate/combined-work
classification is a legal question.

onePix therefore:

- invokes a separately packaged FFmpeg executable only through argv, files,
  stdout/stderr, exit status, and signals;
- does not link FFmpeg libraries, load their symbols, share internal data
  structures, rename/obfuscate the executable, or embed it in `app.asar`;
- preserves the exact applicable GPL text and all third-party notices;
- distributes or hosts exact corresponding source, configuration, patches, and
  build scripts for each binary from the same release surface;
- exposes FFmpeg attribution, effective license, and source access in About and
  release/download material;
- preserves users' rights for the FFmpeg component;
- records H.264/AAC patent review evidence for intended distribution regions.

Any package made downloadable outside the local build host, including a CI
artifact, must already contain the required license/notice/source payload. Until
the public-distribution legal gate is approved, CI may build and verify the
candidate locally but must not publish that package as a generally accessible
artifact.

These controls support compliance evidence but are not legal advice. Public
distribution of the `libx264` build is blocked until a qualified legal review
confirms the Apache-2.0 application plus separately executed GPL FFmpeg package,
source-offer process, and codec patent obligations for the intended release.
If review rejects this distribution, changing encoder/build policy requires a
new design approval; implementation must not silently substitute a codec.

Primary references:

- [FFmpeg License and Legal Considerations](https://ffmpeg.org/legal.html)
- [FFmpeg License documentation](https://ffmpeg.org/doxygen/trunk/md_LICENSE.html)
- [GNU GPL FAQ: aggregates and separate programs](https://www.gnu.org/licenses/gpl-faq.en.html#MereAggregation)

## 13. Process Supervision

FFmpeg and ffprobe are launched with executable plus argv arrays, `shell: false`,
controlled environment, closed unexpected descriptors, task workspace as CWD,
bounded stdout/stderr capture, and explicit timeout.

The supervisor tracks command ID, PID/process tree, stage, start time, byte
budgets, and cancellation state. It supports:

- graceful termination where meaningful;
- forced process-tree termination after a bounded grace period;
- Windows-safe descendant termination;
- no retry after explicit cancellation;
- cleanup of partial outputs and concat lists;
- a stable redacted command summary for diagnostics.

User content, credentials, signed URLs, and real local roots are removed from
logs. Raw stderr is bounded and retained only in an access-controlled task
diagnostic artifact when policy permits.

## 14. Errors, Cancellation, and Recovery

### 14.1 Error taxonomy

Stable codes cover at least:

- `MEDIA_BINARY_MISSING`;
- `MEDIA_BINARY_UNTRUSTED`;
- `MEDIA_CODEC_UNAVAILABLE`;
- `MEDIA_INPUT_INVALID`;
- `MEDIA_PROCESS_FAILED`;
- `MEDIA_TIMEOUT`;
- `MEDIA_CANCELLED`;
- `MEDIA_OUTPUT_INVALID`;
- `RENDER_BUNDLE_INVALID`;
- `RENDER_RESOURCE_DENIED`;
- `RENDER_NAVIGATION_BLOCKED`;
- `RENDER_TIMEOUT`;
- `SPEECH_UNAVAILABLE`;
- `DOWNLOAD_POLICY_DENIED`;
- `DOWNLOAD_INTEGRITY_FAILED`.

A diagnostic has code, stage, retryability, adapter identity where relevant,
exit code, redacted stderr tail, correlation ID, and opaque artifact/resource
refs. User-facing messages are separate from internal detail.

### 14.2 Cancellation

One `AbortSignal` propagates from Tool or Renderer intent through Application,
MediaJob, download/render adapter, and child process tree. Cancellation stops
new output intake, terminates owned work, removes temporary candidates, emits
one terminal cancelled event, and never commits a partial artifact.

### 14.3 Retry

Automatic retry is limited to classified, idempotent download or speech network
failures and is bounded by attempts, backoff, elapsed time, and task budget.
FFmpeg encoding, template render, integrity mismatch, policy denial, and explicit
cancellation are not blindly retried.

### 14.4 Recovery

Each task has an isolated temporary workspace and ownership marker. A checkpoint
records an artifact digest plus normalized probe/image summary only after full
verification. Startup marks orphaned running tasks `interrupted`, cleans
uncommitted temporary files, re-verifies committed artifacts, and resumes from
the last valid checkpoint.

## 15. Resource Limits

Policy sets bounded defaults and hard ceilings for:

- template bundle and individual asset bytes;
- decoded pixel count and canvas dimensions;
- render concurrency, readiness timeout, and PNG bytes;
- input/output duration and segment count;
- download bytes, redirects, DNS/IP transitions, and elapsed time;
- FFmpeg execution time and captured log bytes;
- speech text length, audio duration, and reference-audio bytes;
- Agent Tool calls, cumulative media bytes, and total wall time.

Callers may request lower values. Renderer, template metadata, providers, and
Agents cannot raise hard ceilings.

## 16. Testing and Quality Gates

### 16.1 Unit and contract

Tests cover Template Bundle schema/canonical digest, legacy import, path and URL
rejection, command planning, probe normalization, BGM plans, speech contracts,
diagnostics, cancellation, and capability budgets. New core M3 modules require
at least 90% line coverage and 85% branch coverage.

### 16.2 Chromium integration and security

Real Electron tests prove exact viewport/DPR, local font readiness, parameter
rendering, Alpha behavior, protocol grants, expiry, network denial, traversal
denial, navigation/popup denial, and RenderWindow isolation. Tests assert that
template code cannot access Node, preload, Electron, arbitrary IPC, or HTTP(S).

### 16.3 Visual

All 31 production templates run on macOS and Windows baselines. Each comparison
requires:

- exact expected dimensions;
- characterized Alpha semantics;
- SSIM at least 0.99;
- perceptual hash distance at most 4;
- complete local font/asset loading;
- no unexpected console, protocol, or network diagnostics.

macOS x64 and arm64 use the same expected images. Baseline updates are explicit,
reviewed changes and cannot occur during normal test runs.

### 16.4 Media

Committed and generated fixtures cover canonical probe, single verified input,
multi-segment concat, existing-output replacement, missing/invalid media,
speech-only and mixed audio, and all BGM modes. Required tolerances are:

- final duration delta at most 200 ms;
- per-segment A/V delta at most 100 ms or one frame, whichever is greater;
- exact required stream/container semantics;
- decoded BGM evidence that distinguishes `truncate` and `loop`;
- cancellation kills the process tree and leaves no committed candidate.

Media tests use the manifest-provisioned FFmpeg 8.0.1 binaries, never an
implicit host executable. They compare semantics, frames, and decoded signals,
not encoded MP4 bytes.

### 16.5 Speech

Required CI uses deterministic offline fixtures for speed, measured duration,
format, cancellation, and reference-audio contracts. Edge TTS and ComfyUI use
recorded/mocked protocol fixtures plus capability probes. Live smoke is opt-in
and its absence cannot fail the required offline suite.

### 16.6 Packaging

The existing matrix remains macOS x64, macOS arm64, and Windows x64. For each
target, package verification proves:

- exactly one intended FFmpeg and ffprobe pair for the target;
- executable launch from `process.resourcesPath`;
- exact version and SHA-256;
- required codec/filter manifest;
- no packaged system fallback;
- license, notice, configuration, and source-offer files;
- no legacy-source runtime or source in the application package;
- existing app startup smoke remains green.

### 16.7 Regression command

M3 introduces one aggregate `pnpm test:m3` gate. Completion also requires fresh
success from `pnpm check`, build, Renderer layout, real Electron E2E, package
verification/smoke and the current `pnpm test:compatibility` gate.

## 17. Implementation Slices

The later implementation plan decomposes M3 into these reviewable slices:

1. Contracts, schemas, normalized probes, and boundary rules.
2. Binary manifest, secure provisioning, resolver, and package verifier.
3. FFmpeg process supervisor, media planner, and fixture-backed operations.
4. Template Bundle loader, legacy importer, and resource protocols.
5. RenderWindow pool, render host, capture transfer, and security tests.
6. 31 localized production bundles, local assets/fonts, and visual baselines.
7. Speech port, deterministic adapter, Edge/ComfyUI protocol spikes.
8. Full media/visual/package matrix and M3 completion audit.

Each slice starts with failing tests for its contract, ends with focused and
aggregate verification, and is committed independently. No slice may weaken M1
or M2 gates to make M3 pass.

## 18. Risks and Mitigations

| Risk | Mitigation |
|---|---|
| Cross-platform font/render variation | Vendor fonts, fixed Chromium/DPR, OS baselines, shared macOS baseline |
| Unsafe imported template | Scriptless bundle schema, sanitizer, digest, protocol grants, sandbox |
| FFmpeg binary drift | Pinned archive/binary/source digests and real packaged execution |
| GPL or codec patent noncompliance | Complete provenance/source evidence and public-release legal gate |
| Process leak on cancel | Owned process-tree supervision and platform tests |
| Media test flakiness | Fixed runtime, semantic comparisons, bounded timing tolerances |
| Edge TTS protocol drift | Optional adapter, fixtures, capability diagnostics, no CI network dependency |
| ComfyUI setup variance | Explicit endpoint capability and protocol contract, no silent fallback |
| Main process overload | Bounded render pool/PNG size, transferable bytes, no business persistence |
| Agent bypass | Typed Tools, opaque refs, budgets, no raw command/path/URL fields |

## 19. M3 Definition of Done

M3 is complete only when all of the following are proved from one candidate
worktree:

1. The public contracts and dependency boundary scans pass.
2. All 31 production Template Bundles validate and render on required baselines.
3. Legacy inventory, mapping, category, canvas, and parameter projections pass.
4. FFmpeg operations, timing tolerances, BGM modes, cancellation, and recovery
   pass with the pinned runtime.
5. Offline speech contracts and optional adapter protocol spikes pass.
6. RenderWindow security and download/resource policy tests pass.
7. All three packaged target architectures execute their bundled FFmpeg and
   ffprobe and pass codec/provenance verification.
8. `allowBuilds` remains exactly `electron`, `electron-winstaller`, and
   `esbuild`.
9. M1/M2, Electron, packaging, and current compatibility-gate regressions
   remain green.
10. The completion audit maps every M3 deliverable and exit criterion to fresh,
    authoritative evidence and reports any release-only legal blocker without
    misrepresenting it as a technical pass.

Public release of a GPL-enabled FFmpeg bundle additionally requires the legal
approval described in section 12.4. M3 technical completion does not waive that
release gate.
