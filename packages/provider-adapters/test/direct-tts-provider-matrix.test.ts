import { constants as fsConstants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { isAbsolute, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";
import { z } from "zod";

import {
  ProviderOperationError,
  safeProviderProfileV4Schema,
  type ProviderSnapshotId,
  type SafeProviderProfileV4,
  type SpeechSynthesisRequest,
} from "@onepix/model-ports";
import {
  createProfileFromTemplate,
  createProviderFailure,
  DirectTtsAdapter,
  directTtsProtocolBindingForProfile,
  MAX_DIRECT_TTS_AUDIO_BYTES,
  parseBoundedProviderJson,
  ProviderConcurrencyRegistry,
  type DirectSpeechAudioFinalizerPort,
  type DirectTtsHttpTransport,
  type ProviderSemaphoreClock,
} from "@onepix/provider-adapters";
import type {
  ProviderHttpRequestInput,
  ProviderHttpResponse,
} from "@onepix/provider-adapters/node";

const TEMPLATE_IDS = [
  "azure-ai-speech",
  "chatterbox-local",
  "elevenlabs",
  "google-gemini-tts",
  "minimax-tts",
  "siliconflow-speech",
  "xiaomi-mimo-tts",
] as const;
const CASE_IDS = [
  "success",
  "bad-request",
  "authentication",
  "permission",
  "rate-limit",
  "server",
  "malformed-response",
  "oversized-response",
  "invalid-audio",
  "timeout-before-acceptance",
  "cancellation-before-request",
  "cancellation-during-body",
  "cancellation-during-finalization",
] as const;
const templateIdSchema = z.enum(TEMPLATE_IDS);
const caseIdSchema = z.enum(CASE_IDS);
type TemplateId = z.infer<typeof templateIdSchema>;
type CaseId = z.infer<typeof caseIdSchema>;

const FIXTURE_ROOT = fileURLToPath(new URL(
  "../../../tests/fixtures/providers/tts/",
  import.meta.url,
));
const MAX_FIXTURE_BYTES = 128 * 1024;
const PROFILE_ID = "provider_profile_01j70000000000000000000000" as const;
const CREDENTIAL_REF = "credential_01j70000000000000000000000" as const;
const SNAPSHOT_ID = `provider_snapshot_${"7".repeat(64)}` as ProviderSnapshotId;
const CORRELATION_ID = "correlation_01j70000000000000000000000";
const TASK_ID = "task_01j70000000000000000000000";

const fixtureSchema = z.object({
  cases: z.array(caseIdSchema).length(CASE_IDS.length),
  protocol_source: z.object({
    reviewed_at: z.literal("2026-08-19"),
    url: z.string().url().refine((value) => value.startsWith("https://")),
  }).strict(),
  request: z.object({
    body: z.string().min(1).max(32 * 1024),
    credential_placement: z.union([
      z.object({ kind: z.literal("bearer") }).strict(),
      z.object({
        kind: z.literal("header-api-key"),
        name: z.enum([
          "api-key",
          "ocp-apim-subscription-key",
          "x-goog-api-key",
          "xi-api-key",
        ]),
      }).strict(),
    ]).nullable(),
    headers: z.record(z.string(), z.string()),
    method: z.literal("POST"),
    target: z.string().url(),
  }).strict(),
  schema_version: z.literal(1),
  success: z.object({
    body: z.string().min(1).max(32 * 1024),
    body_encoding: z.enum(["base64", "utf8"]),
    headers: z.record(z.string(), z.string()),
    source_audio_format: z.enum(["auto", "pcm-s16le-24000-mono"]),
    status: z.literal(200),
  }).strict(),
  template_id: templateIdSchema,
  template_version: z.literal(1),
}).strict().superRefine((fixture, context) => {
  if (
    fixture.cases.length !== new Set(fixture.cases).size ||
    CASE_IDS.some((caseId) => !fixture.cases.includes(caseId))
  ) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Direct TTS fixture case matrix is incomplete",
      path: ["cases"],
    });
  }
});
type DirectTtsFixture = z.infer<typeof fixtureSchema>;

class ManualClock implements ProviderSemaphoreClock {
  nowMs = 1_000;
  now(): number { return this.nowMs; }
  setTimeout(callback: () => void, delayMs: number): unknown {
    return setTimeout(callback, delayMs);
  }
  clearTimeout(handle: unknown): void {
    clearTimeout(handle as ReturnType<typeof setTimeout>);
  }
}

function profileFor(templateId: TemplateId): SafeProviderProfileV4 {
  const created = createProfileFromTemplate({
    alias: `Fixture ${templateId}`,
    profile_id: PROFILE_ID,
    template_id: templateId,
  });
  return safeProviderProfileV4Schema.parse({
    ...created,
    ...(created.credential_kind === "none" ? {} : { credential_ref: CREDENTIAL_REF }),
    enabled: true,
    ...(templateId === "azure-ai-speech"
      ? {
          endpoint: {
            kind: "https",
            origin: "https://eastus.tts.speech.microsoft.com",
            proxy: null,
          },
        }
      : {}),
  });
}

function speechRequest(): SpeechSynthesisRequest {
  return {
    budget: { max_duration_seconds: 30, max_text_characters: 1_000 },
    correlation_id: CORRELATION_ID,
    format: "wav",
    speed: 1,
    task_id: TASK_ID,
    text: "Fixture narration.",
    voice: "voice-test",
  };
}

function responseFromFixture(fixture: DirectTtsFixture): ProviderHttpResponse {
  return {
    body: fixture.success.body_encoding === "base64"
      ? Uint8Array.from(atob(fixture.success.body), (character) => character.charCodeAt(0))
      : new TextEncoder().encode(fixture.success.body),
    headers: fixture.success.headers,
    status: fixture.success.status,
  };
}

function requestView(input: ProviderHttpRequestInput) {
  if (!("target" in input) || input.body === undefined) {
    throw new TypeError("Direct TTS request was not canonical");
  }
  return {
    body: new TextDecoder().decode(input.body),
    credential_placement: input.credential?.placements[0] ?? null,
    headers: input.headers,
    method: input.method,
    target: input.target.href,
  };
}

function providerHttpFailure(code: "TIMEOUT"): ProviderOperationError {
  return new ProviderOperationError(createProviderFailure({
    adapter: { id: "provider-http", version: "1.0.0" },
    code,
    correlation_id: "correlation_00000000000000000000000000",
    detail: "Provider HTTP request failed",
    phase: "connect",
    provider_id: "provider-http",
    retryable: true,
  }));
}

function resultFor(input: Parameters<DirectSpeechAudioFinalizerPort["finalize"]>[0]) {
  return {
    artifact: {
      digest: "a".repeat(64),
      id: "art_01j70000000000000000000000",
      kind: "audio" as const,
      schema_version: 1 as const,
      task_id: input.task_id,
    },
    channels: 1,
    duration_seconds: 1,
    format: input.requested_format,
    sample_rate: 24_000,
  };
}

function adapterFor(
  templateId: TemplateId,
  http: DirectTtsHttpTransport,
  finalizer: DirectSpeechAudioFinalizerPort,
): DirectTtsAdapter {
  const profile = profileFor(templateId);
  const clock = new ManualClock();
  return new DirectTtsAdapter(
    profile,
    profile.models[0]!,
    directTtsProtocolBindingForProfile(profile),
    {
      clock,
      concurrency: new ProviderConcurrencyRegistry(clock),
      finalizer,
      http,
      snapshot_id: SNAPSHOT_ID,
    },
  );
}

async function runCase(fixture: DirectTtsFixture, caseId: CaseId): Promise<void> {
  const controller = new AbortController();
  const requests: ProviderHttpRequestInput[] = [];
  let finalizedBytes: Uint8Array | undefined;
  const http: DirectTtsHttpTransport = {
    async request(input) {
      requests.push(input);
      if (caseId === "timeout-before-acceptance") throw providerHttpFailure("TIMEOUT");
      if (caseId === "cancellation-during-body") {
        controller.abort(new DOMException("private body cancellation", "AbortError"));
        throw new Error("private response body");
      }
      const statuses: Partial<Record<CaseId, number>> = {
          "bad-request": 400,
          authentication: 401,
          permission: 403,
          "rate-limit": 429,
          server: 500,
        };
      const status = statuses[caseId];
      if (status !== undefined) {
        return {
          body: new TextEncoder().encode("private provider body"),
          headers: caseId === "rate-limit" ? { "retry-after": "2" } : {},
          status,
        };
      }
      if (caseId === "malformed-response") {
        return {
          body: new TextEncoder().encode("{"),
          headers: { "content-type": "application/json" },
          status: 200,
        };
      }
      if (caseId === "oversized-response") {
        return {
          body: new Uint8Array(MAX_DIRECT_TTS_AUDIO_BYTES + 1),
          headers: fixture.success.headers,
          status: 200,
        };
      }
      return responseFromFixture(fixture);
    },
  };
  const finalizer: DirectSpeechAudioFinalizerPort = {
    async finalize(input) {
      finalizedBytes = input.bytes.slice();
      if (caseId === "invalid-audio") throw new Error("invalid private audio path");
      if (caseId === "cancellation-during-finalization") {
        controller.abort(new DOMException("private finalizer cancellation", "AbortError"));
        throw new Error("private finalizer error");
      }
      return resultFor(input);
    },
  };
  const adapter = adapterFor(fixture.template_id, http, finalizer);
  if (caseId === "cancellation-before-request") controller.abort();

  if (caseId === "success") {
    await expect(adapter.synthesize(speechRequest(), controller.signal)).resolves.toMatchObject({
      artifact: { kind: "audio", task_id: TASK_ID },
      diagnostics: [],
      format: "wav",
    });
    expect(requests.map(requestView)).toEqual([fixture.request]);
    expect(finalizedBytes).toEqual(Uint8Array.of(0x52, 0x49, 0x46, 0x46));
    return;
  }

  const expected = {
    "bad-request": ["UPSTREAM_REJECTED", "submit"],
    authentication: ["AUTHENTICATION_FAILED", "submit"],
    permission: ["PERMISSION_DENIED", "submit"],
    "rate-limit": ["RATE_LIMITED", "submit"],
    server: ["UPSTREAM_UNAVAILABLE", "submit"],
    "malformed-response": ["OUTPUT_INVALID", "decode"],
    "oversized-response": ["OUTPUT_INVALID", "decode"],
    "invalid-audio": ["OUTPUT_INVALID", "decode"],
    "timeout-before-acceptance": ["TIMEOUT", "connect"],
    "cancellation-before-request": ["CANCELLED", "cancel"],
    "cancellation-during-body": ["CANCELLED", "cancel"],
    "cancellation-during-finalization": ["CANCELLED", "cancel"],
  }[caseId];
  await expect(adapter.synthesize(speechRequest(), controller.signal)).rejects.toMatchObject({
    failure: {
      code: expected[0],
      correlation_id: CORRELATION_ID,
      detail: expectedFailureDetail(fixture, caseId),
      phase: expected[1],
      provider_id: fixture.template_id,
    },
  });
  if (caseId === "cancellation-before-request") expect(requests).toHaveLength(0);
  else expect(requests).toHaveLength(1);
}

function expectedFailureDetail(
  fixture: DirectTtsFixture,
  caseId: CaseId,
): string {
  const statuses: Partial<Record<CaseId, number>> = {
    "bad-request": 400,
    authentication: 401,
    permission: 403,
    "rate-limit": 429,
    server: 500,
  };
  const status = statuses[caseId];
  if (status !== undefined) return `HTTP ${status}`;
  if (caseId === "malformed-response") {
    return "TTS_RESPONSE_DECODE_INVALID:application/json";
  }
  if (caseId === "oversized-response") {
    return `TTS_RESPONSE_DECODE_INVALID:${
      fixture.success.headers["content-type"] ?? "missing"
    }`;
  }
  if (caseId === "invalid-audio") return "TTS_AUDIO_FINALIZATION_FAILED";
  return "Speech provider operation failed";
}

async function loadDirectTtsFixture(
  templateIdValue: unknown,
  fixtureRoot = FIXTURE_ROOT,
): Promise<DirectTtsFixture> {
  const templateId = templateIdSchema.parse(templateIdValue);
  if (!isAbsolute(fixtureRoot)) throw new TypeError("Direct TTS fixture root is invalid");
  const rootInfo = await lstat(fixtureRoot);
  const canonicalRoot = await realpath(fixtureRoot);
  if (
    !rootInfo.isDirectory() ||
    rootInfo.isSymbolicLink() ||
    resolve(fixtureRoot) !== canonicalRoot
  ) {
    throw new TypeError("Direct TTS fixture root is invalid");
  }
  const providerDirectory = resolve(canonicalRoot, templateId);
  const manifestPath = resolve(providerDirectory, "manifest.json");
  if (
    !providerDirectory.startsWith(`${canonicalRoot}${sep}`) ||
    !manifestPath.startsWith(`${providerDirectory}${sep}`)
  ) {
    throw new TypeError("Direct TTS fixture path is invalid");
  }
  const directoryInfo = await lstat(providerDirectory);
  const manifestInfo = await lstat(manifestPath, { bigint: true });
  if (
    !directoryInfo.isDirectory() ||
    directoryInfo.isSymbolicLink() ||
    !manifestInfo.isFile() ||
    manifestInfo.isSymbolicLink() ||
    manifestInfo.size < 1n ||
    manifestInfo.size > BigInt(MAX_FIXTURE_BYTES) ||
    await realpath(providerDirectory) !== providerDirectory ||
    await realpath(manifestPath) !== manifestPath
  ) {
    throw new TypeError("Direct TTS fixture path is invalid");
  }
  const handle = await open(manifestPath, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
  let bytes: Uint8Array;
  try {
    const opened = await handle.stat({ bigint: true });
    if (
      !opened.isFile() ||
      opened.dev !== manifestInfo.dev ||
      opened.ino !== manifestInfo.ino ||
      opened.size !== manifestInfo.size
    ) {
      throw new TypeError("Direct TTS fixture changed before read");
    }
    bytes = new Uint8Array(await handle.readFile());
    const after = await handle.stat({ bigint: true });
    const rootAfter = await lstat(fixtureRoot);
    const directoryAfter = await lstat(providerDirectory);
    const manifestAfter = await lstat(manifestPath, { bigint: true });
    if (
      BigInt(bytes.byteLength) !== opened.size ||
      after.dev !== opened.dev ||
      after.ino !== opened.ino ||
      after.size !== opened.size ||
      after.mtimeNs !== opened.mtimeNs ||
      after.ctimeNs !== opened.ctimeNs ||
      rootAfter.dev !== rootInfo.dev ||
      rootAfter.ino !== rootInfo.ino ||
      !rootAfter.isDirectory() ||
      rootAfter.isSymbolicLink() ||
      directoryAfter.dev !== directoryInfo.dev ||
      directoryAfter.ino !== directoryInfo.ino ||
      directoryAfter.isSymbolicLink() ||
      manifestAfter.dev !== opened.dev ||
      manifestAfter.ino !== opened.ino ||
      manifestAfter.isSymbolicLink() ||
      await realpath(providerDirectory) !== providerDirectory ||
      await realpath(manifestPath) !== manifestPath
    ) {
      throw new TypeError("Direct TTS fixture changed during read");
    }
  } finally {
    await handle.close();
  }
  const fixture = deepFreeze(fixtureSchema.parse(parseBoundedProviderJson(bytes)));
  if (fixture.template_id !== templateId) {
    throw new TypeError("Direct TTS fixture identity is invalid");
  }
  return fixture;
}

function deepFreeze<Value>(value: Value): Value {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const nested of Object.values(value)) deepFreeze(nested);
    Object.freeze(value);
  }
  return value;
}

describe("repository-owned direct TTS provider matrix", () => {
  it.each(TEMPLATE_IDS)("loads the complete protocol fixture for %s", async (templateId) => {
    const fixture = await loadDirectTtsFixture(templateId);
    expect(fixture.template_id).toBe(templateId);
    expect(fixture.cases).toEqual(CASE_IDS);
    expect(Object.isFrozen(fixture)).toBe(true);
  });

  it.each(TEMPLATE_IDS.flatMap((templateId) =>
    CASE_IDS.map((caseId) => [templateId, caseId] as const)
  ))("runs %s / %s without external I/O", async (templateId, caseId) => {
    await runCase(await loadDirectTtsFixture(templateId), caseId);
  }, 20_000);

  it.each(["../azure-ai-speech", "/tmp/elevenlabs", "SILICONFLOW-SPEECH"])(
    "rejects non-canonical fixture identity %s",
    async (templateId) => {
      await expect(loadDirectTtsFixture(templateId)).rejects.toThrow();
    },
  );
});
