import { expect, it, vi } from "vitest";
import type { ProviderConfigSnapshot } from "@onepix/model-ports";
import { resourceRefSchema } from "@onepix/domain";
import {
  arkSupplementSelections, supplementImageRequest, supplementVideoRequest, runSupplementCall,
} from "../../../../packages/node-engine/src/internal/utility/series/episode-supplement-provider.js";

const signal = new AbortController().signal;
const task = "task_abcdefghijklmnopqrstuvwxyz";
const profile = "provider_profile_abcdefghijklmnopqrstuvwxyz";
const image = { model_id: "doubao-seedream-5-0-pro", capabilities: ["image"] };
const video = { model_id: "doubao-seedance-2.0", capabilities: ["video"] };
const config = (models: unknown[]) => ({ profiles: [
  { enabled: true, provider_id: "volcengine-agent-plan", profile_id: profile, adapter: { id: "volcengine-agent-plan", version: "1.0.0" }, models },
] }) as unknown as ProviderConfigSnapshot;

it("pins both modalities to the same eligible Ark Agent Plan profile", () => {
  expect(() => arkSupplementSelections(config([image]))).toThrow("series_supplement_ark_profile");
  const selections = arkSupplementSelections(config([image, video]));
  expect(selections.image).toEqual({ profile_id: profile, provider_id: "volcengine-agent-plan", model_id: image.model_id });
  expect(selections.video).toEqual({ ...selections.image, model_id: video.model_id });
  const reference = supplementImageRequest(task, "a".repeat(64), selections.image);
  expect(reference).toMatchObject({ inputs: [], width: 1536, height: 2048 });
  expect(reference.prompt).toContain("虚构");
  const source = resourceRefSchema.parse({ task_id: task, schema_version: 1, id: "res_abcdefghijklmnopqrstuvwxyz", digest: "b".repeat(64) });
  const shot = supplementVideoRequest(task, "a".repeat(64), "shot_2", selections.video, source, "观察纸质地图", 1080, 1920, 9);
  expect(shot).toMatchObject({ inputs: [{ kind: "reference_image", resource: source }], parameters: { ratio: "9:16", resolution: "1080p", duration: 9, generate_audio: false } });
  expect(shot.correlation_id).not.toBe(reference.correlation_id);
});

it("recovers only the already recorded request and preserves a successful result across repeat entry", async () => {
  const read = vi.fn(async (_key: string): Promise<unknown> => undefined);
  const retain = vi.fn(async (_key: string, _value: unknown) => {});
  const fresh = vi.fn(async () => ({ original: true }));
  const lookup = vi.fn(async () => ({ original: true }));
  const input = { key: "video", request: { model: "approved" }, snapshotDigest: "c".repeat(64), read, retain,
    verify: async (value: unknown) => value as { original: boolean }, fresh, lookup, check: async () => {} };
  await expect(runSupplementCall(input, signal)).resolves.toEqual({ original: true });
  const [intentKey, intent] = retain.mock.calls[0]!;
  const [resultKey, result] = retain.mock.calls[1]!;
  expect(fresh).toHaveBeenCalledOnce();
  read.mockImplementation(async key => key === intentKey ? intent : key === resultKey ? result : undefined);
  await expect(runSupplementCall(input, signal)).resolves.toEqual({ original: true });
  expect(fresh).toHaveBeenCalledOnce();
  expect(lookup).not.toHaveBeenCalled();
  read.mockImplementation(async key => key === intentKey ? intent : undefined);
  await expect(runSupplementCall(input, signal)).resolves.toEqual({ original: true });
  expect(lookup).toHaveBeenCalledOnce();
  expect(fresh).toHaveBeenCalledOnce();
  await expect(runSupplementCall({ ...input, request: { model: "foreign" } }, signal)).rejects.toThrow("series_supplement_request_changed");
});
