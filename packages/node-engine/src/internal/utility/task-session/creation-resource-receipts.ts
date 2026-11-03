import { z } from "zod";
import { resourceAuthorOutputSchema } from "../resources/resource-authoring.js";
import { assetAdoptionReceiptSchema, assetPublicationSchema, resourceActivityPayloadSchema, resourceIdentitySchema, resourceRevisionRefSchema, assetVersionRefSchema, sameResourceIdentity, sameResourceRevision, type ResourceActivity, type ResourceCommitReceipt, type TaskConversationEventV1 } from "@onepix/domain";
import { canonicalCreationValue } from "@onepix/application";
import { resourceMutationOutcomeSchema, resourceReadPageSchema, resourceToolResultSchema } from "@onepix/library-management";
import type { CreationJournalEventV2 } from "@onepix/agent-contracts";

const managementReceiptSchema = z.object({schema_version:z.literal(1),original_user_event_id:z.string().min(1).max(128),original_action_id:z.string().min(1).max(128),request_digest:z.string().regex(/^[a-f0-9]{64}$/u)}).strict();

type Payload = Extract<TaskConversationEventV1["payload"], { type: "resource.activity" }>;
const object = (value: unknown): Record<string, unknown> | undefined => value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
const same = (a: unknown, b: unknown) => canonicalCreationValue(a) === canonicalCreationValue(b);
function stateFields(receipt:ResourceCommitReceipt):Pick<ResourceActivity,"validation"|"projection"|"enabled"> {
 const result=receipt.result;
 return "live" in result?{validation:result.validation,projection:result.projection,enabled:result.enabled}:{};
}

/** Only an original command/action and its host observation may produce a resource card. */
export function projectCreationResourceReceipt(
  observation: CreationJournalEventV2,
  action: CreationJournalEventV2 | undefined,
  decision: CreationJournalEventV2 | undefined,
): Payload | undefined {
  const p = observation.payload, a = action?.payload, d = decision?.payload;
  if (!action || !decision || p.type !== "action.observation" || p.status !== "succeeded" || a?.type !== "action.intent" || d?.type !== "model.decision" || d.decision.type !== "command" ||
    p.action_event_id !== action?.event_id || a.decision_event_id !== decision?.event_id || p.operation_id !== a.operation_id ||
    observation.task_session_id !== action.task_session_id || observation.task_session_id !== decision.task_session_id ||
    action.sequence >= observation.sequence || decision.sequence >= action.sequence || p.continuation_id !== a.continuation_id || a.continuation_id !== d.continuation_id ||
    p.conversation_id !== a.conversation_id || a.conversation_id !== d.conversation_id) return;
  const command = d.decision.tool.id, input = object(d.decision.input), output = object(p.output);
  const fieldName=object(input?.fields)?.name;
  const name=typeof fieldName==="string"&&fieldName.length>0&&fieldName.length<=256?fieldName:undefined;
  const managementReceipt=managementReceiptSchema.safeParse(output?.management_receipt);
  const replayed=command.startsWith("assets.")&&managementReceipt.success&&managementReceipt.data.original_action_id!==p.action_event_id;
  const base = { operation_id: p.operation_id, command_id: command, applied: false,...(name?{name}:{}),...(replayed?{replayed:true}:{}) };
  const activities: ResourceActivity[] = [];
  const resourceBefore=resourceRevisionRefSchema.safeParse(input?.source ?? object(input?.target)?.ref);
  const assetBefore=assetVersionRefSchema.safeParse(input?.version);
  const before=resourceBefore.success?{previous:{kind:"resource" as const,ref:resourceBefore.data}}:assetBefore.success?{previous:{kind:"asset" as const,ref:assetBefore.data}}:{};
  if (/^resources\.(knowledge|memory|skill|style)\.mutate$/u.test(command)) {
    const parsed = resourceToolResultSchema(resourceMutationOutcomeSchema).safeParse(p.output);
    if (!parsed.success || parsed.data.status !== "ok") return;
    const { receipt, completion_receipt: completion } = parsed.data.value, ref = receipt.resource_ref;
    const identity = resourceIdentitySchema.safeParse(input?.identity);
    if (!input || !ref || !identity.success || !sameResourceIdentity(ref, identity.data) || command !== `resources.${ref.kind}.mutate` || receipt.action !== input.action && !(input.action === "restore_content_version" && receipt.action === "update")) return;
    if (completion && (!completion.resource_ref || !sameResourceRevision(ref, completion.resource_ref) || completion.catalog_revision < receipt.catalog_revision)) return;
    activities.push({ ...base, ...before, operation_id: receipt.operation_id, action: receipt.action as ResourceActivity["action"], reference: { kind: "resource", ref }, state: receipt.action === "trash" ? "archived" : receipt.action === "restore" ? "restored" : "saved", ...stateFields(completion ?? receipt) });
  } else if (command === "resources.author") {
    const authored = resourceAuthorOutputSchema.safeParse(p.output);
    if(!authored.success)return;
    const {receipt,completion_receipt:completion,structural_proof,structural_diagnostic}=authored.data,ref=receipt.resource_ref;
    if(!ref||input?.kind!==ref.kind||completion&&(!completion.resource_ref||!sameResourceRevision(ref,completion.resource_ref)||completion.catalog_revision<receipt.catalog_revision))return;
    if(structural_proof&&!sameResourceRevision(ref,structural_proof.ref))return;
    activities.push({...base,...before,operation_id:receipt.operation_id,action:receipt.action as ResourceActivity["action"],reference:{kind:"resource",ref},state:"saved",...stateFields(completion??receipt),...(structural_proof?{structural_validation:"passed" as const}:structural_diagnostic?{structural_validation:"failed" as const}:{}),evaluation:authored.data.readiness.evaluation});
  } else if (command === "resources.read") {
    const parsed = resourceToolResultSchema(resourceReadPageSchema).safeParse(p.output);
    if (!parsed.success || parsed.data.status !== "ok" || !same(input?.ref, parsed.data.value.ref)) return;
    activities.push({ ...base, action: "read", reference: { kind: "resource", ref: parsed.data.value.ref }, state: "read", coverage: parsed.data.value.next_offset === undefined && parsed.data.value.offset === 0 ? "complete" : "partial" });
  } else if (["assets.copy", "assets.edit", "assets.register", "assets.import", "assets.promote"].includes(command)) {
    const parsed = assetPublicationSchema.safeParse(output?.publication);
    if (!parsed.success || output?.status !== "published") return;
    const action = command === "assets.copy" ? "copy" : command === "assets.edit" ? "edit" : "create";
    activities.push({ ...base, ...before, operation_id: parsed.data.operation_id, action, reference: { kind: "asset", ref: parsed.data.version }, state: "saved" });
  } else if (command === "assets.adopt") {
    const { asset_package: _package, adopted_images:_images, ...receipt } = output ?? {};
    const parsed = assetAdoptionReceiptSchema.safeParse(receipt);
    if (!parsed.success || !same(input?.version, parsed.data.version)) return;
    activities.push({ ...base, ...before, operation_id: parsed.data.id, action: "adopt", reference: { kind: "asset", ref: parsed.data.version }, state: "applied", applied: true });
  } else if (["assets.archive", "assets.restore"].includes(command)) {
    if (!same(output?.version, input?.version) || output?.status !== (command === "assets.archive" ? "archived" : "restored")) return;
    const parsed = resourceActivityPayloadSchema.safeParse({ type: "resource.activity", activities: [{ ...base, action: command === "assets.archive" ? "archive" : "restore", reference: { kind: "asset", ref: output?.version }, state: output?.status }] });
    return parsed.success ? parsed.data : undefined;
  }
  if (!activities.length) return;
  const parsed = resourceActivityPayloadSchema.safeParse({ type: "resource.activity", activities });
  return parsed.success ? parsed.data : undefined;
}

/** A document proposal is applied only once the host recorded its matching commit. */
export function projectCreationResourceApplication(receipt: CreationJournalEventV2, action: CreationJournalEventV2 | undefined, decision: CreationJournalEventV2 | undefined): Payload | undefined {
  const p=receipt.payload,a=action?.payload,d=decision?.payload;
  if(!action||!decision||p.type!=="application.receipt"||a?.type!=="action.intent"||d?.type!=="model.decision"||d.decision.type!=="revise_document"||
    p.action_event_id!==action?.event_id||a.decision_event_id!==decision?.event_id||p.operation_id!==a.operation_id||
    receipt.task_session_id!==action.task_session_id||receipt.task_session_id!==decision.task_session_id||decision.sequence>=action.sequence||action.sequence>=receipt.sequence||
    p.continuation_id!==a.continuation_id||a.continuation_id!==d.continuation_id||p.conversation_id!==a.conversation_id||a.conversation_id!==d.conversation_id)return;
  const unique=new Map(d.decision.document.resource_bindings.map(binding=>[canonicalCreationValue(binding.ref),binding.ref]));
  if(!unique.size)return;
  return resourceActivityPayloadSchema.parse({type:"resource.activity",activities:[...unique.values()].slice(0,32).map(ref=>({operation_id:p.operation_id,command_id:"creation.document.apply",action:"apply",reference:{kind:"resource",ref},state:"applied",applied:true}))});
}
