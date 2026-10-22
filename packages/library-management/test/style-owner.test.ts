import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, expect, it } from "vitest";
import { styleProfileBodySchema, type ResourceIdentity, type StyleProfileBody } from "@onepix/domain";
import { unwrapResource, type ResourceMutationContext, type ResourceOwnedCurrent } from "@onepix/application";
import { FileResourceOwnerRepository, resourceContentDigest } from "../../persistence/src/resource-owner-store.js";
import { FileResourceIntentAdmissionStore } from "../../persistence/src/resource-admission-store.js";
import { FileResourceAttachmentStore } from "../../persistence/src/resource-attachment-store.js";
import { canonicalAgentJson } from "../../persistence/src/agent-record-file.js";
import { StyleFontLoader } from "../../resources/src/node/style-font-loader.js";
import { StyleSourceValidator } from "../../resources/src/node/style-source-validator.js";
import { source } from "../../resources/test/style-profile-fixture.js";
import { StyleResourceOwner } from "../src/style-owner.js";

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
const scope = { kind: "global" } as const;
const identity = { id: "style.documentary", kind: "style", scope } as const;
const context = (id: string): ResourceMutationContext => ({ actor: "agent", task_scope: scope, allow_global: true, allow_global_write: true, operation_id: `resource_operation_${id}`, timestamp: "2026-09-08T00:00:00Z" });
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const fields = { name: "Documentary", summary: "Independent scene styling", applicability: { stages: [], tags: [], languages: [], condition: "" } };

async function setup(system?: ResourceOwnedCurrent<StyleProfileBody>) {
  const root = await mkdtemp(join(tmpdir(), "onepix-style-owner-")); roots.push(root);
  const isSystemId = (_kind: ResourceIdentity["kind"], id: string) => id === "style.builtin";
  const files = new FileResourceAttachmentStore({ root, isSystemId });
  const repository = new FileResourceOwnerRepository({ root, kind: "style", body: styleProfileBodySchema, isSystemId, readSystem: async () => system });
  const validation = new StyleSourceValidator({ files, fonts: new StyleFontLoader({ packagedRoot: resolve("resources"), files }) });
  const create = () => new StyleResourceOwner({
    repository, admissions: new FileResourceIntentAdmissionStore({ root, kind: "style", body: styleProfileBodySchema, isSystemId }),
    digests: { digest: async value => createHash("sha256").update(canonicalAgentJson(value)).digest("hex") },
    bytesDigest: { digest: async bytes => hash(bytes) }, isSystemId, files, validation,
  });
  const save = async (body: StyleProfileBody = source().body) => unwrapResource(await create().mutate(context("save"), { schema_version: 1, action: "create", identity, fields, body, reason: "Save the editable style" }));
  const current = async () => unwrapResource(await create().get(context("read"), identity))!;
  const action = async (id: string, action: "validate" | "rebuild_projection") => {
    const state = (await current()).state;
    return create().mutate(context(id), { schema_version: 1, action, identity, expected_revision: state.ref.revision, expected_state_revision: state.state_revision, reason: "Validate the exact saved source" });
  };
  return { root, files, repository, create, save, current, action };
}

it("saves a no-base style and validates real fonts without claiming a missing preview is ready", async () => {
  const test = await setup();
  await test.save();
  expect((await test.current()).content.body.layout_recipes).toEqual([]);
  unwrapResource(await test.action("validate", "validate"));
  expect((await test.current()).state.status).toMatchObject({ validation: { state: "passed" }, projection: { state: "pending" }, effective_ref: null });
  expect(unwrapResource(await test.action("preview", "rebuild_projection")).settlement).toBe("pending");
  expect((await test.current()).state.status.effective_ref).toBeNull();
  const ref = (await test.current()).content.metadata.ref;
  const defaultResult = await test.create().mutate(context("default"), { schema_version: 1, action: "set_default", change: { slot: { scope, kind: "style", purpose: "video" }, expected_revision: null, target: ref }, reason: "Do not activate an unrendered style" });
  expect(defaultResult).toMatchObject({ status: "error", error: { code: "validation_failed" } });
});

it("preserves a malformed custom-font candidate and protects builtins and stale updates", async () => {
  const test = await setup();
  const body = source().body;
  const font = unwrapResource(await test.files.put(context("font"), identity, { bytes: new TextEncoder().encode("wOF2"), media_type: "font/woff2" }));
  body.rules.fonts = [{ kind: "attachment", family: "Broken", file: font }];
  await test.save(body);
  unwrapResource(await test.action("validate", "validate"));
  expect((await test.current()).state.status.validation.state).toBe("failed");
  expect((await test.current()).content.body.rules.fonts).toEqual(body.rules.fonts);
  unwrapResource(await test.create().mutate(context("update"), { schema_version: 1, action: "update", identity, expected_revision: 0, fields, body: source().body, reason: "Repair the candidate font" }));
  const stale = await test.create().mutate(context("stale"), { schema_version: 1, action: "update", identity, expected_revision: 0, fields, body, reason: "Stale editor" });
  expect(stale).toMatchObject({ status: "error", error: { code: "revision_conflict" } });
  const protectedResult = await test.create().mutate(context("builtin"), { schema_version: 1, action: "create", identity: { ...identity, id: "style.builtin" }, fields, body: source().body, reason: "Cannot replace a builtin" });
  expect(protectedResult).toMatchObject({ status: "error", error: { code: "protected_resource" } });
});

it("clones original font bytes into the new owner while preserving history and exact replay", async () => {
  const test = await setup();
  const bytes = await readFile(resolve("resources/fonts/noto-sans-variable.woff2"));
  const file = unwrapResource(await test.files.put(context("font"), identity, { bytes, media_type: "font/woff2" }));
  const body = source().body;
  body.rules.fonts = [{ kind: "attachment", family: "Noto Sans", file }];
  await test.save(body);
  const original = (await test.current()).content.metadata.ref;
  const cloneId = { ...identity, id: "style.clone" };
  const intent = { schema_version: 1, action: "clone", identity: cloneId, source: original, reason: "Explore a variation" };
  const first = unwrapResource(await test.create().mutate(context("clone"), intent));
  expect(unwrapResource(await test.create().mutate(context("clone"), intent)).receipt).toEqual(first.receipt);
  const clone = unwrapResource(await test.create().get(context("read"), cloneId))!;
  expect(clone.content.metadata.derived_from).toEqual(original);
  expect(clone.content.metadata.ref.digest).not.toBe(original.digest);
  expect(clone.state.status.effective_ref).toBeNull();
  const font = clone.content.body.rules.fonts[0]!;
  expect(font.kind).toBe("attachment");
  if (font.kind !== "attachment") throw new Error("Missing copied source");
  expect(font.file.owner).toEqual(cloneId);
  expect(font.file.digest).toBe(hash(bytes));
  const page = unwrapResource(await test.files.readRange(context("read"), font.file, { offset: 0, limit: 64 }))!;
  expect([...page.bytes]).toEqual([...bytes.subarray(0, 64)]);
  expect((await test.current()).content.metadata.ref).toEqual(original);
  const borrowed = await test.create().mutate(context("borrow"), { schema_version: 1, action: "create", identity: { ...identity, id: "style.borrow" }, fields, body, reason: "Unowned references must be copied explicitly" });
  expect(borrowed).toMatchObject({ status: "error", error: { code: "scope_denied" } });
});

it("clones an exact protected builtin into an editable custom style without replacing the builtin", async () => {
  const content = source();
  content.metadata.origin = "system";
  content.metadata.ref.id = "style.builtin";
  content.metadata.ref.digest = resourceContentDigest(content);
  const ref = content.metadata.ref;
  const system: ResourceOwnedCurrent<StyleProfileBody> = { content, state: { ref, state_revision: 0, status: {
    lifecycle: "live", requested_enabled: true, effective_ref: ref,
    validation: { ref, state: "passed", issues: [] }, projection: { ref, state: "not_required", issues: [] },
  } } };
  const before = structuredClone(system), test = await setup(system);
  const intent = { schema_version: 1, action: "clone", identity, source: ref, reason: "Customize a protected style" };
  const first = unwrapResource(await test.create().mutate(context("clone-builtin"), intent));
  expect(unwrapResource(await test.create().mutate(context("clone-builtin"), intent)).receipt).toEqual(first.receipt);
  const clone = await test.current();
  expect(clone.content.metadata).toMatchObject({ origin: "agent", derived_from: ref, ref: { id: identity.id, revision: 0 } });
  expect(clone.content.body.rules.fonts).toEqual(content.body.rules.fonts);
  unwrapResource(await test.action("validate-clone", "validate"));
  expect((await test.current()).state.status.validation.state).toBe("passed");
  const edited = structuredClone(clone.content.body); edited.description = "A custom variation";
  unwrapResource(await test.create().mutate(context("edit-clone"), { schema_version: 1, action: "update", identity, expected_revision: 0, fields, body: edited, reason: "Edit only the custom copy" }));
  expect((await test.current()).content.metadata.ref.revision).toBe(1);
  expect(unwrapResource(await test.create().readRevision(context("builtin-read"), ref))).toEqual(before.content);
  expect(system).toEqual(before);
  expect(await test.create().mutate(context("edit-builtin"), { schema_version: 1, action: "update", identity: { ...identity, id: ref.id }, expected_revision: 0, fields, body: edited, reason: "Cannot edit a packaged identity" })).toMatchObject({ status: "error", error: { code: "protected_resource" } });
});
