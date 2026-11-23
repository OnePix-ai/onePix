import { z } from "zod";
import { workspaceOperationSchema, workspaceRelativePathSchema } from "@onepix/agent-contracts";
import { creationResearchActionSchema, resourceAttachmentRefSchema, resourceIdentitySchema, resourceIdSchema, resourceOperationIdSchema, resourceRevisionRefSchema, sha256Schema, sameResourceIdentity, sameResourceRevision, sameResourceScope, type ResourceIdentity, type ResourceRevisionRef } from "@onepix/domain";
import { ResourceOwnerError, TypedResourceOwner, requireOwnerScope, resourceOwnerResult, snapshotResourceAccessContext, snapshotResourceOwnerInput, unwrapResource, type ResourceAccessContext, type ResourceAttachmentStore, type ResourceMutationContext, type ResourceOwnedRevision, type ResourceResult, type ResourceValidationOutcome, type TypedResourceOwnerDependencies } from "@onepix/application";
import { MAX_SKILL_BUNDLE_ASSET_BYTES, MAX_SKILL_BUNDLE_BYTES, MAX_SKILL_BUNDLE_FILES, MAX_SKILL_BUNDLE_TEXT_FILE_BYTES, MAX_SKILL_MARKDOWN_BYTES, SkillRegistry, compileSkillBundleV2, parseSkillMarkdownV1, skillBundleManifestV2Schema, skillBundlePathV2Schema, verifyCompiledSkillBundleV2, type SkillBundleDigestPort, type SkillBundleFileV2, type SkillBundleManifestV2, type VerifiedCompiledSkillBundleV2 } from "@onepix/skills";
import { requireSkillRuntimeGrants } from "./skill-runtime.js";
import { readOwnedResourceBytes } from "./knowledge-owner.js";
const text = (limit: number) => z.string().trim().min(1).max(limit).refine(value => new TextEncoder().encode(value).byteLength <= limit);
const markdownSchema = z.string().min(1).max(MAX_SKILL_MARKDOWN_BYTES).refine(value => new TextEncoder().encode(value).byteLength <= MAX_SKILL_MARKDOWN_BYTES);
const controlledInputSchema = z.object({
  schema_version:z.literal(1), literals:z.record(z.string().min(1).max(128),z.json()).refine(value=>Object.keys(value).length<=32 && new TextEncoder().encode(JSON.stringify(value)).byteLength<=65536),
  references:z.array(z.discriminatedUnion("source",[
    z.object({field:z.literal("root_id"),source:z.literal("workspace_root")}).strict(),
    z.object({field:z.enum(["path","destination"]),source:z.literal("trial_path"),path:workspaceRelativePathSchema}).strict(),
  ])).max(3),
}).strict().superRefine((value,ctx)=>{
  const fields=value.references.map(reference=>reference.field);
  if(new Set(fields).size!==fields.length || fields.some(field=>Object.hasOwn(value.literals,field)))ctx.addIssue({code:"custom",message:"Controlled input references must be unique and cannot replace literals"});
});
const effectCheckSchema = z.discriminatedUnion("kind", [
  z.object({ controlled_input:controlledInputSchema.optional(), id: resourceIdSchema, kind: z.literal("workspace"), operation: workspaceOperationSchema, path: workspaceRelativePathSchema, readback: z.boolean() }).strict(),
  z.object({ controlled_input:controlledInputSchema.optional(), id: resourceIdSchema, kind: z.literal("research"), action: creationResearchActionSchema, min_sources: z.number().int().min(1).max(16) }).strict(),
  z.object({ controlled_input:controlledInputSchema.optional(), id: resourceIdSchema, kind: z.literal("media"), command: z.enum(["creation.compose", "pipeline.execute"]), artifact_kind: z.literal("video") }).strict(),
]);
const exampleSchema = z.object({
  id: resourceIdSchema,
  input: text(8_192),
  execution: z.discriminatedUnion("kind", [z.object({ kind: z.literal("text") }).strict(), z.object({ kind: z.literal("effect"), schema_version: z.literal(1), checks: z.array(effectCheckSchema).min(1).max(8) }).strict()]).optional(),
  criteria: z.array(z.object({
    id: resourceIdSchema,
    instruction: text(2_048),
    assessment: z.enum(["deterministic", "semantic"]).optional(),
    evidence_modality: z.enum(["text", "visual", "audio"]).optional()
  }).strict()).min(1).max(8)
}).strict().superRefine((value, ctx) => {
  const ids = value.criteria.map(criterion => criterion.id);
  if (new Set(ids).size !== ids.length) ctx.addIssue({ code: "custom", message: "Duplicate example criterion" });
  if (value.execution?.kind === "effect" && (value.execution.checks.length !== ids.length || new Set(value.execution.checks.map(check => check.id)).size !== ids.length || value.execution.checks.some(check => !ids.includes(check.id)))) ctx.addIssue({ code: "custom", message: "Effect checks must name every exact criterion once" });
  if (value.execution?.kind === "effect" && value.criteria.some(criterion => !criterion.assessment)) ctx.addIssue({ code: "custom", message: "Effect criteria require an explicit deterministic or semantic assessment" });
  if (value.execution?.kind === "effect" && value.criteria.some(criterion => criterion.assessment === "semantic" && !criterion.evidence_modality)) ctx.addIssue({ code: "custom", message: "Semantic effect criteria require an explicit evidence modality" });
});
export const skillResourceBodySchema = z.object({
  schema_version: z.literal(1),
  manifest: skillBundleManifestV2Schema,
  markdown: markdownSchema,
  files: z.array(z.object({
    path: skillBundlePathV2Schema,
    encoding: z.enum(["utf8", "base64"]),
    ref: resourceAttachmentRefSchema
  }).strict()).max(MAX_SKILL_BUNDLE_FILES - 1),
  portable_source: resourceAttachmentRefSchema.refine(ref => ref.owner.kind === "skill" && ref.media_type === "application/zip" && ref.byte_length > 0).optional(),
  resource_dependencies: z.array(resourceRevisionRefSchema).max(64),
  examples: z.array(exampleSchema).min(1).max(16)
}).strict().superRefine((value, ctx) => {
  const issue = (message: string) => ctx.addIssue({
    code: "custom",
    message
  });
  const paths = value.files.map(file => file.path.normalize("NFC"));
  if (new Set(paths).size !== paths.length || paths.includes("SKILL.md")) issue("Duplicate skill file path");
  if (paths.some(path => !/^(assets|references|scripts|templates|tests)\//u.test(path))) issue("File is outside the Skill Bundle V2 inventory");
  if (value.files.some(file => file.ref.owner.kind !== "skill")) issue("Skill files require a skill owner");
  if (value.files.some(file => file.ref.byte_length > (file.ref.media_type.startsWith("text/") ? MAX_SKILL_BUNDLE_TEXT_FILE_BYTES : MAX_SKILL_BUNDLE_ASSET_BYTES))) issue("Skill file exceeds its decoded byte limit");
  if (value.files.reduce((total, file) => total + file.ref.byte_length, new TextEncoder().encode(value.markdown).byteLength) > MAX_SKILL_BUNDLE_BYTES) issue("Skill bundle exceeds its decoded byte limit");
  if (new Set(value.examples.map(example => example.id)).size !== value.examples.length) issue("Duplicate skill example");
  if (value.resource_dependencies.some(ref => ref.kind !== "skill") || new Set(value.resource_dependencies.map(ref => JSON.stringify(ref))).size !== value.resource_dependencies.length) issue("Skill dependencies require unique exact skill revisions");
});
export type SkillResourceBody = z.infer<typeof skillResourceBodySchema>;
export interface SkillRuntimeSnapshot {
  readonly tools: ConstructorParameters<typeof SkillRegistry>[0];
  readonly commands: NonNullable<ConstructorParameters<typeof SkillRegistry>[2]>;
  readonly skills: readonly {
    readonly ref: ResourceRevisionRef;
    readonly bundle: VerifiedCompiledSkillBundleV2;
  }[];
  readonly capabilities: readonly string[];
  readonly permissions: SkillBundleManifestV2["permissions"];
  /** Informative original-task availability; dispatch still verifies each action. */
  readonly effect_availability?: {
    readonly schema_version: 1;
    readonly workspace?: { readonly root_id: string; readonly grant_id: string; readonly revision: number; readonly revoked: boolean; readonly output_prefix: string; readonly readable_prefixes: readonly string[]; readonly writable_prefixes: readonly string[]; readonly protected_prefixes: readonly string[]; readonly path_permissions?: readonly import("@onepix/agent-contracts").WorkspacePathPermissionV1[] | undefined; readonly operations: readonly z.infer<typeof workspaceOperationSchema>[]; readonly trial_output_prefix?: string };
    readonly research?: { readonly policy_digest: string; readonly network_policy: "public_only"; readonly allowed_actions: readonly z.infer<typeof creationResearchActionSchema>[] };
    readonly media?: { readonly commands: readonly { readonly id: string; readonly version: string }[] };
  };
}
export interface SkillEffectiveSource {
  readonly ref: ResourceRevisionRef;
  readonly bundle: VerifiedCompiledSkillBundleV2;
  readonly resource_dependencies: readonly ResourceRevisionRef[];
}
export interface SkillCandidateSource extends SkillEffectiveSource {
  readonly examples: SkillResourceBody["examples"];
  readonly state_revision: number;
}
export interface SkillRuntimePort {
  /** Returns currently granted capabilities and verified effective dependency versions; it never grants new authority. */
  snapshot(context: ResourceAccessContext, requiredDependencies: readonly ResourceRevisionRef[]): Promise<SkillRuntimeSnapshot>;
}
const evaluationBindingSchema = z.object({
  operation_id: resourceOperationIdSchema,
  resource_ref: resourceRevisionRefSchema,
  bundle_digest: sha256Schema,
  examples_digest: sha256Schema
}).strict();
const issuesSchema = z.array(text(512)).min(1).max(32);
const evaluationOutcomeSchema = z.discriminatedUnion("state", [evaluationBindingSchema.extend({
  state: z.literal("pending"),
  progress: z.enum(["accepted", "running", "unknown"]),
  issues: issuesSchema
}).strict(), evaluationBindingSchema.extend({
  state: z.literal("unavailable"),
  issues: issuesSchema
}).strict(), evaluationBindingSchema.extend({
  state: z.literal("completed"),
  cases: z.array(z.object({
    id: resourceIdSchema,
    checks: z.array(z.object({
      id: resourceIdSchema,
      passed: z.boolean(),
      evidence: text(2_048)
    }).strict()).min(1).max(8)
  }).strict()).min(1).max(16)
}).strict()]);
export type SkillEvaluationBinding = z.infer<typeof evaluationBindingSchema>;
export type SkillEvaluationOutcome = z.infer<typeof evaluationOutcomeSchema>;
export interface SkillEvaluationRequest {
  readonly binding: SkillEvaluationBinding;
  readonly bundle: VerifiedCompiledSkillBundleV2;
  readonly examples: SkillResourceBody["examples"];
}
export interface SkillEvaluationPort {
  /**
   * Durably admit the exact binding before any model/command effect, enforce existing
   * grants and budgets, and reconcile the original operation after interruption.
   * Unknown accepted outcomes stay pending; they must not be submitted a second time.
   * Results are host-owned evidence, never a model-supplied activation assertion.
   */
  reconcile(context: ResourceMutationContext, request: SkillEvaluationRequest): Promise<ResourceResult<SkillEvaluationOutcome>>;
}
export interface SkillResourceOwnerDependencies extends TypedResourceOwnerDependencies<SkillResourceBody> {
  readonly files: ResourceAttachmentStore;
  readonly bytesDigest: SkillBundleDigestPort;
  readonly runtime: SkillRuntimePort;
  readonly evaluation?: SkillEvaluationPort;
}
function fail(message: string): never {
  throw new ResourceOwnerError("validation_failed", message);
}
function compatibleScope(context: ResourceAccessContext, owner: ResourceIdentity, source: ResourceIdentity): void {
  requireOwnerScope(context, source.scope);
  if (source.scope.kind !== "global" && !sameResourceScope(source.scope, owner.scope)) throw new ResourceOwnerError("scope_denied", "Skill cannot retain another project's private resource");
}
async function fileBytes(deps: SkillResourceOwnerDependencies, context: ResourceAccessContext, file: SkillResourceBody["files"][number]): Promise<Uint8Array> {
  const bytes = await readOwnedResourceBytes(deps.files, context, file.ref);
  if ((await deps.bytesDigest.digest(bytes)) !== file.ref.digest) fail("Controlled skill file bytes do not match their exact digest");
  return bytes;
}
function encoded(bytes: Uint8Array, encoding: "utf8" | "base64"): string {
  if (encoding === "utf8") {
    try {
      return new TextDecoder("utf-8", {
        fatal: true
      }).decode(bytes);
    } catch {
      return fail("Skill text file is not valid UTF-8");
    }
  }
  let raw = "";
  for (let offset = 0; offset < bytes.length; offset += 8_192) raw += String.fromCharCode(...bytes.subarray(offset, offset + 8_192));
  return globalThis.btoa(raw);
}
async function compile(deps: SkillResourceOwnerDependencies, context: ResourceAccessContext, content: ResourceOwnedRevision<SkillResourceBody>): Promise<VerifiedCompiledSkillBundleV2> {
  const body = content.body;
  if (body.manifest.id !== content.metadata.ref.id) fail("Skill manifest identity does not match its resource");
  const files: SkillBundleFileV2[] = [{
    path: "SKILL.md",
    encoding: "utf8",
    media_type: "text/markdown",
    content: body.markdown
  }];
  for (const file of body.files) {
    if (!sameResourceIdentity(file.ref.owner, content.metadata.ref)) fail("Skill file belongs to another resource");
    files.push({
      path: file.path,
      encoding: file.encoding,
      media_type: file.ref.media_type,
      content: encoded(await fileBytes(deps, context, file), file.encoding)
    });
  }
  try {
    return await verifyCompiledSkillBundleV2(await compileSkillBundleV2({
      schema_version: 2,
      manifest: body.manifest,
      files
    }, deps.bytesDigest), deps.bytesDigest);
  } catch {
    return fail("Skill Bundle V2 compilation or file verification failed; check its manifest, SKILL.md and inventory");
  }
}
async function checkRuntime(deps: SkillResourceOwnerDependencies, context: ResourceAccessContext, content: ResourceOwnedRevision<SkillResourceBody>, bundle: VerifiedCompiledSkillBundleV2): Promise<void> {
  const snapshot = await deps.runtime.snapshot(context, content.body.resource_dependencies);
  const manifest = bundle.manifest;
  requireSkillRuntimeGrants(manifest, snapshot);
  if (snapshot.skills.some(entry => sameResourceIdentity(entry.ref, content.metadata.ref) && !sameResourceRevision(entry.ref, content.metadata.ref))) fail("Skill candidate activation would invalidate an exact dependency on another revision of the same owner");
  if (snapshot.skills.some(entry => entry.bundle.manifest.id === manifest.id && entry.bundle.manifest.version === manifest.version && (!sameResourceRevision(entry.ref, content.metadata.ref) || entry.bundle.bundle_digest !== bundle.bundle_digest))) fail("Skill candidate collides with a different exact dependency source of the same identity/version");
  for (const ref of content.body.resource_dependencies) {
    compatibleScope(context, content.metadata.ref, ref);
    const dependency = snapshot.skills.find(entry => sameResourceRevision(entry.ref, ref));
    if (!dependency || dependency.bundle.manifest.id !== ref.id) fail("An exact skill dependency is no longer effective in this task");
    const pinned = unwrapResource(await deps.repository.readRevision(context, ref));
    if (!pinned || (await compile(deps, context, pinned)).bundle_digest !== dependency.bundle.bundle_digest) fail("Runtime skill dependency bytes do not match the pinned source revision");
  }
  try {
    const registered = snapshot.skills.filter(entry => entry.bundle.manifest.id !== manifest.id || entry.bundle.manifest.version !== manifest.version);
    const registry = new SkillRegistry(snapshot.tools, [], snapshot.commands, [...registered.map(entry => entry.bundle), bundle]);
    if (registry.resolveRuntime({
      id: manifest.id,
      version: manifest.version
    })?.bundle_digest !== bundle.bundle_digest) fail("The runtime registry resolved a different skill bundle");
  } catch {
    fail("Skill command or skill dependencies could not be resolved by the runtime registry");
  }
}
async function prepare(deps: SkillResourceOwnerDependencies, context: ResourceAccessContext, identity: ResourceIdentity, input: SkillResourceBody, source?: ResourceOwnedRevision<SkillResourceBody>): Promise<{
  body: SkillResourceBody;
  dependencies: ResourceRevisionRef[];
}> {
  let body = input;
  if (source && !sameResourceIdentity(source.metadata.ref, identity)) {
    let parsed;
    try {
      parsed = parseSkillMarkdownV1(input.markdown);
    } catch {
      return fail("Clone source has invalid SKILL.md frontmatter");
    }
    body = skillResourceBodySchema.parse({
      ...input,
      manifest: {
        ...input.manifest,
        id: identity.id
      },
      markdown: `---\nname: ${JSON.stringify(identity.id)}\ndescription: ${JSON.stringify(parsed.description)}\n---\n${parsed.body}`
    });
  }
  if (body.manifest.id !== identity.id) fail("Skill manifest identity does not match its resource");
  for (const file of body.files) {
    compatibleScope(context, identity, file.ref.owner);
    if (!sameResourceIdentity(file.ref.owner, identity) && (!source || !sameResourceIdentity(file.ref.owner, source.metadata.ref))) fail("Skill inventory cannot attach another resource's files; clone the source first");
  }
  if (body.resource_dependencies.length !== body.manifest.dependencies.skills.length) fail("Every declared skill dependency requires its exact resource revision");
  const resolved = new Set<string>();
  for (const ref of body.resource_dependencies) {
    compatibleScope(context, identity, ref);
    if (ref.id === identity.id) fail("Skill cannot depend on its own identity");
    const dependency = unwrapResource(await deps.repository.readRevision(context, ref));
    if (!dependency) fail("Exact skill dependency was not found");
    const key = `${dependency.body.manifest.id}@${dependency.body.manifest.version}`;
    if (resolved.has(key) || !body.manifest.dependencies.skills.some(entry => `${entry.id}@${entry.version}` === key)) fail("Skill resource dependency does not match its declared method dependency");
    resolved.add(key);
  }
  const files: SkillResourceBody["files"] = [];
  for (const file of body.files) {
    const bytes = await fileBytes(deps, context, file);
    // Check text encoding before publishing a referencing content revision.
    encoded(bytes, file.encoding);
    files.push(sameResourceIdentity(file.ref.owner, identity) ? file : {
      ...file,
      ref: unwrapResource(await deps.files.put(context, identity, {
        media_type: file.ref.media_type,
        bytes
      }))
    });
  }
  let portableSource = body.portable_source;
  if (portableSource && !sameResourceIdentity(portableSource.owner, identity)) {
    compatibleScope(context, identity, portableSource.owner);
    if (!source || !sameResourceIdentity(portableSource.owner, source.metadata.ref)) fail("Portable skill source belongs to another resource");
    const bytes = await readOwnedResourceBytes(deps.files, context, portableSource);
    if (await deps.bytesDigest.digest(bytes) !== portableSource.digest) fail("Portable skill source bytes do not match their exact digest");
    portableSource = unwrapResource(await deps.files.put(context, identity, { media_type: "application/zip", bytes }));
  }
  return {
    body: {
      ...body,
      files,
      ...(portableSource ? { portable_source: portableSource } : {})
    },
    dependencies: body.resource_dependencies
  };
}
async function validate(deps: SkillResourceOwnerDependencies, context: ResourceMutationContext, content: ResourceOwnedRevision<SkillResourceBody>): Promise<ResourceValidationOutcome> {
  let bundle: VerifiedCompiledSkillBundleV2;
  try {
    bundle = await compile(deps, context, content);
    await checkRuntime(deps, context, content, bundle);
  } catch (error) {
    return {
      state: "failed",
      issues: [error instanceof ResourceOwnerError ? error.message : "Skill runtime validation is unavailable"]
    };
  }
  if (!deps.evaluation) return {
    state: "pending",
    issues: ["Skill is compiled, but this host has no bounded example evaluator"]
  };
  const binding: SkillEvaluationBinding = {
    operation_id: context.operation_id,
    resource_ref: content.metadata.ref,
    bundle_digest: bundle.bundle_digest,
    examples_digest: sha256Schema.parse(await deps.digests.digest(content.body.examples))
  };
  const receipt = unwrapResource(await deps.evaluation.reconcile(context, {
    binding: structuredClone(binding),
    bundle,
    examples: structuredClone(content.body.examples)
  }));
  const parsed = evaluationOutcomeSchema.safeParse(receipt);
  if (!parsed.success) return {
    state: "failed",
    issues: ["Example evaluation returned an invalid receipt"]
  };
  const outcome = parsed.data;
  if (outcome.operation_id !== binding.operation_id || !sameResourceRevision(outcome.resource_ref, binding.resource_ref) || outcome.bundle_digest !== binding.bundle_digest || outcome.examples_digest !== binding.examples_digest) return {
    state: "failed",
    issues: ["Example evaluation receipt names another operation or skill version"]
  };
  if (outcome.state === "pending") return {
    state: "pending",
    in_flight: true,
    issues: outcome.issues
  };
  if (outcome.state === "unavailable") return {
    state: "pending",
    issues: outcome.issues
  };
  if (outcome.cases.length !== content.body.examples.length || new Set(outcome.cases.map(entry => entry.id)).size !== outcome.cases.length) return {
    state: "failed",
    issues: ["Example evaluation did not cover every declared case exactly once"]
  };
  const issues: string[] = [];
  for (const example of content.body.examples) {
    const found = outcome.cases.find(entry => entry.id === example.id);
    if (!found || found.checks.length !== example.criteria.length || new Set(found.checks.map(entry => entry.id)).size !== found.checks.length || example.criteria.some(criterion => !found.checks.some(entry => entry.id === criterion.id))) return {
      state: "failed",
      issues: ["Example evaluation did not cover every declared criterion exactly once"]
    };
    if (found.checks.some(check => !check.passed)) issues.push(`Example ${example.id} did not pass all declared criteria`);
  }
  return issues.length ? {
    state: "failed",
    issues
  } : {
    state: "passed",
    issues: []
  };
}
export class SkillResourceOwner extends TypedResourceOwner<SkillResourceBody> {
  readonly #dependencies: SkillResourceOwnerDependencies;
  constructor(dependencies: SkillResourceOwnerDependencies) {
    super(dependencies, {
      kind: "skill",
      body: skillResourceBodySchema,
      projectionRequired: () => false,
      prepare: (context, identity, body, source) => prepare(dependencies, context, identity, body, source),
      validate: (context, content) => validate(dependencies, context, content)
    });
    this.#dependencies = {
      ...dependencies
    };
  }
  /** Host-only exact candidate read. Trial admission must still check task grants and action authority. */
  readCandidateSource(rawContext: ResourceAccessContext, rawRef: ResourceRevisionRef): Promise<ResourceResult<SkillCandidateSource | undefined>> {
    return resourceOwnerResult(async () => {
      const context = snapshotResourceAccessContext(rawContext);
      const ref = snapshotResourceOwnerInput(rawRef, resourceRevisionRefSchema.refine(value => value.kind === "skill"));
      const current = unwrapResource(await this.get(context, { id: ref.id, kind: ref.kind, scope: ref.scope }));
      if (current?.state.status.lifecycle !== "live" || !sameResourceRevision(current.state.ref, ref)) return undefined;
      const content = unwrapResource(await this.readRevision(context, ref));
      if (!content) fail("Candidate skill source revision is missing");
      const bundle = await compile(this.#dependencies, context, content);
      const latest = unwrapResource(await this.get(context, { id: ref.id, kind: ref.kind, scope: ref.scope }));
      if (latest?.state.status.lifecycle !== "live" || !sameResourceRevision(latest.state.ref, ref) || latest.state.state_revision !== current.state.state_revision) return undefined;
      return { ref, bundle, examples: structuredClone(content.body.examples), resource_dependencies: structuredClone(content.body.resource_dependencies), state_revision: current.state.state_revision };
    });
  }
  /** Host-only structural read. This verifies source identity, never invocation authority. */
  readEffectiveSource(rawContext: ResourceAccessContext, rawRef: ResourceRevisionRef): Promise<ResourceResult<SkillEffectiveSource | undefined>> {
    return resourceOwnerResult(async () => {
      const context = snapshotResourceAccessContext(rawContext);
      const ref = snapshotResourceOwnerInput(rawRef, resourceRevisionRefSchema.refine(value => value.kind === "skill"));
      const current = unwrapResource(await this.get(context, { id: ref.id, kind: ref.kind, scope: ref.scope }));
      if (current?.state.status.lifecycle !== "live" || !current.state.status.effective_ref || !sameResourceRevision(current.state.status.effective_ref, ref)) return undefined;
      const content = unwrapResource(await this.readRevision(context, ref));
      if (!content) fail("Effective skill source revision is missing");
      const bundle = await compile(this.#dependencies, context, content);
      const latest = unwrapResource(await this.get(context, { id: ref.id, kind: ref.kind, scope: ref.scope }));
      if (latest?.state.status.lifecycle !== "live" || !latest.state.status.effective_ref || !sameResourceRevision(latest.state.status.effective_ref, ref)) return undefined;
      return { ref, bundle, resource_dependencies: structuredClone(content.body.resource_dependencies) };
    });
  }
  loadEffective(rawContext: ResourceAccessContext, rawIdentity: ResourceIdentity): Promise<ResourceResult<{
    readonly ref: ResourceRevisionRef;
    readonly bundle: VerifiedCompiledSkillBundleV2;
  } | undefined>> {
    return resourceOwnerResult(async () => {
      const context = snapshotResourceAccessContext(rawContext);
      const identity = snapshotResourceOwnerInput(rawIdentity, resourceIdentitySchema);
      const current = unwrapResource(await this.get(context, identity));
      const ref = current?.state.status.effective_ref;
      if (!ref || current?.state.status.lifecycle !== "live") return undefined;
      const content = unwrapResource(await this.readRevision(context, ref));
      if (!content) fail("Effective skill source revision is missing");
      const bundle = await compile(this.#dependencies, context, content);
      await checkRuntime(this.#dependencies, context, content, bundle);
      const latest = unwrapResource(await this.get(context, identity));
      if (latest?.state.status.lifecycle !== "live" || !latest.state.status.effective_ref || !sameResourceRevision(latest.state.status.effective_ref, ref)) return undefined;
      return {
        ref,
        bundle
      };
    });
  }
}
