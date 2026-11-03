import {workspacePathPermissionsSchema,type WorkspacePathPermissionV1} from "@onepix/agent-contracts";
import type {OnePixApi} from "../../../../preload/api.js";

/** Apply a captured human draft choice before execution. A lost response is recovered by reading the current grant. */
export async function applyInitialWorkspacePermissions(
  api: Pick<OnePixApi["project"],"getWorkspaceGrant"|"updateWorkspaceGrant">|undefined,
  taskSessionId:string,
  rules:readonly WorkspacePathPermissionV1[]|undefined,
):Promise<void> {
  if(!rules?.length)return;
  const desired=workspacePathPermissionsSchema.parse(rules);
  if(!api?.getWorkspaceGrant||!api.updateWorkspaceGrant)throw Error("workspace_permission_update_unavailable");
  const current=await api.getWorkspaceGrant(taskSessionId);
  if(current.revoked)throw Error("workspace_permission_revoked");
  if(JSON.stringify(current.path_permissions??[])===JSON.stringify(desired))return;
  // A new task has no competing human edits. Never overwrite a different post-create grant on retry.
  if(current.revision!==0)throw Error("workspace_permission_conflict");
  const updated=await api.updateWorkspaceGrant(taskSessionId,current.revision,current.writable_prefixes,current.revoked,current.source_read_revoked,desired);
  if(updated.revoked||JSON.stringify(updated.path_permissions??[])!==JSON.stringify(desired))throw Error("workspace_permission_update_unconfirmed");
}
