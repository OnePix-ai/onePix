import { createHash } from "node:crypto";
import { skillArchiveMaxBytes } from "@onepix/contracts";
import { ResourceOwnerError, requireOwnerScope, unwrapResource, type ResourceMutationContext } from "@onepix/application";
import { sameResourceIdentity, sameResourceRevision, sameResourceScope, type ResourceIdentity, type ResourceRevisionRef } from "@onepix/domain";
import { describeResource, readOwnedResourceBytes, SkillResourceOwner, type SkillResourceBody } from "@onepix/library-management";
import { compileSkillBundleV2, parseSkillMarkdownV1, type SkillBundleManifestV2 } from "@onepix/skills";
import { packagedSkillProvenancePath } from "./packaged-inventory.js";
import { composePortableSkillMarkdown, parsePortableSkillMarkdown, readSkillArchive, writeSkillArchive } from "./skill-archive.js";
import type { createDesktopCreationResourceSources } from "./sources.js";

type Sources = Awaited<ReturnType<typeof createDesktopCreationResourceSources>>;
type ArchiveReadHost = Pick<Sources, "bytesDigest" | "files"> & { repositories: Pick<Sources["repositories"], "skill"> };
type ArchiveImportHost = ArchiveReadHost & Pick<Sources, "inventory" | "ownerDependencies">;
type ArchiveRequest = { context: ResourceMutationContext; check: () => Promise<void> };

export class InvalidSkillArchiveError extends ResourceOwnerError {
  constructor() { super("validation_failed", "Choose a valid Agent Skills archive within the skill file size limits"); }
}

export class SkillArchiveNameConflictError extends ResourceOwnerError {
  constructor() { super("revision_conflict", "A skill with this name already exists in the workspace"); }
}

// The original package keeps its directory layout. Only the native runtime's supported
// resources are mirrored into the editable skill; the archive itself confers no grants.
const isRuntimeFile = (path: string) => /^(assets|references|templates|tests)\//u.test(path);
const importReason = "Import user-selected Agent Skills archive";

export async function importSkillArchive(input: ArchiveRequest & { host: ArchiveImportHost; base64: string }) {
  const { host, context, check } = input;
  requireOwnerScope(context, context.task_scope);
  if (context.actor !== "user") throw new ResourceOwnerError("scope_denied", "Skill archive import requires the Settings user");
  await check();

  const bytes = Buffer.from(input.base64, "base64");
  if (!bytes.length || bytes.length > skillArchiveMaxBytes || bytes.toString("base64") !== input.base64) throw new InvalidSkillArchiveError();
  const archive = await readSkillArchive(bytes).catch(() => { throw new InvalidSkillArchiveError(); });
  const identity: ResourceIdentity = { id: resourceIdForPortableName(archive.name), kind: "skill", scope: context.task_scope };
  const fields = { name: archive.name, summary: [...archive.description].slice(0, 512).join(""), applicability: { stages: [], tags: [], languages: [], condition: "" } };
  const deps = host.ownerDependencies.skill;
  const owner = new SkillResourceOwner({ ...deps, files: host.files, bytesDigest: host.bytesDigest, runtime: { snapshot: async () => { throw new Error("Import does not run Skill evaluation"); } } });
  const original = unwrapResource(await deps.admissions.readOriginal(context, context.operation_id));
  await check();
  let body: SkillResourceBody;
  if (original) {
    const primary = original.command.primary;
    const digest = await host.bytesDigest.digest(bytes);
    if (original.command.action !== "create" || primary?.kind !== "content" || !sameResourceIdentity(primary.content.metadata.ref, identity) || primary.content.body.portable_source?.digest !== digest) {
      throw new ResourceOwnerError("operation_conflict", "The original operation belongs to a different skill archive");
    }
    body = primary.content.body;
  } else {
    if (host.inventory.isSystemId("skill", identity.id) || unwrapResource(await owner.get(context, identity))) throw new SkillArchiveNameConflictError();
    await check();
    const manifest: SkillBundleManifestV2 = {
      schema_version: 2,
      id: identity.id,
      version: "1.0.0",
      description: archive.description,
      capabilities: ["text"],
      dependencies: { commands: [], skills: [] },
      execution: { completion_artifact_kinds: ["text"], max_turns: 4, max_retries: 0, worker_role: "skill-worker" },
      permissions: { browser: false, scripts: false, credential_slots: [], network_hosts: [], workspace_prefixes: [] },
    };
    const parsed = parsePortableSkillMarkdown(archive.markdown);
    const markdown = `---\nname: ${JSON.stringify(identity.id)}\ndescription: ${JSON.stringify(archive.description)}\n---\n${parsed.body}`;
    const runtimeFiles = archive.files.filter(file => isRuntimeFile(file.path));
    try {
      await compileSkillBundleV2({ schema_version: 2, manifest, files: [
        { path: "SKILL.md", media_type: "text/markdown", encoding: "utf8", content: markdown },
        ...runtimeFiles.map(({ path, media_type, encoding, bytes }) => ({ path, media_type, encoding, content: Buffer.from(bytes).toString(encoding) })),
      ] }, host.bytesDigest);
    } catch {
      throw new InvalidSkillArchiveError();
    }
    const files: SkillResourceBody["files"] = [];
    for (const { path, bytes, encoding, media_type } of runtimeFiles) {
      await check();
      files.push({ path, encoding, ref: unwrapResource(await host.files.put(context, identity, { media_type, bytes })) });
    }
    await check();
    const portable_source = unwrapResource(await host.files.put(context, identity, { media_type: "application/zip", bytes }));
    body = {
      schema_version: 1, manifest, markdown, files, portable_source, resource_dependencies: [],
      examples: [{ id: "import-example", input: "Apply the skill to a representative request.", execution: { kind: "text" }, criteria: [{ id: "follow-instructions", instruction: "The response follows the skill instructions and states any missing inputs." }] }],
    };
  }

  await check();
  const outcome = await owner.mutate(context, { schema_version: 1, action: "create", identity, fields, body, reason: importReason });
  if (!original && outcome.status === "error" && outcome.error.code === "revision_conflict") throw new SkillArchiveNameConflictError();
  const ref = unwrapResource(outcome).receipt.resource_ref;
  const version = ref && unwrapResource(await host.repositories.skill.readVersion(context, ref));
  if (!version) throw new ResourceOwnerError("recovery_required", "The committed skill revision could not be read");
  await check();
  return describeResource({ metadata: version.content.metadata, state: version.recorded_state, defaults: [] }, context, { system_protected: false });
}

export async function exportSkillArchive(input: ArchiveRequest & { host: ArchiveReadHost; ref: ResourceRevisionRef }) {
  const { host, context, check, ref } = input;
  if (context.actor !== "user" || ref.kind !== "skill" || !sameResourceScope(context.task_scope, ref.scope)) {
    throw new ResourceOwnerError("scope_denied", "Skill export must use the exact Settings workspace");
  }
  await check();
  const version = unwrapResource(await host.repositories.skill.readRevision(context, ref));
  if (!version || !sameResourceRevision(version.metadata.ref, ref)) throw new ResourceOwnerError("not_found", "The selected skill revision is unavailable");
  const { body } = version;
  const current = parseSkillMarkdownV1(body.markdown);
  const read = async (file: NonNullable<SkillResourceBody["portable_source"]>) => {
    if (!sameResourceIdentity(file.owner, ref)) throw new ResourceOwnerError("scope_denied", "Skill attachment belongs to another resource");
    await check();
    const bytes = await readOwnedResourceBytes(host.files, context, file);
    if (await host.bytesDigest.digest(bytes) !== file.digest) throw new ResourceOwnerError("recovery_required", "Skill attachment bytes do not match the selected version");
    return bytes;
  };
  const original = body.portable_source ? await readSkillArchive(await read(body.portable_source)) : undefined;
  const name = original && resourceIdForPortableName(original.name) === ref.id ? original.name : portableName(ref.id);
  const markdown = composePortableSkillMarkdown({ name, description: [...current.description].slice(0, 1024).join(""), body: current.body, ...(original ? { original: original.markdown } : {}) });
  const files = (original?.files ?? []).filter(file => !isRuntimeFile(file.path)).map(({ path, bytes }) => ({ path, bytes }));
  for (const file of body.files) {
    if (version.metadata.origin === "system" && file.path === packagedSkillProvenancePath) continue;
    files.push({ path: file.path, bytes: await read(file.ref) });
  }
  const bytes = await writeSkillArchive(markdown, files);
  await check();
  return { name, base64: Buffer.from(bytes).toString("base64") };
}

function resourceIdForPortableName(name: string): string {
  if (/^[a-z]/u.test(name)) return name;
  // Standard names can begin with a digit. A dot reserves their internal form away
  // from ordinary standard names while still satisfying the existing resource ID.
  if (name.length <= 58) return `skill.${name}`;
  const suffix = createHash("sha256").update(name).digest("hex").slice(0, 16);
  return `skill.${name.slice(0, 41)}.${suffix}`;
}

function portableName(id: string): string {
  return id.replace(/[^a-z0-9]+/gu, "-").slice(0, 64).replace(/^-+|-+$/gu, "");
}
