import { createHash } from "node:crypto";
import { sameResourceScope, creationManagementDirectText, resourceManagementKindPatterns as kinds, resourceManagementActionPatterns as actions, type ResourceScope } from "@onepix/domain";
import type { ResourceAccessContext } from "@onepix/application";
import type { CreationJournalEventV2 } from "@onepix/agent-contracts";

/** Host-projected original user bytes. This record is never accepted in a command schema. */
export interface CreationManagementEvidence {
  readonly task_session_id: string;
  readonly event_id: string;
  readonly sequence: number;
  readonly message: string;
  readonly digest: string;
  readonly scope: ResourceScope;
}
export interface CreationManagementRequest {
  readonly kind: "style" | "knowledge" | "memory" | "skill" | "asset";
  readonly action: string;
  readonly enabled?: boolean|undefined;
  readonly default_mode?: "set"|"clear"|undefined;
  readonly scope: ResourceScope;
  readonly target?: { readonly id: string; readonly name?: string|undefined; readonly name_ambiguous?:boolean|undefined }|undefined;
}
export interface CreationManagementExecution {
  readonly task_session_id: string;
  readonly access: ResourceAccessContext;
  readonly management_evidence?: CreationManagementEvidence | undefined;
}
export class CreationManagementIntentError extends Error {}
const hash = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");
/** Caller must supply the authenticated journal projection, bounded before the original model request. */
export function creationManagementEvidence(task: string, scope: ResourceScope, events: readonly CreationJournalEventV2[], beforeSequence: number): CreationManagementEvidence | undefined {
  const event = [...events].reverse().find(event => event.sequence < beforeSequence && event.payload.type === "user.message");
  if (!event || event.payload.type !== "user.message") return undefined;
  return Object.freeze({ task_session_id: task, event_id: event.event_id, sequence: event.sequence, message: event.payload.text, digest: hash(event.payload.text), scope: Object.freeze({ ...scope }) });
}
export { hasCreationManagementIntent } from "@onepix/domain";
function directText(message: string): string {
  const text=creationManagementDirectText(message);
  if(text===undefined)throw new CreationManagementIntentError("creation_management_direct_intent_required");
  return text;
}
/** Bind each kind/action to an original directive clause, not a later passive noun or destination. */
function authorizedClauses(message:string,request:CreationManagementRequest):string[]{
 const clauses=message.replace(/\bid\s*[:=]\s*/giu,"id ").replace(/编号\s*[：:]\s*/gu,"编号 ").split(/[：:]/u)[0]!.split(/[,，;；。\r\n]|\.\s+|\band\s+(?=copy\b|clone\b|edit\b|rename\b|update\b|change\b|archive\b|delete\b|trash\b|restore\b|unarchive\b|import\b|promote\b|publish\b|rebind\b)|并(?:且)?(?=修改|更新|删除|归档|恢复|复制|克隆)/iu);
 let priorKinds:string[]=[],priorActions:string[]=[];
 const accepted:string[]=[];
 for(const clause of clauses){
  const direct=creationManagementDirectText(clause);if(direct===undefined)continue;
  const explicitKinds=Object.entries(kinds).filter(([,pattern])=>pattern.test(direct)).map(([kind])=>kind);
  const matches=Object.entries(actions).flatMap(([action,pattern])=>{const match=pattern.exec(direct);return match?[{action,index:match.index}]:[];});
  const first=Math.min(...matches.map(match=>match.index));
  let active=matches.filter(match=>match.index===first).map(match=>match.action);
  if(active.includes("set_default"))active=["set_default"];
  if(!active.length){
   // A save list may name several resource kinds under one initial save verb.
   if(!request.target&&request.action==="create"&&priorActions.includes("create")&&explicitKinds.length)active=["create"];
   else continue;
  }
  const subjects=explicitKinds.length?explicitKinds:priorKinds;
  // Targeted compound objects require separate directives; do not combine one kind with another object ID.
  if(active.includes(request.action)&&subjects.includes(request.kind)&&(!request.target||subjects.length===1))accepted.push(clause);
  priorActions=active;priorKinds=subjects;
 }
 return accepted;
}
export function requireCreationManagementIntent(execution: CreationManagementExecution, request: CreationManagementRequest): CreationManagementEvidence {
  const evidence = execution.management_evidence;
  if (!evidence || evidence.task_session_id !== execution.task_session_id || evidence.digest !== hash(evidence.message) || !sameResourceScope(evidence.scope, execution.access.task_scope)) throw new CreationManagementIntentError("creation_management_original_evidence_required");
  const text = directText(evidence.message);
  let clauses=authorizedClauses(evidence.message,request);
  if (!kinds[request.kind].test(text) || !clauses.length) throw new CreationManagementIntentError("creation_management_action_not_authorized");
  if(request.action==="set_enabled"){
    clauses=clauses.filter(clause=>{const verb=/启用|禁用|\b(?:enable|disable)\b/iu.exec(creationManagementDirectText(clause)??"")?.[0]?.toLowerCase();return request.enabled===true?verb==="启用"||verb==="enable":request.enabled===false?verb==="禁用"||verb==="disable":false;});
    if(!clauses.length)throw new CreationManagementIntentError("creation_management_direction_not_authorized");
  }
  if(request.action==="set_default"){
    const clear=/清除.{0,32}默认|(?:取消|移除)默认|不设默认|\b(?:clear|remove)\b.{0,128}\bdefault\b/iu;
    clauses=clauses.filter(clause=>{const direct=creationManagementDirectText(clause)??"",clearMatch=clear.exec(direct),verb=actions.set_default?.exec(direct),isClear=!!clearMatch&&clearMatch.index===verb?.index;return request.default_mode==="clear"?isClear:request.default_mode==="set"?!!request.target&&!isClear:false;});
    if(!clauses.length)throw new CreationManagementIntentError("creation_management_direction_not_authorized");
  }
  if (request.target) {
    clauses=clauses.filter(clause=>{
      const sourceClause=["copy","clone","update","edit"].includes(request.action)?clause.split(/\bas\b/iu)[0]!:clause;
      const subject=sourceClause.split(/(?:改名为|重命名为|改成|改为|更新为|替换为|复制为|克隆为|命名为|\b(?:to|into)\b|[：:])/iu)[0]!;
      const target=request.target!;
      if(target.name_ambiguous&&target.name?.toLocaleLowerCase()===target.id.toLocaleLowerCase()){const escaped=target.id.replace(/[.*+?^${}()|[\]\\]/gu,"\\$&");return new RegExp(`(?:\\bid\\s*[:=]?\\s+|编号\\s*[:：]?\\s*)${escaped}(?![\\p{L}\\p{N}_])`,"iu").test(subject);}
      return [target.id,...(target.name_ambiguous?[]:[target.name])].filter((value):value is string=>!!value).some(value=>{
        const escaped=value.replace(/[.*+?^${}()|[\]\\]/gu,"\\$&");
        return new RegExp(`(?<![\\p{L}\\p{N}_])${escaped}(?![\\p{L}\\p{N}_])`,"iu").test(subject)||/[^\x00-\x7f]/u.test(value)&&subject.includes(value);
      });
    });
    if (!clauses.length) throw new CreationManagementIntentError("creation_management_target_not_identified");
  }
  if (request.scope.kind === "global") {
    if (!execution.access.allow_global || execution.access.allow_global_write !== true) throw new CreationManagementIntentError("creation_management_global_write_denied");
  } else if (!sameResourceScope(request.scope, execution.access.task_scope)) throw new CreationManagementIntentError("creation_management_scope_denied");
  // Scope must come from the same directive that identified the target and action.
  // For copies/clones it is the destination scope; a global source grants no global write.
  const scoped=clauses.some(clause=>{
    let direct=creationManagementDirectText(clause)??"";
    if(request.action==="copy"||request.action==="clone"){
      const destination=/(?:\b(?:to|into)\b|到|至)/iu.exec(direct);
      direct=destination?direct.slice(destination.index+destination[0].length):"";
    }
    const global=/全局|\bglobal\b/iu.test(direct),project=/项目|\bproject\b/iu.test(direct);
    if(global&&project)return false; // Ambiguous destination/object scope is never inferred by the model.
    const requested=global?"global":project?"project":evidence.scope.kind;
    return request.scope.kind===requested;
  });
  if(!scoped)throw new CreationManagementIntentError("creation_management_scope_not_requested");
  return evidence;
}
/** Stable across new model actions for the same original human request; payload changes must conflict. */
export function creationManagementOperation(evidence: CreationManagementEvidence, slot: unknown): string {
  return `resource_operation_${hash(JSON.stringify(["creation-management-v1", evidence.task_session_id, evidence.event_id, evidence.digest, slot]))}`;
}
