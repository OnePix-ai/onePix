import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { z } from "zod";
import { unwrapResource, type ResourceAccessContext, type ResourceOwnerCommit } from "@onepix/application";
import { FileResourceOwnerRepository, resourceContentDigest, resourceOwnerCommandDigest } from "../src/resource-owner-store.js";
const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
const body = z.object({ text: z.string() }).strict();
type Body = z.infer<typeof body>;
const scope = { kind: "global" } as const, timestamp = "2026-09-09T00:00:00Z";
const access: ResourceAccessContext = { actor: "agent", task_scope: scope, allow_global: true };
const identity = { kind: "memory", id: "memory.preference", scope } as const;
async function setup() { const root = await mkdtemp(join(tmpdir(), "onepix-resource-publication-")); roots.push(root); const options = { root, kind: "memory" as const, body, isSystemId: (_kind: string, id: string) => id === "memory.system" }; return { root, options, owner: new FileResourceOwnerRepository(options) }; }
function contentCommand(previous?: ResourceOwnerCommit<Body>): ResourceOwnerCommit<Body> {
 const old = previous?.primary;
 const revision = old ? old.state.ref.revision + 1 : 0;
 const content = { metadata: { schema_version: 1 as const, ref: { ...identity, revision, digest: "0".repeat(64) }, name: "字幕", summary: "偏好", applicability: { stages: [], tags: [], languages: [], condition: "" }, origin: "user" as const, dependencies: [], created_at: timestamp, updated_at: timestamp }, body: { text: revision ? "AI 修改的偏好" : "用户原始偏好" } };
 content.metadata.ref.digest = resourceContentDigest(content); const ref = content.metadata.ref;
 return { schema_version: 1, action: old ? "update" : "create", primary: { kind: "content", expected_revision: old?.state.ref.revision ?? null, expected_state_revision: old?.state.state_revision ?? null, content, state: { ref, state_revision: old ? old.state.state_revision + 1 : 0, status: { lifecycle: "live", requested_enabled: true, effective_ref: ref, validation: { ref, state: "passed", issues: [] }, projection: { ref, state: "not_required", issues: [] } } } }, default_changes: [] };
}
function context(command: ResourceOwnerCommit<Body>, id: string, actor: ResourceAccessContext["actor"], write: Pick<ResourceAccessContext, "allow_global_write"> = {}) { const base = { ...access, ...write, actor, timestamp, operation_id: `resource_operation_${id}` }; return { ...base, command_digest: resourceOwnerCommandDigest(command, base) }; }
it("returns each exact revision's committed writer instead of inherited origin or later lifecycle actor", async () => {
 const f = await setup(); const original = contentCommand(), originalContext = context(original, "user_save", "user");
 const receipt = unwrapResource(await f.owner.commit(originalContext, original)); const ref = original.primary!.state.ref;
 expect(await f.owner.readPublication(access, ref)).toEqual({ status: "ok", value: { schema_version: 1, ref, actor: "user", task_scope: scope, operation_id: receipt.operation_id, command_digest: receipt.command_digest, committed_at: receipt.committed_at } });
 const edit = contentCommand(original), editContext = context(edit, "agent_edit", "agent", { allow_global_write: true }); unwrapResource(await f.owner.commit(editContext, edit)); const edited = edit.primary!.state.ref;
 expect(unwrapResource(await f.owner.readRevision(access, edited))?.metadata.origin).toBe("user");
 const prior = edit.primary!.state;
 const trash: ResourceOwnerCommit<Body> = { schema_version: 1, action: "trash", default_changes: [], primary: { kind: "state", expected_revision: edited.revision, expected_state_revision: prior.state_revision, state: { ...prior, state_revision: prior.state_revision + 1, status: { ...prior.status, lifecycle: "trashed", requested_enabled: false, effective_ref: null } } } };
 unwrapResource(await f.owner.commit(context(trash, "user_trash", "user"), trash));
 const restarted = new FileResourceOwnerRepository(f.options);
 expect(unwrapResource(await restarted.readPublication(access, edited))).toMatchObject({ actor: "agent", operation_id: editContext.operation_id, ref: edited });
 expect(unwrapResource(await restarted.readPublication(access, ref))).toMatchObject({ actor: "user", operation_id: originalContext.operation_id });
});
it("does not turn unpublished original content or a protected builtin into a user publication", async () => {
 const f = await setup(), command = contentCommand(), ref = command.primary!.state.ref;
 const interrupted = new FileResourceOwnerRepository({ ...f.options, hooks: { afterBody: async () => { throw Error("before commit"); } } });
 expect((await interrupted.commit(context(command, "interrupted", "user"), command)).status).toBe("error");
 expect(await f.owner.readPublication(access, ref)).toEqual({ status: "ok", value: undefined });
 expect(await f.owner.readPublication(access, { ...ref, id: "memory.system" })).toEqual({ status: "ok", value: undefined });
});
it("rejects inaccessible kinds/scopes and forged exact refs", async () => {
 const f = await setup(), command = contentCommand(); unwrapResource(await f.owner.commit(context(command, "save", "user"), command)); const ref = command.primary!.state.ref;
 expect(await f.owner.readPublication(access, { ...ref, digest: "f".repeat(64) })).toEqual({ status: "ok", value: undefined });
 expect((await f.owner.readPublication({ ...access, allow_global: false }, ref)).status).toBe("error");
 expect((await f.owner.readPublication(access, { ...ref, kind: "skill" })).status).toBe("error");
 expect((await f.owner.readPublication(access, { ...ref, scope: { kind: "project", project_id: `project_${"b".repeat(26)}` } })).status).toBe("error");
});
it.each(["missing", "corrupt"])("verifies %s original content rather than returning a journal-only authorship assertion", async failure => {
 const f = await setup(), command = contentCommand(); unwrapResource(await f.owner.commit(context(command, "save", "user"), command)); const ref = command.primary!.state.ref;
 const directory = join(f.root, "resource-memory-revisions-v1"); const files = await readdir(directory); const name = files.find(name => name.endsWith(".json"))!;
 const before = await readFile(join(directory, name)); expect(before.length).toBeGreaterThan(0);
 if (failure === "missing") await rm(join(directory, name)); else await writeFile(join(directory, name), "{broken");
 expect((await f.owner.readPublication(access, ref)).status).toBe("error");
 expect((await new FileResourceOwnerRepository(f.options).readPublication(access, ref)).status).toBe("error");
});
it("keeps publication immutable under receipt replay and caller mutation", async () => {
 const f = await setup(), command = contentCommand(), ctx = context(command, "save", "user"); const receipt = unwrapResource(await f.owner.commit(ctx, command)); const ref = command.primary!.state.ref;
 const publication = unwrapResource(await f.owner.readPublication(access, ref))!;
 const original = structuredClone(publication); publication.actor = "agent"; publication.ref.digest = "f".repeat(64);
 expect(unwrapResource(await f.owner.commit(ctx, command))).toEqual(receipt);
 expect(unwrapResource(await f.owner.readPublication(access, ref))).toEqual(original);
});
