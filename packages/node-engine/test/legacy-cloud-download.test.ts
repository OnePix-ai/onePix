import { createHash } from "node:crypto";
import { expect, it, vi } from "vitest";
import { taskEventRecordSchema, taskRunSchema } from "@onepix/domain";
import {
  canonicalProviderJson, createProfileFromTemplate, createProviderConfigSnapshot, createTokenPlanVideoBindings,
  DefaultDirectMediaTaskBindingStore, tokenPlanManualModelDescriptor, verifyDirectMediaTaskBindingDocument,
} from "@onepix/provider-adapters";
import { restoreCloudBinding } from "../src/internal/utility/provider/legacy-cloud-download.js";

function store() {
  let data: unknown;
  const update = vi.fn(async (transform: (current: unknown) => unknown) => { data = transform(data); });
  const load = async () => data;
  const recordCloudTask = vi.fn();
  const bindings = new DefaultDirectMediaTaskBindingStore({ load, update }, { isDurable: async () => false, recordCloudTask });
  return { bindings, update, recordCloudTask, load };
}

async function fixture() {
  const task_id = "task_legacy_download";
  const timestamp = "2026-08-04T08:00:00.000Z";
  const model = tokenPlanManualModelDescriptor("happywan");
  const profile = {
    ...createProfileFromTemplate({ alias: "Video", profile_id: "provider_profile_" + "a".repeat(26), template_id: "aliyun-token-plan-personal" }),
    enabled: true, models: [model], credential_ref: "credential_" + "b".repeat(26),
  };
  const snapshot = createProviderConfigSnapshot({ schema_version: 6, revision: 1, defaults: {}, agent_defaults: {}, profiles: [profile] });
  const owner = {
    task_id, call_id: "provider_" + "a".repeat(48), request_digest: "c".repeat(64),
    provider_snapshot_digest: createHash("sha256").update(canonicalProviderJson(snapshot)).digest("hex"),
  };
  const submit = {
    task_id, profile, model, snapshot, credential_ref: profile.credential_ref, request_digest: owner.request_digest,
    protocol: createTokenPlanVideoBindings(profile)[0]!.protocol,
  };
  const cloud_task_id = "job-legacy-1";
  const original = store().bindings;
  const polling = await original.withOutputHandoff(owner, async () => {
    const reservation = await original.reserveSubmission(submit);
    const { identity } = await original.acceptSubmission(reservation, { ...submit, external_task_ref: cloud_task_id });
    return original.transition({ identity, expected_state: "submitted", next_state: "polling" });
  });
  const error = { code: "PROVIDER_TRANSIENT", retryable: false, message: "Video provider is temporarily unavailable" };
  const run = taskRunSchema.parse({
    schema_version: 1, task_id, pipeline_id: "standard", pipeline_version: "1.0.0", provider_invocation_scope: "agent-interactive",
    created_at: timestamp, updated_at: timestamp, status: "failed", error,
  });
  const body = {
    adapter_id: profile.adapter.id, adapter_version: profile.adapter.version, binding_digest: polling.binding_digest,
    code: "DOWNLOAD_FAILED", event_type: "direct-media.safe-failure", model_id: model.model_id,
    phase: "download", provider_id: profile.provider_id, retryable: false, schema_version: 1,
  };
  const observation_digest = createHash("sha256").update("onepix-direct-media-safe-failure-v1\0")
    .update(canonicalProviderJson({ body, task_id })).digest("hex");
  const events = [
    { kind: "pipeline", event: { type: "stage.started", stage: "produce_assets" } },
    { kind: "trace", event: { name: body.event_type, attributes: { ...body, observation_digest } } },
    { kind: "pipeline", event: { type: "pipeline.failed", error } },
  ].map((row, journal_sequence) => taskEventRecordSchema.parse({
    ...row, task_id, journal_sequence, schema_version: 1,
    event: { ...row.event, schema_version: 1, sequence: journal_sequence, timestamp },
  }));
  const other = { ...owner, call_id: "provider_" + "d".repeat(48), request_digest: "e".repeat(64) };
  const target = store();
  return { ...target, owner, polling, submit, input: { bindings: target.bindings, run, events, snapshot, owners: [other, owner], cloud_task_id } };
}

it("restores only the unique exact historical video receipt and its capacity reservation in one write", async () => {
  const { bindings, input, owner, polling, update, load, recordCloudTask } = await fixture();
  const restored = await restoreCloudBinding(input, new AbortController().signal);
  expect(restored).toMatchObject({
    identity: polling.identity, state: "polling", download_failed: true, output_owner: owner, reservation_token: polling.reservation_token,
  });
  expect(update).toHaveBeenCalledOnce();
  expect(recordCloudTask).toHaveBeenCalledExactlyOnceWith(restored, "download_failed");
  expect(await bindings.require(polling.identity)).toEqual(restored);
  const document = verifyDirectMediaTaskBindingDocument(await load());
  expect(document.reservations).toMatchObject([{ token: polling.reservation_token }]);
  await expect(restoreCloudBinding(input, new AbortController().signal)).rejects.toThrow();
  expect(await bindings.listForTask(owner.task_id)).toEqual([restored]);
  expect(recordCloudTask).toHaveBeenCalledOnce();
});

it("rejects wrong IDs, forged claims, duplicate receipts, ambiguous owners and aborts before any durable writes", async () => {
  const { input, owner, update, recordCloudTask } = await fixture();
  const signal = new AbortController().signal;
  for (const override of [
    { cloud_task_id: "job-other" }, { cloud_task_id: "https://private.invalid" },
    { owners: [input.owners[0]!] }, { owners: [owner, owner] }, { owners: [{ ...owner, task_id: "other" }] },
    { events: input.events.slice(0, 2) }, { events: [input.events[0]!, input.events[1]!, ...input.events.slice(1)] },
    { snapshot: { ...input.snapshot, revision: 42 } },
  ]) await expect(restoreCloudBinding({ ...input, ...override }, signal)).rejects.toThrow();
  await expect(restoreCloudBinding(input, AbortSignal.abort())).rejects.toThrow();
  expect(update).not.toHaveBeenCalled();
  expect(recordCloudTask).not.toHaveBeenCalled();
});

it("does not overwrite a competing reservation or retain a partial recovery on collision", async () => {
  const { input, owner, submit, bindings, load, recordCloudTask } = await fixture();
  await bindings.withOutputHandoff(owner, () => bindings.reserveSubmission(submit));
  const before = await load();
  await expect(restoreCloudBinding(input, new AbortController().signal)).rejects.toThrow();
  expect(await load()).toEqual(before);
  expect(recordCloudTask).not.toHaveBeenCalled();
});

it("fails closed if the original observation was tampered with or saving fails after preparing the write", async () => {
  const { input, update, load, recordCloudTask } = await fixture();
  const events = structuredClone(input.events);
  const trace = events[1]!;
  if (trace.kind !== "trace") throw Error("expected trace");
  Object.assign(trace.event.attributes, { observation_digest: "1".repeat(64) });
  const signal = new AbortController().signal;
  await expect(restoreCloudBinding({ ...input, events }, signal)).rejects.toThrow();
  expect(update).not.toHaveBeenCalled();
  update.mockImplementationOnce(async transform => {
    transform(undefined);
    throw Error("failed commit");
  });
  await expect(restoreCloudBinding(input, signal)).rejects.toThrow("failed commit");
  expect(await load()).toBeUndefined();
  expect(recordCloudTask).not.toHaveBeenCalled();
});
