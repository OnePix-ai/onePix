import { readSkillTrialStatus, unavailableSkillTrialProofIssue } from "./skill-trial-status.js";
import type { SkillTrialStatus } from "@onepix/contracts";
import { unwrapResource, type ResourceAccessContext } from "@onepix/application";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { z } from "zod";
import { sha256Schema, styleSourceBodySchema, type ResourceIdentity, type ResourceRevisionRef } from "@onepix/domain";
import { KnowledgeResourceOwner, createResourceToolkit, describeResource, knowledgeResourceBodySchema, skillResourceBodySchema } from "@onepix/library-management";
import { FileKnowledgeProjectionStore, FileResourceCatalog, FileResourceIntentAdmissionStore, FileResourceOwnerRepository, FileSkillEvaluationTrialStore, FileCreationJournalStore, FileSystemResourceAvailabilityStore } from "@onepix/persistence";
import type { CreationJournalEventV2 } from "@onepix/agent-contracts";
import { canonicalAgentJson } from "../../../../../persistence/src/agent-record-file.js";
import { createPackagedResourceReadiness } from "./packaged-resource-readiness.js";
import { loadPackagedCreationResources } from "./packaged-inventory.js";
import { refreshBuiltinStyleDefaults } from "./refresh-style-defaults.js";
import { DesktopSystemResourceAvailabilityReader } from "./system-availability.js";

export interface DesktopCreationResourceSourcesOptions {
  readonly root: string;
  readonly resourcesRoot: string;
  readonly now: () => string;
  readonly signal: AbortSignal;
  readonly deferredKnowledgeSignal?: AbortSignal;
  readonly policyKeys: { readonly knowledge: string; readonly style: string; readonly skill: string };
}

/** Shared actual sources. Initialization seeds verified package caches; reads never evaluate or render. */
export async function createDesktopCreationResourceSources(options: DesktopCreationResourceSourcesOptions) {
  const policies = { knowledge: sha256Schema.parse(options.policyKeys.knowledge), style: sha256Schema.parse(options.policyKeys.style), skill: sha256Schema.parse(options.policyKeys.skill) };
  options.signal.throwIfAborted();
  const readiness = createPackagedResourceReadiness();
  let recordedReadiness: DesktopSystemResourceAvailabilityReader | undefined;
  let initialized = false;
  const inventory = await loadPackagedCreationResources({ root: options.root, resourcesRoot: options.resourcesRoot, signal: options.signal, state: async ref =>
    await readiness.read(ref) ?? (initialized ? await recordedReadiness?.read(ref) : undefined) });
  // Historical pins are prepared explicitly under the current policy. Reading
  // their original receipt cannot borrow a current head's startup validation.
  recordedReadiness = new DesktopSystemResourceAvailabilityReader({
    store: new FileSystemResourceAvailabilityStore(options.root), source: inventory, policyKeys: policies,
  });
  const digests = { digest: async (value: unknown) => createHash("sha256").update(canonicalAgentJson(value)).digest("hex") };
  const bytesDigest = { digest: async (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex") };
  const dependencies = <T>(kind: ResourceIdentity["kind"], body: z.ZodType<T>) => ({
    repository: new FileResourceOwnerRepository({ root: options.root, kind, body, ...inventory.repositoryOptions(kind, body) }),
    admissions: new FileResourceIntentAdmissionStore({ root: options.root, kind, body, isSystemId: inventory.isSystemId }),
    isSystemId: inventory.isSystemId, digests,
  });
  const ownerDependencies = Object.freeze({ knowledge: dependencies("knowledge", knowledgeResourceBodySchema), skill: dependencies("skill", skillResourceBodySchema), style: dependencies("style", styleSourceBodySchema) });
  const index = new FileKnowledgeProjectionStore({ root: join(options.root, `knowledge-index-${policies.knowledge}`), files: inventory.files });
  const knowledge = new KnowledgeResourceOwner({ ...ownerDependencies.knowledge, files: inventory.files, projections: index });
  const readinessOptions = { ...options, inventory, knowledge, index, styles: ownerDependencies.style.repository, files: inventory.files };
  await readiness.initialize(readinessOptions, options.deferredKnowledgeSignal ? "non-knowledge" : "all");
  options.signal.throwIfAborted();
  initialized = true;
  await refreshBuiltinStyleDefaults({ root: options.root, headers: await inventory.headers("style"), dependencies: ownerDependencies.style, now: options.now });
  options.signal.throwIfAborted();
  let pendingKnowledge: Promise<void> | undefined;
  const ensureKnowledge = async () => {
    const signal = options.deferredKnowledgeSignal;
    if (!signal) return;
    if (!pendingKnowledge) {
      const attempt = readiness.initialize({ ...readinessOptions, signal }, "knowledge");
      pendingKnowledge = attempt;
      void attempt.catch(() => { if (pendingKnowledge === attempt) pendingKnowledge = undefined; });
    }
    await pendingKnowledge;
  };
  const settleKnowledge = async () => {
    if (pendingKnowledge) await Promise.allSettled([pendingKnowledge]);
  };
  const catalog = new FileResourceCatalog({ root: options.root, system: async () => {
    await ensureKnowledge();
    return inventory.headers();
  }, describe: describeResource, readKnowledge: async (context, ref) => {
    const content = unwrapResource(await ownerDependencies.knowledge.repository.readRevision(context, ref));
    if (!content) throw Error("recovery_required");
    return content.body;
  } });
  const repositories = Object.freeze({ knowledge: ownerDependencies.knowledge.repository, skill: ownerDependencies.skill.repository, style: ownerDependencies.style.repository });
  const toolkit = createResourceToolkit({ mode: "read", owners: { knowledge, skill: repositories.skill, style: repositories.style }, catalog, files: inventory.files });
  const skillTrials=Object.freeze({read:async(access:ResourceAccessContext,ref:ResourceRevisionRef,now:()=>Date):Promise<{trials:SkillTrialStatus[];issues:string[]}>=>{
    let trials;
    try{trials=await new FileSkillEvaluationTrialStore(options.root).listForCandidate(ref,access.task_scope);}
    catch(error){const issue=unavailableSkillTrialProofIssue(error);if(!issue)throw error;return {trials:[],issues:[issue]};}
    // One fresh, validated immutable history per original task for this read.
    // No snapshot survives the request or becomes dispatch authority.
    const snapshots=new Map<string,Promise<readonly CreationJournalEventV2[]>>();
    const journal={visit:async(task:string,visitor:(event:CreationJournalEventV2)=>void)=>{
      let snapshot=snapshots.get(task);
      if(!snapshot){snapshot=(async()=>{const events:CreationJournalEventV2[]=[];await new FileCreationJournalStore(options.root).visit(task,event=>events.push(event));return Object.freeze(events);})();snapshots.set(task,snapshot);}
      for(const event of await snapshot)visitor(event);
    }};
    const results:SkillTrialStatus[]=[];
    for(const trial of trials){
      try{results.push(await readSkillTrialStatus({root:options.root,sources:{repositories},access,trial,now,journal}));}
      catch(error){const issue=unavailableSkillTrialProofIssue(error);if(!issue)throw error;results.push({schema_version:1,trial_id:trial.trial_id,candidate_ref:{...trial.candidate_ref,kind:"skill"},state:"awaiting_evidence",issues:[issue],evidence:[]});}
    }
    return {trials:results,issues:[]};
  }});
  return Object.freeze({ ensureKnowledge, settleKnowledge, readiness:Object.freeze({read:readiness.read,assert:readiness.assert}), skillTrials, inventory, policies: Object.freeze(policies), ownerDependencies, knowledge, repositories, catalog, files: inventory.files, digests, bytesDigest, toolkit });
}
