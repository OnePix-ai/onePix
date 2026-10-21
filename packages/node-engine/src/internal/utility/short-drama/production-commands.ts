import {z} from "zod";
import type {AgentCommandDefinition} from "@onepix/agent-execution";
import {taskSessionIdSchema} from "@onepix/domain";
import type {CreationResourceExecutionBinding} from "../task-session/creation-runner-factory.js";
import type {NativeProductionAssessments} from "./assessments.js";
const input=z.object({cursor:taskSessionIdSchema.optional()}).strict();
export function createCreatorProductionCommands(options:{binding:CreationResourceExecutionBinding;assessments:Pick<NativeProductionAssessments,"discover">}):readonly AgentCommandDefinition<unknown,unknown>[] {return[{id:"creation.production.samples",version:"1.0.0",description:"Find current genuinely user-accepted standalone two-role, one-scene, three-shot pilots in this project. Use the returned original acceptance locator for series production. Model observations and imported claims cannot create acceptance. Results are bounded; continue with next_cursor.",sideEffect:"local-read",approval:"never",idempotency:"safe",inputSchema:input,outputSchema:z.json(),execute:async(raw,context)=>{const value=input.parse(raw),owned=await options.binding.resolve(context,"execute");await owned.revalidate();const result=await options.assessments.discover(owned.task_session_id,value.cursor,context.signal);await owned.revalidate();return result;}}];}
