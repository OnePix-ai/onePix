import {z} from 'zod';
import {resourceRefSchema} from '@onepix/domain';
import type {ProductionCapabilityPlanV1} from './production-capability-plan.js';
import {dramaVideoNodeId} from './drama-video-node.js';
import {canonicalCreationValue} from './canonical-value.js';
export const dramaVideoPrimaryRefusalSchema=z.object({call_id:z.string().regex(/^provider_[a-f0-9]{48}$/u),request_digest:z.string().regex(/^[a-f0-9]{64}$/u),result_ref:resourceRefSchema}).strict();
export const dramaVideoFallbackDecisionSchema=z.discriminatedUnion('reason',[
 z.object({schema_version:z.literal(1),reason:z.literal('primary-duration-out-of-range')}).strict(),
 z.object({schema_version:z.literal(1),reason:z.literal('model-endpoint-post-not-allowed'),primary:dramaVideoPrimaryRefusalSchema}).strict(),
]);
export type DramaVideoFallbackDecision=z.infer<typeof dramaVideoFallbackDecisionSchema>;
export type DramaVideoPrimaryOutcome={kind:'absent'|'recover-original'|'failed-unavailable'}|{kind:'eligible-refusal';primary:z.infer<typeof dramaVideoPrimaryRefusalSchema>};
type Node=ProductionCapabilityPlanV1['nodes'][number];
const same=(a:unknown,b:unknown)=>canonicalCreationValue(a)===canonicalCreationValue(b);
export function assertDramaVideoCandidatePair(primary:Node,fallback:Node,shotId:string){
 const a=primary.requirement,b=fallback.requirement,ar=primary.descriptor.routes.find(row=>row.id===primary.route_id),br=fallback.descriptor.routes.find(row=>row.id===fallback.route_id),ports=['first_frame','driving_audio_left','driving_audio_right'];
 if(a.id!==dramaVideoNodeId(shotId,'base')||b.id!==dramaVideoNodeId(shotId,'fallback')||a.selection.provider_id!=='wavespeed'||b.selection.provider_id!=='wavespeed'||a.selection.profile_id!==b.selection.profile_id||a.selection.model_id!=='wavespeed-ai/longcat-avatar-1.5/multi'||b.selection.model_id!=='wavespeed-ai/infinitetalk/multi'||a.selection.workflow_id||b.selection.workflow_id||!a.lip_sync||!b.lip_sync||!same(a.driven_instances,b.driven_instances)||a.driven_instances?.length!==2||!same(a.output_size,b.output_size)||!same(a.subjects,b.subjects)||!same(primary.descriptor.adapter,{id:'wavespeed-avatar',version:'1.0.0'})||!same(primary.descriptor.adapter,fallback.descriptor.adapter)||primary.descriptor.model_id!==a.selection.model_id||fallback.descriptor.model_id!==b.selection.model_id||!same(primary.descriptor.model_version,fallback.descriptor.model_version)||[ar,br].some(route=>!route||route.lip_sync!=='first-frame-dual-driving-audio'||route.duration_parameter!=='duration_seconds'||!route.duration_seconds.length||route.inputs.length!==3||ports.some(role=>!route.inputs.some(port=>port.role===role&&port.min===1&&port.max===1))))throw Error('drama_video_fallback_pair_invalid');
}
export function selectDramaVideoCandidate(primary:Node,fallback:Node|undefined,shot:{shot_id:string;duration_frames:number},fps:{numerator:number;denominator:number},refusal?:z.infer<typeof dramaVideoPrimaryRefusalSchema>){
 if(fallback)assertDramaVideoCandidatePair(primary,fallback,shot.shot_id);
 if(!Number.isSafeInteger(shot.duration_frames)||shot.duration_frames<1||shot.duration_frames>3600)throw Error('drama_video_duration_mapping_unavailable');
 const duration=(node:Node)=>{const route=node.descriptor.routes.find(row=>row.id===node.route_id);if(!route?.duration_parameter||!route.duration_seconds.length||node.requirement.selection.workflow_id)throw Error('drama_video_duration_mapping_unavailable');return route.duration_seconds.filter(seconds=>BigInt(seconds)*BigInt(fps.numerator)>=BigInt(shot.duration_frames)*BigInt(fps.denominator)).sort((a,b)=>a-b)[0];};
 const first=duration(primary);
 if(first&&!refusal)return{node:primary,call_role:'base' as const,duration_seconds:first};
 const second=fallback&&duration(fallback);if(!fallback||!second)throw Error('drama_video_duration_mapping_unavailable');
 const decision:DramaVideoFallbackDecision=refusal?{schema_version:1,reason:'model-endpoint-post-not-allowed',primary:dramaVideoPrimaryRefusalSchema.parse(refusal)}:{schema_version:1,reason:'primary-duration-out-of-range'};
 return{node:fallback,call_role:'fallback' as const,duration_seconds:second,decision};
}
