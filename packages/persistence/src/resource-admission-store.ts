import { readdir } from "node:fs/promises";
import { z } from "zod";
import { createResourceIntentAdmissionSchema, type ResourceAccessContext, type ResourceIntentAdmission, type ResourceIntentAdmissionInput, type ResourceIntentAdmissionStore, type ResourceMutationContext, type ResourceOwnerCommit } from "@onepix/application";
import { isoDateTimeSchema, resourceKindSchema, resourceOperationIdSchema, sameResourceScope, sha256Schema, type ResourceIdentity } from "@onepix/domain";
import { ensureTaskDirectory, ensureTasksRoot, getExistingTaskDirectory, getExistingTasksRoot, readCreateOnlyAtomicJson, writeAtomicCanonicalJsonIfAbsent, type TaskDirectoryReference } from "./atomic-json.js";
import { recordFileName } from "./agent-record-file.js";
import { ResourceStoreFailure, requireResourceScope, requireResourceWriteScope, resourceAccess, resourceAccessContextSchema, resourceHash, resourceResult, resourceSnapshotInput } from "./resource-commit-store.js";
import { resourceOwnerCommandDigest } from "./resource-owner-store.js";
const mutationContextSchema = resourceAccessContextSchema.extend({
  operation_id: resourceOperationIdSchema,
  timestamp: isoDateTimeSchema
}).strict();
export interface FileResourceIntentAdmissionStoreOptions<T> {
  readonly root: string;
  readonly kind: ResourceIdentity["kind"];
  readonly body: z.ZodType<T>;
  readonly isSystemId: (kind: ResourceIdentity["kind"], id: string) => boolean;
}
export class FileResourceIntentAdmissionStore<T> implements ResourceIntentAdmissionStore<T> {
  readonly #options: FileResourceIntentAdmissionStoreOptions<T>;
  readonly #schema: ReturnType<typeof createResourceIntentAdmissionSchema<T>>;
  constructor(options: FileResourceIntentAdmissionStoreOptions<T>) {
    this.#options = {
      ...options,
      kind: resourceKindSchema.parse(options.kind)
    };
    this.#schema = createResourceIntentAdmissionSchema(options.body);
  }
  /** Host recovery reads immutable intent evidence; it does not authorize or commit effects. */
  readOriginal(rawContext: ResourceAccessContext, rawId: string) {
    return resourceResult(async () => {
      const context = resourceAccess(rawContext);
      const id = resourceSnapshotInput(rawId, resourceOperationIdSchema);
      const directory = await this.#existingDirectory();
      const stored = directory === undefined ? undefined : await this.#read(directory, id);
      if (!stored) return undefined;
      this.#binding(context, stored, stored.intent_digest);
      this.#scope(context, stored.command, false);
      return stored;
    });
  }
  get(rawContext: ResourceAccessContext, rawId: string, rawDigest: string) {
    return resourceResult(async () => {
      const context = resourceAccess(rawContext);
      const id = resourceSnapshotInput(rawId, resourceOperationIdSchema);
      const digest = resourceSnapshotInput(rawDigest, sha256Schema);
      const directory = await this.#existingDirectory();
      const stored = directory === undefined ? undefined : await this.#read(directory, id);
      if (!stored) return undefined;
      this.#binding(context, stored, digest);
      this.#scope(context, stored.command, false);
      return stored;
    });
  }
  admit(rawContext: ResourceMutationContext, rawInput: ResourceIntentAdmissionInput<T>) {
    return resourceResult(async () => {
      const context = resourceSnapshotInput(rawContext, mutationContextSchema);
      const input = resourceSnapshotInput(rawInput, this.#schema.pick({
        intent_digest: true,
        reason: true,
        command: true
      }));
      this.#scope(context, input.command, true);
      const admission = this.#schema.parse({
        schema_version: 1,
        operation_id: context.operation_id,
        actor: context.actor,
        task_scope: context.task_scope,
        intent_digest: input.intent_digest,
        reason: input.reason,
        command_digest: resourceOwnerCommandDigest(input.command, context),
        command: input.command,
        admitted_at: context.timestamp
      }) as ResourceIntentAdmission<T>;
      const directory = await this.#directory();
      let stored = await this.#read(directory, context.operation_id);
      if (!stored) {
        const result = await writeAtomicCanonicalJsonIfAbsent(directory.path, recordFileName(context.operation_id), {
          admission,
          digest: resourceHash(admission)
        }, directory.identity);
        stored = result.status === "created" ? admission : await this.#read(directory, context.operation_id);
      }
      if (!stored) throw new ResourceStoreFailure("recovery_required", "Resource intent admission could not be recovered");
      this.#binding(context, stored, input.intent_digest);
      if (stored.reason !== input.reason) throw new ResourceStoreFailure("operation_conflict", "Resource operation reason changed");
      this.#scope(context, stored.command, true);
      return stored;
    });
  }
  #binding(context: ResourceAccessContext, admission: ResourceIntentAdmission<T>, digest: string) {
    if (admission.intent_digest !== digest || admission.actor !== context.actor || !sameResourceScope(admission.task_scope, context.task_scope)) throw new ResourceStoreFailure("operation_conflict", "Resource operation belongs to another intent or caller");
  }
  #scope(context: ResourceAccessContext, command: ResourceOwnerCommit<T>, writing: boolean) {
    const primary = command.primary;
    if (primary) {
      const ref = primary.state.ref;
      (writing ? requireResourceWriteScope : requireResourceScope)(context, ref.scope);
      if (ref.kind !== this.#options.kind) throw new ResourceStoreFailure("validation_failed", "Resource intent names another owner kind");
      if (writing && this.#options.isSystemId(ref.kind, ref.id)) throw new ResourceStoreFailure("protected_resource", "System resources are read-only");
      if (primary.kind === "content") {
        for (const dependency of primary.content.metadata.dependencies) requireResourceScope(context, dependency.scope);
        if (primary.content.metadata.derived_from) requireResourceScope(context, primary.content.metadata.derived_from.scope);
      }
    }
    for (const change of command.default_changes) {
      (writing ? requireResourceWriteScope : requireResourceScope)(context, change.slot.scope);
      if (change.slot.kind !== this.#options.kind) throw new ResourceStoreFailure("validation_failed", "Default change names another owner kind");
      if (change.target) requireResourceScope(context, change.target.scope);
    }
  }
  async #directory() {
    const root = await ensureTasksRoot(this.#options.root);
    return ensureTaskDirectory(root.path, `resource-${this.#options.kind}-intents-v1`, root);
  }
  async #existingDirectory() {
    const root = await getExistingTasksRoot(this.#options.root);
    return root === undefined ? undefined : getExistingTaskDirectory(root.path, `resource-${this.#options.kind}-intents-v1`, root);
  }
  async #read(directory: TaskDirectoryReference, id: string): Promise<ResourceIntentAdmission<T> | undefined> {
    const name = recordFileName(id);
    if ((await readdir(directory.path)).some(entry => entry.startsWith(`${name}.`) && entry.endsWith(".bad"))) throw new ResourceStoreFailure("recovery_required", "Resource intent has quarantined evidence");
    return readCreateOnlyAtomicJson(directory.path, name, raw => {
      const record = z.object({
        admission: this.#schema,
        digest: sha256Schema
      }).strict().parse(raw);
      const admission = record.admission as ResourceIntentAdmission<T>;
      if (admission.operation_id !== id || resourceHash(admission) !== record.digest || resourceOwnerCommandDigest(admission.command, admission) !== admission.command_digest) throw new ResourceStoreFailure("recovery_required", "Resource intent evidence does not match its command");
      return admission;
    }, directory.identity);
  }
}
