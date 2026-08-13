# Direct TTS Provider Expansion Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add seven new direct TTS provider types, retain Edge Speech, and provide profile-scoped voice selection with bounded verified audio publication.

**Architecture:** A discriminated `TtsProviderBinding` catalogs the existing Edge transport beside seven strict `DirectTtsProtocolBinding` HTTP transports. Each direct binding pins endpoint, credential placement, request codec, response codec, formats, and voice-catalog behavior. Direct adapters return owned bytes only to a Utility finalizer, which normalizes and probes audio before publishing a task-owned artifact; task forms select an exact profile, model, and voice.

**Tech Stack:** pnpm workspaces, strict TypeScript, Zod 4, Vitest 4, injected Undici HTTP transport, existing verified FFmpeg/media processor, React 19, Electron, Playwright, local binary/JSON fixture server.

## Global Constraints

- Complete the Provider Multi-Instance Foundation and LLM Provider Expansion clean checkpoints before this plan.
- Product-facing spelling remains exactly `onePix`; do not introduce alternate spellings.
- Production implementation remains inside onePix TypeScript workspaces; add no sidecar, interpreter command, alternate-language source, cross-repository file dependency, or vendor SDK type in public contracts.
- Direct providers implement the existing provider-neutral `SpeechSynthesisPort`; provider payloads, SSML, remote voice objects, raw audio responses, and URLs do not cross that boundary.
- Renderer never supplies raw SSML, headers, routes, file paths, URLs, encoded audio, arbitrary JSON, or saved secret bytes.
- Remote endpoints are exact HTTPS origins; Chatterbox uses exact `http://127.0.0.1:<port>` only; redirects are rejected.
- Text, request, response, encoded audio, decoded audio, duration, sample rate, channel count, and artifact ownership are bounded and verified.
- Cancellation closes streams/requests, clears owned buffers, discards staging output, and publishes no artifact.
- Voice catalogs are keyed by `profile_id + model_id + revision`; one profile cannot read or update another profile's voices.
- Existing Edge and reviewed workflow-backed Speech behavior remains supported.
- Voice cloning, uploads, arbitrary reference audio, and provider failover are not added.
- Standard tests make no public or paid network request.

## File Structure

New focused units:

- `packages/model-ports/src/speech/voice.ts`: safe versioned voice descriptors.
- `packages/provider-adapters/src/tts/binding.ts`: strict direct HTTP binding plus existing-Edge binding union.
- `packages/provider-adapters/src/tts/catalog.ts`: eight Speech bindings including Edge identity metadata.
- `packages/provider-adapters/src/tts/request.ts`: request codecs and SSML builder.
- `packages/provider-adapters/src/tts/response.ts`: bounded binary, base64, hex, and JSON audio decoding.
- `packages/provider-adapters/src/tts/http.ts`: provider-neutral direct-Speech HTTP port.
- `packages/provider-adapters/src/tts/adapter.ts`: operation lifecycle and finalizer call.
- `packages/provider-adapters/src/tts/registration.ts`: profile-pinned Speech registration.
- `packages/provider-adapters/src/tts/provider-codecs/`: provider-specific payload/envelope codecs.
- `apps/desktop/src/utility/speech/direct-finalizer.ts`: verified audio normalization and task-owned publication.
- `packages/provider-adapters/src/node/speech-http-transport.ts`: Utility-constructible transport with the Speech response bound.
- `apps/desktop/src/utility/provider/tts-composition.ts`: Utility direct TTS registration composition.
- `tests/fixtures/providers/tts/`: exact request/response/error/audio fixtures per binding.

---

### Task 1: Define versioned profile-scoped voice contracts

**Files:**
- Create: `packages/model-ports/src/speech/voice.ts`
- Modify: `packages/model-ports/src/speech/contracts.ts`
- Modify: `packages/model-ports/src/speech/index.ts`
- Modify: `packages/model-ports/src/index.ts`
- Create: `packages/model-ports/test/voice-contracts.test.ts`

**Interfaces:**
- Produces `voiceIdSchema`, `voiceDescriptorSchema`, `voiceCatalogSchema`, `VoiceDescriptor`, `VoiceCatalog`.
- `speechRequestSchema.voice` delegates to `voiceIdSchema`, removing the older, narrower duplicate rule.
- `VoiceCatalog` is `{ profile_id, provider_id, model_id, revision, stale, voices }`.
- Voice IDs are single-line bounded identifiers and may not contain path, URL, credential, query, or control syntax.

- [ ] **Step 1: Write failing voice-contract tests**

```ts
it("binds a voice catalog to one exact profile and model", () => {
  const catalog = voiceCatalogSchema.parse({
    model_id: "speech-model",
    profile_id: PROFILE_A,
    provider_id: "elevenlabs",
    revision: 1,
    stale: false,
    voices: [{ display_name: "Narrator", locales: ["en-US"], verified: true, voice_id: "voice-a" }],
  });
  expect(catalog.profile_id).toBe(PROFILE_A);
});

it.each(["https://voice.example/a", "../voice", "api_key=secret", "line\nbreak"])(
  "rejects unsafe voice ID %s",
  (voice_id) => expect(() => voiceIdSchema.parse(voice_id)).toThrow(),
);
```

- [ ] **Step 2: Run the focused tests and capture RED**

Run: `pnpm vitest run packages/model-ports/test/voice-contracts.test.ts`

Expected: FAIL because the voice contracts do not exist.

- [ ] **Step 3: Implement strict safe voice schemas**

```ts
export const voiceIdSchema = z.string().min(1).max(256).superRefine((value, context) => {
  if (/[/\\\u0000-\u001f\u007f]|[?&#=]|\b[a-z][a-z0-9+.-]*:/iu.test(value)) {
    context.addIssue({ code: "custom", message: "Voice ID is unsafe" });
  }
});
```

Sort voices by `display_name`, then `voice_id`; reject duplicate voice IDs and
duplicate locales. `stale: true` represents a previously valid retained catalog
after refresh failure, never an unvalidated response.

- [ ] **Step 4: Run voice contracts and typecheck**

Run: `pnpm vitest run packages/model-ports/test/voice-contracts.test.ts packages/model-ports/test/speech.test.ts`

Expected: PASS.

Run: `pnpm typecheck`

Expected: PASS.

- [ ] **Step 5: Commit voice contracts**

```bash
git add packages/model-ports/src/speech packages/model-ports/src/index.ts packages/model-ports/test/voice-contracts.test.ts packages/model-ports/test/speech.test.ts
git commit -m "feat: define profile-scoped voice catalogs"
```

---

### Task 2: Define the eight TTS provider bindings and templates

**Files:**
- Create: `packages/provider-adapters/src/tts/binding.ts`
- Create: `packages/provider-adapters/src/tts/catalog.ts`
- Create: `packages/provider-adapters/src/tts/index.ts`
- Modify: `packages/provider-adapters/src/catalog/provider-templates.ts`
- Modify: `packages/provider-adapters/src/index.ts`
- Test: `packages/provider-adapters/test/tts-binding-catalog.test.ts`

**Interfaces:**
- Produces `directTtsProtocolBindingSchema`, `DirectTtsProtocolBinding`, `TtsProviderBinding`, `ttsBindingKey(templateId, version)`.
- Produces `listTtsProviderBindings()` and `directTtsProtocolBindingForProfile(profile)`; the latter rejects Edge profiles.
- Binding response codecs are `binary`, `json-base64`, `json-hex`, and `audio-chat-json`.

- [ ] **Step 1: Write failing exact-catalog tests**

```ts
it("contains Edge plus the seven approved direct TTS providers", () => {
  expect(listTtsProviderBindings().map(({ provider_id }) => provider_id)).toEqual([
    "azure-ai-speech", "chatterbox-local", "edge-speech", "elevenlabs",
    "google-gemini-tts", "minimax-tts", "siliconflow-speech", "xiaomi-mimo-tts",
  ]);
});

it.each(listTtsProviderBindings())("pins bounded formats: $template_id", (binding) => {
  expect(binding.formats.length).toBeGreaterThan(0);
  expect(binding.formats.every((format) => format === "mp3" || format === "wav")).toBe(true);
  if (binding.kind === "direct-http") {
    expect(binding.synthesize_path.startsWith("/")).toBe(true);
  } else {
    expect(binding.provider_id).toBe("edge-speech");
  }
});
```

- [ ] **Step 2: Run catalog tests and capture RED**

Run: `pnpm vitest run packages/provider-adapters/test/tts-binding-catalog.test.ts packages/provider-adapters/test/provider-template-catalog.test.ts`

Expected: FAIL because direct TTS bindings/templates are absent.

- [ ] **Step 3: Implement the immutable bindings and templates**

```ts
interface DirectTtsProtocolBinding {
  readonly kind: "direct-http";
  readonly auth: "none" | "bearer" | "api-key";
  readonly endpoint_policy: "fixed-https" | "resource-https" | "loopback";
  readonly formats: readonly ("mp3" | "wav")[];
  readonly provider_id: string;
  readonly request_codec: "ssml" | "openai-speech" | "gemini-tts" | "mimo-audio-chat" | "minimax-t2a" | "elevenlabs";
  readonly response_codec: "binary" | "json-base64" | "json-hex" | "audio-chat-json";
  readonly synthesize_path: string;
  readonly template_id: string;
  readonly template_version: 1;
  readonly voice_catalog: "builtin" | "remote" | "validated-id";
}

type TtsProviderBinding = DirectTtsProtocolBinding | Readonly<{
  formats: readonly ("mp3" | "wav")[];
  kind: "edge-existing";
  provider_id: "edge-speech";
  template_id: "edge-speech";
  template_version: 1;
  voice_catalog: "builtin";
}>;
```

Add Azure AI Speech, SiliconFlow Speech, Gemini TTS, MiMo TTS, MiniMax TTS,
ElevenLabs, and Chatterbox templates. Retain the existing Edge template and
binding identity instead of creating a duplicate profile type.

- [ ] **Step 4: Run TTS and provider-template catalog tests**

Run the command from Step 2 again.

Expected: PASS with exactly eight Speech bindings: one existing Edge transport
and seven direct HTTP transports.

- [ ] **Step 5: Commit the TTS catalog**

```bash
git add packages/provider-adapters/src/tts packages/provider-adapters/src/catalog/provider-templates.ts packages/provider-adapters/src/index.ts packages/provider-adapters/test/tts-binding-catalog.test.ts packages/provider-adapters/test/provider-template-catalog.test.ts
git commit -m "feat: catalog direct tts providers"
```

---

### Task 3: Implement bounded Speech request construction and SSML

**Files:**
- Create: `packages/provider-adapters/src/tts/request.ts`
- Create: `packages/provider-adapters/src/tts/http.ts`
- Create: `packages/provider-adapters/src/tts/provider-codecs/azure-speech.ts`
- Create: `packages/provider-adapters/src/tts/provider-codecs/openai-speech.ts`
- Create: `packages/provider-adapters/src/tts/provider-codecs/index.ts`
- Test: `packages/provider-adapters/test/tts-request-codecs.test.ts`

**Interfaces:**
- Produces `buildTtsRequest(binding, profile, request): ProviderHttpRequest`.
- Produces structural `DirectTtsHttpTransport`; the adapter never imports a Node transport implementation.
- Produces `buildAzureSpeechSsml({ text, voice, speed }): Uint8Array`.
- Request body hard limit is 1 MiB and text limit remains the existing Speech budget maximum.

- [ ] **Step 1: Write failing escaping and payload tests**

```ts
it("escapes all XML-significant user text and voice values", () => {
  const ssml = new TextDecoder().decode(buildAzureSpeechSsml({
    speed: 1,
    text: "A < B & C > D \"quoted\"",
    voice: "en-US-AriaNeural",
  }));
  expect(ssml).toContain("A &lt; B &amp; C &gt; D &quot;quoted&quot;");
  expect(ssml).not.toContain("A < B");
});

it("treats raw-looking SSML as plain text and rejects unsupported format", () => {
  expect(() => buildTtsRequest(binding, profile, { ...request, text: "<speak>raw</speak>" }))
    .not.toThrow();
  expect(requestBodyText).toContain("&lt;speak&gt;raw&lt;/speak&gt;");
  expect(() => buildTtsRequest(mp3OnlyBinding, profile, { ...request, format: "wav" })).toThrow();
});
```

- [ ] **Step 2: Run request-codec tests and capture RED**

Run: `pnpm vitest run packages/provider-adapters/test/tts-request-codecs.test.ts`

Expected: FAIL because TTS request codecs do not exist.

- [ ] **Step 3: Implement strict request codecs**

Build plain JSON through strict schemas and canonical encoding. Azure SSML is
constructed only inside the codec after XML escaping; Renderer has no SSML
field. Speed is mapped through an explicit per-binding transform and remains in
the port's 0.5–2.0 range. Voice, model, output format, and non-secret group or
region values come from validated profile/task fields only.

```ts
export function buildTtsRequest(
  binding: DirectTtsProtocolBinding,
  profile: SafeProviderProfile,
  request: SpeechSynthesisRequest,
): ProviderHttpRequest {
  switch (binding.request_codec) {
    case "ssml": return buildAzureSpeechRequest(binding, profile, request);
    case "openai-speech": return buildOpenAiSpeechRequest(binding, profile, request);
    case "gemini-tts": return buildGeminiTtsRequest(binding, profile, request);
    case "mimo-audio-chat": return buildMimoTtsRequest(binding, profile, request);
    case "minimax-t2a": return buildMinimaxTtsRequest(binding, profile, request);
    case "elevenlabs": return buildElevenLabsRequest(binding, profile, request);
  }
}
```

- [ ] **Step 4: Run request-codec and transport-boundary tests**

Run: `pnpm vitest run packages/provider-adapters/test/tts-request-codecs.test.ts packages/provider-adapters/test/http-transport.test.ts`

Expected: PASS.

- [ ] **Step 5: Commit bounded TTS requests**

```bash
git add packages/provider-adapters/src/tts/request.ts packages/provider-adapters/src/tts/http.ts packages/provider-adapters/src/tts/provider-codecs packages/provider-adapters/test/tts-request-codecs.test.ts packages/provider-adapters/test/http-transport.test.ts
git commit -m "feat: build bounded tts requests"
```

---

### Task 4: Implement bounded binary, base64, hex, and audio-chat response decoding

**Files:**
- Create: `packages/provider-adapters/src/tts/response.ts`
- Create: `packages/provider-adapters/src/tts/provider-codecs/gemini-tts.ts`
- Create: `packages/provider-adapters/src/tts/provider-codecs/mimo-tts.ts`
- Create: `packages/provider-adapters/src/tts/provider-codecs/minimax-tts.ts`
- Create: `packages/provider-adapters/src/tts/provider-codecs/elevenlabs.ts`
- Modify: `packages/provider-adapters/src/tts/provider-codecs/index.ts`
- Create: `packages/provider-adapters/src/node/speech-http-transport.ts`
- Create: `packages/provider-adapters/src/node/utility-speech-http-boundary.ts`
- Modify: `packages/provider-adapters/package.json`
- Test: `packages/provider-adapters/test/tts-response-codecs.test.ts`
- Test: `packages/provider-adapters/test/speech-http-transport.test.ts`
- Fixtures: `tests/fixtures/providers/tts/codec/`

**Interfaces:**
- Produces `decodeTtsResponse(binding, response): { bytes; source_audio_format }`, where the closed source format is `auto` or `pcm-s16le-24000-mono`.
- Produces `createProviderSpeechHttpBoundary()` only from the Utility-only subpath; its transport reuses the existing endpoint, credential, timeout, redirect, and redaction machinery with a 64 MiB HTTP response ceiling.
- Maximum HTTP response is 64 MiB; maximum decoded audio is the existing `MAX_SPEECH_AUDIO_BYTES`.
- All owned decoded buffers are cleared after finalization or failure.

- [ ] **Step 1: Write failing bounded-decoder tests**

```ts
it.each(["binary", "json-base64", "json-hex", "audio-chat-json"])(
  "decodes one owned bounded audio payload for %s",
  (codec) => expect(decodeTtsResponse(binding(codec), fixture(codec))).toMatchObject({
    bytes: expect.any(Uint8Array),
  }),
);

it.each([oddHex, invalidHex, invalidBase64, oversizedEncoded, duplicateJson, extraEnvelope])(
  "rejects malformed encoded audio",
  (body) => expect(() => decodeTtsResponse(bindingFor(body), response(body))).toThrow(),
);
```

- [ ] **Step 2: Run response-codec tests and capture RED**

Run: `pnpm vitest run packages/provider-adapters/test/tts-response-codecs.test.ts packages/provider-adapters/test/speech-http-transport.test.ts`

Expected: FAIL because bounded TTS response decoding is absent.

- [ ] **Step 3: Implement strict decoding with pre-allocation bounds**

Before decoding, compute the maximum possible output from encoded length and
reject over-limit values. JSON uses the existing duplicate-key/depth/size
guard. Accept exactly one documented audio field/envelope per binding. Reject
data URLs, remote URLs, empty audio, extra alternative outputs, non-canonical
hex, whitespace-tolerant base64, and unknown content types.
The Speech transport factory follows the existing capability-bound media
factory pattern: it is absent from the general Node export, the returned
transport has only `request`, and callers cannot select a larger response cap.

```ts
export function decodeTtsResponse(
  binding: DirectTtsProtocolBinding,
  response: ProviderHttpResponse,
): DecodedTtsAudio {
  switch (binding.response_codec) {
    case "binary": return decodeBinaryAudio(binding, response);
    case "json-base64": return decodeJsonBase64Audio(binding, response.body);
    case "json-hex": return decodeJsonHexAudio(binding, response.body);
    case "audio-chat-json": return decodeAudioChatResponse(binding, response.body);
  }
}
```

- [ ] **Step 4: Run response-codec and adversarial tests**

Run the command from Step 2 again.

Expected: PASS and owned buffers are observed zeroed in failure/cancellation tests.

- [ ] **Step 5: Commit bounded response codecs**

```bash
git add packages/provider-adapters/src/tts packages/provider-adapters/src/node/speech-http-transport.ts packages/provider-adapters/src/node/utility-speech-http-boundary.ts packages/provider-adapters/package.json packages/provider-adapters/test/tts-response-codecs.test.ts packages/provider-adapters/test/speech-http-transport.test.ts tests/fixtures/providers/tts/codec
git commit -m "feat: decode bounded tts audio responses"
```

---

### Task 5: Add a generic verified direct-Speech finalizer in Utility

**Files:**
- Modify: `packages/provider-adapters/src/speech/contracts.ts`
- Modify: `packages/media/src/node/speech-audio-processor.ts`
- Create: `apps/desktop/src/utility/speech/direct-finalizer.ts`
- Modify: `apps/desktop/src/utility/speech/artifacts.ts`
- Modify: `apps/desktop/src/utility/index.ts`
- Test: `apps/desktop/test/utility-direct-speech-finalizer.test.ts`
- Test: `apps/desktop/test/utility-speech-artifacts.test.ts`
- Modify: `packages/media/test/speech-audio-processor.test.ts`

**Interfaces:**
- Produces `DirectSpeechAudioFinalizerPort.finalize({ bytes, source_audio_format, requested_format, budget, correlation_id, task_id }, signal)`.
- Extends `SpeechAudioProcessRequest` with closed `input_format: "auto" | "pcm-s16le-24000-mono"`; existing Edge/workflow callers pass `auto` explicitly.
- Returns canonical `SpeechSynthesisResult` audio metadata and task-owned artifact.
- Uses the existing `VerifiedSpeechAudioProcessor`; does not expose FFmpeg or file paths to provider-adapters.

- [ ] **Step 1: Write failing normalization/ownership tests**

```ts
it("normalizes provider audio and publishes only the verified requested format", async () => {
  const result = await finalizer.finalize(input({ source_audio_format: "pcm-s16le-24000-mono", requested_format: "wav" }), signal);
  expect(result).toMatchObject({
    artifact: { kind: "audio", task_id: TASK_ID },
    channels: 1,
    format: "wav",
    sample_rate: 24_000,
  });
});

it("publishes nothing after cancellation or invalid metadata", async () => {
  await expect(finalizer.finalize(input(), abortedSignal)).rejects.toThrow();
  expect(artifactStore.put).not.toHaveBeenCalled();
});
```

- [ ] **Step 2: Run Utility finalizer tests and capture RED**

Run: `pnpm vitest run apps/desktop/test/utility-direct-speech-finalizer.test.ts apps/desktop/test/utility-speech-artifacts.test.ts`

Expected: FAIL because only Edge probing and workflow finalization exist.

- [ ] **Step 3: Implement verified normalization and publication**

Copy provider bytes into an owned buffer, enforce byte and duration budgets,
call the existing processor with no provider URL/path, require requested format,
mono audio, 24 kHz output, positive bounded duration, and non-empty bounded
bytes, then publish with `createUtilitySpeechArtifactWriter`. Clear source and
normalized buffers in `finally`. Cancellation wins over media and store errors.
For PCM only, the processor prepends fixed FFmpeg input arguments `-f s16le -ar
24000 -ac 1`; no provider-controlled argument reaches the process runner.

```ts
export function createUtilityDirectSpeechFinalizer(options: DirectSpeechFinalizerOptions): DirectSpeechAudioFinalizerPort {
  const writer = createUtilitySpeechArtifactWriter(options.artifactStore, options.ids);
  return Object.freeze({
    async finalize(input, signal) {
      const verified = await options.processor.process(toProcessorInput(input), signal);
      const artifact = await writer.write(toArtifactInput(input, verified), signal);
      return speechSynthesisResultSchema.parse(toSpeechResult(input, verified, artifact));
    },
  });
}
```

- [ ] **Step 4: Run finalizer, artifact, and media tests**

Run: `pnpm vitest run apps/desktop/test/utility-direct-speech-finalizer.test.ts apps/desktop/test/utility-speech-artifacts.test.ts packages/media/test`

Expected: PASS.

- [ ] **Step 5: Commit the direct Speech finalizer**

```bash
git add packages/provider-adapters/src/speech/contracts.ts packages/media/src/node/speech-audio-processor.ts packages/media/test apps/desktop/src/utility/speech apps/desktop/src/utility/index.ts apps/desktop/test/utility-direct-speech-finalizer.test.ts apps/desktop/test/utility-speech-artifacts.test.ts
git commit -m "feat: verify direct tts audio in utility"
```

---

### Task 6: Implement the direct TTS adapter and Registry registration

**Files:**
- Create: `packages/provider-adapters/src/tts/adapter.ts`
- Create: `packages/provider-adapters/src/tts/registration.ts`
- Modify: `packages/provider-adapters/src/tts/index.ts`
- Modify: `packages/provider-adapters/src/speech/provider-speech-adapter.ts`
- Test: `packages/provider-adapters/test/direct-tts-adapter.test.ts`
- Test: `packages/provider-adapters/test/provider-speech-adapter.test.ts`

**Interfaces:**
- Produces `DirectTtsAdapter implements SpeechSynthesisPort`.
- Produces `createDirectTtsRegistration(options: DirectTtsRegistrationOptions): ProviderAdapterRegistration`.
- Dependencies contain injected HTTP and `DirectSpeechAudioFinalizerPort`; no filesystem or FFmpeg object.

- [ ] **Step 1: Write failing lifecycle tests**

```ts
it("uses exact profile concurrency and returns only finalized task-owned audio", async () => {
  const result = await adapter.synthesize(request, signal);
  expect(finalizer.finalize).toHaveBeenCalledWith(expect.objectContaining({ task_id: TASK_ID }), signal);
  expect(result.artifact.task_id).toBe(TASK_ID);
});

it("cancellation closes the request, clears bytes, and never retries an ambiguous submission", async () => {
  await expect(adapter.synthesize(request, cancelledDuringResponse)).rejects.toMatchObject({
    failure: { code: "CANCELLED", retryable: false },
  });
  expect(finalizer.finalize).not.toHaveBeenCalled();
  expect(transport.request).toHaveBeenCalledOnce();
});
```

- [ ] **Step 2: Run adapter tests and capture RED**

Run: `pnpm vitest run packages/provider-adapters/test/direct-tts-adapter.test.ts packages/provider-adapters/test/provider-speech-adapter.test.ts`

Expected: FAIL because the direct adapter/registration does not exist.

- [ ] **Step 3: Implement operation and failure semantics**

Validate the port request before credential acquisition. Acquire the exact
profile semaphore, submit once unless the binding explicitly declares a safe
idempotency mechanism, decode, finalize, validate the canonical result, and
release. Normalize 401, 403, 429, 5xx, invalid output, timeout, and cancellation
without provider bodies, text, voice, URL, key, SSML, or path leakage.

```ts
export class DirectTtsAdapter implements SpeechSynthesisPort {
  async synthesize(request: SpeechSynthesisRequest, signal: AbortSignal): Promise<SpeechSynthesisResult> {
    const parsed = speechRequestSchema.parse(request);
    const response = await this.http.request(buildTtsRequest(this.binding, this.profile, parsed), signal);
    const decoded = decodeTtsResponse(this.binding, response);
    try {
      return await this.finalizer.finalize(toFinalizerInput(parsed, decoded), signal);
    } finally {
      decoded.bytes.fill(0);
    }
  }
}
```

- [ ] **Step 4: Run adapter, registration, and existing Speech tests**

Run: `pnpm vitest run packages/provider-adapters/test/direct-tts-adapter.test.ts packages/provider-adapters/test/provider-speech-adapter.test.ts packages/provider-adapters/test/edge-speech-registration.test.ts packages/provider-adapters/test/workflow-speech-adapter.test.ts`

Expected: PASS and existing Edge/workflow Speech remains unchanged.

- [ ] **Step 5: Commit direct TTS execution**

```bash
git add packages/provider-adapters/src/tts packages/provider-adapters/src/speech/provider-speech-adapter.ts packages/provider-adapters/test/direct-tts-adapter.test.ts packages/provider-adapters/test/provider-speech-adapter.test.ts packages/provider-adapters/test/edge-speech-registration.test.ts packages/provider-adapters/test/workflow-speech-adapter.test.ts
git commit -m "feat: execute direct tts profiles"
```

---

### Task 7: Add exact provider protocol fixtures for all seven new providers

**Files:**
- Create fixture directories under `tests/fixtures/providers/tts/` for `azure-ai-speech`, `siliconflow-speech`, `google-gemini-tts`, `xiaomi-mimo-tts`, `minimax-tts`, `elevenlabs`, and `chatterbox-local`
- Test: `packages/provider-adapters/test/direct-tts-provider-matrix.test.ts`

**Interfaces:**
- Each fixture directory contains request metadata, success response, minimal valid audio, and error cases.
- Produces table helper `loadDirectTtsFixture(templateId, caseId)` used only by tests.

- [ ] **Step 1: Write the failing complete provider table**

```ts
it.each(DIRECT_TTS_TEMPLATE_IDS)("matches request and response fixtures for %s", async (templateId) => {
  const fixture = await loadDirectTtsFixture(templateId, "success");
  const result = await adapterFor(templateId, fixture.transport, fixture.finalizer)
    .synthesize(SPEECH_REQUEST, signal);
  expect(fixture.transport.requests).toEqual([fixture.request]);
  expect(result.artifact.kind).toBe("audio");
});
```

Required cases for each provider: success, bad request, authentication,
permission when applicable, rate limit, server failure, malformed response,
oversized response, invalid audio, timeout before acceptance, cancellation
before request, cancellation during body, and cancellation during finalization.

- [ ] **Step 2: Run the provider matrix and capture RED**

Run: `pnpm vitest run packages/provider-adapters/test/direct-tts-provider-matrix.test.ts`

Expected: FAIL until all seven provider fixture sets are complete.

- [ ] **Step 3: Complete provider-specific request/response codecs**

Keep differences inside binding/codec modules: Azure internal SSML and fixed
subscription header; SiliconFlow binary Speech response; Gemini strict speech
generation envelope; MiMo audio-chat envelope; MiniMax bounded hex T2A data;
ElevenLabs fixed voice route and API-key header; Chatterbox exact loopback
OpenAI-compatible Speech. No conditional behavior may inspect provider/model
names outside the binding lookup.

```ts
export const TTS_PROVIDER_CODECS = Object.freeze({
  "azure-ai-speech": { request: buildAzureSpeechRequest, response: decodeBinaryAudio },
  "chatterbox-local": { request: buildOpenAiSpeechRequest, response: decodeBinaryAudio },
  elevenlabs: { request: buildElevenLabsRequest, response: decodeBinaryAudio },
  "google-gemini-tts": { request: buildGeminiTtsRequest, response: decodeJsonBase64Audio },
  "minimax-tts": { request: buildMinimaxTtsRequest, response: decodeJsonHexAudio },
  "siliconflow-speech": { request: buildOpenAiSpeechRequest, response: decodeBinaryAudio },
  "xiaomi-mimo-tts": { request: buildMimoTtsRequest, response: decodeAudioChatResponse },
} satisfies Readonly<Record<string, TtsProviderCodec>>);
```

- [ ] **Step 4: Run the complete seven-provider matrix**

Run the command from Step 2 again.

Expected: PASS for every provider and required case.

- [ ] **Step 5: Commit provider protocol fixtures**

```bash
git add packages/provider-adapters/src/tts packages/provider-adapters/test/direct-tts-provider-matrix.test.ts tests/fixtures/providers/tts
git commit -m "feat: add direct tts provider protocols"
```

---

### Task 8: Compose direct TTS registrations in Utility

**Files:**
- Create: `apps/desktop/src/utility/provider/tts-composition.ts`
- Modify: `apps/desktop/src/utility/provider/host.ts`
- Modify: `apps/desktop/src/utility/provider/index.ts`
- Modify: `apps/desktop/src/utility/index.ts`
- Test: `apps/desktop/test/utility-provider-host.test.ts`
- Test: `apps/desktop/test/standard-services.test.ts`
- Test: `apps/desktop/test/digital-human-services.test.ts`

**Interfaces:**
- Produces `createUtilityTtsRegistration({ profile, snapshot, concurrency, http, finalizer }): ProviderAdapterRegistration` and delegates protocol construction to `createDirectTtsRegistration`; `http` is created from the Utility-only Speech HTTP boundary.
- Dispatches by exact `template_id + template_version` and excludes existing Edge/workflow registrations.
- Direct Speech task selection resolves exact `profile_id`; workflow Speech retains its exact workflow selection.

- [ ] **Step 1: Write failing Utility composition tests**

```ts
it("resolves all direct TTS profiles while retaining Edge and workflow Speech", () => {
  const lease = hostFor(allSpeechProfiles).retainCurrent();
  for (const profile of allDirectProfiles) {
    expect(lease.resolveSpeech(selectionFor(profile))).toBeDefined();
  }
  expect(lease.resolveSpeech(edgeSelection)).toBeDefined();
  expect(lease.resolveWorkflow(workflowSelection, WORKFLOW_ID)).toBeDefined();
});
```

Add two-instance tests proving credential, concurrency, finalizer task ownership,
connection status, and failure metadata remain profile-scoped.

- [ ] **Step 2: Run Utility Speech tests and capture RED**

Run: `pnpm vitest run apps/desktop/test/utility-provider-host.test.ts apps/desktop/test/standard-services.test.ts apps/desktop/test/digital-human-services.test.ts`

Expected: FAIL because Utility does not compose the new bindings.

- [ ] **Step 3: Implement exact template composition**

Keep TTS construction in the focused composition unit. Disabled profiles use a
dormant registration that validates metadata but does not acquire credentials,
create a media processor operation, or contact a provider. Connection tests use
one bounded provider-safe operation defined by the binding.

```ts
export function createUtilityTtsRegistration(input: UtilityTtsRegistrationInput): ProviderAdapterRegistration {
  const binding = directTtsProtocolBindingForProfile(input.profile);
  return createDirectTtsRegistration({
    binding,
    finalizer: input.finalizer,
    http: input.http,
    profile: input.profile,
    snapshot_id: input.snapshot.snapshot_id,
  });
}
```

- [ ] **Step 4: Run Utility Speech execution tests**

Run the command from Step 2 again.

Expected: PASS for all direct profiles, Edge, workflow Speech, and same-provider multi-instance isolation.

- [ ] **Step 5: Commit Utility TTS composition**

```bash
git add apps/desktop/src/utility/provider/tts-composition.ts apps/desktop/src/utility/provider/host.ts apps/desktop/src/utility/provider/index.ts apps/desktop/src/utility/index.ts apps/desktop/test
git commit -m "feat: compose direct tts profiles in utility"
```

---

### Task 9: Add explicit per-profile voice catalog refresh

**Files:**
- Modify: `packages/contracts/src/utility.ts`
- Modify: `packages/contracts/src/ipc.ts`
- Modify: `apps/desktop/src/utility/provider/host.ts`
- Modify: `apps/desktop/src/utility/runtime.ts`
- Modify: `apps/desktop/src/main/provider-utility-client.ts`
- Modify: `apps/desktop/src/main/provider-configuration-coordinator.ts`
- Modify: `apps/desktop/src/main/ipc-handlers.ts`
- Modify: `apps/desktop/src/preload/api.ts`
- Create: `apps/desktop/src/main/provider-voice-catalog-store.ts`
- Create: `apps/desktop/test/provider-voice-catalog-store.test.ts`
- Modify: `apps/desktop/test/utility-provider-host.test.ts`
- Modify: `apps/desktop/test/provider-utility-client.test.ts`
- Modify: `apps/desktop/test/provider-configuration-coordinator.test.ts`
- Modify: `apps/desktop/test/ipc-handlers.test.ts`
- Modify: `apps/desktop/test/preload-api.test.ts`

**Interfaces:**
- Adds `provider:voice-list` and `provider:voice-refresh` typed commands.
- Preload exposes `providers.voices(profile_id, model_id)` and `providers.refreshVoices(profile_id, model_id)`.
- Store key is exact `profile_id + model_id`; persisted schema is versioned, canonical, bounded, and contains safe descriptors only.

- [ ] **Step 1: Add failing catalog isolation and stale-state tests**

```ts
it("does not share voices between two profiles of one provider", async () => {
  await store.save(catalog(PROFILE_A, [VOICE_A]));
  await store.save(catalog(PROFILE_B, [VOICE_B]));
  expect((await store.load(PROFILE_A, MODEL_ID))?.voices).toEqual([VOICE_A]);
  expect((await store.load(PROFILE_B, MODEL_ID))?.voices).toEqual([VOICE_B]);
});

it("preserves the last valid catalog as stale when refresh fails", async () => {
  await expect(coordinator.refreshVoices(PROFILE_A, MODEL_ID)).rejects.toBeDefined();
  expect(await coordinator.listVoices(PROFILE_A, MODEL_ID)).toMatchObject({ stale: true, voices: [VOICE_A] });
});
```

- [ ] **Step 2: Run catalog boundary tests and capture RED**

Run: `pnpm vitest run apps/desktop/test/provider-voice-catalog-store.test.ts apps/desktop/test/utility-provider-host.test.ts apps/desktop/test/provider-utility-client.test.ts apps/desktop/test/provider-configuration-coordinator.test.ts apps/desktop/test/ipc-handlers.test.ts apps/desktop/test/preload-api.test.ts`

Expected: FAIL because no voice catalog flow exists.

- [ ] **Step 3: Implement bounded explicit voice operations**

Remote refresh accepts at most 10,000 voices and 1 MiB strict JSON. Built-in
catalogs return repository-owned values without network. Validated-ID providers
return an empty catalog plus a `custom_voice_id_allowed` safe flag. Refresh does
not modify a profile snapshot, enable a profile, or set a default.

```ts
function voiceCatalogKey(profileId: ProviderProfileId, modelId: string): string {
  return JSON.stringify([profileId, modelId]);
}

const providerVoiceRefreshRequestSchema = z.object({
  model_id: modelIdSchema,
  profile_id: providerProfileIdSchema,
}).strict();
```

- [ ] **Step 4: Run voice store, Utility, IPC, and preload tests**

Run the command from Step 2 again.

Expected: PASS with exact profile isolation and stale fallback.

- [ ] **Step 5: Commit voice catalog operations**

```bash
git add packages/contracts apps/desktop/src/utility apps/desktop/src/main apps/desktop/src/preload apps/desktop/test
git commit -m "feat: manage voices per tts profile"
```

---

### Task 10: Add TTS profile fields and voice controls to Settings and task forms

**Files:**
- Modify: `apps/desktop/src/renderer/src/features/settings/ProviderAddForm.tsx`
- Modify: `apps/desktop/src/renderer/src/features/settings/ProviderProfileCard.tsx`
- Create: `apps/desktop/src/renderer/src/features/providers/VoiceSelect.tsx`
- Modify: `apps/desktop/src/renderer/src/features/tasks/QuickCreateForm.tsx`
- Modify: `apps/desktop/src/renderer/src/features/tasks/BatchCreateForm.tsx`
- Modify: `apps/desktop/src/renderer/src/features/tasks/DigitalHumanForm.tsx`
- Modify: `apps/desktop/src/renderer/src/features/tasks/AssetCreateForm.tsx`
- Modify: `apps/desktop/src/renderer/src/features/tasks/batch-create-request.ts`
- Modify: `apps/desktop/src/renderer/src/features/tasks/digital-human-request.ts`
- Modify: `apps/desktop/src/renderer/src/features/tasks/asset-create-request.ts`
- Modify: `apps/desktop/src/renderer/src/localization/catalogs.ts`
- Modify: `apps/desktop/src/renderer/src/app.css`
- Modify: `apps/desktop/test/provider-settings.test.tsx`
- Create: `apps/desktop/test/voice-select.test.tsx`
- Modify: `apps/desktop/test/renderer-app.test.tsx`
- Create: `apps/desktop/test/batch-create-request.test.ts`
- Modify: `apps/desktop/test/digital-human-request.test.ts`
- Modify: `apps/desktop/test/asset-create-request.test.ts`

**Interfaces:**
- `VoiceSelect` consumes exact `profile_id`, `model_id`, and `VoiceCatalog`; emits one `voice_id`.
- Changing Speech profile/model invalidates the prior voice synchronously.
- Task submission requires the selected voice to belong to the current profile/model catalog or pass the template's strict custom-ID rule.

- [ ] **Step 1: Write failing dependent-control tests**

```tsx
it("clears a voice when the TTS profile changes", async () => {
  render(<QuickCreateForm api={api} {...props} />);
  await user.selectOptions(screen.getByLabelText("Speech provider"), profileKey(PROFILE_B));
  expect(screen.getByLabelText("Voice")).toHaveValue("");
  expect(screen.getByRole("button", { name: "Start" })).toBeDisabled();
});

it("renders alias, provider, model, and a profile-scoped voice", async () => {
  expect(screen.getByRole("option", { name: "Production — ElevenLabs — multilingual" })).toBeDefined();
  expect(api.providers.voices).toHaveBeenCalledWith(PROFILE_A, "multilingual");
});
```

- [ ] **Step 2: Run Renderer and request-builder tests to capture RED**

Run: `pnpm vitest run apps/desktop/test/provider-settings.test.tsx apps/desktop/test/voice-select.test.tsx apps/desktop/test/renderer-app.test.tsx apps/desktop/test/batch-create-request.test.ts apps/desktop/test/digital-human-request.test.ts apps/desktop/test/asset-create-request.test.ts`

Expected: FAIL because direct Speech controls do not load profile-scoped voices.

- [ ] **Step 3: Implement template fields and exact voice selection**

Render only fields declared by the template: region/resource, group, model ID,
or strict custom voice ID where applicable. Settings can refresh remote voices
for one row. Task forms fetch voices only after profile/model selection, ignore
stale async responses using a request generation keyed by both identities, show
stale catalog status, and block invalid task submission.

```tsx
useEffect(() => {
  const requestId = ++voiceRequest.current;
  setVoiceId("");
  if (speechSelection === undefined) return;
  void api.providers.voices(speechSelection.profile_id, speechSelection.model_id)
    .then((catalog) => {
      if (requestId === voiceRequest.current) setVoiceCatalog(catalog);
    });
}, [api, speechSelection?.profile_id, speechSelection?.model_id]);
```

- [ ] **Step 4: Run Renderer/request tests and focused E2E**

Run the command from Step 2 again.

Expected: PASS.

Run: `pnpm playwright test tests/e2e/provider-settings.electron.spec.ts tests/e2e/quick-create.electron.spec.ts tests/e2e/digital-human.electron.spec.ts`

Expected: PASS with profile/voice selection persisted in task input.

- [ ] **Step 5: Commit TTS and voice UI**

```bash
git add apps/desktop/src/renderer apps/desktop/test tests/e2e/provider-settings.electron.spec.ts tests/e2e/quick-create.electron.spec.ts tests/e2e/digital-human.electron.spec.ts
git commit -m "feat: select voices per tts profile"
```

---

### Task 11: Seal the Speech matrix, cancellation, media, and release boundaries

**Files:**
- Create: `tests/contract/direct-tts-provider-matrix.test.ts`
- Modify: `tests/contract/provider-verification-fixture-matrix.test.ts`
- Modify: `tests/contract/speech-providers-runtime.contract.test.ts`
- Modify: `tests/contract/speech-providers-production-boundaries.test.ts`
- Modify: `tests/contract/provider-verification-production-boundaries.test.ts`
- Modify: `scripts/run-speech-providers-tests.mjs`
- Modify: `scripts/run-provider-verification-tests.mjs`
- Modify: `tests/e2e/provider-settings.electron.spec.ts`
- Modify: `tests/e2e/quick-create.electron.spec.ts`
- Modify: `tests/e2e/digital-human.electron.spec.ts`

**Interfaces:**
- Matrix requires eight Speech provider bindings, with Edge covered by its existing protocol suite and seven new HTTP providers covered by the direct matrix.
- Release-boundary scanner verifies no sidecar/runtime/source addition and no unexpected packaged executable/source type.

- [ ] **Step 1: Write failing completeness and cancellation contracts**

```ts
expect(directSpeechMatrix.bindings).toHaveLength(8);
expect(directSpeechMatrix.bindings.map(({ provider_id }) => provider_id)).toContain("edge-speech");
for (const binding of directSpeechMatrix.bindings.filter(({ provider_id }) => provider_id !== "edge-speech")) {
  expect(binding.cases).toEqual(expect.arrayContaining([
    "success", "auth", "rate-limit", "server", "malformed", "oversized",
    "invalid-audio", "timeout", "cancel-before", "cancel-body", "cancel-finalize",
  ]));
}
```

E2E creates two same-template TTS profiles with different aliases, selects a
different voice on two tasks, restarts, and asserts safe diagnostics contain the
correct profile/model/voice and distinct snapshot/credential observations.

- [ ] **Step 2: Run contracts and E2E to capture RED**

Run: `pnpm vitest run tests/contract/direct-tts-provider-matrix.test.ts tests/contract/provider-verification-fixture-matrix.test.ts tests/contract/speech-providers-runtime.contract.test.ts tests/contract/speech-providers-production-boundaries.test.ts tests/contract/provider-verification-production-boundaries.test.ts`

Expected: FAIL until the matrix and gates include every binding.

Run: `pnpm playwright test tests/e2e/provider-settings.electron.spec.ts tests/e2e/quick-create.electron.spec.ts tests/e2e/digital-human.electron.spec.ts`

Expected: FAIL until same-provider/voice restart evidence is captured.

- [ ] **Step 3: Wire exact tests into existing Speech/provider gates**

Extend current runners without changing existing reporter, coverage, evidence,
timeout, or fail-closed semantics. Add no public-network smoke to standard
commands. Optional genuine-provider smoke remains explicitly credentialed and
manual.

```js
const DIRECT_TTS_TESTS = Object.freeze([
  "packages/provider-adapters/test/tts-binding-catalog.test.ts",
  "packages/provider-adapters/test/direct-tts-adapter.test.ts",
  "packages/provider-adapters/test/direct-tts-provider-matrix.test.ts",
  "tests/contract/direct-tts-provider-matrix.test.ts",
]);
```

- [ ] **Step 4: Run the final provider program gate**

Run: `pnpm typecheck`

Expected: PASS.

Run: `pnpm test:speech-providers`

Expected: PASS.

Run: `pnpm test:provider-verification`

Expected: PASS with twenty LLM bindings and eight Speech provider bindings represented.

Run: `pnpm test:standard-pipeline`

Expected: PASS.

Run: `pnpm test:desktop-workflows:coverage`

Expected: PASS with existing thresholds.

Run: `pnpm quality:self-contained -- --enforce`

Expected: exit 0 with no findings.

Run: `pnpm package:current`

Expected: PASS for package verification and package smoke.

Run: `pnpm playwright test tests/e2e/provider-settings.electron.spec.ts tests/e2e/quick-create.electron.spec.ts tests/e2e/batch-create.electron.spec.ts tests/e2e/digital-human.electron.spec.ts tests/e2e/asset-create.electron.spec.ts tests/e2e/image-to-video.electron.spec.ts tests/e2e/action-transfer.electron.spec.ts tests/e2e/agent-planning.electron.spec.ts`

Expected: PASS.

- [ ] **Step 5: Commit the final Speech/provider gate**

```bash
git add tests/contract tests/e2e scripts/run-speech-providers-tests.mjs scripts/run-provider-verification-tests.mjs
git commit -m "test: seal direct tts provider expansion"
```

## Program Completion Checkpoint

Run from a clean worktree:

```bash
pnpm typecheck
pnpm test:provider-core
pnpm test:speech-providers
pnpm test:provider-verification
pnpm test:standard-pipeline
pnpm test:desktop-workflows:coverage
pnpm quality:self-contained -- --enforce
pnpm package:current
git status --short
```

Expected: every command exits 0 and `git status --short` is empty. The final
evidence bundle contains schema-v4 migration idempotence, two-instance Registry
and task recovery, the twenty-LLM matrix, the eight-Speech-provider matrix,
profile-scoped voice isolation, cancellation/audio-bound cases, desktop restart
E2E, package smoke, and a clean repository/release boundary report.
