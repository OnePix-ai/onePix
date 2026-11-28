import {ResourceOwnerError,unwrapResource,type ResourceAttachmentStore,type ResourceOwnerRepository} from "@onepix/application";
import {resourceStateSchema,sameResourceRevision,type ResourceRevisionRef,type ResourceState,type StyleSourceBody} from "@onepix/domain";
import {knowledgeDocumentBodySchema,type KnowledgeDocumentRevision,type KnowledgeResourceOwner} from "@onepix/library-management";
import {type FileKnowledgeProjectionStore} from "@onepix/persistence";
import {StyleFontLoader,StyleSourceValidator} from "@onepix/resources/node";
import type {loadPackagedCreationResources} from "./packaged-inventory.js";
import type {DesktopCreationResourceSourcesOptions} from "./sources.js";
import {canonicalAgentJson} from "../../../../../persistence/src/agent-record-file.js";
interface Options{
 readonly inventory:Awaited<ReturnType<typeof loadPackagedCreationResources>>;
 readonly knowledge:KnowledgeResourceOwner;
 readonly index:Pick<FileKnowledgeProjectionStore,"ensurePackaged">;
 readonly styles:Pick<ResourceOwnerRepository<StyleSourceBody>,"readRevision">;
 readonly files:ResourceAttachmentStore;
 readonly resourcesRoot:string;
 readonly policyKeys:DesktopCreationResourceSourcesOptions["policyKeys"];
 readonly now:()=>string;
 readonly signal:AbortSignal;
}
const key=(ref:ResourceRevisionRef)=>canonicalAgentJson(ref);
const KNOWLEDGE_VALIDATION_BATCH_SIZE = 4;
/** Host-only package validation. This state grants no task/tool authority. */
export function createPackagedResourceReadiness(){
 const states=new Map<string,ResourceState>();
 const read=async(ref:ResourceRevisionRef)=>{const state=states.get(key(ref));return state?structuredClone(state):undefined;};
 const assert=async(ref:ResourceRevisionRef)=>{const state=await read(ref);if(!state?.status.effective_ref||!sameResourceRevision(state.status.effective_ref,ref))throw new ResourceOwnerError("validation_failed",state?.status.validation.issues.join("; ")||"Exact packaged source is not ready");};
 return Object.freeze({read,assert,async initialize(options:Options, phase: "all" | "non-knowledge" | "knowledge" = "all"){
  options.signal.throwIfAborted();
  const context={actor:"system",task_scope:{kind:"global"},allow_global:true,operation_id:"resource_operation_builtinready",timestamp:options.now()} as const;
  const guard={check:async()=>options.signal.throwIfAborted(),assertActive:()=>options.signal.throwIfAborted()};
  const pending = new Map<string, KnowledgeDocumentRevision>();
  const message = (error: unknown) => error instanceof Error ? error.message.slice(0, 512) : "Package source validation failed";
  const settle = (ref: ResourceRevisionRef, issues: string[], projection: ResourceState["status"]["projection"] = {ref, state: "not_required", issues: []}) => {
    options.signal.throwIfAborted();
    states.set(key(ref), resourceStateSchema.parse({ref, state_revision: 0, status: {
      lifecycle: "live", requested_enabled: true, effective_ref: issues.length ? null : ref,
      validation: {ref, state: issues.length ? "failed" : "passed", issues}, projection,
    }}));
  };
  const validateKnowledge = async (ref: ResourceRevisionRef) => {
    const {validation} = unwrapResource(await options.knowledge.validateVersion(context, ref, guard));
    if (validation.state !== "passed") throw Error(validation.issues.join("; ") || "Knowledge source validation failed");
    return [...validation.issues];
  };
  const flush = async () => {
    if (!pending.size) return;
    const documents = [...pending.values()];
    const validated: Array<{content: KnowledgeDocumentRevision; issues: string[]}> = [];
    for (let offset = 0; offset < documents.length; offset += KNOWLEDGE_VALIDATION_BATCH_SIZE) {
      options.signal.throwIfAborted();
      const batch = documents.slice(offset, offset + KNOWLEDGE_VALIDATION_BATCH_SIZE);
      const checks = await Promise.allSettled(batch.map(content => validateKnowledge(content.metadata.ref)));
      for (const [index, check] of checks.entries()) {
        const content = batch[index]!;
        if (check.status === "fulfilled") validated.push({content, issues: check.value});
        else settle(content.metadata.ref, [message(check.reason)]);
      }
    }
    const results = await options.index.ensurePackaged(context, validated.map(document => document.content), guard);
    for (const [index, {content, issues}] of validated.entries()) {
      const ref = content.metadata.ref;
      try {
        settle(ref, issues, unwrapResource(results[index]!));
      } catch (error) {
        settle(ref, [message(error)]);
      }
    }
    pending.clear();
  };
  await new StyleFontLoader({packagedRoot:options.resourcesRoot,files:options.files}).withPackagedSnapshot(async fonts=>{
  const validator=new StyleSourceValidator({files:options.files,fonts,styles:options.styles});
  const active=new Set<string>();
  const visit=async(ref:ResourceRevisionRef):Promise<void>=>{
   options.signal.throwIfAborted();
   const identity = key(ref);
   if (states.has(identity) || pending.has(identity)) return;
   if(active.has(identity))throw Error("Packaged resource dependency cycle");active.add(identity);
   const source=await options.inventory.read(ref);if(!source||source.content.metadata.origin!=="system")throw Error("Exact package source is unavailable");
   let issues:string[]=[];
   try{
    for(const dependency of source.content.metadata.dependencies){
     await visit(dependency);
     if (pending.has(key(dependency))) await flush();
     await assert(dependency);
    }
    if(ref.kind==="knowledge"){
     const body = knowledgeDocumentBodySchema.safeParse(source.content.body);
     if (body.success) {
      pending.set(identity, {...source.content, body: body.data});
      return;
     }
     issues = await validateKnowledge(ref);
    }else if(ref.kind==="style"){
     const content=unwrapResource(await options.styles.readRevision(context,ref));if(!content)throw Error("Packaged style is missing");
     const result=await validator.validate(context,content);issues=[...result.issues];if(result.state!=="passed")throw Error(issues.join("; ")||"Style source validation failed");
    }
    // Skill schemas, full attachment bytes, compiled bundles and dependency pins
    // were verified by the package loader; no creator trial is impersonated.
   }catch(error){issues=[message(error)];}
   finally {active.delete(identity);}
   settle(ref, issues);
  };
  for (const header of await options.inventory.headers()) {
    const ref = header.metadata.ref;
    if (phase === "all" || (phase === "knowledge") === (ref.kind === "knowledge")) await visit(ref);
  }
  await flush();
  options.signal.throwIfAborted();
  });
 }});
}
