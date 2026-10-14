import { creationFixture } from "../../domain/test/creation-fixture.js";
const taskId = "task_01k00000000000000000000000";
const sha = "a".repeat(64);
const now = "2026-09-12T00:00:00Z";
export function pipelineRunCompositionFixture() {
  const document = creationFixture();
  return {
    phase: { kind: "final" },
    schema_version: 1, id: "pipeline_composition_original", execution_id: "execution_original",
    run: { task_id: taskId, created_at: now, pipeline_id: "standard", pipeline_version: "1.0.0", provider_invocation_scope: "direct", origin: { kind: "standalone" } },
    request: { schema_version: 1, pipeline_id: "standard", pipeline_version: "1.0.0", input: { text: "真实的原始请求" } }, request_digest: sha,
    workspace: { task_id: taskId, created_at: now, updated_at: now, schema_version: 1, display_title: "测试", output_policy: "global" },
    scope: { kind: "global" }, workspace_root_digest: sha,
    snapshots: { provider: { id: `provider_snapshot_${sha}`, digest: sha }, resources: [], models: [] },
    checkpoint: { schema_version: 1, task_id: taskId, pipeline_id: "standard", pipeline_version: "1.0.0", request_sha256: sha, completed_stage: "produce_assets", next_stage: "post_production", context: { task_id: taskId, inventory: [] }, external_task_refs: {}, updated_at: now }, checkpoint_digest: sha,
    sources: [], document, document_digest: sha,
    variant: { id: "final", revision: 0, purpose: "export", policy_version: "composition-v1" }, styles: [],
    budget: { schema_version: 1, id: "original_budget", parent: { id: "pipeline_composition_original", digest: sha }, policy_version: "pipeline-composition-v1", composition: { max_attempts: 1, max_input_bytes: 1024, max_output_bytes: 1024, max_duration_ms: 1000 }, thumbnail: { max_attempts: 1, max_input_bytes: 1024, max_output_bytes: 1024, max_duration_ms: 1000 } },
  };
}
