import {z} from "zod";
import {canonicalCreationValue,ResourceOwnerError,requireOwnerScope,snapshotResourceAccessContext,snapshotResourceOwnerInput,unwrapResource,type ResourceAccessContext} from "@onepix/application";
import {resourceRevisionRefSchema,sameResourceRevision,sameResourceScope,type ResourceRevisionRef} from "@onepix/domain";
import {compiledSkillBundleV2Schema} from "@onepix/skills";
import type {SkillEffectiveSource,SkillResourceOwner} from "./skill-owner.js";
const refSchema=resourceRevisionRefSchema.refine(ref=>ref.kind==="skill");
const fail=(message:string):never=>{throw new ResourceOwnerError("validation_failed",message);};
const identity=(source:SkillEffectiveSource)=>canonicalCreationValue({ref:source.ref,resource_dependencies:source.resource_dependencies,bundle_digest:source.bundle.bundle_digest});
/** Shared exact traversal; execution callers add grant checks to the read callback. */
export async function readSkillSourceClosure(rawContext:ResourceAccessContext,rawRefs:readonly ResourceRevisionRef[],read:(ref:ResourceRevisionRef)=>Promise<SkillEffectiveSource|undefined>):Promise<readonly SkillEffectiveSource[]>{
 const context=snapshotResourceAccessContext(rawContext),refs=snapshotResourceOwnerInput(rawRefs,z.array(refSchema).max(128));
 const sources=new Map<string,{source:SkillEffectiveSource;height:number}>(),active=new Set<string>(),identities=new Map<string,string>();
 const exact=async(ref:ResourceRevisionRef)=>{
  requireOwnerScope(context,ref.scope);
  const raw=await read(structuredClone(ref));if(!raw)return fail("An exact Skill dependency is no longer live and effective");
  const source:SkillEffectiveSource={ref:snapshotResourceOwnerInput(raw.ref,refSchema),resource_dependencies:snapshotResourceOwnerInput(raw.resource_dependencies,z.array(refSchema).max(64)),bundle:raw.bundle};
  compiledSkillBundleV2Schema.parse(source.bundle);
  if(!sameResourceRevision(source.ref,ref)||source.bundle.manifest.id!==ref.id)return fail("Structural Skill source differs from the exact requested identity");return source;
 };
 const visit=async(ref:ResourceRevisionRef,depth:number):Promise<number>=>{
  if(depth>32)return fail("Skill dependency closure exceeds 32 levels");
  const key=canonicalCreationValue(ref);if(active.has(key))return fail("Skill dependency cycle detected");
  const previous=sources.get(key);if(previous){if(depth+previous.height-1>32)return fail("Skill dependency closure exceeds 32 levels");return previous.height;}
  if(sources.size+active.size>=128)return fail("Skill dependency closure exceeds 128 nodes");active.add(key);
  const source=await exact(ref),name=`${source.bundle.manifest.id}@${source.bundle.manifest.version}`;
  if(identities.has(name)&&identities.get(name)!==key)return fail("Ambiguous Skill identity/version names different exact sources");identities.set(name,key);
  const declared=source.bundle.manifest.dependencies.skills;if(declared.length!==source.resource_dependencies.length)return fail("Every manifest Skill dependency requires an exact source pin");
  let height=1;const resolved=new Set<string>();
  for(const dependency of source.resource_dependencies){
   requireOwnerScope(context,dependency.scope);if(dependency.scope.kind!=="global"&&!sameResourceScope(source.ref.scope,dependency.scope))return fail("Skill cannot retain another project's private dependency");
   height=Math.max(height,1+await visit(dependency,depth+1));
   const child=sources.get(canonicalCreationValue(dependency))!.source.bundle.manifest,identity=`${child.id}@${child.version}`;
   if(resolved.has(identity)||!declared.some(entry=>entry.id===child.id&&entry.version===child.version))return fail("Manifest Skill dependency differs from its exact source pin");resolved.add(identity);
  }
  active.delete(key);sources.set(key,{source,height});return height;
 };
 for(const ref of refs)await visit(ref,1);
 for(const {source} of sources.values())if(identity(await exact(source.ref))!==identity(source))return fail("Effective Skill source changed while reading guidance");
 return [...sources.values()].map(({source})=>source);
}
/** Reads methods, never grants actions or constructs an executable registry. */
export async function readSkillGuidance(context:ResourceAccessContext,refs:readonly ResourceRevisionRef[],sources:Pick<SkillResourceOwner,"readEffectiveSource">):Promise<readonly SkillEffectiveSource[]>{
 return readSkillSourceClosure(context,refs,async ref=>unwrapResource(await sources.readEffectiveSource(snapshotResourceAccessContext(context),ref)));
}
