import { z } from "zod";
import { workspaceOperationSchema, workspacePathPermissionsSchema, workspacePathAllows, workspaceSubtreeAllows } from "@onepix/agent-contracts";
import { canonicalCreationValue, ResourceOwnerError, requireOwnerScope, snapshotResourceAccessContext, snapshotResourceOwnerInput, unwrapResource, type ResourceAccessContext, type ResourceResult } from "@onepix/application";
import { creationResearchActionSchema, resourceRevisionRefSchema, sameResourceRevision, sameResourceScope, toolReferenceSchema, type ResourceRevisionRef } from "@onepix/domain";
import { SkillRegistry, compiledSkillBundleV2Schema, verifyCompiledSkillBundleV2, type SkillBundleDigestPort, type SkillBundleManifestV2 } from "@onepix/skills";
import type { SkillEffectiveSource, SkillRuntimePort, SkillRuntimeSnapshot } from "./skill-owner.js";

export type SkillRuntimeGrants = Omit<SkillRuntimeSnapshot, "skills">;
export interface TaskBoundSkillRuntimeOptions {
  readonly bytesDigest: SkillBundleDigestPort;
  /** Trusted original-task grants; absence never falls back to manifest or packaged defaults.
   * Retain the same immutable ToolRegistry instance during one build. */
  readonly resolveGrants: (context: ResourceAccessContext) => Promise<SkillRuntimeGrants | undefined>;
  readonly sources: {
    readEffectiveSource(context: ResourceAccessContext, ref: ResourceRevisionRef): Promise<ResourceResult<SkillEffectiveSource | undefined>>;
  };
}
const exactRef = resourceRevisionRefSchema.refine(ref => ref.kind === "skill", "Expected exact Skill revision");
const requestedSchema = z.array(exactRef).max(128);
const strings = (count: number) => z.array(z.string().min(1).max(4096)).max(count);
const grantDataSchema = z.object({
  commands: z.array(toolReferenceSchema).max(4096),
  capabilities: strings(4096),
  permissions: z.object({ browser: z.boolean(), scripts: z.boolean(), credential_slots: strings(32), network_hosts: strings(64), workspace_prefixes: strings(64) }).strict(),
  effect_availability: z.object({ schema_version: z.literal(1),
    workspace: z.object({ root_id: z.string().min(1), grant_id: z.string().min(1), revision: z.number().int().nonnegative(), revoked: z.boolean(), output_prefix: z.string().min(1), readable_prefixes: z.array(z.string()).max(64), writable_prefixes: z.array(z.string()).max(64), protected_prefixes: z.array(z.string()).max(64), path_permissions: workspacePathPermissionsSchema.optional(), operations: z.array(workspaceOperationSchema).max(13), trial_output_prefix: z.string().min(1).optional() }).strict().optional(),
    research: z.object({ policy_digest: z.string().regex(/^[a-f0-9]{64}$/u), network_policy: z.literal("public_only"), allowed_actions: z.array(creationResearchActionSchema).max(14) }).strict().optional(),
    media: z.object({ commands: z.array(toolReferenceSchema).max(2) }).strict().optional(),
  }).strict().optional(),
}).strict();
const sourcePinsSchema = z.object({ ref: exactRef, resource_dependencies: z.array(exactRef).max(64) }).strict();
function fail(message: string): never { throw new ResourceOwnerError("validation_failed", message); }
function prefixContains(granted: string, requested: string): boolean {
  const base = granted.replace(/\/$/u, "").normalize("NFC");
  const path = requested.replace(/\/$/u, "").normalize("NFC");
  return path === base || path.startsWith(`${base}/`);
}
/** Shared with the top-level owner; containment never grants a declared permission. */
export function requireSkillRuntimeGrants(manifest: SkillBundleManifestV2, grants: Pick<SkillRuntimeGrants, "capabilities" | "permissions"> & Partial<Pick<SkillRuntimeGrants, "commands" | "effect_availability">>): void {
  const effects = manifest.effect_requirements;
  const requested = manifest.permissions, granted = grants.permissions;
  if (effects && manifest.dependencies.commands.some(command => command.id.startsWith("library.") || command.id.startsWith("render-style."))) fail("unsupported_owner: obsolete configuration/library command dependency");
  if (effects && (requested.browser || requested.scripts || requested.credential_slots.length || requested.network_hosts.length || requested.workspace_prefixes.length)) fail("unsupported_permission_projection: effect methods require typed permissions only");
  if (manifest.capabilities.some(name => !grants.capabilities.includes(name))) fail("Skill requires a capability that this task has not been granted");
  if (requested.browser && !granted.browser || requested.scripts && !granted.scripts || requested.credential_slots.some(name => !granted.credential_slots.includes(name)) || requested.network_hosts.some(host => !granted.network_hosts.some(allowed => allowed.toLowerCase() === host.toLowerCase())) || requested.workspace_prefixes.some(path => !granted.workspace_prefixes.some(allowed => prefixContains(allowed, path)))) fail("Skill permissions exceed the task's existing grants");
  if (!effects) return;
  const available = grants.effect_availability;
  if (!available) fail("capability_unavailable: original task effect availability is absent");
  const command = (id: string, version = "1.0.0") => grants.commands?.some(ref => ref.id === id && ref.version === version) ?? false;
  if (effects.workspace) {
    const owner = available.workspace;
    if (!owner || owner.revoked) fail(owner?.revoked ? "grant_revoked: workspace grant was revoked" : "capability_unavailable: workspace owner is absent");
    if (!owner.root_id || !owner.grant_id || !owner.output_prefix) fail("scope_denied: workspace root or grant identity is absent");
    for (const operation of [...effects.workspace.read_operations, ...effects.workspace.write_operations]) {
      if (!owner.operations.includes(operation) || !command(`workspace.${operation}`)) fail("capability_unavailable: workspace operation is unavailable");
    }
    if (effects.workspace.write_operations.length) {
      if (effects.workspace.write_scope !== "trial-output") fail("scope_denied: effect workspace writes require trial-output scope");
      const target = owner.trial_output_prefix ?? `${owner.output_prefix}/skill-trials`;
      if (!workspaceSubtreeAllows(owner, target, "write")) fail("scope_denied: workspace trial output is outside the original grant");
    }
    if (effects.workspace.read_operations.length && ![...owner.readable_prefixes, ...(owner.path_permissions ?? []).filter(rule => rule.read !== undefined).map(rule => rule.path)].some(path => workspacePathAllows(owner, path, "read"))) fail("scope_denied: workspace has no readable paths");
  }
  if (effects.research) {
    const owner = available.research;
    if (!owner || owner.network_policy !== "public_only") fail("capability_unavailable: original public research authorization is absent");
    for (const action of effects.research.actions) if (!owner.allowed_actions.includes(action) || !command(action)) fail("capability_unavailable: research action is unavailable");
  }
  if (effects.media) {
    const owner = available.media;
    if (!owner) fail("capability_unavailable: original creation authorization is absent");
    for (const ref of effects.media.commands) if (!owner.commands.some(current => current.id === ref.id && current.version === ref.version) || !command(ref.id, ref.version)) fail("capability_unavailable: media command is unavailable");
  }
}
function createRegistry(grants: Pick<SkillRuntimeGrants, "tools" | "commands">, bundles: readonly SkillEffectiveSource["bundle"][] = []): SkillRegistry {
  try { return new SkillRegistry(grants.tools, [], grants.commands, bundles); }
  catch { return fail("Skill runtime tools, commands or exact Skill dependencies are unavailable"); }
}
function sourceIdentity(source: SkillEffectiveSource): string {
  return canonicalCreationValue({ ref: source.ref, resource_dependencies: source.resource_dependencies, bundle_digest: source.bundle.bundle_digest });
}

/** On-demand exact closure, not an invocation grant or a global catalog scan. */
export class TaskBoundSkillRuntime implements SkillRuntimePort {
  readonly #options: TaskBoundSkillRuntimeOptions;
  constructor(options: TaskBoundSkillRuntimeOptions) {
    if (typeof options.bytesDigest?.digest !== "function" || typeof options.resolveGrants !== "function" || typeof options.sources?.readEffectiveSource !== "function") throw Error("Skill runtime requires original task grants and structural sources");
    this.#options = { ...options };
  }
  async #grants(context: ResourceAccessContext): Promise<SkillRuntimeGrants> {
    const raw = await this.#options.resolveGrants(snapshotResourceAccessContext(context));
    if (!raw) return fail("Original task Skill grants are unavailable");
    const data = snapshotResourceOwnerInput({ commands: raw.commands, capabilities: raw.capabilities, permissions: raw.permissions, ...(raw.effect_availability ? { effect_availability: raw.effect_availability } : {}) }, grantDataSchema);
    // The real registry verifies ToolRegistry identity; its prototype is never serialized/cloned.
    createRegistry({ tools: raw.tools, commands: data.commands });
    const { effect_availability, ...plain } = data;
    return { ...plain, ...(effect_availability ? { effect_availability: effect_availability as NonNullable<SkillRuntimeGrants["effect_availability"]> } : {}), tools: raw.tools };
  }
  async #read(context: ResourceAccessContext, ref: ResourceRevisionRef): Promise<SkillEffectiveSource> {
    const raw = unwrapResource(await this.#options.sources.readEffectiveSource(snapshotResourceAccessContext(context), structuredClone(ref)));
    if (!raw) return fail("An exact Skill dependency is no longer live and effective");
    const pins = snapshotResourceOwnerInput({ ref: raw.ref, resource_dependencies: raw.resource_dependencies }, sourcePinsSchema);
    const compiled = compiledSkillBundleV2Schema.parse(raw.bundle);
    const bundle = await verifyCompiledSkillBundleV2(compiled, this.#options.bytesDigest);
    if (!sameResourceRevision(pins.ref, ref) || bundle.manifest.id !== ref.id) return fail("Structural Skill source differs from the exact requested identity");
    return { ...pins, bundle };
  }
  async snapshot(rawContext: ResourceAccessContext, rawRequired: readonly ResourceRevisionRef[]): Promise<SkillRuntimeSnapshot> {
    const context = snapshotResourceAccessContext(rawContext);
    const required = snapshotResourceOwnerInput(rawRequired, requestedSchema);
    for (const ref of required) requireOwnerScope(context, ref.scope);
    const grants = await this.#grants(context);
    const sources = new Map<string, { source: SkillEffectiveSource; height: number }>();
    const active = new Set<string>(), identities = new Map<string, string>();
    const visit = async (ref: ResourceRevisionRef, depth: number): Promise<number> => {
      if (depth > 32) return fail("Skill dependency closure exceeds 32 levels");
      const key = canonicalCreationValue(ref);
      if (active.has(key)) return fail("Skill dependency cycle detected");
      const previous = sources.get(key);
      if (previous) {
        if (depth + previous.height - 1 > 32) return fail("Skill dependency closure exceeds 32 levels");
        return previous.height;
      }
      if (sources.size + active.size >= 128) return fail("Skill dependency closure exceeds 128 nodes");
      active.add(key);
      const source = await this.#read(context, ref);
      requireSkillRuntimeGrants(source.bundle.manifest, grants);
      const identity = `${source.bundle.manifest.id}@${source.bundle.manifest.version}`;
      if (identities.has(identity) && identities.get(identity) !== key) return fail("Ambiguous Skill identity/version names different exact sources");
      identities.set(identity, key);
      const declared = source.bundle.manifest.dependencies.skills;
      if (declared.length !== source.resource_dependencies.length) return fail("Every manifest Skill dependency requires an exact source pin");
      let height = 1;
      const resolved = new Set<string>();
      for (const dependency of source.resource_dependencies) {
        requireOwnerScope(context, dependency.scope);
        if (dependency.scope.kind !== "global" && !sameResourceScope(source.ref.scope, dependency.scope)) return fail("Skill cannot retain another project's private dependency");
        height = Math.max(height, 1 + await visit(dependency, depth + 1));
        const child = sources.get(canonicalCreationValue(dependency))!.source.bundle.manifest;
        const childIdentity = `${child.id}@${child.version}`;
        if (resolved.has(childIdentity) || !declared.some(entry => entry.id === child.id && entry.version === child.version)) return fail("Manifest Skill dependency differs from its exact source pin");
        resolved.add(childIdentity);
      }
      active.delete(key);
      sources.set(key, { source, height });
      return height;
    };
    for (const ref of required) await visit(ref, 1);
    const skills = [...sources.values()].map(({ source }) => ({ ref: source.ref, bundle: source.bundle }));
    const registry = createRegistry(grants, skills.map(entry => entry.bundle));
    for (const entry of skills) {
      if (registry.resolveRuntime({ id: entry.bundle.manifest.id, version: entry.bundle.manifest.version })?.bundle_digest !== entry.bundle.bundle_digest) return fail("Skill registry resolved different dependency bytes");
    }
    // Re-read original source identity/bytes/effective status, then grants after asynchronous work.
    // This is not a cross-store transaction; actual command use still checks its current authority.
    for (const { source } of sources.values()) {
      if (sourceIdentity(await this.#read(context, source.ref)) !== sourceIdentity(source)) return fail("Effective Skill source changed while building runtime");
    }
    const latest = await this.#grants(context);
    const plain = ({ tools: _tools, ...data }: SkillRuntimeGrants) => data;
    if (latest.tools !== grants.tools || canonicalCreationValue(plain(latest)) !== canonicalCreationValue(plain(grants))) return fail("Original task Skill grants changed while building runtime");
    return { ...grants, skills };
  }
}
