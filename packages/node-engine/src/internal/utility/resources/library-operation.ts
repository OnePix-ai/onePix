import {
  ResourceOwnerError, resourceSettlementDigest, unwrapResource,
  type ResourceIntentAdmission, type ResourceMutationContext,
} from "@onepix/application";
import { resourceCommitReceiptSchema } from "@onepix/domain";
import type { createDesktopCreationResourceSources } from "./sources.js";
import { importedKnowledgeId, knowledgeImportOperationId } from "./task-selection.js";

type Sources = Awaited<ReturnType<typeof createDesktopCreationResourceSources>>;

/** Query a caller's original save and any derived steps without resubmitting work or reading today's head. */
export async function readLibraryOperation(
  host: Sources, context: ResourceMutationContext, kind: "knowledge" | "skill", check: () => Promise<void>,
) {
  const { repository, admissions, digests } = host.ownerDependencies[kind];
  async function original(id: string) {
    await check();
    return unwrapResource<ResourceIntentAdmission<unknown> | undefined>(await admissions.readOriginal(context, id));
  }
  async function receipt(admission: ResourceIntentAdmission<unknown>) {
    await check();
    const lookup = await repository.lookupOperation(context, admission.operation_id, admission.command_digest);
    if (lookup.status === "conflict") throw new ResourceOwnerError("operation_conflict", "Operation receipt differs from admission");
    if (lookup.status !== "committed") return undefined;
    const value = resourceCommitReceiptSchema.parse(lookup.receipt);
    if (value.operation_id !== admission.operation_id || value.command_digest !== admission.command_digest) {
      throw new ResourceOwnerError("operation_conflict", "Mismatched receipt");
    }
    return value;
  }
  const id = context.operation_id;
  const direct = await original(id);
  const admission = direct ?? (kind === "knowledge" ? await original(knowledgeImportOperationId(id, "document")) : undefined);
  if (!admission) return { status: "absent" as const };
  const saved = await receipt(admission);
  if (!saved) return { status: "pending" as const };
  // A document commit alone does not prove that an import finished indexing.
  const imported = kind === "knowledge" && saved.action === "create" && saved.resource_ref?.id === importedKnowledgeId(id);
  const effect = imported ? await original(knowledgeImportOperationId(id, "document-project")) : admission;
  if (!effect || (imported && !await receipt(effect))) return { status: "pending" as const, receipt: saved };
  if (effect.command.action !== "validate" && effect.command.action !== "rebuild_projection") {
    return { status: "committed" as const, receipt: saved };
  }
  const digest = await resourceSettlementDigest(digests, effect);
  const settlement = await original("resource_operation_settle_" + digest);
  const completed = settlement && await receipt(settlement);
  return completed
    ? { status: "committed" as const, receipt: saved, completion_receipt: completed }
    : { status: "pending" as const, receipt: saved };
}
