import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { canonicalCreationValue } from "@onepix/application";
import { creationAdmissionIdentity, creationAdmissionSchema } from "@onepix/agent-contracts";
import { FileTaskSessionStore } from "@onepix/persistence";
import { creationCompositionOutputSchema } from "@onepix/pipelines/creation-composition";
import { DesktopCreationEntry } from "../../src/utility/task-session/creation-entry.js";
import { creationFixture } from "../../../../packages/application/test/creation-fixture.js";

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
const hash = (value: unknown) => createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
async function fixture(purpose: "preview" | "export", variantId = "authored") {
  const root = await mkdtemp(join(tmpdir(), "creation-compose-final-proof-")); roots.push(root);
  const document = creationFixture(), task = "task_composition_original", now = "2026-10-26T15:00:00Z";
  const artifact = (id: string, kind: "video" | "image") => ({ schema_version: 1, task_id: task, id: `art_${id.repeat(26)}`, kind, digest: "a".repeat(64) });
  const ref = { schema_version: 1, task_id: task, id: `res_${"r".repeat(26)}`, digest: "b".repeat(64) };
  const probe = { format: { duration: 1, format_name: "mp4" }, streams: [{ codec_type: "video", codec_name: "h264", width: 160, height: 90, r_frame_rate: "30/1" }] };
  const output = creationCompositionOutputSchema.parse({ schema_version: 1, task_id: task, pipeline: { id: "creation.compose", version: "1.0.0" }, final_video: artifact("v", "video"), thumbnail: artifact("t", "image"), receipt_ref: ref, work: { id: document.id, revision: document.revision, digest: hash(document) }, variant: { id: variantId, revision: 0, purpose, policy_version: "composition-v1" }, probe, evidence: {} });
  const verify = vi.fn(async () => output);
  const taskSession = `task_session_${"p".repeat(26)}`;
  const entry = new DesktopCreationEntry({ root, metadata: new FileTaskSessionStore(root), clock: { now: () => new Date(now) }, workspaces: { load: async task_id => ({ schema_version: 1, task_id, display_title: "Composition", output_policy: "global", created_at: now, updated_at: now }) }, snapshots: { retainForTasks: async () => { throw Error("no_provider_pin"); } }, tasks: { loadRun: async taskId => taskId === task ? { schema_version: 1, task_id: task, pipeline_id: "creation.compose", pipeline_version: "1.0.0", provider_invocation_scope: "direct", status: "completed", created_at: now, updated_at: now, origin: { kind: "creation", operation_id: "original_composition", task_session_id: taskSession } } : undefined, loadMetadata: async () => undefined }, artifacts: { list: async () => [], get: async () => undefined }, events: { read: async () => [{ kind: "pipeline", event: { type: "pipeline.completed", task_id: task, output } }] as never }, composition: { verify }, kernel: { cancel: async () => {}, startWithAcceptance: () => { throw Error("must_not_dispatch"); } } });
  let admission = creationAdmissionSchema.parse({ schema_version: 2, operation_id: "original_composition", task_id: task, task_session_id: `task_session_${"p".repeat(26)}`, scope: "global", input_revision: 0, document, resource_catalog_revision: 0, resources: [], models: [], budget: { max_calls: 1, max_cost_microunits: 0 }, estimated_cost: { kind: "known", microunits: 0 }, request: { schema_version: 1, pipeline_id: "creation.compose", pipeline_version: "1.0.0", input: { schema_version: 1, intent: { execution_id: "original_composition", owner: { kind: "creation", admission_id: "original_owner" } }, expected_owner_digest: "c".repeat(64) } }, source: { kind: "direct" }, input_digest: "d".repeat(64), identity_digest: "e".repeat(64), intent_journal_revision: null, admitted_at: now });
  admission = { ...admission, input_digest: hash(admission.request), identity_digest: hash(creationAdmissionIdentity(admission)) };
  return { entry, admission, output, verify };
}
it.each(["export", "preview"] as const)("recognizes only a verified original %s composition as final output", async purpose => {
  const f = await fixture(purpose), classify = f.entry.controller.dependencies.adoption!.isFinalOutput!;
  expect(classify).toBeTypeOf("function");
  expect(await classify(f.admission, {} as never)).toBe(purpose === "export");
  expect(f.verify).toHaveBeenCalledExactlyOnceWith(f.admission, f.output, expect.any(AbortSignal));
});
it("rejects a raw export whose exact original publication does not verify", async () => {
  const f = await fixture("export"), classify = f.entry.controller.dependencies.adoption!.isFinalOutput!;
  f.verify.mockRejectedValue(Error("original_receipt_mismatch"));
  await expect(classify(f.admission, {} as never)).rejects.toThrow("original_receipt_mismatch");
});
it("keeps a verified ready-prefix derivative out of the adopted work", async () => {
  const f = await fixture("preview", "ready_prefix");
  await expect(f.entry.controller.dependencies.adoption!.resolve(f.admission, {} as never)).resolves.toBeUndefined();
  expect(f.verify).toHaveBeenCalledExactlyOnceWith(f.admission, f.output, expect.any(AbortSignal));
});
it("settles a ready-prefix as viewable media without qualifying it as a final artifact", async () => {
  const f = await fixture("preview", "ready_prefix");
  await f.entry.admissions.save(f.admission);
  expect(await f.entry.lookup(f.admission)).toEqual({ status: "succeeded", provider_receipt: f.admission.task_id, artifacts: [f.output.final_video], stage_preview: true });
  expect(await f.entry.verifyOriginalFinalArtifact(f.output.final_video)).toBe(false);
});
it("never treats another pipeline or changed verified variant as a final composition", async () => {
  const f = await fixture("export"), classify = f.entry.controller.dependencies.adoption!.isFinalOutput!;
  expect(await classify({ ...f.admission, request: { schema_version: 1, pipeline_id: "standard", pipeline_version: "1.0.0", input: {} } }, {} as never)).toBe(false);
  expect(f.verify).not.toHaveBeenCalled();
  f.verify.mockResolvedValue({ ...f.output, variant: { ...f.output.variant, purpose: "preview" } });
  await expect(classify(f.admission, {} as never)).rejects.toThrow("creation_completed_publication_differs");
});
