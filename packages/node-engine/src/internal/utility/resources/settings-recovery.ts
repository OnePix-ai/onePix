import { createHash } from "node:crypto";
import type { SettingsResourceAction, SettingsResourceValue } from "@onepix/contracts";
import { ResourceOwnerError, unwrapResource, type ResourceMutationContext } from "@onepix/application";
import { sameResourceScope } from "@onepix/domain";
import type { LibraryRecordRepository, ManagedLibraryRecordV1, MemoryResourceOwner } from "@onepix/library-management";
import type { RenderStyleRepository } from "@onepix/persistence";
import type { createDesktopCreationResourceSources } from "./sources.js";
export type SettingsRecoveryReader = Pick<LibraryRecordRepository, "list" | "get"> & { readonly styles?: Pick<RenderStyleRepository,"list"|"get"> };
type RecoveryAction = Extract<SettingsResourceAction, {
  kind: "recovery_list" | "recovery_read" | "recover";
}>;
const digest = (record: ManagedLibraryRecordV1 | Awaited<ReturnType<RenderStyleRepository["get"]>>) => createHash("sha256").update(JSON.stringify(record)).digest("hex");
/** Preservation-only original source reads. No old owner writes or runtime fallback. */
export async function executeSettingsRecovery(input: {
  host: Awaited<ReturnType<typeof createDesktopCreationResourceSources>>;
  memory: MemoryResourceOwner;
  context: ResourceMutationContext;
  action: RecoveryAction;
  reader: SettingsRecoveryReader;
  check: () => Promise<void>;
}): Promise<SettingsResourceValue> {
  const {
    host,
    memory,
    context,
    action,
    reader,
    check
  } = input;
  if (action.kind === "recovery_list") {
    if(action.resource_kind==="style"){
      if(!reader.styles)throw new ResourceOwnerError("recovery_required","Preserved Style source is unavailable");
      if(context.task_scope.kind!=="global")return {kind:"recovery_list",items:[],offset:action.offset,total_count:0};
      const styles=await reader.styles.list();await check();
      const items=styles.slice(action.offset,action.offset+16).map(record=>({id:record.render_style_id,revision:record.revision,digest:digest(record),scope:{kind:"global" as const},name:record.display_name,kind:"style" as const,origin:"preserved-custom",status:"preserved"}));
      return {kind:"recovery_list",items,offset:action.offset,total_count:styles.length,...(action.offset+items.length<styles.length?{next_offset:action.offset+items.length}:{})};
    }
    const records = (await reader.list()).filter(record => sameResourceScope(record.scope, context.task_scope) && (action.resource_kind === "memory" ? record.kind === "memory" : action.resource_kind==="skill"?record.kind==="skill":record.kind === "knowledge-collection" || record.kind === "knowledge-document"));
    await check();
    const items = records.slice(action.offset, action.offset + 16).map(record => ({
      id: record.id,
      revision: record.revision,
      digest: digest(record),
      scope: record.scope,
      name: record.kind === "memory" ? record.name : "display_name" in record ? record.display_name : record.kind==="skill"&&record.definition.kind==="bundle-v2"?record.definition.bundle.manifest.description:record.id,
      kind: record.kind,
      origin: record.origin,
      status: record.status
    }));
    return {
      kind: "recovery_list",
      items,
      offset: action.offset,
      total_count: records.length,
      ...(action.offset + items.length < records.length ? {
        next_offset: action.offset + items.length
      } : {})
    };
  }
  const reason = `Recover preserved record ${action.source_id}@${action.source_revision} sha256:${action.source_digest}`;
  if (action.kind === "recover") {
    if (action.resource_kind !== "memory" && action.resource_kind !== "knowledge") throw new ResourceOwnerError("unsupported_capability", "This recovery source requires its typed owner conversion");
    const admission = unwrapResource<import("@onepix/application").ResourceIntentAdmission<import("@onepix/library-management").MemoryResourceBody | import("@onepix/library-management").KnowledgeResourceBody> | undefined>(await host.ownerDependencies[action.resource_kind].admissions.readOriginal(context, context.operation_id));
    await check();
    if (admission) {
      const primary = admission.command.primary;
      if (admission.reason !== reason || admission.command.action !== "create" || primary?.kind !== "content" || primary.content.metadata.ref.id !== action.id || !sameResourceScope(primary.content.metadata.ref.scope, context.task_scope)) throw new ResourceOwnerError("operation_conflict", "Original recovery names another source or target");
      const {
        metadata,
        body
      } = primary.content;
      const intent = {
        schema_version: 1,
        action: "create",
        identity: {
          id: action.id,
          kind: action.resource_kind,
          scope: context.task_scope
        },
        fields: {
          name: metadata.name,
          summary: metadata.summary,
          applicability: metadata.applicability
        },
        body,
        reason
      };
      if ("subtype" in body && body.subtype === "document" && JSON.stringify(body.collection) !== JSON.stringify(action.collection)) throw new ResourceOwnerError("operation_conflict", "Original recovery collection cannot change");
      return {
        kind: "mutation",
        outcome: unwrapResource(await (action.resource_kind === "memory" ? memory : host.knowledge).mutate(context, intent))
      };
    }
  }
  if(action.kind==="recovery_read"&&action.resource_kind==="style"){
    if(!reader.styles||context.task_scope.kind!=="global")throw new ResourceOwnerError("scope_denied","Preserved Style source is outside this workspace");
    const style=await reader.styles.get(action.source_id);await check();
    if(!style)throw new ResourceOwnerError("not_found","Preserved Style source was not found");
    if(style.revision!==action.source_revision||digest(style)!==action.source_digest)throw new ResourceOwnerError("revision_conflict","Preserved Style source changed; inspect its current exact bytes");
    return {kind:"recovery_read",page:readPreservedPage(style,action.offset)};
  }
  const record = await reader.get(action.source_id);
  await check();
  if (!record) throw new ResourceOwnerError("not_found", "Preserved source was not found");
  if (action.kind === "recovery_read") {
    const matches = action.resource_kind === undefined ? record.kind !== "skill"
      : action.resource_kind === "skill" ? record.kind === "skill"
      : action.resource_kind === "memory" ? record.kind === "memory"
      : action.resource_kind === "knowledge" ? record.kind === "knowledge-collection" || record.kind === "knowledge-document"
      : false;
    if (!matches) throw new ResourceOwnerError("not_found", "Preserved source was not found");
  }
  if (!sameResourceScope(record.scope, context.task_scope)) throw new ResourceOwnerError("scope_denied", "Preserved record belongs to another workspace");
  if (record.revision !== action.source_revision || digest(record) !== action.source_digest) throw new ResourceOwnerError("revision_conflict", "Preserved source changed; inspect its current exact source before importing");
  if (action.kind === "recovery_read") {
    return {kind:"recovery_read",page:readPreservedPage(record,action.offset)};
  }
  if(record.kind==="skill")throw new ResourceOwnerError("unsupported_capability","Preserved Skill bundle and files require manual recreation in the new owner");
  if (record.kind === "memory" !== (action.resource_kind === "memory")) throw new ResourceOwnerError("validation_failed", "Recovery kind does not match original source");
  const identity = {
    kind: action.resource_kind,
    id: action.id,
    scope: context.task_scope
  };
  let body: unknown;
  if (record.kind === "memory") body = {
    schema_version: 1,
    preference_key: record.id,
    content: record.content,
    basis: "inferred",
    evidence: [{
      kind: "inference",
      rationale: `Preserved record ${record.id}@${record.revision} (${record.origin}); original publication is unavailable. sha256:${action.source_digest}`
    }],
    merged_sources: []
  };else if (record.kind === "knowledge-collection") body = {
    schema_version: 1,
    subtype: "collection",
    description: record.description
  };else {
    if (!action.collection) throw new ResourceOwnerError("dependency_conflict", "Choose an exact knowledge collection for this recovered document");
    const snapshot = unwrapResource(await host.files.put(context, identity, {
      media_type: "application/json",
      bytes: new TextEncoder().encode(JSON.stringify(record))
    }));
    await check();
    const content = unwrapResource(await host.files.put(context, identity, {
      media_type: "text/plain",
      bytes: new TextEncoder().encode(record.content)
    }));
    await check();
    body = {
      schema_version: 1,
      subtype: "document",
      collection: action.collection,
      source: {
        origin: {
          kind: "imported_file",
          display_name: `${record.id}.json`
        },
        snapshot,
        captured_at: record.updated_at,
        attribution: "",
        usage: {
          state: "unknown"
        }
      },
      interpretation: "source_material",
      evidence: {
        authority: {
          level: "unassessed",
          rationale: ""
        },
        inference: null,
        assessments: [],
        human_reviews: []
      },
      sections: [{
        id: "text",
        title: "Preserved text",
        format: "text",
        content
      }]
    };
  }
  const fields = {
    name: record.kind === "memory" ? record.name : record.display_name,
    summary: "Recovered preserved source; inspect before validation",
    applicability: {
      stages: [],
      tags: [],
      languages: [],
      condition: ""
    }
  };
  await check();
  const outcome = unwrapResource(await (action.resource_kind === "memory" ? memory : host.knowledge).mutate(context, {
    schema_version: 1,
    action: "create",
    identity,
    fields,
    body,
    reason
  }));
  await check();
  return {
    kind: "mutation",
    outcome
  };
}

function readPreservedPage(record: unknown, offset: number){
  const bytes=new TextEncoder().encode(JSON.stringify(record));
  if(offset>bytes.length)throw new ResourceOwnerError("validation_failed","Source offset is beyond the preserved record");
  let end=Math.min(bytes.length,offset+65536),text:string|undefined;
  for(let trim=0;trim<=3;trim++){try{text=new TextDecoder("utf-8",{fatal:true}).decode(bytes.subarray(offset,end));break;}catch{end--;}}
  if(text===undefined)throw new ResourceOwnerError("validation_failed","Source offset is not a UTF-8 boundary");
  return {text,offset,total_bytes:bytes.length,...(end<bytes.length?{next_offset:end}:{})};
}
