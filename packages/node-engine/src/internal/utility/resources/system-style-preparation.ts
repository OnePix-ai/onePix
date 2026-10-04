import { canonicalCreationValue, pipelineRunCompositionIdentitySchema, pipelineStyleChoiceSchema, resourceOwnerResult, ResourceOwnerError, systemStylePreparationSchema, unwrapResource, type CheckpointStore, type ResourceMutationContext, type SystemStylePreparation, type TaskStore } from "@onepix/application";
import { ResourceSelectionResolver } from "@onepix/library-management";
import { pipelineRequestSchema, resourceRevisionRefSchema, type ResourceRevisionRef } from "@onepix/domain";
import { FileStylePreviewTaskOwner, FileSystemResourceAvailabilityStore, FileSystemStylePreparationStore, type TaskWorkspaceStore } from "@onepix/persistence";
import { compositionDigest, type DesktopCreationCompositionAuthority } from "../media/creation-composition-authority.js";
import { createDesktopStyleResourceServices, type DesktopStyleResourceOwnerOptions } from "./host.js";
import { DesktopSystemResourceAvailability } from "./system-availability.js";
const same = (a: unknown, b: unknown) => canonicalCreationValue(a) === canonicalCreationValue(b);
export interface DesktopSystemStylePreparationOptions extends Omit<DesktopStyleResourceOwnerOptions, "resolveStyleExecution" | "taskOwner"> {
  readonly tasks: Pick<TaskStore, "loadRun">;
  readonly workspaces: Pick<TaskWorkspaceStore, "load">;
  readonly checkpoints: CheckpointStore;
  readonly creationAuthority?: Pick<DesktopCreationCompositionAuthority, "resolveProducerOwner">;
}
/** Shared system preparation has its own original lifetime; consumer cancellation only stops waiting. */
export class DesktopSystemStylePreparation {
  readonly #controls: FileSystemStylePreparationStore;
  readonly #availabilityStore: FileSystemResourceAvailabilityStore;
  readonly #availability: DesktopSystemResourceAvailability;
  readonly #taskOwner: FileStylePreviewTaskOwner;
  readonly #projections: import("../media/style-representative-projection.js").StyleRepresentativeProjectionService;
  readonly #lifetimes = new Map<string, { control: SystemStylePreparation; controller: AbortController; timer: ReturnType<typeof setTimeout> }>();
  readonly #pending = new Map<string, Promise<void>>();
  #closed = false;
  constructor(readonly options: DesktopSystemStylePreparationOptions) {
    this.#controls = new FileSystemStylePreparationStore(options.root);
    this.#availabilityStore = new FileSystemResourceAvailabilityStore(options.root);
    this.#taskOwner = new FileStylePreviewTaskOwner(options);
    const services = createDesktopStyleResourceServices({ ...options, resolveStyleExecution: context => this.#execution(context), taskOwner: {
      ensure: (context, request) => resourceOwnerResult(async () => {
        const { control, signal } = await this.#execution(context); signal.throwIfAborted();
        const pin = await this.#controls.getTask(context.operation_id);
        if (pin) {
          const original = unwrapResource(await this.#taskOwner.verify(context, pin.directory_digest));
          if (pin.control_digest !== compositionDigest(control) || pin.task_id !== original.admission.task_id || pin.admission_digest !== compositionDigest(original.admission) || !same(original.admission.request, request)) throw Error("system_style_original_task_mismatch");
          return original.admission;
        }
        const admitted = unwrapResource(await this.#taskOwner.ensure(context, request));
        const original = unwrapResource(await this.#taskOwner.verify(context));
        await this.#controls.pinTask({ schema_version: 1, operation_id: context.operation_id, control_digest: compositionDigest(control), task_id: admitted.task_id, admission_digest: compositionDigest(admitted), directory_digest: original.directory_digest });
        signal.throwIfAborted(); return admitted;
      }),
      complete: (context, admission, manifest, completedAt) => resourceOwnerResult(async () => {
        const { signal } = await this.#execution(context), pin = await this.#controls.getTask(context.operation_id);
        if (!pin) throw Error("system_style_original_task_missing");
        unwrapResource(await this.#taskOwner.verify(context, pin.directory_digest)); signal.throwIfAborted();
        return unwrapResource(await this.#taskOwner.complete(context, admission, manifest, completedAt, pin.directory_digest));
      }),
    } });
    this.#projections = services.projections;
    const owner = services.owner;
    this.#availability = new DesktopSystemResourceAvailability({ store: this.#availabilityStore, source: options.sources.inventory, owners: { style: owner }, policyKeys: { style: options.sources.policies.style }, clock: () => options.clock.now().toISOString() });
  }
  async #execution(context: ResourceMutationContext) {
    if (this.#closed) throw Error("system_style_preparation_shutdown");
    const control = await this.#controls.get(context.operation_id);
    if (!control || !same(control.availability.context, context)) throw Error("system_style_original_admission_missing");
    const actual = unwrapResource(await this.#availabilityStore.get(control.availability.binding));
    if (!actual || !same(actual.context, context) || compositionDigest({ binding: actual.binding, context: actual.context }) !== control.availability.admission_digest || await this.#controls.getFence(context.operation_id)) throw Error("system_style_original_lifetime_unavailable");
    let lifetime = this.#lifetimes.get(context.operation_id);
    if (!lifetime) {
      const remaining = Date.parse(context.timestamp) + control.lifetime_ms - this.options.clock.now().getTime();
      if (remaining <= 0) { await this.#controls.fence({ schema_version: 1, operation_id: context.operation_id, control_digest: compositionDigest(control), reason: "expired" }); throw Error("system_style_original_lifetime_expired"); }
      const controller = new AbortController();
      const timer = setTimeout(() => { void this.#controls.fence({ schema_version: 1, operation_id: context.operation_id, control_digest: compositionDigest(control), reason: "expired" }).finally(() => controller.abort(Error("system_style_original_lifetime_expired"))); }, remaining);
      timer.unref(); lifetime = { control, controller, timer }; this.#lifetimes.set(context.operation_id, lifetime);
    }
    lifetime.controller.signal.throwIfAborted();
    return { control, signal: lifetime.controller.signal };
  }
  /** Read the original selection and readiness without selecting or preparing again. */
  async verifyChoice(run: import("@onepix/application").PipelineRunCompositionIdentity, request: import("@onepix/domain").PipelineRequestV1, style: ResourceRevisionRef, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    const id=`pipeline_style_${compositionDigest(run)}`,choice=await this.#controls.getChoice(id);
    if(!choice||choice.id!==id||!same(choice.run,run)||!same(choice.request,request)||choice.request_digest!==compositionDigest(request)||!same(choice.style,style)||style.kind!=="style")throw Error("pipeline_style_original_choice_mismatch");
    const workspace=await this.options.workspaces.load(run.task_id);
    if(!workspace||style.scope.kind==="project"&&style.scope.project_id!==workspace.project_id)throw Error("pipeline_style_original_choice_scope");
    const access={actor:"system" as const,task_scope:workspace.project_id?{kind:"project" as const,project_id:workspace.project_id}:{kind:"global" as const},allow_global:true};
    if(choice.policy.kind==="system-default"&&(!same(choice.policy.binding.ref,style)||choice.policy.binding.policy_key!==this.options.sources.policies.style)||choice.policy.kind==="catalog-default"&&!same(choice.policy.binding.target,style))throw Error("pipeline_style_original_choice_policy");
    const revision=unwrapResource(await this.options.sources.repositories.style.readRevision(access,style)),current=unwrapResource(await this.options.sources.repositories.style.get(access,{kind:"style",id:style.id,scope:style.scope}));
    if(!revision||!same(revision.metadata.ref,style)||!current||!same(current.content.metadata.ref,style)||current.state.status.lifecycle!=="live"||!current.state.status.requested_enabled||!same(current.state.status.effective_ref,style)||current.state.status.validation.state!=="passed"||current.state.status.projection.state!=="ready")throw Error("pipeline_style_original_choice_unavailable");
    if(this.options.sources.inventory.isSystemId("style",style.id))await this.#verifyOriginal(`resource_operation_${compositionDigest({ref:style,policy_key:this.options.sources.policies.style})}`,signal);
    signal.throwIfAborted();
    if(!same(await this.#controls.getChoice(id),choice)||!same(await this.options.workspaces.load(run.task_id),workspace))throw Error("pipeline_style_original_choice_changed");
  }
  async prepare(taskId: string, consumer: AbortSignal) {
    consumer.throwIfAborted();
    const runValue = await this.options.tasks.loadRun(taskId), checkpoint = await this.options.checkpoints.load(taskId), workspace = await this.options.workspaces.load(taskId);
    if (!runValue || runValue.status !== "running" || !checkpoint?.original_request || !workspace || checkpoint.task_id !== taskId) throw Error("pipeline_style_original_request_missing");
    const run = pipelineRunCompositionIdentitySchema.parse({ task_id: runValue.task_id, created_at: runValue.created_at, pipeline_id: runValue.pipeline_id, pipeline_version: runValue.pipeline_version, origin: runValue.origin, provider_invocation_scope: runValue.provider_invocation_scope });
    const request = pipelineRequestSchema.parse(checkpoint.original_request);
    if (compositionDigest(request) !== checkpoint.request_sha256 || request.pipeline_id !== run.pipeline_id || request.pipeline_version !== run.pipeline_version) throw Error("pipeline_style_original_request_mismatch");
    let creationSelection:import("@onepix/agent-contracts").CreationResourceSelectionIntent|undefined;
    if (run.origin.kind === "creation") {
      const original = await this.options.creationAuthority?.resolveProducerOwner(run.origin.operation_id, consumer);
      if (!original || original.parent.task_id !== taskId || original.run.created_at !== run.created_at || !same(original.parent.request, request)) throw Error("pipeline_style_original_creation_mismatch");
      creationSelection=original.parent.resource_selection_intent;
    }
    const authoring = request.input.authoring;
    const rawSelected = authoring && typeof authoring === "object" && !Array.isArray(authoring) ? authoring.style : undefined;
    const explicit = rawSelected ? resourceRevisionRefSchema.parse(rawSelected) : undefined;
    const id = `pipeline_style_${compositionDigest(run)}`, existing = await this.#controls.getChoice(id);
    const scope = workspace.project_id ? { kind: "project" as const, project_id: workspace.project_id } : { kind: "global" as const };
    const access = { actor: "system" as const, task_scope: scope, allow_global: true };
    const resolver = new ResourceSelectionResolver({catalog:this.options.sources.catalog,owners:this.options.sources.repositories});
    const pinnedObservation=creationSelection?.choices.find(choice=>choice.request.kind==="exact"?choice.request.ref.kind==="style":choice.request.resource_kind==="style")?.observation;
    const observed = existing||creationSelection ? undefined : unwrapResource(await resolver.observe(access, explicit ? {kind:"exact",ref:explicit} : {kind:"default",resource_kind:"style",purpose:"creation"}));
    const selected = pinnedObservation?.selection??observed?.selection;
    const style = existing?.style ?? selected?.ref ?? creationSelection?.rendering_fallback ?? (await this.options.sources.inventory.headers()).find(item => item.metadata.ref.kind === "style" && item.metadata.ref.id === "onepix-neutral")?.metadata.ref;
    if (!style || style.kind !== "style" || style.scope.kind === "project" && style.scope.project_id !== workspace.project_id) throw Error("pipeline_style_source_unavailable");
    const policy = existing?.policy ?? (selected?.from.kind === "exact" ? {kind:"explicit" as const} : selected?.from.kind === "default" ? {kind:"catalog-default" as const,binding:selected.from.binding} : {kind:"system-default" as const,binding:{ref:style,policy_key:this.options.sources.policies.style},preparation_policy:"system-style-representative-v1" as const,automatic_context_suppressed:pinnedObservation?.automatic_context_suppressed??observed?.automatic_context_suppressed ?? false});
    const operation_id=creationSelection&&this.options.sources.inventory.isSystemId("style",style.id)?`resource_operation_${compositionDigest({ref:style,policy_key:this.options.sources.policies.style})}`:await this.#prepareExact(style, {run,request,request_digest:checkpoint.request_sha256}, access, consumer);
    if(creationSelection&&operation_id)await this.#verifyOriginal(operation_id,consumer);
    if (observed) unwrapResource(await resolver.recheck(access,observed));
    unwrapResource(await resolver.resolve(access,{kind:"exact",ref:style}));
    const actualRun=await this.options.tasks.loadRun(taskId),actualCheckpoint=await this.options.checkpoints.load(taskId),actualWorkspace=await this.options.workspaces.load(taskId);
    if(!actualRun||!same(actualRun,runValue)||!actualCheckpoint||actualCheckpoint.request_sha256!==checkpoint.request_sha256||!same(actualCheckpoint.original_request,request)||!same(actualWorkspace,workspace))throw Error("pipeline_style_original_owner_changed");
    if(run.origin.kind==="creation"){
      const actualOwner=await this.options.creationAuthority?.resolveProducerOwner(run.origin.operation_id,consumer);
      if(!actualOwner||actualOwner.parent.task_id!==taskId||actualOwner.run.created_at!==run.created_at||!same(actualOwner.parent.request,request))throw Error("pipeline_style_original_owner_changed");
    }
    consumer.throwIfAborted();
    // Pin only after demanded readiness and exact default CAS; existing work never follows later defaults.
    const choice = await this.#controls.choose(pipelineStyleChoiceSchema.parse({schema_version:1,id,run,request,request_digest:checkpoint.request_sha256,style,policy}));
    return {style,choice_id:choice.id,...(operation_id?{operation_id}:{}),automatic_context_suppressed:choice.policy.kind === "system-default" && choice.policy.automatic_context_suppressed === true,product_fallback:choice.policy.kind === "system-default"};
  }
  async prepareSettings(rawTrigger: Extract<SystemStylePreparation["first_trigger"],{kind:"settings"}>, consumer:AbortSignal, check:()=>Promise<void>) {
    const trigger=structuredClone(rawTrigger);
    if(trigger.context.actor!=="user" || trigger.action.kind!=="prepare_system" || trigger.action.ref.kind!=="style")throw Error("system_style_settings_admission_mismatch");
    await check();consumer.throwIfAborted();
    try{await this.#prepareExact(trigger.action.ref,trigger,trigger.context,consumer);}catch(error){
      if(!await this.#terminalFailure(trigger.action.ref))throw error;
    }
    await check();consumer.throwIfAborted();
  }
  async prepareCreator(rawTrigger: Extract<SystemStylePreparation["first_trigger"],{kind:"creator"}>, access:import("@onepix/application").ResourceAccessContext, consumer:AbortSignal, check:()=>Promise<void>) {
    const trigger=structuredClone(rawTrigger);
    await check();consumer.throwIfAborted();
    await this.#prepareExact(trigger.ref,trigger,access,consumer);
    await check();consumer.throwIfAborted();
  }
  async verifyCreator(trigger: Extract<SystemStylePreparation["first_trigger"],{kind:"creator"}>,access:import("@onepix/application").ResourceAccessContext,signal:AbortSignal,check:()=>Promise<void>){
    await check();signal.throwIfAborted();
    const current=unwrapResource(await this.options.sources.repositories.style.get(access,{kind:"style",id:trigger.ref.id,scope:trigger.ref.scope}));
    if(!current||!same(current.content.metadata.ref,trigger.ref)||!current.state.status.requested_enabled||!same(current.state.status.effective_ref,trigger.ref)||current.state.status.validation.state!=="passed"||current.state.status.projection.state!=="ready")throw Error("system_style_adopted_readiness_missing");
    await this.#verifyOriginal(`resource_operation_${compositionDigest({ref:trigger.ref,policy_key:this.options.sources.policies.style})}`,signal);
    await check();signal.throwIfAborted();
  }
  async #verifyOriginal(operation_id: string, signal: AbortSignal) {
    const control = await this.#controls.get(operation_id);
    if (!control) throw Error("system_style_original_admission_missing");
    const receipt = unwrapResource(await this.#availabilityStore.get(control.availability.binding));
    if (!control || !receipt || !same(receipt.context,control.availability.context) || compositionDigest({binding:receipt.binding,context:receipt.context})!==control.availability.admission_digest) throw Error("system_style_original_admission_missing");
    const pin = await this.#controls.getTask(operation_id);
    if (!pin || pin.control_digest !== compositionDigest(control)) throw Error("system_style_original_task_missing");
    const original = unwrapResource(await this.#taskOwner.verify(control.availability.context,pin.directory_digest));
    if (pin.task_id !== original.admission.task_id || pin.admission_digest !== compositionDigest(original.admission)) throw Error("system_style_original_task_mismatch");
    const current=unwrapResource(await this.options.sources.repositories.style.get(control.availability.context,{kind:"style",id:control.availability.binding.ref.id,scope:control.availability.binding.ref.scope}));
    if(!current||!same(current.content.metadata.ref,control.availability.binding.ref)||current.state.status.lifecycle!=="live"||current.state.status.projection.state!=="ready"||!current.state.status.projection.manifest_ref)throw Error("system_style_original_projection_missing");
    const admission=await this.#projections.verify(control.availability.context,current.content,current.state.status.projection.manifest_ref,signal);
    if(!same(admission,original.admission))throw Error("system_style_original_manifest_admission_mismatch");
  }
  async #terminalFailure(style:ResourceRevisionRef){
    const binding={ref:style,policy_key:this.options.sources.policies.style},id=`resource_operation_${compositionDigest(binding)}`;
    const receipt=unwrapResource(await this.#availabilityStore.get(binding));
    if(!receipt||receipt.validation?.validation.state!=="failed"&&receipt.projection?.state!=="failed")return undefined;
    const control=await this.#controls.get(id);
    if(!control||!same(control.availability.binding,binding)||!same(control.availability.context,receipt.context)||control.availability.admission_digest!==compositionDigest({binding:receipt.binding,context:receipt.context}))throw Error("system_style_original_admission_missing");
    return {id,issues:[...(receipt.validation?.validation.issues??[]),...(receipt.projection?.issues??[])]};
  }
  async #prepareExact(style: ResourceRevisionRef, trigger: SystemStylePreparation["first_trigger"], access: import("@onepix/application").ResourceAccessContext, consumer: AbortSignal) {
    consumer.throwIfAborted();
    const current = unwrapResource(await this.options.sources.repositories.style.get(access,{kind:"style",id:style.id,scope:style.scope}));
    if (!current || !same(current.content.metadata.ref,style) || current.state.status.lifecycle !== "live") throw Error("pipeline_selected_style_unavailable");
    const system = this.options.sources.inventory.isSystemId("style",style.id);
    const terminal=system?await this.#terminalFailure(style):undefined;
    if(terminal){if("kind" in trigger&&trigger.kind==="settings")return terminal.id;throw new ResourceOwnerError("dependency_conflict",terminal.issues.join("; ")||"Original Style preparation failed");}
    const binding = {ref:style,policy_key:this.options.sources.policies.style};
    const operation_id = system ? `resource_operation_${compositionDigest(binding)}` : undefined;
    if (current.state.status.requested_enabled && same(current.state.status.effective_ref,style) && current.state.status.validation.state === "passed" && current.state.status.projection.state === "ready") {
      if (operation_id) await this.#verifyOriginal(operation_id,consumer);
      return operation_id;
    }
    if (!system) throw Error("pipeline_explicit_style_requires_preparation");
    if (this.#closed) throw Error("system_style_preparation_shutdown");
    let pending = this.#pending.get(operation_id!);
    if (!pending) {
      pending = (async () => {
        const result = unwrapResource(await this.#availability.ensure(access,style,{beforeEffects:async original => {
          if(original.revision>0&&!await this.#controls.get(original.context.operation_id))throw Error("system_style_original_admission_missing");
          const control = await this.#controls.admit(systemStylePreparationSchema.parse({schema_version:1,availability:{binding:original.binding,context:original.context,admission_digest:compositionDigest({binding:original.binding,context:original.context})},first_trigger:trigger,policy:"system-style-representative-v1",lifetime_ms:240000}));
          await this.#execution(control.availability.context);
        }}));
        if (result.validation?.validation.state !== "passed" || result.projection?.state !== "ready") throw Error(`system_style_preparation_unavailable:${[...(result.validation?.validation.issues??[]),...(result.projection?.issues??[])].join("; ")}`);
        await this.#verifyOriginal(operation_id!,(await this.#execution((await this.#controls.get(operation_id!))!.availability.context)).signal);
      })();
      this.#pending.set(operation_id!,pending);
      void pending.finally(()=>this.#pending.delete(operation_id!)).catch(()=>undefined);
    }
    await waitForConsumer(pending,consumer);
    return operation_id;
  }
  async close() {
    this.#closed = true;
    for (const [operation_id, lifetime] of this.#lifetimes) {
      await this.#controls.fence({ schema_version: 1, operation_id, control_digest: compositionDigest(lifetime.control), reason: "shutdown" });
      clearTimeout(lifetime.timer); lifetime.controller.abort(Error("utility_shutdown"));
    }
    await Promise.allSettled([...this.#pending.values()]);
  }
}
function waitForConsumer(work: Promise<void>, signal: AbortSignal) {
  signal.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const abort = () => { cleanup(); reject(signal.reason); }, cleanup = () => signal.removeEventListener("abort", abort);
    signal.addEventListener("abort", abort, { once: true });
    work.then(() => { cleanup(); resolve(); }, error => { cleanup(); reject(error); });
  });
}
