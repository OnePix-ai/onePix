import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { z } from "zod";
import { canonicalCreationValue, unwrapResource, type ResourceMutationContext } from "@onepix/application";
import { KnowledgeResourceOwner, describeResource, knowledgeResourceBodySchema, skillResourceBodySchema } from "@onepix/library-management";
import { FileKnowledgeProjectionStore, FileResourceAttachmentStore, FileResourceCatalog, FileResourceIntentAdmissionStore, FileResourceOwnerRepository } from "@onepix/persistence";
import { executeSettingsResource } from "../src/internal/utility/resources/settings-service.js";
import { importSkillArchive } from "../src/internal/utility/resources/skill-archive-library.js";
import { writeSkillArchive } from "../src/internal/utility/resources/skill-archive.js";
import { importKnowledgeFile } from "../src/internal/utility/resources/task-selection.js";

const scope = { kind: "global" } as const;
const timestamp = "2026-11-01T10:00:00.000Z";
const later = "2026-11-01T10:01:00.000Z";
const context = (id: string, time = timestamp): ResourceMutationContext => ({
  actor: "user", task_scope: scope, allow_global: true, operation_id: `resource_operation_${id}`, timestamp: time,
});
const fields = { name: "Notes", summary: "", applicability: { stages: [], tags: [], languages: [], condition: "" } };
const source = { display_name: "事实.md", base64: Buffer.from("# 资料\nOriginal source").toString("base64") };
const conflict = { failure: { code: "operation_conflict" } };
const check = async () => {};
let root: string;
type Host = Parameters<typeof importKnowledgeFile>[0]["host"];
type Fixture = Pick<Host, "files" | "bytesDigest" | "knowledge" | "catalog"> & {
  inventory: Pick<Host["inventory"], "isSystemId">;
  repositories: Pick<Host["repositories"], "knowledge" | "skill">;
  ownerDependencies: Pick<Host["ownerDependencies"], "knowledge" | "skill">;
};
let host: Host;

// Empty library with real disk-backed owners. Reopening reconstructs every repository and admission store.
function open(beforeManifest?: () => Promise<void>) {
  const isSystemId = () => false;
  const files = new FileResourceAttachmentStore({ root, isSystemId, ...(beforeManifest ? { hooks: { beforeManifest } } : {}) });
  const bytesDigest = { digest: async (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex") };
  const dependencies = <T>(kind: "knowledge" | "skill", body: z.ZodType<T>) => ({
    repository: new FileResourceOwnerRepository({ root, kind, body, isSystemId }),
    admissions: new FileResourceIntentAdmissionStore({ root, kind, body, isSystemId }),
    digests: { digest: async (value: unknown) => createHash("sha256").update(canonicalCreationValue(value)).digest("hex") },
    isSystemId,
  });
  const knowledge = dependencies("knowledge", knowledgeResourceBodySchema);
  const skill = dependencies("skill", skillResourceBodySchema);
  const fixture: Fixture = {
    files, bytesDigest, inventory: { isSystemId }, ownerDependencies: { knowledge, skill },
    repositories: { knowledge: knowledge.repository, skill: skill.repository },
    knowledge: new KnowledgeResourceOwner({ ...knowledge, files, projections: new FileKnowledgeProjectionStore({ root, files }) }),
    catalog: new FileResourceCatalog({ root, system: async () => [], describe: describeResource }),
  };
  return fixture as Host;
}

async function createCollection(id: string) {
  const save = await executeSettingsResource({ host, check, context: context(id), action: {
    kind: "save_collection", id, fields, description: "Selected sources", expected_revision: null,
  } });
  if (save.kind !== "mutation" || save.outcome.receipt.resource_ref?.kind !== "knowledge") throw Error("Expected a collection");
  await executeSettingsResource({ host, check, context: context(`validate_${id}`), action: {
    kind: "lifecycle", action: "validate", resource_kind: "knowledge", id, expected_revision: 0, expected_state_revision: 0,
  } });
  return { ...save.outcome.receipt.resource_ref, kind: "knowledge" as const };
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "onepix-library-replay-"));
  host = open();
});
afterEach(async () => {
  if (root) await rm(root, { recursive: true, force: true });
});

it("replays a knowledge import after reopening the library without changing the capture time or revision", async ({ signal }) => {
  const collection_ref = await createCollection("collection");
  const request = { host, check, signal, source, collection_ref, context: context("import") };
  const first = await importKnowledgeFile(request);
  const reopened = open();
  const retry = { ...request, host: reopened, context: context("import", later) };
  expect(await importKnowledgeFile(retry)).toEqual(first);
  const saved = unwrapResource(await reopened.knowledge.get(retry.context, { kind: "knowledge", scope, id: first.ref.id }));
  expect(saved).toMatchObject({ content: { metadata: { ref: first.ref }, body: { collection: collection_ref, source: { captured_at: timestamp } } } });
  await expect(importKnowledgeFile({ ...retry, source: { ...source, base64: Buffer.from("changed").toString("base64") } })).rejects.toMatchObject(conflict);
});

it("rejects a different explicit collection for the same import operation", async ({ signal }) => {
  const request = { host, check, signal, source, collection_ref: await createCollection("imported-files"), context: context("target") };
  await importKnowledgeFile(request);
  await expect(importKnowledgeFile({ ...request, collection_ref: await createCollection("second") })).rejects.toMatchObject(conflict);
  await expect(importKnowledgeFile({ ...request, collection_ref: { ...request.collection_ref, revision: 1 } })).rejects.toMatchObject(conflict);
});

it("refuses an explicit import if the collection is disabled while saving attachments", async ({ signal }) => {
  const collection_ref = await createCollection("changed");
  const access = context("disabled");
  const identity = { kind: "knowledge" as const, scope, id: collection_ref.id };
  const current = unwrapResource(await host.knowledge.get(access, identity))!;
  let changed = false;
  const writer = open(async () => {
    if (changed) return;
    changed = true;
    await executeSettingsResource({ host, check, context: access, action: {
      kind: "set_enabled", resource_kind: "knowledge", id: identity.id, enabled: false,
      expected_revision: collection_ref.revision, expected_state_revision: current.state.state_revision,
    } });
  });
  await expect(importKnowledgeFile({ host: writer, check, signal, source, collection_ref, context: context("stale") }))
    .rejects.toMatchObject({ failure: { code: "dependency_conflict" } });
  const page = unwrapResource(await host.catalog.list(access, {
    scope, kinds: ["knowledge"], query: "", lifecycle: "all", defaults_only: false, limit: 64,
  }));
  expect(page.items.map(item => item.ref.id)).toEqual(["changed"]);
});

it("reserves the import operation ID against a second settings mutation", async ({ signal }) => {
  const request = { host, check, signal, source, collection_ref: await createCollection("reserved"), context: context("shared") };
  await importKnowledgeFile(request);
  await expect(executeSettingsResource({ host, check, context: context("shared", later), action: {
    kind: "save_collection", id: "extra", fields, description: "Unrelated collection", expected_revision: null,
  } })).rejects.toMatchObject(conflict);
});

it("uses one durable admission when a competing settings save arrives during a file import", async ({ signal }) => {
  const collection_ref = await createCollection("competition");
  const access = context("simultaneous");
  let saved = false;
  const writer = open(async () => {
    if (saved) return;
    await executeSettingsResource({ host, check, context: access, action: {
      kind: "save_collection", id: "competitor", fields, description: "Another request", expected_revision: null,
    } });
    saved = true;
  });
  await expect(importKnowledgeFile({ host: writer, check, signal, source, collection_ref, context: access }))
    .rejects.toMatchObject(conflict);
  expect(saved).toBe(true);
});

it("rejects an import using an existing settings operation ID", async ({ signal }) => {
  const collection_ref = await createCollection("taken");
  await expect(importKnowledgeFile({ host, check, signal, source, collection_ref, context: context("taken", later) })).rejects.toMatchObject(conflict);
});

it("replays document saves with fresh host timestamps and refuses different text", async () => {
  const collection = await createCollection("authored");
  const action = { kind: "save_document" as const, id: "notes", fields, collection, expected_revision: null, text: "Original text" };
  const first = await executeSettingsResource({ host, check, action, context: context("notes") });
  const retry = { host, check, action, context: context("notes", later) };
  expect(await executeSettingsResource(retry)).toEqual(first);
  await expect(executeSettingsResource({ ...retry, action: { ...action, text: "Different text" } })).rejects.toMatchObject(conflict);
});

it("preserves a leading byte order mark in the original document intent", async () => {
  const collection = await createCollection("unicode");
  const action = { kind: "save_document" as const, id: "unicode_notes", fields, collection, expected_revision: null, text: "\uFEFFOriginal text" };
  const first = await executeSettingsResource({ host, check, action, context: context("unicode_notes") });
  const retry = { host, check, action, context: context("unicode_notes", later) };
  expect(await executeSettingsResource(retry)).toEqual(first);
  await expect(executeSettingsResource({ ...retry, action: { ...action, text: "Original text" } })).rejects.toMatchObject(conflict);
});

it("replays an identical skill archive and rejects new bytes for the same operation", async () => {
  const archive = async (body: string) => Buffer.from(await writeSkillArchive(
    `---\nname: retain-facts\ndescription: Keep source facts\n---\n${body}\n`, [],
  )).toString("base64");
  const base64 = await archive("Preserve facts");
  const first = await importSkillArchive({ host, check, base64, context: context("archive") });
  const retry = { host, check, base64, context: context("archive", later) };
  expect(await importSkillArchive(retry)).toEqual(first);
  await expect(importSkillArchive({ ...retry, base64: await archive("Different instructions") })).rejects.toMatchObject(conflict);
});
