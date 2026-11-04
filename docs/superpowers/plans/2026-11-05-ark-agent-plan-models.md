# Ark Agent Plan model completion implementation plan

The later [usability follow-up](2026-11-05-agent-plan-usability-followup.md) removes the unused embedding integration and its settings controls. The implementation and verification below record the earlier change; speech, transcription and dedicated model-list refresh remain current.

**Goal:** Add functional Plan TTS, file ASR, opt-in text embeddings and authenticated model-list refresh through the existing provider settings and execution boundaries.

**Architecture:** Keep the `volcengine-agent-plan` identity, fixed `/api/plan/v3` data endpoint and dedicated API Key. Speech uses the separately documented `openspeech.bytedance.com/api/v3/plan` endpoints. Control-plane discovery uses its own encrypted AK/SK reference and fixed `ListArkAgentPlanModel` V4 signed operation, never the inference API Key. Renderer receives no credential bytes or references.

**Tech stack:** Existing TypeScript/Zod provider ports, controlled HTTP/WebSocket and media supervisor boundaries, React settings and pnpm workspace tooling. No new provider SDK dependency or paid verification calls.

## Official evidence

- [Plan voice](https://ark.volcengine.com/region:cn-beijing/docs/agent-plan-personal-voice-model): `doubao-seed-tts-2.0`, `seed-tts-2.0`; `doubao-seed-asr-2.0`, `volc.seedasr.sauc.duration`.
- [Plan visual](https://ark.volcengine.com/region:cn-beijing/docs/agent-plan-personal-visual-models): preserve existing image/video contracts.
- [Plan embeddings](https://ark.volcengine.com/region:cn-beijing/docs/agent-plan-personal-vectorized-models): `doubao-embedding-vision`, Plan base URL. This change implements independent text vectors; image/video embedding inputs and automatic retrieval consumption are outside this change.
- [Model list](https://ark.volcengine.com/region:cn-beijing/docs/list-ark-agent-plan-model-api): POST control-plane Action `ListArkAgentPlanModel`, Version `2024-01-01`, Edition `personal`/`enterprise`, AK-only authentication, `Datas[].ModelID`.
- Linked speech and signature reference pages establish binary framing, terminal acknowledgements, speed range, result shapes and signing rules. Public source snapshots are retained in task temporary files for implementation; no user secrets are read.

## Invariants

- Preserve existing user configuration and media. Default embedding remains unset; refresh never selects or invokes a paid model automatically.
- A model ID alone is discovery evidence, not authority for a capability. Known descriptors use pinned adapters; unknown IDs stay non-executable pending entries.
- API Key and control-plane AK/SK have independent storage, purpose, replacement and removal handling. Include both references in active/retained snapshot collection.
- No credentials in renderer projections, request logs or ordinary configurable headers. Fixed host/path/operation checks precede secret injection and signing.
- Never publish truncated TTS audio or partial ASR text as successful output. Preserve cancellation, finite deadlines and no automatic replay after an uncertain submission.

## Tasks and ownership

- [x] TTS worker: new `ark-agent-plan/speech-contracts.ts`, `speech-adapter.ts` and direct tests. HTTP chunked JSON lines require final code `20000000`; use documented voices and speed mapping; existing finalizer owns normalization/publication.
- [x] ASR worker: new ASR contracts/codec/adapter, controlled binary WebSocket transport and guarded media normalization source, with direct tests. Use accurate nonstream Plan endpoint and terminal packet validation; keep existing transcript result port.
- [x] Catalog worker: model-catalog client, V4 signing boundary, independent catalog credential contract/storage/UI and mixed pinned catalog validation, with direct regression tests. Reuse current refresh IPC/transaction UI and default personal Edition.
- [x] Root: optional embedding port/adapter and registry resolver, explicit default selection integration, shared Ark catalog/registration/exports and Utility host/composition wiring. Preserve existing image/video/text behavior and selected voice discovery.
- [x] Root/reviewer: run affected unit/renderer/credential/host seams, strict TypeScript and desktop build after final changes. Inspect actual request bytes with controlled fake transports; no real secret or paid generation calls. Review capability/credential boundaries independently.

## Test cycle

Each task first adds the smallest failing behavior test, observes the failure, implements and reruns direct regressions. Cover valid official envelopes and malformed/truncated responses, foreign profile/selection/credential-purpose attempts, cancellation/deadline, unknown model IDs, refresh rollback and retained defaults/configuration. Embedding tests must distinguish independent text vectors from multimodal fusion. Development checks do not establish Candidate or trusted release evidence; full release/E2E/packaging gates are omitted unless a newly discovered cross-module failure warrants them.

## Scope clarification

The Agent context provider also rebuilds retrieval context when reading saved plans or restoring tasks. Adding online embedding there would introduce provider calls without an execution-owned cancellation signal or budget. The embedding port, provider registry resolver and explicit default selector are available, while production knowledge/memory retrieval remains `DeterministicTokenRetriever`. Selecting or saving an embedding default does not probe or call the provider.

TTS exposes the two voices confirmed by the personal Plan examples; reference-audio voice cloning is not advertised. ASR is file transcription with guarded 16 kHz mono PCM normalization. The existing image/video/text model contract identities remain unchanged.

## Final development verification

- Adapter/catalog/signature/composition/Utility host: 13 files, 172 tests passed (`/private/tmp/onepix-ark-final-adapters-and-host.log`). This includes old text/image/video regressions and actual registry resolution of the three new capabilities.
- Provider settings and explicit embedding default selection: 2 files, 75 tests passed (`/private/tmp/onepix-ark-final-ui.log`). Updated the existing grid expectations for the new embedding selector; preserved planning verification placement and behavior.
- Registry scope/leases plus ASR transport and real local normalization: 3 files, 61 tests passed (`/private/tmp/onepix-ark-final-registry-asr.log`). Real FFmpeg conversion preserved the source WAV and cleaned scratch output; network transports used controlled doubles.
- Credential/settings/Main/preload/reference regressions: 9 files, 186 passed; contract/credential cases: 2 files, 85 passed. These are separate affected regression sets and overlap some feature checks; do not sum them as unique tests.
- Controlled Node HTTP/signing regression: 92 passed after strict Edition validation; arrays and other non-string Editions are rejected before credential resolution (`/private/tmp/onepix-ark-catalog-http-final-regressions.log`).
- Strict repository TypeScript check (`tsc -p tsconfig.json --noEmit --pretty false`) and desktop `electron-vite build` exited 0 after final runtime/UI changes. `git diff --check` passed. Independent source review found no remaining blocker.
- Omitted full repository suites, Electron E2E, paid/live provider calls, packaging and release gates: this change is verified at the directly affected execution, transport and UI seams. These development checks are not Candidate or trusted release evidence.

Users keep their inference Plan API Key. To refresh remote model membership, save an independent model-catalog Access Key/Secret Key and use the existing refresh action; the official list API only supports Access Key authentication. Neither saving a credential nor selecting a default starts generation.
