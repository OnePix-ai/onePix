import { z } from "zod";
import { canonicalCreationValue, ResourceOwnerError, unwrapResource, type ResourceAccessContext } from "@onepix/application";
import { sameResourceIdentity, sameResourceRevision, type ResourceRevisionRef } from "@onepix/domain";
import { agentPlanningMethodProjectionSchema, agentSkillMetadataSchema, planningSkillSelectionSchema, parseCreationAppliedResources, type PlanningSkillSelectionV1, type AgentPlanningMethodProjectionV1, type AgentSkillMetadataV1, type AgentSkillReferenceV1 } from "@onepix/agent-contracts";
import { compileSkillBundleV2, createSkillPlanningMetadata, type SkillBundleFileV2 } from "@onepix/skills";
import { readSkillGuidance, readOwnedResourceBytes, skillResourceBodySchema, SkillResourceOwner, TaskBoundSkillRuntime, ResourceSelectionResolver, CREATION_RESOURCE_DEFAULT_PURPOSE, CreationResourceSourceReader, type SkillRuntimeGrants } from "@onepix/library-management";
import { skillInvocationSources } from "./skill-invocation-sources.js";
import type { createDesktopCreationResourceSources } from "./sources.js";
const provenanceSchema = z.object({
  schema_version: z.literal(1),
  original_skill: z.object({
    id: z.string(),
    version: z.string(),
    bundle_digest: z.string().regex(/^[a-f0-9]{64}$/u)
  }).strict(),
  example_inventory_digest: z.string().regex(/^[a-f0-9]{64}$/u)
}).strict();

/** Resolve current typed sources. The protected primary branch is declarative only. */
export async function loadPlanningMethods(input: {
  readonly host: Awaited<ReturnType<typeof createDesktopCreationResourceSources>>;
  readonly access: ResourceAccessContext;
  readonly selected: readonly AgentSkillReferenceV1[];
  readonly selected_refs?: readonly ResourceRevisionRef[];
  readonly primary: readonly AgentSkillReferenceV1[];
  readonly pipeline: {
    readonly id: string;
    readonly version: string;
  };
  readonly registered_tools: readonly {
    readonly id: string;
    readonly version: string;
  }[];
  readonly check: () => Promise<void>;
  readonly original_owner?: {
    readonly proof: NonNullable<AgentPlanningMethodProjectionV1["owner"]>;
    readonly grants: (access: ResourceAccessContext) => Promise<SkillRuntimeGrants>;
  };
  readonly retained?: {
    readonly projections: readonly AgentPlanningMethodProjectionV1[];
    readonly skill_selection?: PlanningSkillSelectionV1;
    readonly verifyOwner: (projection: AgentPlanningMethodProjectionV1) => Promise<void>;
  };
}) {
  const {
    host,
    access
  } = input;
  const metadata: AgentSkillMetadataV1[] = [];
  const projections: AgentPlanningMethodProjectionV1[] = [];
  const checks: Array<() => Promise<void>> = [];
  const sourceChecks: Array<() => Promise<void>> = [];
  const resolver = new ResourceSelectionResolver({
    catalog: host.catalog,
    owners: host.repositories
  });
  const requests = input.selected_refs?.length ? input.selected_refs.map(ref => ({
    kind: "exact" as const,
    ref
  })) : [{
    kind: "default" as const,
    resource_kind: "skill" as const,
    purpose: CREATION_RESOURCE_DEFAULT_PURPOSE
  }];
  await input.check();
  const skillSelection = input.retained?.skill_selection ? planningSkillSelectionSchema.parse(input.retained.skill_selection) : planningSkillSelectionSchema.parse({
    schema_version: 1,
    rendering_fallback: null,
    choices: await Promise.all(requests.map(async request => ({
      request,
      observation: unwrapResource(await resolver.observe(access, request))
    })))
  });
  const recheckSelection = async () => {
    await input.check();
    for (const choice of skillSelection.choices) unwrapResource(await resolver.recheck(access, choice.observation));
    await input.check();
  };
  await recheckSelection();
  checks.push(recheckSelection);
  sourceChecks.push(recheckSelection);
  const selectedSources: Array<{
    selected: AgentSkillReferenceV1;
    exact?: ResourceRevisionRef;
  }> = [];
  const guidanceOwner=new SkillResourceOwner({...host.ownerDependencies.skill,files:host.files,bytesDigest:host.bytesDigest,runtime:{snapshot:async()=>{throw Error("Method guidance cannot invoke tools");}}});
  const guidanceRefs:ResourceRevisionRef[]=[];
  const retainedMethods = input.retained?.projections;
  if (retainedMethods) {
    for (const projection of retainedMethods) {
      const original = unwrapResource(await host.repositories.skill.readRevision(access, projection.ref));
      if (!original) throw Error("planning_original_method_source_stale");
      const body = skillResourceBodySchema.parse(original.body);
      selectedSources.push({
        selected: {
          id: body.manifest.id,
          version: body.manifest.version
        },
        exact: projection.ref
      });
    }
  } else {
    for (const choice of skillSelection.choices) {
      const ref = choice.observation.selection?.ref;
      if (!ref) continue;
      const current=unwrapResource(await host.repositories.skill.get(access,{kind:"skill",id:ref.id,scope:ref.scope}));
      if(current?.state.status.effective_ref&&sameResourceRevision(current.state.status.effective_ref,ref)){
        const guidance=await readSkillGuidance(access,[ref],guidanceOwner);
        for(const source of guidance){guidanceRefs.push(source.ref);selectedSources.push({selected:{id:source.bundle.manifest.id,version:source.bundle.manifest.version},exact:source.ref});}
        const recheckGuidance=async()=>{await input.check();const latest=await readSkillGuidance(access,[ref],guidanceOwner);if(canonicalCreationValue(latest)!==canonicalCreationValue(guidance))throw Error("planning_method_source_changed");await input.check();};
        checks.push(recheckGuidance);sourceChecks.push(recheckGuidance);
      }else{
        // Existing explicit custom draft preview remains declarative/deferred.
        const revision=unwrapResource(await host.repositories.skill.readRevision(access,ref));if(!revision)throw Error("planning_method_source_unavailable");
        const body=skillResourceBodySchema.parse(revision.body);selectedSources.push({selected:{id:body.manifest.id,version:body.manifest.version},exact:ref});
      }
    }
    selectedSources.push(...input.selected.map(selected => ({
      selected
    })));
  }
  const exactSeen = new Set<string>();
  const metadataIdentities = new Map<string, string>();
  const pages: import("@onepix/agent-contracts").CreationAppliedResourceV1[] = [];
  if (selectedSources.length > 128) throw Error("planning_method_limit");
  if (input.selected.length > 64) throw Error("planning_method_limit");
  for (const {
    selected,
    exact
  } of selectedSources) {
    await input.check();
    const identity = {
      kind: "skill" as const,
      id: selected.id,
      scope: exact?.scope ?? {
        kind: "global" as const
      }
    };
    const current = unwrapResource(await host.repositories.skill.get(access, identity));
    if (!current || current.state.status.lifecycle !== "live") throw Error("planning_method_source_unavailable");
    const ref = exact ?? current.content.metadata.ref;
    if (!sameResourceRevision(current.state.ref, ref) && (!current.state.status.effective_ref || !sameResourceRevision(current.state.status.effective_ref, ref))) {
      throw Error("planning_method_source_conflict");
    }
    const revision = sameResourceRevision(current.content.metadata.ref, ref) ? current.content : unwrapResource(await host.repositories.skill.readRevision(access, ref));
    if (!revision) throw Error("planning_method_source_unavailable");
    const key = canonicalCreationValue(ref);
    if (exactSeen.has(key)) continue;
    exactSeen.add(key);
    const metadataKey = `${selected.id}@${selected.version}`;
    if (metadataIdentities.has(metadataKey) && metadataIdentities.get(metadataKey) !== key) {
      throw Error("planning_method_metadata_identity_ambiguous");
    }
    metadataIdentities.set(metadataKey, key);
    if (metadataIdentities.size > 64) throw Error("planning_method_limit");
    const body = skillResourceBodySchema.parse(revision.body);
    if (body.manifest.id !== selected.id || body.manifest.version !== selected.version) throw Error("planning_method_source_conflict");
    const primary = ref.scope.kind === "global" && input.primary.some(item => item.id === selected.id && item.version === selected.version);
    const original = canonicalCreationValue(current);
    const check = async () => {
      await input.check();
      const latest = unwrapResource(await host.repositories.skill.get(access, identity));
      if (!latest || canonicalCreationValue(latest) !== original) throw Error("planning_method_source_changed");
      if (primary) {
        const inventory = await host.inventory.read(ref);
        if (!host.inventory.isSystemId("skill", selected.id) || !inventory || !sameResourceRevision(inventory.content.metadata.ref, ref) || canonicalCreationValue(inventory.content) !== canonicalCreationValue(revision)) {
          throw Error("planning_primary_inventory_conflict");
        }
      }
      await input.check();
    };
    await check();
    const files: SkillBundleFileV2[] = [{
      path: "SKILL.md",
      encoding: "utf8",
      media_type: "text/markdown",
      content: body.markdown
    }];
    for (const file of body.files) {
      if (!sameResourceIdentity(file.ref.owner, ref)) throw Error("planning_method_file_owner_conflict");
      const bytes = await readOwnedResourceBytes(host.files, access, file.ref);
      if ((await host.bytesDigest.digest(bytes)) !== file.ref.digest) throw Error("planning_method_file_digest_conflict");
      files.push({
        path: file.path,
        encoding: file.encoding,
        media_type: file.ref.media_type,
        content: file.encoding === "utf8" ? new TextDecoder("utf-8", {
          fatal: true
        }).decode(bytes) : Buffer.from(bytes).toString("base64")
      });
      await check();
    }
    const bundle = await compileSkillBundleV2({
      schema_version: 2,
      manifest: body.manifest,
      files
    }, host.bytesDigest);
    let entry: AgentSkillMetadataV1;
    if (primary) {
      const provenanceFile = files.find(file => file.path === "references/onepix-package-source.json");
      if (!provenanceFile || provenanceFile.encoding !== "utf8") throw Error("planning_primary_provenance_missing");
      const packageFiles = files.filter(file => file.path !== provenanceFile.path);
      const provenance = provenanceSchema.parse(JSON.parse(provenanceFile.content));
      const packagedBundle = await compileSkillBundleV2({
        schema_version: 2,
        manifest: body.manifest,
        files: packageFiles
      }, host.bytesDigest);
      const manifest = createSkillPlanningMetadata(packagedBundle);
      if (!manifest || manifest.id !== selected.id || manifest.version !== selected.version || provenance.original_skill.id !== selected.id || provenance.original_skill.version !== selected.version || provenance.original_skill.bundle_digest !== packagedBundle.bundle_digest || body.resource_dependencies.length !== 0 || !manifest.pipeline || manifest.pipeline.id !== input.pipeline.id || manifest.pipeline.version !== input.pipeline.version || manifest.allowed_tools.some(tool => !input.registered_tools.some(actual => actual.id === tool.id && actual.version === tool.version))) {
        throw Error("planning_primary_policy_conflict");
      }
      entry = agentSkillMetadataSchema.parse({
        id: manifest.id,
        version: manifest.version,
        instructions: manifest.instructions,
        allowed_tools: manifest.allowed_tools,
        retrieval_scopes: manifest.retrieval_scopes ?? [],
        input_schema_digest: await host.digests.digest(manifest.input_schema),
        output_schema_digest: await host.digests.digest(manifest.output_schema),
        ...(manifest.plan_template ? {
          plan_template: manifest.plan_template
        } : {})
      });
    } else {
      entry = agentSkillMetadataSchema.parse({
        id: body.manifest.id,
        version: body.manifest.version,
        instructions: body.markdown,
        allowed_tools: [],
        retrieval_scopes: [],
        input_schema_digest: await host.digests.digest({
          capabilities: body.manifest.capabilities,
          permissions: body.manifest.permissions
        }),
        output_schema_digest: await host.digests.digest(body.manifest.execution)
      });
    }
    let eligibility: AgentPlanningMethodProjectionV1["original_planning_eligibility"] = {
      state: "deferred",
      reason: "source_readiness_deferred"
    };
    let originalOwner: AgentPlanningMethodProjectionV1["owner"];
    const retained = input.retained?.projections.find(item => sameResourceRevision(item.ref, ref));
    const permissions = body.manifest.permissions;
    const unsupportedPermissions = permissions.browser || permissions.scripts || permissions.credential_slots.length > 0 || permissions.network_hosts.length > 0 || permissions.workspace_prefixes.length > 0;
    if (input.retained) {
      if (!retained || !sameResourceRevision(retained.ref, ref) || retained.bundle_digest !== bundle.bundle_digest || retained.role !== (primary ? "primary_policy" : "method") || canonicalCreationValue(retained.dependencies) !== canonicalCreationValue(body.resource_dependencies)) {
        throw Error("planning_original_method_source_stale");
      }
      await input.retained.verifyOwner(retained);
      eligibility = retained.original_planning_eligibility;
      originalOwner = retained.owner;
      if (eligibility.state === "usable") {
        const structural = new SkillResourceOwner({
          ...host.ownerDependencies.skill,
          files: host.files,
          bytesDigest: host.bytesDigest,
          runtime: {
            snapshot: async () => {
              throw Error("Current verification cannot invoke a method");
            }
          }
        });
        const recheckEffective = async () => {
          const seen = new Set<string>();
          const visit = async (exact: typeof ref, depth: number): Promise<void> => {
            if (depth > 32 || seen.size >= 64) throw Error("planning_original_method_dependency_limit");
            const key = canonicalCreationValue(exact);
            if (seen.has(key)) return;
            seen.add(key);
            const source = unwrapResource(await skillInvocationSources(structural,{isSystemId:host.inventory.isSystemId,assert:host.readiness.assert}).readEffectiveSource(access, exact));
            if (!source || !sameResourceRevision(source.ref, exact)) throw Error("planning_original_method_source_stale");
            if (sameResourceRevision(exact, ref) && source.bundle.bundle_digest !== bundle.bundle_digest) throw Error("planning_original_method_source_stale");
            const declared = source.bundle.manifest.dependencies.skills;
            if (declared.length !== source.resource_dependencies.length) throw Error("planning_original_method_dependency_conflict");
            for (const dependency of source.resource_dependencies) {
              const child = unwrapResource(await skillInvocationSources(structural,{isSystemId:host.inventory.isSystemId,assert:host.readiness.assert}).readEffectiveSource(access, dependency));
              if (!child || !declared.some(item => item.id === child.bundle.manifest.id && item.version === child.bundle.manifest.version)) throw Error("planning_original_method_dependency_conflict");
              await visit(dependency, depth + 1);
            }
            await check();
          };
          await visit(ref, 1);
          await input.retained!.verifyOwner(retained);
        };
        await recheckEffective();
        checks.push(recheckEffective);
        sourceChecks.push(recheckEffective);
        if (bundle.manifest.dependencies.commands.length) {
          entry = agentSkillMetadataSchema.parse({
            ...entry,
            execution: {
              ...bundle.manifest.execution,
              allowed_commands: bundle.manifest.dependencies.commands
            }
          });
        }
      }
    } else if (!primary && unsupportedPermissions) {
      eligibility = {
        state: "deferred",
        reason: "unsupported_permissions"
      };
    } else if (!primary && current.state.status.effective_ref && sameResourceRevision(current.state.status.effective_ref, ref)) {
      if (!input.original_owner) {
        eligibility = {
          state: "deferred",
          reason: "model_owner_unavailable"
        };
      } else {
        const structural = new SkillResourceOwner({
          ...host.ownerDependencies.skill,
          files: host.files,
          bytesDigest: host.bytesDigest,
          runtime: {
            snapshot: async () => {
              throw Error("Structural planning read has no invocation grant");
            }
          }
        });
        const runtime = new TaskBoundSkillRuntime({
          bytesDigest: host.bytesDigest,
          sources: skillInvocationSources(structural,{isSystemId:host.inventory.isSystemId,assert:host.readiness.assert}),
          resolveGrants: async context => {
            await check();
            const grants = await input.original_owner!.grants(context);
            const {
              tools: _registry,
              ...data
            } = grants;
            if ((await host.digests.digest(data)) !== input.original_owner!.proof.grant_digest) {
              throw Error("planning_method_original_grant_conflict");
            }
            await check();
            return grants;
          }
        });
        try {
          const snapshot = await runtime.snapshot(access, [ref]);
          const method = snapshot.skills.find(item => sameResourceRevision(item.ref, ref));
          if (!method || method.bundle.bundle_digest !== bundle.bundle_digest) throw Error("planning_method_bundle_conflict");
          eligibility = {
            state: "usable",
            reason: "eligible"
          };
          const needsResearch = bundle.manifest.dependencies.commands.length > 0 || bundle.manifest.effect_requirements?.research !== undefined;
          const {
            research: _research,
            ...withoutResearch
          } = input.original_owner.proof;
          originalOwner = needsResearch ? input.original_owner.proof : withoutResearch;
          const commands = bundle.manifest.dependencies.commands;
          if (commands.length) {
            entry = agentSkillMetadataSchema.parse({
              ...entry,
              execution: {
                ...bundle.manifest.execution,
                allowed_commands: commands
              }
            });
          }
          const sources = skillInvocationSources(structural,{isSystemId:host.inventory.isSystemId,assert:host.readiness.assert});
          const sourceProofs: {
            ref: ResourceRevisionRef;
            proof: string;
          }[] = [];
          for (const item of snapshot.skills) {
            const source = unwrapResource(await sources.readEffectiveSource(access, item.ref));
            if (!source || source.bundle.bundle_digest !== item.bundle.bundle_digest) throw Error("planning_method_source_changed");
            sourceProofs.push({
              ref: item.ref,
              proof: canonicalCreationValue(source)
            });
            await check();
          }
          const recheckSources = async () => {
            for (const item of sourceProofs) {
              const source = unwrapResource(await sources.readEffectiveSource(access, item.ref));
              if (!source || canonicalCreationValue(source) !== item.proof) throw Error("planning_method_source_changed");
              await check();
            }
          };
          sourceChecks.push(recheckSources);
          checks.push(recheckSources);
          checks.push(async () => {
            await runtime.snapshot(access, [ref]);
          });
        } catch (error) {
          if (!(error instanceof ResourceOwnerError) || error.failure.code !== "validation_failed") throw error;
          const reason = /permissions|permission_projection/u.test(error.message) ? "unsupported_permissions" : /dependency|effective/u.test(error.message) ? "dependency_unavailable" : /command|registry/u.test(error.message) ? "command_unavailable" : "research_owner_unavailable";
          eligibility = {
            state: "deferred",
            reason
          };
        }
      }
    }
    await check();
    if (guidanceRefs.some(exact=>sameResourceRevision(exact,ref)) || skillSelection.choices.some(choice => choice.observation.selection && sameResourceRevision(choice.observation.selection.ref, ref))) {
      const reader = new CreationResourceSourceReader({
        toolkit: host.toolkit,
        bytesDigest: host.bytesDigest
      });
      let offset = 0;
      for (;;) {
        const page = unwrapResource(await reader.read(access, {
          ref, source: { kind: "skill_file", path: "SKILL.md" }, offset, limit: 32768
        }));
        pages.push(page);
        try { parseCreationAppliedResources(pages); } catch { throw Error("context_limit"); }
        await check();
        if (page.next_offset === undefined) break;
        offset = page.next_offset;
      }
      await check();
    }
    metadata.push(entry);
    projections.push(agentPlanningMethodProjectionSchema.parse({
      schema_version: 1,
      evaluated_phase: "original_planning",
      ref,
      bundle_digest: bundle.bundle_digest,
      dependencies: body.resource_dependencies,
      role: primary ? "primary_policy" : "method",
      original_planning_eligibility: eligibility,
      ...(originalOwner ? {
        owner: originalOwner
      } : {})
    }));
    checks.push(check);
    sourceChecks.push(check);
  }
  return {
    metadata,
    projections,
    pages,
    skill_selection: skillSelection,
    recheckSources: async () => {
      for (const check of sourceChecks) await check();
    },
    recheck: async () => {
      for (const check of checks) await check();
    }
  };
}
