import { z } from "zod";
import { isoDateTimeSchema, resourceCommitReceiptSchema, resourceIdentitySchema, resourceOperationIdSchema, resourceRefSchema, resourceRevisionRefSchema, resourceScopeSchema, sameResourceIdentity, sameResourceRevision, sameResourceScope, sha256Schema, type ResourceAvailability, type ResourceCommitReceipt, type ResourceIdentity, type ResourceRevisionRef } from "@onepix/domain";
import { createResourceOwnerSchemas, resourceLifecycleIntentSchema, type ResourceAccessContext, type ResourceFailure, type ResourceHistoryCursor, type ResourceOwnedRevision, type ResourceOwnedState, type ResourceOwnerCommit, type ResourceOwnerRepository, type ResourceResult } from "./contracts.js";
import type { ResourceIntentAdmission, ResourceIntentAdmissionStore, ResourceMutationContext } from "./admissions.js";
const revision = z.number().int().safe().nonnegative();
const contextSchema = z.object({
  actor: z.enum(["user", "agent", "system"]),
  task_scope: resourceScopeSchema,
  allow_global: z.boolean(),
  allow_global_write: z.boolean().optional(),
  operation_id: resourceOperationIdSchema,
  timestamp: isoDateTimeSchema
}).strict();
const issuesSchema = z.array(z.string().min(1).max(512).refine(text => new TextEncoder().encode(text).byteLength <= 512)).max(32);
export const resourceValidationOutcomeSchema = z.object({
  state: z.enum(["passed", "failed", "pending"]),
  issues: issuesSchema,
  in_flight: z.literal(true).optional()
}).strict().refine(value => value.state !== "passed" || value.issues.length === 0).refine(value => !value.in_flight || value.state === "pending");
export const resourceProjectionOutcomeSchema = z.object({
  ref: resourceRevisionRefSchema,
  state: z.enum(["ready", "failed", "pending"]),
  issues: issuesSchema,
  manifest_ref: resourceRefSchema.optional(),
}).strict().refine(value => value.state !== "ready" || value.issues.length === 0).refine(value => !value.manifest_ref || value.state === "ready");
const validationSchema = resourceValidationOutcomeSchema;
const projectionSchema = resourceProjectionOutcomeSchema;
export type ResourceValidationOutcome = z.infer<typeof validationSchema>;
export type ResourceProjectionOutcome = z.infer<typeof projectionSchema>;
export const resourceVersionValidationSchema = z.object({ validation: validationSchema, projection_required: z.boolean() }).strict();
export type ResourceVersionValidation = z.infer<typeof resourceVersionValidationSchema>;
export interface ResourceVersionEffectGuard {
  check(): Promise<void>;
  assertActive(): void;
}
export interface ResourceDigestPort {
  digest(value: unknown): Promise<string>;
}
/** Settlement is tied to the original immutable command, independent of the current library head. */
export async function resourceSettlementDigest(digests: ResourceDigestPort, admission: ResourceIntentAdmission<unknown>) {
  const { operation_id: parent, intent_digest, command_digest } = admission;
  return sha256Schema.parse(await digests.digest({ parent, intent_digest, command_digest }));
}
export interface ResourceMutationOutcome {
  readonly receipt: ResourceCommitReceipt;
  readonly settlement: "not_required" | "pending" | "settled" | "superseded";
  readonly completion_receipt?: ResourceCommitReceipt;
}
export interface TypedResourceOwnerPolicy<T> {
  readonly kind: ResourceIdentity["kind"];
  readonly body: z.ZodType<T>;
  projectionRequired(body: T): boolean;
  /** Reads and normalizes typed owner semantics before immutable publication. */
  prepare(context: ResourceAccessContext, identity: ResourceIdentity, body: T, source?: ResourceOwnedRevision<T>): Promise<{
    readonly body: T;
    readonly dependencies: readonly ResourceRevisionRef[];
    readonly classification?: { readonly style_type: "layout" | "brand" | "art" | "camera" | "preset" };
  }>;
  /** Must be read-only or reconcile its own durable operation receipt before any effect. */
  validate(context: ResourceMutationContext, content: ResourceOwnedRevision<T>, guard?:ResourceVersionEffectGuard): Promise<ResourceValidationOutcome>;
  /** Exact-version, idempotent derived publication. It never changes source authority. */
  project?(context: ResourceMutationContext, content: ResourceOwnedRevision<T>, guard?:ResourceVersionEffectGuard): Promise<ResourceProjectionOutcome>;
}
export interface TypedResourceOwnerDependencies<T> {
  readonly repository: ResourceOwnerRepository<T>;
  readonly admissions: ResourceIntentAdmissionStore<T>;
  readonly digests: ResourceDigestPort;
  readonly isSystemId: (kind: ResourceIdentity["kind"], id: string) => boolean;
}
export class ResourceOwnerError extends Error {
  readonly failure: ResourceFailure;
  constructor(code: ResourceFailure["code"], message: string, conflicts: readonly ResourceIdentity[] = []) {
    super(message);
    this.failure = {
      code,
      message,
      conflicts,
      default_conflicts: []
    };
  }
}
export function unwrapResource<T>(result: ResourceResult<T>): T {
  if (result.status === "ok") return result.value;
  const error = new ResourceOwnerError(result.error.code, result.error.message, result.error.conflicts);
  Object.assign(error.failure, {
    default_conflicts: result.error.default_conflicts
  });
  throw error;
}
export function requireOwnerScope(context: ResourceAccessContext, scope: ResourceIdentity["scope"]): void {
  if (scope.kind === "global" ? !context.allow_global : !sameResourceScope(scope, context.task_scope)) throw new ResourceOwnerError("scope_denied", "Resource is outside this task's scope");
}
export function requireOwnerWriteScope(context: ResourceAccessContext, scope: ResourceIdentity["scope"]): void {
  requireOwnerScope(context, scope);
  if (scope.kind === "global" && (context.allow_global_write === false || context.actor === "agent" && context.allow_global_write !== true)) throw new ResourceOwnerError("scope_denied", "Global resource publication requires independent write authority");
}
/** Rejects accessors/cycles before schema traversal and detaches inputs before await. */
export function snapshotResourceOwnerInput<T>(raw: unknown, schema: z.ZodType<T>): T {
  let nodes = 0;
  let textBytes = 0;
  const seen = new WeakSet<object>();
  const copy = (value: unknown, depth: number): unknown => {
    if (++nodes > 65_536 || depth > 64) throw new ResourceOwnerError("validation_failed", "Resource input is too large");
    if (typeof value === "string") {
      textBytes += new TextEncoder().encode(value).length;
      if (textBytes > 1_048_000) throw new ResourceOwnerError("validation_failed", "Resource text exceeds its byte boundary");
      return value;
    }
    if (value === null || typeof value === "boolean" || typeof value === "number" && Number.isFinite(value)) return value;
    if (typeof value !== "object" || seen.has(value)) throw new ResourceOwnerError("validation_failed", "Resource input must be JSON data");
    if (!Array.isArray(value) && Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) throw new ResourceOwnerError("validation_failed", "Resource input must use plain records");
    seen.add(value);
    try {
      if (Array.isArray(value)) {
        if (value.length > 8_192) throw new ResourceOwnerError("validation_failed", "Resource array exceeds its boundary");
        return Array.from({
          length: value.length
        }, (_, index) => {
          const descriptor = Object.getOwnPropertyDescriptor(value, index);
          if (!descriptor || !("value" in descriptor)) throw new ResourceOwnerError("validation_failed", "Resource arrays cannot contain accessors or holes");
          return copy(descriptor.value, depth + 1);
        });
      }
      const keys = Object.keys(value);
      if (keys.length > 1_024) throw new ResourceOwnerError("validation_failed", "Resource record exceeds its boundary");
      const result: Record<string, unknown> = Object.create(null);
      for (const key of keys) {
        const descriptor = Object.getOwnPropertyDescriptor(value, key)!;
        if (!("value" in descriptor)) throw new ResourceOwnerError("validation_failed", "Resource fields cannot contain accessors");
        textBytes += new TextEncoder().encode(key).length;
        result[key] = copy(descriptor.value, depth + 1);
      }
      return result;
    } finally {
      seen.delete(value);
    }
  };
  const owned = copy(raw, 0);
  if (new TextEncoder().encode(JSON.stringify(owned)).length > 1_048_000) throw new ResourceOwnerError("validation_failed", "Resource input exceeds its JSON boundary");
  const parsed = schema.safeParse(owned);
  if (!parsed.success) throw new ResourceOwnerError("validation_failed", "Resource input does not match its owner contract");
  return parsed.data;
}
export function snapshotResourceAccessContext(raw: ResourceAccessContext): ResourceAccessContext {
  return snapshotResourceOwnerInput(raw, z.object({
    actor: z.enum(["user", "agent", "system"]),
    task_scope: resourceScopeSchema,
    allow_global: z.boolean(),
    allow_global_write: z.boolean().optional()
  }));
}
export async function resourceOwnerResult<T>(run: () => Promise<T>): Promise<ResourceResult<T>> {
  try {
    return {
      status: "ok",
      value: await run()
    };
  } catch (error) {
    return {
      status: "error",
      error: error instanceof ResourceOwnerError ? error.failure : {
        code: "recovery_required",
        message: "Resource operation could not be completed; recover its original operation before retrying",
        conflicts: [],
        default_conflicts: []
      }
    };
  }
}
const snapshot = snapshotResourceOwnerInput;
const result = resourceOwnerResult;
function effective(status: ResourceAvailability, ref: ResourceRevisionRef): ResourceRevisionRef | null {
  if (!status.requested_enabled || status.lifecycle !== "live") return null;
  if (status.validation.state === "passed" && sameResourceRevision(status.validation.ref, ref) && ["ready", "not_required"].includes(status.projection.state) && sameResourceRevision(status.projection.ref, ref)) return ref;
  return status.effective_ref && !sameResourceRevision(status.effective_ref, ref) ? status.effective_ref : null;
}

/** Shared transaction/replay mechanics. Type-specific bodies stay in their owning policy. */
export class TypedResourceOwner<T> {
  readonly #deps: TypedResourceOwnerDependencies<T>;
  readonly #policy: TypedResourceOwnerPolicy<T>;
  readonly #schemas: ReturnType<typeof createResourceOwnerSchemas<z.ZodType<T>>>;
  readonly intentSchema;
  constructor(dependencies: TypedResourceOwnerDependencies<T>, policy: TypedResourceOwnerPolicy<T>) {
    this.#deps = {
      ...dependencies
    };
    this.#policy = policy;
    this.#schemas = createResourceOwnerSchemas(policy.body);
    this.intentSchema = z.union([this.#schemas.create, this.#schemas.update, resourceLifecycleIntentSchema, z.object({
      schema_version: z.literal(1),
      action: z.literal("restore_content_version"),
      identity: resourceIdentitySchema,
      source: resourceRevisionRefSchema,
      expected_revision: revision,
      expected_state_revision: revision,
      reason: z.string().min(1).max(2_048)
    }).strict().refine(value => sameResourceIdentity(value.identity, value.source), "Content restoration requires this same resource identity")]);
  }
  get(context: ResourceAccessContext, identity: ResourceIdentity) {
    return this.#deps.repository.get(context, identity);
  }
  readRevision(context: ResourceAccessContext, ref: ResourceRevisionRef) {
    return this.#deps.repository.readRevision(context, ref);
  }
  readVersion(context: ResourceAccessContext, ref: ResourceRevisionRef) {
    return this.#deps.repository.readVersion(context, ref);
  }
  history(context: ResourceAccessContext, identity: ResourceIdentity, request: {
    readonly limit: number;
    readonly cursor?: ResourceHistoryCursor;
  }) {
    return this.#deps.repository.history(context, identity, request);
  }
  /** Host reconciliation of immutable package sources; never a custom source mutation. */
  validateVersion(rawContext: ResourceMutationContext, rawRef: ResourceRevisionRef,guard?:ResourceVersionEffectGuard): Promise<ResourceResult<ResourceVersionValidation>> {
    return result(async () => {
      const context = snapshot(rawContext, contextSchema), ref = snapshot(rawRef, resourceRevisionRefSchema);
      await guard?.check();
      const content = await this.#systemVersion(context, ref);
      await guard?.check();
      return snapshot({ validation: await this.#policy.validate(context, content,guard), projection_required: this.#policy.projectionRequired(content.body) }, resourceVersionValidationSchema);
    });
  }
  /** Uses the exact validation already published by the host availability owner. */
  projectVersion(rawContext: ResourceMutationContext, rawRef: ResourceRevisionRef,guard?:ResourceVersionEffectGuard): Promise<ResourceResult<ResourceProjectionOutcome>> {
    return result(async () => {
      const context = snapshot(rawContext, contextSchema), ref = snapshot(rawRef, resourceRevisionRefSchema);
      await guard?.check();
      const content = await this.#systemVersion(context, ref);
      await guard?.check();
      const version = unwrapResource(await this.#deps.repository.readVersion(context, ref));
      const state = version?.recorded_state;
      if (!version || !sameResourceRevision(version.content.metadata.ref, ref) || !state || !sameResourceRevision(state.ref, ref) || state.status.lifecycle !== "live" || state.status.validation.state !== "passed" || !sameResourceRevision(state.status.validation.ref, ref)) throw new ResourceOwnerError("validation_failed", "Exact package source validation must pass before projection");
      if (!this.#policy.projectionRequired(content.body)) throw new ResourceOwnerError("unsupported_capability", "This package source does not require a projection");
      const outcome = snapshot(this.#policy.project ? await this.#policy.project(context, content,guard) : { ref, state: "pending", issues: ["Resource projection capability is not available"] }, projectionSchema);
      if (!sameResourceRevision(outcome.ref, ref)) throw new ResourceOwnerError("validation_failed", "Projection names another source revision");
      await guard?.check();
      return outcome;
    });
  }
  async #systemVersion(context: ResourceMutationContext, ref: ResourceRevisionRef): Promise<ResourceOwnedRevision<T>> {
    requireOwnerScope(context, ref.scope);
    if (context.actor !== "system") throw new ResourceOwnerError("scope_denied", "Package effects require the host's admitted system context");
    if (ref.kind !== this.#policy.kind || ref.scope.kind !== "global" || !this.#deps.isSystemId(ref.kind, ref.id)) throw new ResourceOwnerError("protected_resource", "Host package reconciliation cannot bypass custom resource mutations");
    const content = unwrapResource(await this.#deps.repository.readRevision(context, ref));
    if (!content) throw new ResourceOwnerError("not_found", "Exact package source revision is unavailable");
    const saved = snapshot(content, this.#schemas.revision) as ResourceOwnedRevision<T>;
    if (!sameResourceRevision(saved.metadata.ref, ref) || saved.metadata.origin !== "system") throw new ResourceOwnerError("validation_failed", "Package source identity does not match its owner");
    return saved;
  }
  async mutate(rawContext: ResourceMutationContext, rawIntent: unknown): Promise<ResourceResult<ResourceMutationOutcome>> {
    let committed = false;
    const outcome = await result<ResourceMutationOutcome>(async () => {
      const context = snapshot(rawContext, contextSchema);
      const intent = snapshot(rawIntent, this.intentSchema);
      this.#requireMutationScope(context, intent, true);
      const intentDigest = await this.#digest(intent);
      let admission = unwrapResource(await this.#deps.admissions.get(context, context.operation_id, intentDigest));
      if (!admission) {
        const command = await this.#prepare(context, intent);
        admission = unwrapResource(await this.#deps.admissions.admit(context, {
          intent_digest: intentDigest,
          reason: intent.reason,
          command
        }));
      }
      const receipt = unwrapResource(await this.#commit(context, admission));
      committed = true;
      if (admission.command.action !== "validate" && admission.command.action !== "rebuild_projection") return {
        receipt,
        settlement: "not_required"
      };
      return this.#settle(context, admission, receipt);
    });
    // Validation/projection may fail after the pending state is durably committed.
    // Its ordinary error code cannot prove that the original mutation had no effect.
    return committed && outcome.status === "error" && outcome.error.code !== "recovery_required"
      ? { status: "error", error: { ...outcome.error, code: "recovery_required", message: `Original commit requires settlement recovery (${outcome.error.code}): ${outcome.error.message}` } }
      : outcome;
  }
  /** Reads only already committed original outcomes; never admits or resumes effects. */
  lookupMutation(rawContext: ResourceMutationContext, rawIntent: unknown): Promise<ResourceResult<ResourceMutationOutcome | undefined>> {
    return result(async () => {
      const context = snapshot(rawContext, contextSchema), intent = snapshot(rawIntent, this.intentSchema);
      this.#requireMutationScope(context, intent);
      const admission = unwrapResource(await this.#deps.admissions.get(context, context.operation_id, await this.#digest(intent)));
      if (!admission) return undefined;
      const receipt = await this.#lookupReceipt(context, admission);
      if (!receipt) return undefined;
      if (admission.command.action !== "validate" && admission.command.action !== "rebuild_projection") return { receipt, settlement: "not_required" };
      const digest = await resourceSettlementDigest(this.#deps.digests, admission);
      const completion = unwrapResource(await this.#deps.admissions.get(context, `resource_operation_settle_${digest}`, digest));
      if (completion) {
        const completed = await this.#lookupReceipt(context, completion);
        if (completed) return { receipt, settlement: "settled", completion_receipt: completed };
      }
      // An unfinished settlement may complete concurrently; do not infer its terminal outcome from the current head.
      return undefined;
    });
  }
  #requireMutationScope(context: ResourceMutationContext, intent: z.infer<TypedResourceOwner<T>["intentSchema"]>, writing = false): void {
    const requireScope = writing ? requireOwnerWriteScope : requireOwnerScope;
    if (intent.action === "set_default") {
      requireScope(context, intent.change.slot.scope);
      if (intent.change.slot.kind !== this.#policy.kind) throw new ResourceOwnerError("validation_failed", "Default names another resource owner");
    } else {
      requireScope(context, intent.identity.scope);
      if (intent.identity.kind !== this.#policy.kind) throw new ResourceOwnerError("validation_failed", "Intent names another resource owner");
      if (this.#deps.isSystemId(intent.identity.kind, intent.identity.id)) throw new ResourceOwnerError("protected_resource", "System resources are read-only; clone to a new custom ID");
    }
  }
  async #lookupReceipt(context: ResourceAccessContext, admission: ResourceIntentAdmission<T>): Promise<ResourceCommitReceipt | undefined> {
    const lookup = await this.#deps.repository.lookupOperation(context, admission.operation_id, admission.command_digest);
    if (lookup.status === "conflict") throw new ResourceOwnerError("operation_conflict", "Original resource operation does not match its receipt");
    if (lookup.status !== "committed") return undefined;
    const receipt = snapshot(lookup.receipt, resourceCommitReceiptSchema);
    if (receipt.operation_id !== admission.operation_id || receipt.command_digest !== admission.command_digest) throw new ResourceOwnerError("operation_conflict", "Resource receipt names another original operation");
    return receipt;
  }
  async #digest(value: unknown): Promise<string> {
    return sha256Schema.parse(await this.#deps.digests.digest(value));
  }
  #commit(context: ResourceAccessContext, admission: ResourceIntentAdmission<T>) {
    return this.#deps.repository.commit({
      ...context,
      operation_id: admission.operation_id,
      command_digest: admission.command_digest,
      timestamp: admission.admitted_at
    }, admission.command);
  }
  async #prepare(context: ResourceMutationContext, intent: z.infer<TypedResourceOwner<T>["intentSchema"]>): Promise<ResourceOwnerCommit<T>> {
    if (intent.action === "set_default") return {
      schema_version: 1,
      action: "set_default",
      default_changes: [intent.change]
    };
    const current = unwrapResource(await this.#deps.repository.get(context, intent.identity));
    const creating = intent.action === "create" || intent.action === "clone";
    if (creating ? current !== undefined : current === undefined) throw new ResourceOwnerError(creating ? "revision_conflict" : "not_found", creating ? "Resource already exists" : "Resource was not found");
    if ("expected_revision" in intent && current!.content.metadata.ref.revision !== intent.expected_revision) throw new ResourceOwnerError("revision_conflict", "Resource content changed; read the current version");
    if ("expected_state_revision" in intent && intent.expected_state_revision !== undefined && current!.state.state_revision !== intent.expected_state_revision) throw new ResourceOwnerError("revision_conflict", "Resource state changed; read the current state");
    const changesContent = creating || intent.action === "update" || intent.action === "restore_content_version";
    if (changesContent) {
      if (current?.state.status.lifecycle === "trashed") throw new ResourceOwnerError("validation_failed", "Restore the identity before changing its content");
      const source = "source" in intent ? unwrapResource(await this.#deps.repository.readRevision(context, intent.source)) : undefined;
      if ("source" in intent && !source) throw new ResourceOwnerError("not_found", "Exact source version was not found");
      if (source && source.metadata.ref.scope.kind !== "global" && !sameResourceScope(source.metadata.ref.scope, intent.identity.scope)) throw new ResourceOwnerError("scope_denied", "A resource cannot copy another project's private source into its own scope");
      const fields = "fields" in intent ? intent.fields : source!.metadata;
      const inputBody = "body" in intent ? intent.body : source!.body;
      const prepared = await this.#policy.prepare(context, intent.identity, inputBody, source);
      const content: ResourceOwnedRevision<T> = {
        metadata: {
          schema_version: 1,
          ref: {
            ...intent.identity,
            revision: current ? current.content.metadata.ref.revision + 1 : 0,
            digest: "0".repeat(64)
          },
          name: fields.name,
          summary: fields.summary,
          applicability: fields.applicability,
          origin: current?.content.metadata.origin ?? context.actor,
          created_at: current?.content.metadata.created_at ?? context.timestamp,
          updated_at: context.timestamp,
          ...(intent.action === "clone" ? {
            derived_from: intent.source
          } : current?.content.metadata.derived_from ? {
            derived_from: current.content.metadata.derived_from
          } : {}),
          dependencies: [...prepared.dependencies],
          ...(prepared.classification ?? {})
        },
        body: prepared.body
      };
      const {
        digest: _digest,
        ...refFields
      } = content.metadata.ref;
      content.metadata.ref.digest = await this.#digest({
        metadata: {
          ...content.metadata,
          ref: refFields
        },
        body: content.body
      });
      const ref = content.metadata.ref;
      const state: ResourceOwnedState = {
        ref,
        state_revision: current ? current.state.state_revision + 1 : 0,
        status: {
          lifecycle: "live",
          requested_enabled: current?.state.status.requested_enabled ?? true,
          effective_ref: current?.state.status.effective_ref ?? null,
          validation: {
            state: "unverified",
            ref,
            issues: []
          },
          projection: {
            state: this.#policy.projectionRequired(content.body) ? "pending" : "not_required",
            ref,
            issues: []
          }
        }
      };
      return this.#schemas.commit.parse({
        schema_version: 1,
        action: intent.action === "restore_content_version" ? "update" : intent.action,
        primary: {
          kind: "content",
          expected_revision: current?.content.metadata.ref.revision ?? null,
          expected_state_revision: current?.state.state_revision ?? null,
          content,
          state
        },
        default_changes: []
      }) as ResourceOwnerCommit<T>;
    }
    const existing = current!;
    const status = structuredClone(existing.state.status);
    const ref = existing.state.ref;
    if (status.lifecycle === "trashed" && intent.action !== "restore" && intent.action !== "trash") throw new ResourceOwnerError("validation_failed", "Restore this resource before changing its availability");
    if (intent.action === "trash") {
      status.lifecycle = "trashed";
      status.requested_enabled = false;
      status.effective_ref = null;
    } else if (intent.action === "restore") {
      status.lifecycle = "live";
      status.requested_enabled = false;
      status.effective_ref = null;
    } else if (intent.action === "set_enabled") {
      status.requested_enabled = intent.enabled;
      status.effective_ref = intent.enabled
        ? unwrapResource(await this.#deps.repository.findUsableRevision(context, intent.identity, existing.state.state_revision)) ?? null
        : null;
    } else if (intent.action === "validate") {
      status.validation = {
        state: "pending",
        ref,
        issues: []
      };
      status.effective_ref = effective(status, ref);
    } else if (intent.action === "rebuild_projection") {
      if (!this.#policy.projectionRequired(existing.content.body)) throw new ResourceOwnerError("unsupported_capability", "This resource does not require a projection");
      if (status.validation.state !== "passed" || !sameResourceRevision(status.validation.ref, ref)) throw new ResourceOwnerError("validation_failed", "Validate this exact revision before building its projection");
      status.projection = {
        state: "pending",
        ref,
        issues: []
      };
      status.effective_ref = effective(status, ref);
    }
    return {
      schema_version: 1,
      action: intent.action as ResourceOwnerCommit<T>["action"],
      primary: {
        kind: "state",
        expected_revision: ref.revision,
        expected_state_revision: existing.state.state_revision,
        state: {
          ref,
          state_revision: existing.state.state_revision + 1,
          status
        }
      },
      default_changes: intent.action === "trash" ? intent.default_changes ?? [] : []
    };
  }
  async #settle(context: ResourceAccessContext, admission: ResourceIntentAdmission<T>, receipt: ResourceCommitReceipt): Promise<ResourceMutationOutcome> {
    const primary = admission.command.primary!;
    const pending = primary.state;
    const action = admission.command.action;
    const settleDigest = await resourceSettlementDigest(this.#deps.digests, admission);
    const settlementContext: ResourceMutationContext = {
      ...context,
      operation_id: `resource_operation_settle_${settleDigest}`,
      timestamp: admission.admitted_at
    };
    const prior = unwrapResource(await this.#deps.admissions.get(context, settlementContext.operation_id, settleDigest));
    if (prior) {
      const completed = await this.#commit(context, prior);
      if (completed.status === "error" && completed.error.code === "revision_conflict") return {
        receipt,
        settlement: "superseded"
      };
      return {
        receipt,
        settlement: "settled",
        completion_receipt: unwrapResource(completed)
      };
    }
    const current = unwrapResource(await this.#deps.repository.get(context, {
      id: pending.ref.id,
      kind: pending.ref.kind,
      scope: pending.ref.scope
    }));
    if (!current || !sameResourceRevision(current.state.ref, pending.ref) || current.state.state_revision !== pending.state_revision) return {
      receipt,
      settlement: "superseded"
    };
    const effectContext: ResourceMutationContext = {
      ...context,
      operation_id: admission.operation_id,
      timestamp: admission.admitted_at
    };
    const status = structuredClone(pending.status);
    if (action === "validate") {
      const checked = snapshot(await this.#policy.validate(effectContext, current.content), validationSchema);
      if (checked.in_flight) return {
        receipt,
        settlement: "pending"
      };
      status.validation = {
        state: checked.state,
        issues: checked.issues,
        ref: pending.ref
      };
    } else {
      if (!this.#policy.project) return {
        receipt,
        settlement: "pending"
      };
      const projected = snapshot(await this.#policy.project(effectContext, current.content), projectionSchema);
      if (!sameResourceRevision(projected.ref, pending.ref)) throw new ResourceOwnerError("validation_failed", "Projection receipt names another content revision");
      if (projected.state === "pending") return {
        receipt,
        settlement: "pending"
      };
      status.projection = projected;
    }
    status.effective_ref = effective(status, pending.ref);
    const command: ResourceOwnerCommit<T> = {
      schema_version: 1,
      action,
      primary: {
        kind: "state",
        expected_revision: pending.ref.revision,
        expected_state_revision: pending.state_revision,
        state: {
          ref: pending.ref,
          state_revision: pending.state_revision + 1,
          status
        }
      },
      default_changes: []
    };
    const settled = unwrapResource(await this.#deps.admissions.admit(settlementContext, {
      intent_digest: settleDigest,
      reason: "Record the exact resource validation or projection result",
      command
    }));
    const completion = await this.#commit(context, settled);
    if (completion.status === "error" && completion.error.code === "revision_conflict") return {
      receipt,
      settlement: "superseded"
    };
    return {
      receipt,
      settlement: "settled",
      completion_receipt: unwrapResource(completion)
    };
  }
}
