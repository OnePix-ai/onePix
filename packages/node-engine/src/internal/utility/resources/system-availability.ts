import { createHash } from "node:crypto";
import { resourceRevisionRefSchema, resourceStateSchema, sameResourceRevision, sha256Schema, type ResourceIdentity, type ResourceRevisionRef, type ResourceState } from "@onepix/domain";
import { ResourceOwnerError, resourceOwnerResult, requireOwnerScope, snapshotResourceAccessContext, snapshotResourceOwnerInput, unwrapResource, type ResourceAccessContext, type ResourceOwnedCurrent, type ResourceResult, type SystemResourceAvailability, type SystemResourceAvailabilityStore, type SystemResourceBinding, type SystemResourceVersionEffects } from "@onepix/application";
import { canonicalAgentJson } from "../../../../../persistence/src/agent-record-file.js";

type Kind = ResourceIdentity["kind"];
interface ReadOptions {
  readonly store: Pick<SystemResourceAvailabilityStore, "get">;
  readonly source: { isSystemId(kind: Kind, id: string): boolean };
  readonly policyKeys: Partial<Record<Kind, string>>;
}
interface Options extends ReadOptions {
  readonly store: SystemResourceAvailabilityStore;
  readonly source: { isSystemId(kind: Kind, id: string): boolean; read(ref: ResourceRevisionRef): Promise<ResourceOwnedCurrent<unknown> | undefined> };
  readonly owners: Partial<Record<Kind, SystemResourceVersionEffects>>;
  readonly clock: () => string;
}
/** Observes existing readiness without any evaluation, renderer or admission dependency. */
export class DesktopSystemResourceAvailabilityReader {
  readonly #options: ReadOptions;
  constructor(options: ReadOptions) {
    this.#options = { ...options, policyKeys: Object.fromEntries(Object.entries(options.policyKeys).map(([kind, value]) => [kind, sha256Schema.parse(value)])) };
  }
  async read(rawRef: ResourceRevisionRef): Promise<ResourceState | undefined> {
    const ref = snapshotResourceOwnerInput(rawRef, resourceRevisionRefSchema), binding = this.binding(ref);
    if (!binding) return undefined;
    const receipt = unwrapResource(await this.#options.store.get(binding));
    if (!receipt) return undefined;
    const validation = receipt.validation?.validation;
    const projection = receipt.validation?.projection_required === false ? { ref, state: "not_required" as const, issues: [] } : receipt.projection ?? { ref, state: "pending" as const, issues: [] };
    return resourceStateSchema.parse({ ref, state_revision: receipt.revision + 1, status: {
      lifecycle: "live", requested_enabled: receipt.requested_enabled,
      effective_ref: validation?.state === "passed" && (projection.state === "ready" || projection.state === "not_required") ? ref : null,
      validation: { ref, state: validation?.state ?? "unverified", issues: validation?.issues ?? [] }, projection,
    } });
  }
  protected binding(ref: ResourceRevisionRef): SystemResourceBinding | undefined {
    const policy = this.#options.policyKeys[ref.kind];
    return ref.scope.kind === "global" && policy && this.#options.source.isSystemId(ref.kind, ref.id) ? { ref, policy_key: policy } : undefined;
  }
}

/** Explicit on-demand host reconciliation; inherited reads never trigger owner effects. */
export class DesktopSystemResourceAvailability extends DesktopSystemResourceAvailabilityReader {
  readonly #options: Options;
  constructor(options: Options) {
    super(options);
    this.#options = { ...options, owners: { ...options.owners } };
  }
  ensure(rawAccess: ResourceAccessContext, rawRef: ResourceRevisionRef, preparation?: { readonly beforeEffects: (original: SystemResourceAvailability) => Promise<void>;readonly guard?:import("@onepix/application").ResourceVersionEffectGuard }): Promise<ResourceResult<SystemResourceAvailability>> {
    return resourceOwnerResult(async () => {
      const access = snapshotResourceAccessContext(rawAccess), ref = snapshotResourceOwnerInput(rawRef, resourceRevisionRefSchema);
      requireOwnerScope(access, ref.scope);
      if(ref.kind==="skill")throw new ResourceOwnerError("unsupported_capability","Protected methods require completed original creator trial proof");
      if (!this.#options.source.isSystemId(ref.kind, ref.id)) throw new ResourceOwnerError("protected_resource", "Custom resources must use their owning mutation workflow");
      const binding = this.binding(ref), owner = this.#options.owners[ref.kind];
      if (!binding || !owner) throw new ResourceOwnerError("unsupported_capability", "Package validation policy is not available for this resource kind");
      const source = await this.#options.source.read(ref);
      if (!source || source.content.metadata.origin !== "system" || !sameResourceRevision(source.content.metadata.ref, ref)) throw new ResourceOwnerError("not_found", "Exact package source revision is unavailable");
      let receipt = unwrapResource(await this.#options.store.get(binding));
      if (!receipt) {
        const digest = createHash("sha256").update(canonicalAgentJson(binding)).digest("hex");
        receipt = unwrapResource(await this.#options.store.admit(binding, { actor: "system", task_scope: { kind: "global" }, allow_global: true, operation_id: `resource_operation_${digest}`, timestamp: this.#options.clock() }));
      }
      await preparation?.beforeEffects(receipt);
      if (!receipt.validation || receipt.validation.validation.state === "pending") {
        await preparation?.guard?.check();
        const validated = unwrapResource(await owner.validateVersion(receipt.context, ref,preparation?.guard));
        await preparation?.guard?.check();
        receipt = await this.#published(binding, await this.#options.store.validation(binding, receipt.revision, validated,preparation?.guard));
      }
      if (receipt.validation?.validation.state === "passed" && receipt.validation.projection_required && (!receipt.projection || receipt.projection.state === "pending")) {
        await preparation?.guard?.check();
        const projected = unwrapResource(await owner.projectVersion(receipt.context, ref,preparation?.guard));
        await preparation?.guard?.check();
        receipt = await this.#published(binding, await this.#options.store.projection(binding, receipt.revision, projected,preparation?.guard));
      }
      return receipt;
    });
  }
  async #published(binding: SystemResourceBinding, result: ResourceResult<SystemResourceAvailability>): Promise<SystemResourceAvailability> {
    if (result.status === "ok") return result.value;
    if (result.error.code !== "revision_conflict") return unwrapResource(result);
    const original = unwrapResource(await this.#options.store.get(binding));
    if (!original) throw new ResourceOwnerError("recovery_required", "Original package availability receipt is missing after publication conflict");
    return original;
  }
}
