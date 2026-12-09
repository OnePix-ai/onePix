import type { CreationAdmissionV2 } from "@onepix/agent-contracts";
import { canonicalCreationValue, motionMediaKind, type ImageToVideoInputV2 } from "@onepix/application";
import { videoSourceImportPurpose, type ResourceRef, type TaskId } from "@onepix/domain";
import type { FileWorkspaceOwnerStore, TaskResourceStore } from "@onepix/persistence";

interface Dependencies {
  admission(taskId: TaskId): Promise<CreationAdmissionV2 | undefined>;
  owners: Pick<FileWorkspaceOwnerStore, "get">;
  resources: Pick<TaskResourceStore, "copyInto">;
}

/** The immutable plan retains the user's work references. The media port consumes task-local copies. */
export function bindHappyWanCreationMedia(dependencies: Dependencies) {
  return async (input: ImageToVideoInputV2, taskId: TaskId): Promise<ImageToVideoInputV2> => {
    const media = input.media;
    if (!media?.some(item => "resource" in item && item.resource.task_id !== taskId)) return input;

    // Admission records are immutable. Read the run binding before acquiring the destination task's writer.
    const admission = await dependencies.admission(taskId);
    const proof = admission?.workspace_output_owner;
    if (!admission || admission.task_id !== taskId || !proof || proof.task_session_id !== admission.task_session_id ||
        "kind" in admission.request || admission.request.pipeline_id !== "image-to-video" || admission.request.pipeline_version !== "1.0.0" ||
        canonicalCreationValue(admission.request.input) !== canonicalCreationValue(input)) {
      throw Error("motion_source_admission_mismatch");
    }
    const authorize = async (resource: ResourceRef) => {
      if (proof.task_id !== resource.task_id) throw Error("motion_source_admission_mismatch");
      const owner = await dependencies.owners.get(admission.task_session_id);
      if (!owner || owner.revoked || owner.source_read_revoked || owner.task_id !== proof.task_id ||
          owner.original_sha256 !== proof.original_sha256 || owner.scope.kind !== admission.scope ||
          owner.scope.kind === "project" && owner.scope.project_id !== admission.project_id) {
        throw Error("motion_source_workspace_mismatch");
      }
    };

    const copied = new Map<string, ResourceRef>();
    const bound: typeof media = [];
    for (const item of media) {
      if ("url" in item || item.resource.task_id === taskId) {
        bound.push(item);
        continue;
      }
      const source = item.resource;
      const key = canonicalCreationValue(source);
      let local = copied.get(key);
      if (!local) {
        local = await dependencies.resources.copyInto(taskId, source, () => authorize(source), undefined, videoSourceImportPurpose(input.selection, motionMediaKind(item.kind)));
        if (local.task_id !== taskId || local.digest !== source.digest) throw Error("motion_source_copy_mismatch");
        copied.set(key, local);
      }
      bound.push({kind:item.kind, resource:local});
    }
    return { ...input, media:bound };
  };
}
