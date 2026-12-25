import { z } from "zod";
import { isCollaborationAddress, collaborationRoleSchema as role, collaborationProgressSchema, type CollaborationProgress } from "@onepix/domain";
import { isSecretBearingString, type CreationDecisionOptions, type CreationDecisionV2, type CreationTurnV2 } from "@onepix/agent-contracts";
import type { DesktopCreationEntry } from "./creation-entry.js";

type Role = CollaborationProgress["role"];
const tool = z.enum(["work.read", "script.read", "quality.read", "media.read", "research.read",
  "materials.read", "guidance.read", "diagnostics.read", "history.read"]);
type Tool = z.infer<typeof tool>;
interface Specialist { method: string; tools: Tool[]; skill?: string }
export const specialists:Record<Role,Specialist> = {
  editor: {method:"Review pacing and cuts. Compare existing takes before recommending a reshoot.", tools:["work.read","script.read","quality.read","media.read"]},
  continuity: {method:"Check character, wardrobe, prop, episode and scene continuity. Flag uncovered boundaries.", tools:["work.read","script.read","quality.read","media.read","history.read"]},
  sound: {method:"Compare dialogue, measured audio and caption timing. Flag potential sync problems without inferring lip sync.", tools:["work.read","script.read","quality.read","media.read"]},
  director: {skill:"film-directing",method:"Plan beats, blocking, motivation and transitions. Identify alternative staging.", tools:["work.read","script.read","guidance.read","media.read","history.read"]},
  cinematographer: {skill:"cinematography",method:"Check framing, light, lenses, movement and continuity of screen direction.", tools:["work.read","script.read","guidance.read","media.read","materials.read"]},
  screenwriter: {skill:"screenwriting",method:"Assess structure, motivation, dialogue, subtext and unresolved story beats.", tools:["work.read","script.read","guidance.read","history.read"]},
  art: {method:"Compare visual style, palette, costumes, props and reference material.", tools:["work.read","materials.read","guidance.read","media.read"]},
  researcher: {method:"Compare observed sources, their relevance, conflicts and gaps. Mark unverified claims.", tools:["work.read","research.read","guidance.read"]},
  librarian: {method:"Match catalogued assets to the brief. Compare alternatives and explain missing coverage.", tools:["work.read","materials.read","media.read","guidance.read"]},
  producer: {method:"Assess feasibility, dependencies, constraints, budget risks and sequencing.", tools:["work.read","history.read","materials.read","diagnostics.read"]},
  critic: {method:"Challenge unsupported assumptions, inspect quality evidence and prioritize corrections.", tools:["work.read","quality.read","media.read","script.read","research.read"]},
  diagnostician: {method:"Identify failed stages and evidence gaps. Propose safe recovery within existing permissions.", tools:["work.read","quality.read","diagnostics.read","history.read"]},
};
const question = collaborationProgressSchema.shape.task.refine(s=>!!s.trim() && !isSecretBearingString(s));
const unique = (items:unknown[]) => new Set(items).size===items.length;
export const teamInput = z.object({
  roles:z.array(role).min(1).max(5).refine(unique),
  question,
  assignments:z.array(z.object({
    role, task:question, tools:z.array(tool).min(1).max(6).refine(unique).optional(),
  }).strict()).min(1).max(5).optional(),
  cross_review:z.boolean().optional(),
  parallelism:z.number().int().min(1).max(3).optional(),
  reply_to:collaborationProgressSchema.shape.reply_to,
}).strict().refine(input=>
  (!input.cross_review || input.roles.length>=2) && (!input.reply_to || input.roles.length===1) &&
  unique(input.assignments?.map(a=>a.role)??[]) && (input.assignments??[]).every(a=>
    input.roles.includes(a.role) && (a.tools??[]).every(t=>specialists[a.role].tools.includes(t))),
  "Use distinct assigned roles with authorized reads. Peer review needs two roles and a reply addresses one.");

export type TeamFrame = {
  request:string;
  selections:import("@onepix/domain").TaskSourceSelections|undefined;
  pages:CreationDecisionOptions["applied_resources"];
  user:CreationTurnV2["current_user_request"];
  inputs:Pick<NonNullable<CreationTurnV2["execution_inputs"]>,"managed_resource_directory"|"project_decisions">;
  observations:CreationTurnV2["observations"];
  episodes:CreationTurnV2["series_episode_baselines"];
};

export function roleGuidance(who:Role, pages:TeamFrame["pages"]) {
  const skill=specialists[who].skill;
  if (!skill) return {};
  const method=pages?.filter(p=>!p.trial_id && p.ref.kind==="skill" && p.ref.id===skill)
    .map(p=>p.text).join("\n").slice(0,4096);
  return method && !isSecretBearingString(method) ? {skill,method} : {};
}

export function parseAddress(text:string) {
  const match=/^@(\w+)#([\w.:-]{1,128})\s+([\s\S]+)$/u.exec(text.trim());
  if (!match) return;
  const who=role.safeParse(match[1]);
  const parsed=teamInput.safeParse({roles:[match[1]],reply_to:match[2],question:match[3]?.trim()});
  if (parsed.success && who.success) return {role:who.data,reply_to:parsed.data.reply_to!,question:parsed.data.question};
}

export interface ThreadItem {
  role:Role; round:1|2; tools:string[]; action:string; revision:number; question:string; advice:string; reply_to?:string;
}
export function priorThread(items:ThreadItem[],who:Role,parent:string) {
  const result:ThreadItem[]=[];
  const visited=new Set<string>();
  while(parent && visited.size<4 && !visited.has(parent)){
    visited.add(parent);
    const earlier=items.filter(item=>item.role===who && item.action===parent);
    if(!earlier.length)break;
    result.unshift(...earlier);
    parent=earlier[0]!.reply_to??"";
  }
  return result;
}

// A follow-up is one explicitly addressed read. The host selects the existing
// command and returns its answer without two extra proposal model calls.
export async function addressedDecision(entry:DesktopCreationEntry,turn:CreationTurnV2):Promise<CreationDecisionV2> {
  const user=turn.current_user_request;
  if(!user || !isCollaborationAddress(user.text))throw Error("review_address_required");
  const address=parseAddress(user.text);
  const zh=turn.document.brief.language.startsWith("zh");
  const unavailable=zh?"无法追问该角色。请检查本任务中的协作记录和剩余预算。":"Check the specialist, the collaboration in this task and the remaining budget.";
  const answer=(message:string):CreationDecisionV2=>({schema_version:2,type:"reply",assistant_message:message,rolling_summary:message,planning_intent:"none"});
  if(!address)return answer(unavailable);
  let exists=false, asked=false, advice="";
  await entry.journal.visit(turn.task_session_id,event=>{
    const p=event.payload;
    if(p.type==="collaboration.progress" && p.progress.role===address.role && p.progress.status==="succeeded" && p.progress.advice){
      if(event.sequence<user.sequence && p.action_event_id===address.reply_to)exists=true;
      if(event.sequence>user.sequence && p.progress.reply_to===address.reply_to)advice=p.progress.advice??"";
    }
    if(event.sequence>user.sequence && p.type==="model.decision" && p.decision.type==="command" &&
      p.decision.tool.id==="creation.review.delegate")asked=true;
  });
  if(asked)return answer(advice || unavailable);
  const command=turn.tools.find(({tool})=>tool.id==="creation.review.delegate");
  if(!exists || !command || (turn.remaining_model_calls!==null && turn.remaining_model_calls<1) || turn.remaining_tool_calls===0)return answer(unavailable);
  return {schema_version:2,type:"command",tool:command.tool,
    input:{roles:[address.role],question:address.question,reply_to:address.reply_to},
    assistant_message:zh?"正在向指定角色追问。":"Following up with the selected specialist."};
}
