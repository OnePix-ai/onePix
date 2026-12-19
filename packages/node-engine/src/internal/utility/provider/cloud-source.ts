import { canonicalCreationValue, type ArtifactStore, type CreationSessionStore } from "@onepix/application";
import { taskIdSchema, sha256Schema, type ArtifactRef } from "@onepix/domain";
import { imageGenerationResultSchema, videoGenerationResultSchema } from "@onepix/model-ports";
import type { TaskResourceStore } from "@onepix/persistence";
import { z } from "zod";

export const resultSchema = z.object({
  schema_version:z.literal(1), kind:z.literal("creation-provider-result"),
  call_id:z.string(), request_digest:z.string(), provider_task_id:taskIdSchema, provider_snapshot_digest:z.string(),
  recovery_admission_digest:sha256Schema.optional(), output:z.json(),
}).strict();

interface Sources {
  sessions: Pick<CreationSessionStore,"get">;
  artifacts: Pick<ArtifactStore,"list">;
  resources: Pick<TaskResourceStore,"resolve">;
}

// A recovered clip has no successful final checkpoint. Verify the exact
// original result receipt before letting a later edit pin it as a source.
// The composition reader checks the bytes again against the pinned record.
export async function resolveRecoveredCloudSource(options: Sources, sessionId:string, ref:ArtifactRef, signal:AbortSignal) {
  if (ref.kind!=="video" && ref.kind!=="image") return;
  signal.throwIfAborted();
  const state=await options.sessions.get(sessionId);
  if (!state || state.session.task_session_id!==sessionId) return;
  const op=state.operations.find(row=>row.provider_id==="desktop_pipeline" && row.provider_receipt===ref.task_id);
  if (!op || op.status!=="failed" || op.cancel_requested_at || !op.admission_digest) return;
  for (const call of op.provider_calls ?? []) {
    if (call.status!=="succeeded" || call.capability!==ref.kind || call.provider_task_id!==ref.task_id ||
        call.result_ref?.task_id!==ref.task_id) continue;
    const receipt=await options.resources.resolve(call.result_ref,signal);
    const proof=resultSchema.parse(JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(receipt.bytes)));
    if (proof.recovery_admission_digest!==op.admission_digest || proof.provider_task_id!==ref.task_id ||
        proof.provider_snapshot_digest!==call.provider_snapshot_digest || proof.call_id!==call.id ||
        proof.request_digest!==call.request_digest) continue;
    const output=(ref.kind==="video"?videoGenerationResultSchema:imageGenerationResultSchema).parse(proof.output);
    if (canonicalCreationValue(output.artifact)!==canonicalCreationValue(ref)) continue;
    const extensions = ref.kind === "video" ? ["mp4","mov","webm"] : ["gif","jpg","png","webp"];
    const records=(await options.artifacts.list(ref.task_id)).filter(row=>
      row.task_id===ref.task_id && row.kind===ref.kind && row.sha256===ref.digest &&
      extensions.some(ext=>row.path==="media/"+ref.id+"."+ext) && row.size>0);
    signal.throwIfAborted();
    if (records.length!==1) throw Error("composition_recovered_media_missing");
    return {origin:{operation_id:op.id,call_id:call.id,receipt_digest:call.result_ref.digest},
      work_id:state.document.id,record:records[0]!};
  }
}
