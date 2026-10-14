import { createHash } from "node:crypto";
import { readdir } from "node:fs/promises";
import { z } from "zod";
import { ResourceOwnerError, resourceOwnerResult, snapshotResourceOwnerInput, systemResourceAvailabilitySchema, systemResourceBindingSchema, systemResourceContextSchema, systemSkillTrialProofSchema, resourceVersionValidationSchema, resourceProjectionOutcomeSchema, type ResourceMutationContext, type ResourceProjectionOutcome, type ResourceVersionValidation, type SystemResourceAvailability, type SystemResourceAvailabilityStore, type SystemResourceBinding, type SystemSkillTrialProof } from "@onepix/application";
import { getExistingAgentRecordNamespaceReference, canonicalAgentJson, readAgentRecord, recordFileName, withAgentRecordLease, writeAgentRecord } from "./agent-record-file.js";

const namespace = "system-resource-availability-v1";
const key = (binding: SystemResourceBinding) => createHash("sha256").update(canonicalAgentJson(binding)).digest("hex");
const same = (left: unknown, right: unknown) => canonicalAgentJson(left) === canonicalAgentJson(right);
const revisionSchema = z.number().int().safe().nonnegative();
/** Admission and CAS publication only. Leases never enclose model/index/render effects. */
export class FileSystemResourceAvailabilityStore implements SystemResourceAvailabilityStore {
  readonly #root: string;
  constructor(root: string) { this.#root = root; }
  get(rawBinding: SystemResourceBinding) {
    return resourceOwnerResult(() => this.#read(snapshotResourceOwnerInput(rawBinding, systemResourceBindingSchema)));
  }
  admit(rawBinding: SystemResourceBinding, rawContext: ResourceMutationContext) {
    return resourceOwnerResult(async () => {
      const binding = snapshotResourceOwnerInput(rawBinding, systemResourceBindingSchema), context = snapshotResourceOwnerInput(rawContext, systemResourceContextSchema);
      return withAgentRecordLease(this.#root, namespace, key(binding), async () => {
        const previous = await this.#read(binding);
        if (previous) {
          if (previous.context.operation_id !== context.operation_id) throw new ResourceOwnerError("operation_conflict", "Package availability must retain its original operation");
          return previous;
        }
        const admission = systemResourceAvailabilitySchema.parse({ schema_version: 1, binding, context, revision: 0, requested_enabled: true });
        await writeAgentRecord(this.#root, namespace, key(binding), admission);
        return admission;
      });
    });
  }
  validation(binding: SystemResourceBinding, expectedRevision: number, outcome: ResourceVersionValidation,guard?:import("@onepix/application").ResourceVersionEffectGuard) {
    return this.#settle(binding, expectedRevision, "validation", outcome, resourceVersionValidationSchema,guard);
  }
  projection(binding: SystemResourceBinding, expectedRevision: number, outcome: ResourceProjectionOutcome,guard?:import("@onepix/application").ResourceVersionEffectGuard) {
    return this.#settle(binding, expectedRevision, "projection", outcome, resourceProjectionOutcomeSchema,guard);
  }
  skillProof(rawBinding:SystemResourceBinding,rawRevision:number,rawProof:SystemSkillTrialProof){
    return resourceOwnerResult(async()=>{
      const binding=snapshotResourceOwnerInput(rawBinding,systemResourceBindingSchema),expected=snapshotResourceOwnerInput(rawRevision,revisionSchema),proof=snapshotResourceOwnerInput(rawProof,systemSkillTrialProofSchema);
      if(binding.ref.kind!=="skill"||!same(binding.ref,proof.candidate_ref))throw new ResourceOwnerError("validation_failed","Protected Skill proof names another exact source");
      return withAgentRecordLease(this.#root,namespace,key(binding),async()=>{
        const previous=await this.#read(binding);
        if(!previous)throw new ResourceOwnerError("recovery_required","Original package availability admission is missing");
        if(previous.skill_proof&&same(previous.skill_proof,proof))return previous;
        if(previous.validation&&previous.validation.validation.state!=="pending")throw new ResourceOwnerError("operation_conflict","Terminal package evidence cannot be replaced");
        if(previous.revision!==expected)throw new ResourceOwnerError("revision_conflict","Package availability evidence changed; read the original receipt");
        const next=snapshotResourceOwnerInput({...previous,revision:previous.revision+1,validation:{validation:{state:"passed",issues:[]},projection_required:false},skill_proof:proof},systemResourceAvailabilitySchema);
        await writeAgentRecord(this.#root,namespace,key(binding),next);return next;
      });
    });
  }
  #settle<T>(rawBinding: SystemResourceBinding, rawRevision: number, field: "validation" | "projection", rawOutcome: T, schema: z.ZodType<T>,guard?:import("@onepix/application").ResourceVersionEffectGuard) {
    return resourceOwnerResult(async () => {
      const binding = snapshotResourceOwnerInput(rawBinding, systemResourceBindingSchema), expected = snapshotResourceOwnerInput(rawRevision, revisionSchema), outcome = snapshotResourceOwnerInput(rawOutcome, schema);
      return withAgentRecordLease(this.#root, namespace, key(binding), async () => {
        const previous = await this.#read(binding);
        if (!previous) throw new ResourceOwnerError("recovery_required", "Original package availability admission is missing");
        const prior = previous[field];
        if (prior && same(prior, outcome)) return previous;
        if (previous.revision !== expected) throw new ResourceOwnerError("revision_conflict", "Package availability evidence changed; read the original receipt");
        const terminal = field === "validation" ? previous.validation && previous.validation.validation.state !== "pending" : previous.projection && previous.projection.state !== "pending";
        if (terminal) throw new ResourceOwnerError("operation_conflict", "Terminal package evidence cannot be replaced");
        const next = snapshotResourceOwnerInput({ ...previous, revision: previous.revision + 1, [field]: outcome }, systemResourceAvailabilitySchema);
        await writeAgentRecord(this.#root, namespace, key(binding), next,guard);
        return next;
      });
    });
  }
  async #read(binding: SystemResourceBinding): Promise<SystemResourceAvailability | undefined> {
    const id = key(binding), directory = await getExistingAgentRecordNamespaceReference(this.#root, namespace), name = recordFileName(id);
    if (directory === undefined) return undefined;
    if ((await readdir(directory.path)).some(entry => entry.startsWith(`${name}.`) && entry.endsWith(".bad"))) throw new ResourceOwnerError("recovery_required", "Package availability has quarantined evidence");
    const record = await readAgentRecord(this.#root, namespace, id, value => systemResourceAvailabilitySchema.parse(value), value => key(value.binding), directory.identity);
    if (record && !same(record.binding, binding)) throw new ResourceOwnerError("operation_conflict", "Package availability belongs to another exact source or policy");
    return record;
  }
}
