import { createHash } from "node:crypto";

import type { ArtifactStore } from "@onepix/application";
import type { SpeechSynthesisRequest } from "@onepix/model-ports";
import { describe, expect, it, vi } from "vitest";

import {
  createUtilityDeterministicSpeechAdapter,
} from "../src/utility/speech/adapters.js";

const artifactStore = {
  get: vi.fn(),
  list: vi.fn(),
  async put(input) {
    return {
      created_at: "2026-07-19T12:00:00.000Z",
      kind: input.kind,
      path: input.path,
      schema_version: 1 as const,
      sha256: createHash("sha256").update(input.bytes).digest("hex"),
      size: input.bytes.byteLength,
      task_id: input.task_id,
    };
  },
} satisfies ArtifactStore;

const speechRequest: SpeechSynthesisRequest = {
  budget: { max_duration_seconds: 60, max_text_characters: 100 },
  correlation_id: "correlation_0123456789abcdefghijklmnop",
  format: "wav",
  speed: 1,
  task_id: "20260719_120000_utilityspeech",
  text: "offline capability probe",
  voice: "fixture-voice",
};

describe("utility deterministic speech fixture", () => {
  it("requires explicit construction and records fixture use", async () => {
    const onCall = vi.fn();
    const adapter = createUtilityDeterministicSpeechAdapter({
      artifactStore,
      onCall,
    });

    await expect(adapter.synthesize(
      speechRequest,
      new AbortController().signal,
    )).resolves.toMatchObject({
      adapter: { id: "deterministic" },
      artifact: { kind: "audio", task_id: speechRequest.task_id },
    });
    expect(onCall).toHaveBeenCalledExactlyOnceWith("speech.synthesize");
  });
});
