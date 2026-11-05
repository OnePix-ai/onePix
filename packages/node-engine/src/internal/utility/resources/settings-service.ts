
import { historyMediaDescriptorSchema, settingsResourceActionSchema, settingsResourceValueSchema, type SettingsResourceAction, type SettingsResourceValue } from "@onepix/contracts";
import { ResourceOwnerError, requireOwnerScope, unwrapResource, type ResourceMutationContext, type ResourceOwnedCurrent } from "@onepix/application";
import { sameResourceIdentity, sameResourceRevision, sameResourceScope, type ResourceIdentity } from "@onepix/domain";
import { upgradeStyleSource,describeResource, readOwnedResourceBytes, styleRepresentativeManifestSchema, type KnowledgeDocumentBody, type MemoryResourceOwner, type MemoryResourceBody, type SkillResourceOwner, type StyleResourceOwner } from "@onepix/library-management";
import { FileSkillEvaluationAttemptStore, type TaskResourceStore } from "@onepix/persistence";
import { FileSettingsEffectControl, settingsEffectAdmissionDigest } from "./settings-effect-control.js";
import { textSkillPreDemandIssues } from "./text-skill-evaluator.js";
import type { createDesktopCreationResourceSources } from "./sources.js";
type Sources = Awaited<ReturnType<typeof createDesktopCreationResourceSources>>;
interface Input {
  readonly readAsset?: ((version:import("@onepix/domain").AssetVersionRefV1)=>Promise<Extract<SettingsResourceValue,{kind:"read_asset"}>>) | undefined;
  readonly previewCases?:import("./style-preview-cases.js").DesktopStylePreviewCases;
  readonly previewSignal?:AbortSignal;
  readonly host: Sources;
  readonly prepareSystem?: (ref: import("@onepix/domain").ResourceRevisionRef) => Promise<void>;

  readonly memory: MemoryResourceOwner;
  readonly owners?: { readonly skill: SkillResourceOwner; readonly style: StyleResourceOwner };
  readonly previewResources?: Pick<TaskResourceStore, "resolve">;
  readonly effectControl?: FileSettingsEffectControl;
  readonly context: ResourceMutationContext;
  readonly action: SettingsResourceAction;
  readonly check: () => Promise<void>;
}

/** Human settings use the same concrete owners and their original immutable admissions. */
export async function executeSettingsResource(input: Input): Promise<SettingsResourceValue> {
  const {
    host,
    memory,
    check
  } = input;
  const context = structuredClone(input.context);
  const action = settingsResourceActionSchema.parse(input.action);
  if (context.actor !== "user") throw new ResourceOwnerError("scope_denied", "Settings require the original authenticated user operation");
  await check();

  const run = async (id: string, value: unknown) => {
    const operation = host.toolkit.operations.find(item => item.id === id);
    if (!operation || operation.effect !== "read") throw new ResourceOwnerError("unsupported_capability", "Settings read is unavailable");
    const result = unwrapResource((await operation.execute(value, {
      access: context
    })) as import("@onepix/application").ResourceResult<unknown>);
    await check();
    return result;
  };
  const result = async (value: unknown) => {
    await check();
    return settingsResourceValueSchema.parse(value);
  };
  const scope = context.task_scope;
  switch (action.kind) {
    case "material": throw new ResourceOwnerError("unsupported_capability","Use the authenticated material host");
    case "read_asset": {
      if(!sameResourceScope(scope,action.version.scope))throw new ResourceOwnerError("scope_denied","Asset detail must use its exact authenticated workspace");
      if(!input.readAsset)throw new ResourceOwnerError("unsupported_capability","Asset detail reader is unavailable");
      return result(await input.readAsset(action.version));
    }
    case "upgrade_style":{
      if(!input.owners?.style)throw new ResourceOwnerError("unsupported_capability","Style upgrade owner is unavailable");
      const outcome=await upgradeStyleSource({owner:input.owners.style,context,ref:action.ref,digests:host.ownerDependencies.style.digests,isSystemId:(kind,id)=>host.inventory.isSystemId(kind,id),check});
      return result({kind:"mutation",outcome});
    }
    case "prepare_style_preview":{
      if(!input.previewCases)throw new ResourceOwnerError("unsupported_capability","Local preview case owner is unavailable");
      const prepared=await input.previewCases.prepare(context,action.ref,action.sample,input.previewSignal??new AbortController().signal,check);
      return result({kind:"style_preview_preparation",ref:action.ref,sample:action.sample,...prepared});
    }
    case "prepare_system": {
      requireOwnerScope(context,action.ref.scope);
      if(!host.inventory.isSystemId(action.ref.kind,action.ref.id)||!input.prepareSystem)throw new ResourceOwnerError("unsupported_capability","Protected preparation admission is unavailable");
      await input.prepareSystem(action.ref);await check();
      const current=unwrapResource<ResourceOwnedCurrent<unknown>|undefined>(await host.repositories[action.ref.kind].get(context,{kind:action.ref.kind,id:action.ref.id,scope:action.ref.scope}));
      if(!current||!sameResourceRevision(current.content.metadata.ref,action.ref))throw new ResourceOwnerError("revision_conflict","Exact prepared source changed");
      const status=current.state.status;
      return result({kind:"system_preparation",ref:action.ref,state:status.effective_ref&&sameResourceRevision(status.effective_ref,action.ref)?"ready":status.validation.state==="failed"||status.projection.state==="failed"?"failed":"pending",issues:[...status.validation.issues,...status.projection.issues]});
    }
    case "list":
      return result({
        kind: action.kind,
        page: await run("resources.list", {
          scope,
          kinds: [action.resource_kind],
          query: action.query,
          ...(action.style_type ? { style_type: action.style_type } : {}),
          ...(action.knowledge_subtype ? { knowledge_subtype: action.knowledge_subtype } : {}),
          ...(action.knowledge_collection ? { knowledge_collection: action.knowledge_collection } : {}),
          ...(action.origin ? { origin: action.origin } : {}),
          ...(action.updated_after ? { updated_after: action.updated_after } : {}),
          lifecycle: action.lifecycle,
          defaults_only: false,
          limit: 32,
          ...(action.cursor ? {
            cursor: action.cursor
          } : {})
        })
      });
    case "get":
      {
        requireOwnerScope(context, action.identity.scope);
        const current = unwrapResource<ResourceOwnedCurrent<unknown> | undefined>(await host.repositories[action.identity.kind].get(context, action.identity));
        await check();
        if (!current) return result({
          kind: "get",
          descriptor: null,
          body_summary: null
        });
        const binding = unwrapResource(await host.catalog.getDefault(context, {
          scope: action.identity.scope,
          kind: action.identity.kind,
          purpose: "creation"
        }));
        const body = current.content.body as import("@onepix/library-management").KnowledgeResourceBody | MemoryResourceBody;
        const body_summary = action.identity.kind === "skill" || action.identity.kind === "style" ? {
          subtype: action.identity.kind
        } : "subtype" in body ? {
          subtype: body.subtype,
          ...(body.subtype === "document" ? {
            collection: body.collection
          } : {})
        } : {
          subtype: "memory"
        };
        const proof=action.identity.kind==="skill"?await host.skillTrials.read(context,current.state.ref,()=>new Date(context.timestamp)):undefined;
        return result({
          kind: "get",
          ...(proof?{skill_trials:proof.trials,skill_trial_issues:proof.issues}:{}),
          body_summary,
          descriptor: describeResource({
            metadata: current.content.metadata,
            state: current.state,
            defaults: binding?.target?.id === action.identity.id ? [binding] : []
          }, context, {
            system_protected: host.inventory.isSystemId(action.identity.kind, action.identity.id)
          })
        });
      }
    case "read":
      {
        return result({
          kind: action.kind,
          page: await run("resources.read", action.page)
        });
      }
    case "read_skill_file":
      return result({
        kind: action.kind,
        page: await run("resources.skill.read-file", {
          ref: action.ref,
          path: action.path,
          offset: action.offset,
          limit: action.limit
        })
      });
    case "effect_for_resource":
    case "effect_status":
    case "cancel_effect": {
      const control=input.effectControl;
      if (!control) throw new ResourceOwnerError("recovery_required","Settings effect control is unavailable");
      const receipt=action.kind==="effect_for_resource"?unwrapResource(await host.catalog.findLatestSettingsEffect(context,action.identity)):undefined;
      await check();
      if (action.kind==="effect_for_resource"&&!receipt) return result({kind:"effect_absent"});
      const resourceKind=action.kind==="effect_for_resource"?action.identity.kind:action.resource_kind;
      const operationId=receipt?.operation_id??(action.kind==="effect_for_resource"?undefined:action.effect_operation_id);
      if (!operationId) throw new ResourceOwnerError("recovery_required","Original settings effect operation is unavailable");
      const admission=resourceKind==="skill"
        ? unwrapResource(await host.ownerDependencies.skill.admissions.readOriginal(context,operationId))
        : unwrapResource(await host.ownerDependencies.style.admissions.readOriginal(context,operationId));
      await check();
      const primary=admission?.command.primary;
      if (!admission || admission.actor!=="user" || !sameResourceScope(admission.task_scope,context.task_scope) || admission.command.action!==(resourceKind==="skill"?"validate":"rebuild_projection") || primary?.kind!=="state" || primary.state.ref.kind!==resourceKind || action.kind==="effect_for_resource"&&(!sameResourceIdentity(primary.state.ref,action.identity)||!receipt?.resource_ref||!sameResourceRevision(primary.state.ref,receipt.resource_ref))) throw new ResourceOwnerError("not_found","The original settings effect was not admitted in this workspace");
      const currentResource=action.kind==="effect_for_resource"?(resourceKind==="skill"
          ? unwrapResource(await host.repositories.skill.get(context,action.identity))
          : unwrapResource(await host.repositories.style.get(context,action.identity))):undefined;
      if (action.kind==="effect_for_resource") {
        await check();
        if (!currentResource || !sameResourceRevision(currentResource.content.metadata.ref,primary.state.ref)) return result({kind:"effect_absent"});
      }
      const lookup=resourceKind==="skill"
        ? await host.repositories.skill.lookupOperation(context,operationId,admission.command_digest)
        : await host.repositories.style.lookupOperation(context,operationId,admission.command_digest);
      if(lookup.status==="conflict")throw new ResourceOwnerError("operation_conflict","Original effect receipt differs from its admission");
      const originalReceipt=lookup.status==="committed"?lookup.receipt:undefined;
      const completionReceipt=originalReceipt?unwrapResource(await host.catalog.findSettingsEffectCompletion(context,originalReceipt)):undefined;
      let settledWithoutDemand=false;
      if(completionReceipt){
        const completionAdmission=resourceKind==="skill"
          ? unwrapResource(await host.ownerDependencies.skill.admissions.readOriginal(context,completionReceipt.operation_id))
          : unwrapResource(await host.ownerDependencies.style.admissions.readOriginal(context,completionReceipt.operation_id));
        const completionPrimary=completionAdmission?.command.primary;
        if(!completionAdmission||completionAdmission.actor!=="user"||completionAdmission.command_digest!==completionReceipt.command_digest||completionAdmission.command.action!==admission.command.action||completionPrimary?.kind!=="state"||completionPrimary.expected_state_revision!==originalReceipt?.state_revision||!sameResourceRevision(completionPrimary.state.ref,primary.state.ref))throw new ResourceOwnerError("recovery_required","Original effect completion does not match its admitted settlement");
        const validation=completionPrimary.state.status.validation;
        // A failed compile/runtime check settles before evaluation. A pending settlement is
        // effect-free only for the evaluator's explicit pre-demand rejection reasons.
        const completionValidation="validation" in completionReceipt.result?completionReceipt.result.validation:undefined;
        settledWithoutDemand=resourceKind==="skill"&&(
          validation.state==="failed"&&completionValidation==="failed"||
          validation.state==="pending"&&completionValidation==="pending"&&validation.issues.length===1&&textSkillPreDemandIssues.includes(validation.issues[0]!)
        );
      }
      const record=await control.read(operationId);
      if(!record&&action.kind==="effect_for_resource"&&settledWithoutDemand){
        // A real provider dispatch always has an immutable attempt admission. Missing control
        // for that operation is a recovery failure, even if the resource later settled failed.
        const attempt=await new FileSkillEvaluationAttemptStore(control.root,()=>context.timestamp).findAdmission(operationId);
        if(!attempt)return result({kind:"effect_absent"});
      }
      if (!record || record.kind!==resourceKind || record.intent_digest!==admission.intent_digest || record.admission_digest!==settingsEffectAdmissionDigest(admission)) throw new ResourceOwnerError("recovery_required","Original settings effect control is missing or differs");
      if(record.phase==="completed"&&!completionReceipt)throw new ResourceOwnerError("recovery_required","Completed settings effect has no original settlement receipt");
      const reconciled=completionReceipt&&!record.cancelled&&record.phase!=="completed"&&record.phase!=="incomplete"?await control.complete(operationId):record;
      const current=action.kind==="cancel_effect"?await control.cancel(operationId):reconciled;
      await check();
      return result({kind:"effect_status",effect_operation_id:current.operation_id,resource_kind:current.kind,phase:current.phase,cancelled:current.cancelled,revision:current.revision,...(current.skill?.task_id?{task_id:current.skill.task_id}:{}),...(originalReceipt?{original_receipt:originalReceipt}:{}),...(completionReceipt?{completion_receipt:completionReceipt}:{})});
    }
    case "style_preview_media": {
      requireOwnerScope(context, action.ref.scope);
      let manifest:import("zod").infer<typeof styleRepresentativeManifestSchema>;
      if(action.sample||host.inventory.isSystemId("style",action.ref.id)){
        if(!input.previewCases)throw new ResourceOwnerError("unsupported_capability","Local preview case reader is unavailable");
        const cached=await input.previewCases.read(context,action.ref,action.sample??{schema_version:1,id:"scene-long-zh",aspect:"9:16"},input.previewSignal??new AbortController().signal,check);
        if(!cached)return result({kind:"style_preview_unavailable",state:"missing",issues:[]});
        manifest=cached;
      }else{
      const current = unwrapResource(await host.repositories.style.get(context, {kind:"style",id:action.ref.id,scope:action.ref.scope}));
      await check();
      const status = current?.state.status;
      if (!current || !sameResourceRevision(current.content.metadata.ref, action.ref) || !status || status.lifecycle !== "live" || !status.requested_enabled || status.validation.state !== "passed" || status.projection.state !== "ready" || !status.effective_ref || !sameResourceRevision(status.effective_ref, action.ref) || !status.projection.manifest_ref || !input.previewResources) throw new ResourceOwnerError("dependency_conflict", "The exact Style preview is not ready");
      const resolved = await input.previewResources.resolve(status.projection.manifest_ref);
      await check();
      if (resolved.bytes.byteLength > 4 * 1024 * 1024) throw new ResourceOwnerError("validation_failed", "Style preview manifest exceeds its read limit");
      manifest = styleRepresentativeManifestSchema.parse(JSON.parse(new TextDecoder("utf-8", {fatal:true}).decode(resolved.bytes)));
      if (!sameResourceRevision(manifest.admission.request.style, action.ref) || !sameResourceScope(manifest.admission.scope, action.ref.scope) || manifest.admission.task_id !== status.projection.manifest_ref.task_id) throw new ResourceOwnerError("dependency_conflict", "Style preview manifest belongs to another source");
      }
      const media = (record: typeof manifest.video.record, purpose: "final_playback" | "frame_preview") => {
        const mediaType = record.path.endsWith(".mp4") ? "video/mp4" : record.path.endsWith(".png") ? "image/png" : record.path.endsWith(".webp") ? "image/webp" : record.path.endsWith(".jpg") || record.path.endsWith(".jpeg") ? "image/jpeg" : undefined;
        return historyMediaDescriptorSchema.parse({schema_version:1,task_id:record.task_id,path:record.path,digest:record.sha256,size:record.size,media_type:mediaType,purpose});
      };
      return result({kind:"style_preview_media_descriptor",video:media(manifest.video.record,"final_playback"),thumbnail:media(manifest.thumbnail.record,"frame_preview")});
    }
    case "history":
      return result({
        kind: action.kind,
        page: await run("resources.history", {
          identity: action.identity,
          limit: 64,
          ...(action.cursor ? {
            cursor: action.cursor
          } : {})
        })
      });
    case "changes":
      return result({
        kind: action.kind,
        page: await run("resources.changes", {
          scope,
          after_revision: action.after_revision,
          limit: 64,
          ...(action.cursor ? {
            cursor: action.cursor
          } : {})
        })
      });
    case "get_default":
      return result({
        kind: action.kind,
        binding: await run("resources.get-default", {
          scope,
          kind: action.resource_kind,
          purpose: "creation"
        })
      });
    case "read_section":
      return result({
        kind: action.kind,
        page: unwrapResource(await host.knowledge.readSection(context, action.ref, action.section_id, {
          offset: action.offset,
          limit: action.limit
        }))
      });
    case "pending":
    case "retry":
      throw new ResourceOwnerError("scope_denied", "Retry correlation is resolved only by the authenticated main host");
  }
  const resourceKind = action.kind === "save_memory" ? "memory" : action.kind === "save_collection" || action.kind === "save_document" ? "knowledge" : action.kind === "save_skill" ? "skill" : action.kind === "save_style" ? "style" : action.kind === "clone" ? action.source.kind : action.resource_kind;
  const owner = resourceKind === "memory" ? memory : resourceKind === "knowledge" ? host.knowledge : input.owners?.[resourceKind];
  if (!owner) throw new ResourceOwnerError("unsupported_capability", `${resourceKind} settings owner is unavailable`);
  const identity: ResourceIdentity | undefined = "id" in action ? {
    kind: resourceKind,
    id: action.id,
    scope
  } : undefined;
  let intent: unknown;
  const reason = "Apply explicit user settings action";
  if (action.kind === "save_memory" || action.kind === "save_collection" || action.kind === "save_document" || action.kind === "save_skill" || action.kind === "save_style") {
    let body: unknown;
    if (action.kind === "save_skill" || action.kind === "save_style") {
      body = action.body;
    } else if (action.kind === "save_memory") {
      const admission = unwrapResource(await host.ownerDependencies.memory.admissions.readOriginal(context, context.operation_id));
      await check();
      const primary = admission?.command.primary;
      let previous: MemoryResourceBody | undefined = primary?.kind === "content" ? primary.content.body : undefined;
      if (!admission && action.expected_revision !== null) {
        const current = unwrapResource(await memory.get(context, identity!));
        await check();
        if (!current || current.content.metadata.ref.revision !== action.expected_revision) throw new ResourceOwnerError("revision_conflict", "Memory changed; compare the current revision with the retained draft");
        previous = current.content.body;
        // Bind old direct-user evidence to its actual prior publication; viewing/renaming is not a new confirmation.
        if (previous.content === action.content && previous.preference_key === action.preference_key) previous = {
          ...previous,
          evidence: previous.evidence.map(entry => entry.kind === "user_edit" && !entry.source_ref ? {
            ...entry,
            source_ref: current.content.metadata.ref
          } : entry)
        };
      }
      body = previous?.content === action.content && previous.preference_key === action.preference_key ? previous : {
        schema_version: 1,
        preference_key: action.preference_key,
        content: action.content,
        basis: "explicit",
        evidence: [{
          kind: "user_edit"
        }],
        merged_sources: []
      };
    } else if (action.kind === "save_collection") {
      body = {
        schema_version: 1,
        subtype: "collection",
        description: action.description
      };
    } else {
      requireOwnerScope(context, action.collection.scope);
      if (!sameResourceScope(scope, action.collection.scope) && action.collection.scope.kind !== "global") throw new ResourceOwnerError("scope_denied", "Collection is outside this workspace");
      const admission = unwrapResource(await host.ownerDependencies.knowledge.admissions.readOriginal(context, context.operation_id));
      await check();
      const primary = admission?.command.primary;
      let previous: KnowledgeDocumentBody | undefined = primary?.kind === "content" && primary.content.body.subtype === "document" ? primary.content.body : undefined;
      let previousRef = primary?.kind === "content" ? primary.content.metadata.ref : undefined;
      if (!admission && action.expected_revision !== null) {
        const current = unwrapResource(await host.knowledge.get(context, identity!));
        await check();
        if (!current || current.content.metadata.ref.revision !== action.expected_revision) throw new ResourceOwnerError("revision_conflict", "Document changed; compare the current revision with the retained draft");
        if (current.content.body.subtype !== "document") throw new ResourceOwnerError("validation_failed", "Expected a knowledge document");
        previous = current.content.body;
        previousRef = current.content.metadata.ref;
      }
      const sections: string[] = [];
      for (const section of previous?.sections ?? []) {
        sections.push(new TextDecoder().decode(await readOwnedResourceBytes(host.files, context, section.content)));
        await check();
      }
      // Reuse the admitted body on replay and preserve all imported evidence for metadata-only changes.
      if (previous && sections.join("\n\n") === action.text) {
        body = {
          ...previous,
          collection: action.collection
        };
      } else {
        const snapshot = unwrapResource(await host.files.put(context, identity!, {
          media_type: "text/plain",
          bytes: new TextEncoder().encode(action.text)
        }));
        await check();
        body = {
          schema_version: 1,
          subtype: "document",
          collection: action.collection,
          source: {
            origin: {
              kind: "authored",
              description: previousRef && previous ? `User-authored edit of resource ${JSON.stringify(previousRef)}; prior source ${previous.source.origin.kind} sha256:${previous.source.snapshot.digest}.` : "Text authored in knowledge settings"
            },
            snapshot,
            captured_at: context.timestamp,
            attribution: previous?.source.attribution ?? "",
            usage: previous?.source.usage ?? {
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
            title: "Text",
            format: "text",
            content: snapshot
          }]
        };
      }
    }
    intent = {
      schema_version: 1,
      action: action.expected_revision === null ? "create" : "update",
      identity,
      fields: action.fields,
      body,
      reason,
      ...(action.expected_revision === null ? {} : {
        expected_revision: action.expected_revision
      })
    };
  } else if (action.kind === "set_default") {
    intent = {
      schema_version: 1,
      action: "set_default",
      change: {
        slot: {
          scope,
          kind: resourceKind,
          purpose: "creation"
        },
        expected_revision: action.expected_revision,
        target: action.target
      },
      reason
    };
  } else if (action.kind === "clone") {
    intent = {
      schema_version: 1,
      action: "clone",
      identity,
      source: action.source,
      reason
    };
  } else {
    intent = {
      schema_version: 1,
      action: action.kind === "lifecycle" ? action.action : action.kind === "restore_version" ? "restore_content_version" : "set_enabled",
      identity,
      expected_revision: action.expected_revision,
      expected_state_revision: action.expected_state_revision,
      reason,
      ...(action.kind === "set_enabled" ? {
        enabled: action.enabled
      } : {}),
      ...(action.kind === "restore_version" ? {
        source: action.source
      } : {})
    };
  }
  await check();
  const outcome = unwrapResource(await owner.mutate(context, intent as never));
  if (input.effectControl && action.kind === "lifecycle" && ((action.resource_kind === "skill" && action.action === "validate") || (action.resource_kind === "style" && action.action === "rebuild_projection")) && outcome.settlement === "settled" && await input.effectControl.read(context.operation_id)) await input.effectControl.complete(context.operation_id);
  return result({
    kind: "mutation",
    outcome
  });
}
