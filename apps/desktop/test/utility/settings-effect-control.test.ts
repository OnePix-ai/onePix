import { expect, it } from "vitest";
import { createHash } from "node:crypto";
import { createProviderConfigSnapshot } from "@onepix/provider-adapters/snapshot";
import { skillEvaluationModelIdentitySchema } from "../../src/utility/agent/runtime-factory.js";
import { skillEvaluationTaskRequestSchema } from "@onepix/library-management";

it("admits a settings evaluation parent without inventing a creator session", () => {
  const parent = { kind: "settings", effect_operation_id: "resource_operation_effect_test", intent_digest: "a".repeat(64), admission_digest: "b".repeat(64), policy_digest: "c".repeat(64) };
  const request = { schema_version: 1, operation_id: parent.effect_operation_id, resource_ref: { kind: "skill", id: "skill.custom", scope: { kind: "global" }, revision: 0, digest: "d".repeat(64) }, bundle_digest: "e".repeat(64), examples_digest: "f".repeat(64), policy_digest: parent.policy_digest, scope: { kind: "global" }, authorization_digest: "1".repeat(64), parent };
  expect(skillEvaluationTaskRequestSchema.safeParse(request).success).toBe(true);
  expect(skillEvaluationTaskRequestSchema.safeParse({ ...request, parent: { ...parent, task_session_id: `task_session_${"z".repeat(26)}` } }).success).toBe(false);
});

it("retains the original effect admission, cancellation fence and single-assignment Skill model", async () => {
  const { mkdtemp, rm, writeFile } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { FileSettingsEffectControl } = await import("../../src/utility/resources/settings-effect-control.js");
  const root = await mkdtemp(join(tmpdir(), "onepix-settings-effect-"));
  try {
    const control = new FileSettingsEffectControl(root);
    const origin = { kind: "skill" as const, operation_id: "resource_operation_effect_test", intent_digest: "a".repeat(64), admission_digest: "b".repeat(64) };
    const admitted = await control.establish(origin);
    expect(admitted).toMatchObject({ ...origin, phase: "admitted", cancelled: false });
    expect(await new FileSettingsEffectControl(root).establish(origin)).toEqual(admitted);
    await expect(control.establish({ ...origin, intent_digest: "c".repeat(64) })).rejects.toThrow(/conflict/i);
    const policy = { policy_digest: "d".repeat(64), created_at: "2026-09-27T00:00:00Z", deadline_at: "2026-09-27T00:05:00Z", max_calls: 2, max_input_tokens: 131072, max_output_tokens: 8192 };
    const prepared = await control.prepareSkill(origin.operation_id, policy);
    expect(prepared.skill).toMatchObject(policy);
    const task = await control.bindTask(origin.operation_id, `task_${"a".repeat(26)}`);
    expect(task.skill?.task_id).toBe(`task_${"a".repeat(26)}`);
    await expect(control.bindTask(origin.operation_id, `task_${"b".repeat(26)}`)).rejects.toThrow(/conflict/i);
    const capture = await control.beginModelCapture(origin.operation_id);
    expect(capture.phase).toBe("capturing_model");
    const selection = { model_id: "model-a", profile_id: `provider_profile_${"p".repeat(26)}`, provider_id: "openai-compatible" };
    const adapter = { id: "openai-compatible", version: "1.0.0" };
    const provider_snapshot = createProviderConfigSnapshot({ schema_version: 6, revision: 1, defaults: {}, agent_defaults: { planning: selection }, profiles: [{ adapter, alias: "Evaluation", config: {}, credential_kind: "bearer", credential_ref: `credential_${"b".repeat(26)}`, display_name: "Evaluation", enabled: true, endpoint: { kind: "https", origin: "https://api.example", proxy: null }, limits: { concurrency: 1, connect_timeout_ms: 5000, first_byte_timeout_ms: 30000, idle_timeout_ms: 30000, max_attempts: 1, retry_base_delay_ms: 250, retry_max_delay_ms: 250, total_timeout_ms: 60000 }, models: [{ adapter, capabilities: ["text"], input_modalities: ["text"], output_modalities: ["text"], model_id: selection.model_id, provider_id: selection.provider_id, verified: true, version: "1.0.0", parameter_schema: {} }], profile_id: selection.profile_id, provider_id: selection.provider_id, result_origins: ["https://api.example"], template_id: "openai-compatible", template_version: 1 }] });
    const identity = skillEvaluationModelIdentitySchema.parse({ schema_version: 1, task_id: `task_${"a".repeat(26)}`, selection, provider_snapshot, snapshot_id: provider_snapshot.snapshot_id, model_digest: createHash("sha256").update(`${selection.profile_id}\0${selection.provider_id}\0${selection.model_id}\0${provider_snapshot.snapshot_id}`).digest("hex") });
    const retained = await control.bindModel(origin.operation_id, identity);
    expect(retained.phase).toBe("model_bound");
    expect(await new FileSettingsEffectControl(root).bindModel(origin.operation_id, identity)).toEqual(retained);
    expect(await new FileSettingsEffectControl(root).prepareSkill(origin.operation_id, policy)).toEqual(retained);
    await expect(control.bindModel(origin.operation_id, { ...identity, model_digest: "0".repeat(64) })).rejects.toThrow(/identity|snapshot|conflict/i);
    const cancelled = await control.cancel(origin.operation_id);
    expect(cancelled.cancelled).toBe(true);
    expect((await new FileSettingsEffectControl(root).read(origin.operation_id))?.skill?.model_identity).toEqual(identity);
    await expect(control.requireRunnable(origin.operation_id)).rejects.toThrow(/cancel/i);
    const { recordFileName } = await import("../../../../packages/persistence/src/agent-record-file.js");
    await writeFile(join(root, "settings-resource-effects-v1", recordFileName(origin.operation_id)), "corrupt\n");
    await expect(control.read(origin.operation_id)).rejects.toThrow();
    await expect(new FileSettingsEffectControl(root).establish(origin)).rejects.toThrow(/quarantined|corrupt/i);
  } finally { await rm(root, { recursive: true, force: true }); }
});
