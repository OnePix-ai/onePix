import { randomBytes } from "node:crypto";
import {
  isSettingsResourceMutation, taskResourceInputSchema, taskResourceResultSchema,
  taskResourceUtilityCommandSchema, taskResourceUtilityEventSchema,
  type SettingsResourceValue, type TaskResourceInput, type TaskResourceTarget, type TaskResourceResult,
  type UtilityCommand, type UtilityEvent,
} from "@onepix/contracts";
import {
  ResourceOwnerError, unwrapResource,
  type MaterialManagementPort, type ResourceMutationContext, type SystemStylePreparation,
} from "@onepix/application";
import {
  resourceOperationIdSchema, resourceScopeSchema, sameResourceScope,
  type AssetVersionRefV1, type ResourceRevisionRef, type ResourceScope,
} from "@onepix/domain";
import { CreationResourceSourceReader, type SkillResourceOwner, type StyleResourceOwner } from "@onepix/library-management";
import type { TaskResourceStore } from "@onepix/persistence";
import type { FileSettingsEffectControl } from "./settings-effect-control.js";
import { executeSettingsResource } from "./settings-service.js";
import { importKnowledgeFile, describeSelectedResource, ImportCollectionUnavailableError, ImportSourceInvalidError } from "./task-selection.js";
import { exportSkillArchive, importSkillArchive, InvalidSkillArchiveError, SkillArchiveNameConflictError } from "./skill-archive-library.js";
import type { createDesktopCreationResourceSources } from "./sources.js";
import type { DesktopStylePreviewCases } from "./style-preview-cases.js";

type Sources = Awaited<ReturnType<typeof createDesktopCreationResourceSources>>;
type ScopeResolver = (target: TaskResourceTarget) => Promise<ResourceScope>;
type Check = () => Promise<void>;

interface TaskResourceDependencies {
  materials?: MaterialManagementPort;
  readAsset?: (version: AssetVersionRefV1, signal: AbortSignal, check: Check) => Promise<Extract<SettingsResourceValue, { kind: "read_asset" }>>;
  previewCases?: DesktopStylePreviewCases;
  prepareSystem?: (trigger: Extract<SystemStylePreparation["first_trigger"], { kind: "settings" }>, signal: AbortSignal, check: Check) => Promise<void>;
  settingsOwners?: (sources: Sources, context: ResourceMutationContext, signal: AbortSignal, check: Check) => Promise<{ skill: SkillResourceOwner; style: StyleResourceOwner }>;
  previewResources?: Pick<TaskResourceStore, "resolve">;
  effectControl?: FileSettingsEffectControl;
  sources: () => Promise<Sources>;
  resolve: ScopeResolver;
  resolveMaterial?: ScopeResolver;
  emit: (event: UtilityEvent) => void;
}

interface ResourceRequest {
  request_id: string;
  operation_id: string;
  timestamp: string;
  input: TaskResourceInput;
  scope?: ResourceScope;
}

function resourceFailureCode(error: unknown): Extract<TaskResourceResult, { kind: "error" }>["code"] {
  if (error instanceof ImportSourceInvalidError) return "import_source_invalid";
  if (error instanceof ImportCollectionUnavailableError) return "collection_unavailable";
  if (error instanceof InvalidSkillArchiveError) return "invalid_archive";
  if (error instanceof SkillArchiveNameConflictError) return "name_conflict";
  if (error instanceof ResourceOwnerError) return error.failure.code;
  if (error instanceof Error) {
    switch (error.message) {
      case "material_operation_conflict": return "operation_conflict";
      case "material_catalog_head_conflict": return "revision_conflict";
      case "scope_denied": case "task_resource_project_missing": case "material_scope_denied": return "scope_denied";
    }
  }
  return "recovery_required";
}

export class DesktopTaskResourceService {
  readonly #active = new Map<string, AbortController>();
  readonly #activeEffects = new Map<string, AbortController>();
  // Bounded recent replay window; completed traffic does not impose a lifetime quota.
  readonly #recent = new Set<string>();
  #disposed = false;

  constructor(readonly dependencies: TaskResourceDependencies) {}

  dispose() {
    this.#disposed = true;
    for (const controller of this.#active.values()) controller.abort();
    this.#active.clear();
  }

  /** A local user operation has a stable operation ID and a fresh transport identity on each attempt. */
  async invoke(input: TaskResourceInput, operationId: string, signal: AbortSignal): Promise<TaskResourceResult> {
    const parsed = taskResourceInputSchema.safeParse(input);
    if (!parsed.success || !resourceOperationIdSchema.safeParse(operationId).success) {
      return { kind: "error", code: "validation_failed" };
    }
    return this.#run({
      request_id: `task_resource_request_${randomBytes(13).toString("hex")}`,
      timestamp: new Date().toISOString(),
      operation_id: operationId,
      input: parsed.data,
    }, signal);
  }

  async handle(raw: UtilityCommand) {
    const command = taskResourceUtilityCommandSchema.parse(raw);
    if (command.type === "task-resources.cancel") {
      this.#active.get(command.request_id)?.abort();
      return;
    }
    if (this.#disposed) return;
    const result = await this.#run(command);
    if (this.#disposed) return;
    const envelope = { schema_version: 1, request_id: command.request_id, timestamp: command.timestamp };
    if (result.kind === "error") {
      this.dependencies.emit(taskResourceUtilityEventSchema.parse({ ...envelope, type: "task-resources.failed", code: result.code }));
      return;
    }
    try {
      this.dependencies.emit(taskResourceUtilityEventSchema.parse({ ...envelope, type: "task-resources.result", result }));
    } catch {
      if (!this.#disposed) this.dependencies.emit(taskResourceUtilityEventSchema.parse({ ...envelope, type: "task-resources.failed", code: "recovery_required" }));
    }
  }

  async #run(request: ResourceRequest, caller?: AbortSignal): Promise<TaskResourceResult> {
    const { request_id, operation_id } = request;
    if (this.#disposed || caller?.aborted) return { kind: "error", code: "recovery_required" };
    if (this.#recent.has(request_id) || this.#active.has(request_id) || this.#active.size >= 64) {
      return { kind: "error", code: "operation_conflict" };
    }
    const controller = new AbortController();
    const signal = caller ? AbortSignal.any([caller, controller.signal]) : controller.signal;
    this.#active.set(request_id, controller);
    this.#recent.add(request_id);
    if (this.#recent.size > 4096) this.#recent.delete(this.#recent.values().next().value!);
    try {
      const { input } = request;
      const resolveScope = input.kind === "settings" && (input.action.kind === "material" || input.action.kind === "read_asset")
        ? this.dependencies.resolveMaterial ?? this.dependencies.resolve : this.dependencies.resolve;
      const scope = request.scope ?? resourceScopeSchema.parse(await resolveScope(input.target));
      const check = async () => {
        signal.throwIfAborted();
        if (!sameResourceScope(await resolveScope(input.target), scope)) throw new ResourceOwnerError("scope_denied", "Task workspace changed");
        signal.throwIfAborted();
      };
      await check();
      const result = await this.#execute(request, scope, controller, signal, check);
      await check();
      // The desktop event envelope validates its embedded result at emission.
      return caller ? taskResourceResultSchema.parse(result) : result;
    } catch (error) {
      return { kind: "error", code: resourceFailureCode(error) };
    } finally {
      this.#active.delete(request_id);
      if (this.#activeEffects.get(operation_id) === controller) this.#activeEffects.delete(operation_id);
    }
  }

  async #execute(
    { input, operation_id, request_id, timestamp }: ResourceRequest,
    scope: ResourceScope, controller: AbortController, signal: AbortSignal, check: Check,
  ): Promise<TaskResourceResult> {
    const authority = { actor: "user" as const, task_scope: scope, operation_id, timestamp };
    if (input.kind === "settings" && input.action.kind === "material") {
      if (!this.dependencies.materials) throw new ResourceOwnerError("recovery_required", "Material host is unavailable");
      const value = await this.dependencies.materials(input.action.action, authority, signal, check);
      return { kind: "settings", value: { kind: "material", value } };
    }
    const host = await this.dependencies.sources();
    await check();
    const context = { ...authority, allow_global: true as const };
    if (input.kind === "settings") {
      const { action } = input;
      const effectBearing = action.kind === "lifecycle" && (
        action.resource_kind === "skill" && action.action === "validate" ||
        action.resource_kind === "style" && action.action === "rebuild_projection"
      );
      if (effectBearing && this.dependencies.settingsOwners) {
        this.#activeEffects.set(operation_id, controller);
        // Settlement authenticates against the original operation, including its admission time.
        const original = action.resource_kind === "skill"
          ? unwrapResource(await host.ownerDependencies.skill.admissions.readOriginal(context, operation_id))
          : unwrapResource(await host.ownerDependencies.style.admissions.readOriginal(context, operation_id));
        await check();
        if (original) context.timestamp = original.admitted_at;
      }
      const needsTypedOwner = isSettingsResourceMutation(action) && (
        action.kind === "upgrade_style" || action.kind === "save_skill" || action.kind === "save_style" ||
        action.kind === "clone" && ["skill", "style"].includes(action.source.kind) ||
        "resource_kind" in action && action.resource_kind !== undefined && ["skill", "style"].includes(action.resource_kind)
      );
      const owners = needsTypedOwner && this.dependencies.settingsOwners
        ? await this.dependencies.settingsOwners(host, context, signal, check) : undefined;
      const value = await executeSettingsResource({
        host, context, action, check,
        ...(this.dependencies.readAsset ? { readAsset: (version: AssetVersionRefV1) => this.dependencies.readAsset!(version, signal, check) } : {}),
        ...(this.dependencies.previewCases ? { previewCases: this.dependencies.previewCases, previewSignal: signal } : {}),
        ...(action.kind === "prepare_system" && this.dependencies.prepareSystem ? {
          prepareSystem: (ref: ResourceRevisionRef) => this.dependencies.prepareSystem!({ kind: "settings", request_id, context, action: { kind: "prepare_system", ref } }, signal, check),
        } : {}),
        ...(this.dependencies.previewResources ? { previewResources: this.dependencies.previewResources } : {}),
        ...(this.dependencies.effectControl ? { effectControl: this.dependencies.effectControl } : {}),
        ...(owners ? { owners } : {}),
      });
      if (action.kind === "cancel_effect" && value.kind === "effect_status" && value.cancelled) {
        this.#activeEffects.get(action.effect_operation_id)?.abort(new DOMException("Settings effect cancelled", "AbortError"));
      }
      return { kind: "settings", value };
    }
    if (input.kind === "list") {
      const page = unwrapResource(await host.catalog.list(context, {
        scope, kinds: [input.resource_kind], query: "", lifecycle: "live", defaults_only: false, limit: 64,
        ...(input.cursor ? { cursor: input.cursor } : {}),
      }));
      return { kind: "list", page };
    }
    if (input.kind === "resolve") return { kind: "resolve", descriptor: await describeSelectedResource(host, context, input.ref) };
    if (input.kind === "read") {
      await describeSelectedResource(host, context, input.page.ref);
      const reader = new CreationResourceSourceReader({ toolkit: host.toolkit, bytesDigest: host.bytesDigest });
      const page = unwrapResource(await reader.read(context, input.page));
      await describeSelectedResource(host, context, input.page.ref);
      return { kind: "read", page };
    }
    if (input.kind === "import_skill") return { kind: "import_skill", descriptor: await importSkillArchive({ host, context, base64: input.base64, check }) };
    if (input.kind === "export_skill") return { kind: "export_skill", ...await exportSkillArchive({ host, context, ref: input.ref, check }) };
    const descriptor = await importKnowledgeFile({
      host, context, source: input.source, ...(input.collection_ref ? { collection_ref: input.collection_ref } : {}), signal, check,
    });
    return { kind: "import", descriptor };
  }
}
