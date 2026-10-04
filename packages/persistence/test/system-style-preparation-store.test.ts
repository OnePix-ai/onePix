import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, expect } from "vitest";
import { canonicalCreationValue, systemStylePreparationSchema } from "@onepix/application";
import * as persistence from "../src/index.js";
const hash = (value: unknown) => createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
it("pins one original system admission and first trigger across consumers and retains its fence", async () => {
 const root = await mkdtemp(join(tmpdir(), "onepix-system-style-control-"));
 try {
  const binding = { ref: { kind: "style", id: "onepix-neutral", scope: { kind: "global" }, revision: 0, digest: "a".repeat(64) }, policy_key: "b".repeat(64) }, context = { actor: "system", task_scope: { kind: "global" }, allow_global: true, operation_id: "resource_operation_original_style", timestamp: "2026-09-12T00:00:00Z" };
  const request = { schema_version: 1, pipeline_id: "standard", pipeline_version: "1.0.0", input: { text: "first consumer" } };
  const control = systemStylePreparationSchema.parse({ schema_version: 1, availability: { binding, context, admission_digest: hash({ binding, context }) }, first_trigger: { run: { task_id: "task_first", created_at: context.timestamp, pipeline_id: "standard", pipeline_version: "1.0.0", origin: { kind: "standalone" }, provider_invocation_scope: "direct" }, request, request_digest: hash(request) }, policy: "system-style-representative-v1", lifetime_ms: 240000 });
  expect(persistence).toHaveProperty("FileSystemStylePreparationStore");
  const store = new persistence.FileSystemStylePreparationStore(root);
  await store.admit(control);
  if(!("run" in control.first_trigger))throw Error("pipeline trigger required");
  const second = { ...control, first_trigger: { ...control.first_trigger, run: { ...control.first_trigger.run, task_id: "task_second" } } };
  expect(await store.admit(second)).toEqual(control);
  await store.fence({ schema_version: 1, operation_id: context.operation_id, control_digest: hash(control), reason: "shutdown" });
  expect(await new persistence.FileSystemStylePreparationStore(root).getFence(context.operation_id)).toMatchObject({ reason: "shutdown" });
  expect(await store.admit(second)).toEqual(control);
  await expect(store.admit({ ...control, availability: { ...control.availability, admission_digest: "d".repeat(64) } })).rejects.toThrow();
 } finally { await rm(root, { recursive: true, force: true }); }
});
