import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { runAgentCli, type CreationCliCommand } from "@onepix/agent-execution";
import { nativeFsGuardTarget } from "../src/internal/native-fs-guard/startup.js";
import { writeSkillArchive } from "../src/internal/utility/resources/skill-archive.js";
import { createStandaloneCreationHost } from "../src/standalone.js";
import { DesktopTaskResourceService } from "../src/internal/utility/resources/task-selection-service.js";
import type { UtilityEvent } from "@onepix/contracts";

let home: string;
let host: Awaited<ReturnType<typeof createStandaloneCreationHost>>;
const scope = { kind: "global" };
const fields = { name: "Script", summary: "Short", applicability: { stages: [], tags: [], languages: [], condition: "" } };
const operation = (id: string) => ({ operation_id: "resource_operation_cli_" + id });
const asset = (digit: string) => ({ operation_id: "material_operation_" + digit.repeat(32) });
async function run(command: CreationCliCommand, params: object, expected = 0) {
  return invoke(command, { schema_version: 1, scope, ...params }, expected);
}
async function invoke(command: CreationCliCommand, input: object, expected = 0) {
  let output = "";
  const exit = await runAgentCli([command, "test.json"], {
    readText: async () => JSON.stringify(input),
    stdout: s => { output += s; }, stderr: () => {},
  }, host);
  const result = JSON.parse(output);
  expect(exit, command + " " + output.slice(0, 380)).toBe(expected);
  return result.value ?? result;
}

beforeAll(async () => {
  home = await realpath(await mkdtemp(join(tmpdir(), "onepix-library-cli-")));
  host = await createStandaloneCreationHost({
    schema_version: 1, onePixRoot: join(home, ".onepix"), resourcesRoot: resolve("resources"),
    nativeFsGuardResourcesRoot: resolve(".cache/native-fs-guard", nativeFsGuardTarget(process.platform, process.arch)),
    repositoryRoot: resolve("."), documentRuntimeRoot: resolve("apps/desktop/out/document-runtime"),
    executionMode: "development",
  });
}, 120_000);
afterAll(async () => {
  try { await host?.close(); }
  finally { if (home) await rm(home, { recursive: true, force: true }); }
}, 30_000);

it("does not report a settled but unsuccessful validation as completed", async () => {
  const id = "guide";
  const validation = { id, expected_revision: 0, expected_state_revision: 0, ...operation("evaluate") };
  const receipt = {
    schema_version: 1 as const, action: "validate" as const, ...operation("evaluate"), catalog_revision: 2,
    resource_ref: { kind: "skill" as const, scope: { kind: "global" as const }, id, revision: 0, digest: "a".repeat(64) },
    default_bindings: [], committed_at: new Date().toISOString(), command_digest: "c".repeat(64), state_revision: 1,
    result: { saved: true as const, live: true, enabled: false, validation: "pending" as const, projection: "not_required" as const },
  };
  const evaluator = vi.spyOn(DesktopTaskResourceService.prototype, "invoke");
  try {
    for (const state of ["failed", "pending", "passed"] as const) {
      const completion_receipt = {
        ...receipt, ...operation("settled"), state_revision: 2, catalog_revision: 3, result: { ...receipt.result, validation: state },
      };
      evaluator.mockResolvedValueOnce({ kind: "settings", value: { kind: "mutation", outcome: { receipt, completion_receipt, settlement: "settled" } } });
      const value = await run("skill-validate", validation, state === "passed" ? 0 : state === "failed" ? 5 : 12);
      expect(value.outcome.completion_receipt.result.validation).toBe(state);
    }
  } finally { evaluator.mockRestore(); }
});

it("imports a source to the selected knowledge collection, reads its section and rejects a stale edit", async () => {
  const id = "cli-selected";
  const request = { id, fields, description: "Notes", expected_revision: null, ...operation("create") };
  const made = await run("knowledge-collection-save", request);
  const receipt = made.outcome.receipt;
  expect(receipt.resource_ref).toMatchObject({ id, scope, revision: 0 });
  expect((await run("knowledge-collection-save", request)).outcome.receipt).toEqual(receipt);
  expect(await run("knowledge-operation", operation("create"))).toMatchObject({ status: "committed", receipt });
  expect(await run("knowledge-operation", operation("unknown"))).toEqual({ status: "absent" });
  const stale = await run("knowledge-collection-save", { ...request, ...operation("stale") }, 3);
  expect(stale.error).toBe("REVISION_CONFLICT");
  expect(stale.current).toMatchObject({ ref: receipt.resource_ref, state_revision: 0 });
  await run("knowledge-validate", { id, expected_revision: 0, expected_state_revision: receipt.state_revision, ...operation("validate") });
  const current = await run("knowledge-get", { id });
  const chosen = current.descriptor.status.effective_ref;
  const binding = (await run("knowledge-get-default", {})).binding;
  const select = { expected_revision: binding?.revision ?? null, target: chosen, ...operation("select_default") };
  await run("knowledge-set-default", select);
  const selected = (await run("knowledge-get-default", {})).binding;
  expect(selected.target).toEqual(chosen);
  await run("knowledge-set-default", { ...operation("clear_default"), expected_revision: selected.revision, target: null });
  expect((await run("knowledge-get-default", {})).binding.target).toBeNull();
  const writeDoc = { ...operation("new_document"), collection_ref: chosen, id: "note", expected_revision: null, fields, text: "Opening" };
  const first = (await run("knowledge-document-save", writeDoc)).outcome.receipt.resource_ref;
  const edit = { ...writeDoc, ...operation("edit_document"), expected_revision: 0, text: "Updated" };
  const updated = (await run("knowledge-document-save", edit)).outcome.receipt.resource_ref;
  expect((await run("knowledge-history", { id: "note" })).page.items).toEqual([first, updated]);
  expect((await run("knowledge-read-section", { ref: updated, section_id: "text" })).page.text).toBe("Updated");
  const restore = { id: "note", expected_revision: 1, expected_state_revision: 1, source: first, ...operation("revert") };
  const reverted = (await run("knowledge-restore-version", restore)).outcome.receipt.resource_ref;
  expect((await run("knowledge-read-section", { ref: reverted, section_id: "text" })).page.text).toBe("Opening");
  const state = { id: "note", expected_revision: reverted.revision, expected_state_revision: (await run("knowledge-get", { id: "note" })).descriptor.state_revision };
  await run("knowledge-rebuild", { ...state, ...operation("early_index") }, 5);
  const verified = await run("knowledge-validate", { ...state, ...operation("verify_document") });
  await run("knowledge-rebuild", { ...state, expected_state_revision: verified.outcome.completion_receipt.state_revision, ...operation("index") });
  expect((await run("knowledge-get", { id: "note" })).descriptor.status.projection.state).toBe("ready");
  const path = join(home, "新稿.md");
  await writeFile(path, "# New document");
  const source = { ...operation("import"), collection_ref: current.descriptor.status.effective_ref, path };
  const imported = await run("knowledge-import", source);
  const ref = imported.descriptor.ref;
  expect(await run("knowledge-operation", operation("import"))).toMatchObject({
    status: "committed", receipt: { resource_ref: ref }, completion_receipt: { action: "rebuild_projection" },
  });
  expect((await run("knowledge-import", source)).descriptor.ref).toEqual(ref);
  const documents = await run("knowledge-documents", { collection_id: id });
  expect(documents.page.items.map((item: { ref: unknown }) => item.ref)).toEqual(expect.arrayContaining([ref, reverted]));
  expect((await run("knowledge-read-section", { ref, section_id: "text" })).page.text).toBe("# New document");
  const doc = await run("knowledge-get", { id: ref.id });
  expect(doc.body_summary.collection).toEqual(source.collection_ref);
  const change = { id: ref.id, expected_revision: ref.revision, expected_state_revision: doc.descriptor.state_revision };
  await run("knowledge-trash", { ...change, ...operation("trash") });
  const removed = (await run("knowledge-get", { id: ref.id })).descriptor;
  expect(removed.status.lifecycle).toBe("trashed");
  await run("knowledge-restore", { ...change, expected_state_revision: removed.state_revision, ...operation("restore") });
  expect((await run("knowledge-get", { id: ref.id })).descriptor.status.lifecycle).toBe("live");
  const observed = vi.spyOn(DesktopTaskResourceService.prototype, "invoke");
  const events: UtilityEvent[] = [];
  let desktop: DesktopTaskResourceService;
  try {
    await run("knowledge-get", { id });
    const connected = observed.mock.contexts[0] as DesktopTaskResourceService;
    desktop = new DesktopTaskResourceService({ ...connected.dependencies, emit: event => events.push(event) });
  } finally { observed.mockRestore(); }
  try {
    await desktop.handle({
      schema_version: 1, type: "task-resources.request", timestamp: new Date().toISOString(),
      request_id: "task_resource_request_" + "u".repeat(26), ...operation("desktop_edit"), scope: { kind: "global" },
      input: { kind: "settings", target: { kind: "workspace" }, action: {
        kind: "save_collection", id, expected_revision: receipt.resource_ref.revision, fields, description: "UI edit",
      } },
    });
  } finally { desktop.dispose(); }
  expect(events).toMatchObject([{ type: "task-resources.result", result: { value: { outcome: { receipt: { resource_ref: { revision: 1 } } } } } }]);
  expect((await run("knowledge-get", { id })).descriptor.ref.revision).toBe(1);
  await run("knowledge-collection-save", { ...request, expected_revision: 0, ...operation("stale_after_desktop") }, 3);
}, 180_000);

it("discovers the creative roles in the shared skill catalog and reads their exact active revisions", async () => {
  for (const [query,id] of [["导演","film-directing"],["摄影","cinematography"],["编剧","screenwriting"]] as const) {
    const { page } = await run("skill-list", { query });
    const { descriptor } = await run("skill-get", { id });
    expect(page.items).toContainEqual(expect.objectContaining({ ref: descriptor.ref }));
    expect(descriptor).toMatchObject({ system_protected:true, status:{ effective_ref:descriptor.ref } });
    const { page:content } = await run("skill-read", { ref:descriptor.ref });
    const body=JSON.parse(content.text);
    expect(body.manifest.id).toBe(id);
    expect(body.markdown).toContain(query);
  }
},90_000);

it("round trips a portable skill through the same library and refuses an unrelated destination", async () => {
  const path = join(home, "指导.skill");
  const bytes = await writeSkillArchive("---\nname: library-guide\ndescription: A guide\n---\nUse clear text.", []);
  await writeFile(path, bytes);
  const params = { ...operation("skill"), path };
  const { descriptor } = await run("skill-import", params);
  const { ref } = descriptor;
  expect(await run("skill-operation", operation("skill"))).toMatchObject({ status: "committed", receipt: { resource_ref: ref } });
  expect((await run("skill-import", params)).descriptor.ref).toEqual(ref);
  expect((await run("skill-get", { id: ref.id })).descriptor.ref).toEqual(ref);
  const out = join(home, "输出.zip");
  const saved = await run("skill-export", { ref, path: out });
  expect(await run("skill-export", { ref, path: out })).toEqual(saved);
  expect(saved.byte_count).toBe((await readFile(out)).length);
  expect(saved).not.toHaveProperty("base64");
  await writeFile(out, "private");
  await run("skill-export", { ref, path: out }, 3);
  expect(await readFile(out, "utf8")).toBe("private");
  const page = (await run("skill-read", { ref })).page;
  const body = JSON.parse(page.text);
  const writeSkill = { ...operation("edit_skill"), id: ref.id, expected_revision: ref.revision, fields,
    body: { ...body, markdown: body.markdown + "\nUse a short summary." } };
  const edited = (await run("skill-save", writeSkill)).outcome.receipt.resource_ref;
  expect((await run("skill-get", { id: ref.id })).descriptor.ref).toEqual(edited);
  expect((await run("skill-history", { id: ref.id })).page.items).toEqual([ref, edited]);
  await run("skill-save", { ...writeSkill, ...operation("skill_stale") }, 3);
  const copy = { ...operation("copy_skill"), id: "copy-guide", source: edited };
  expect((await run("skill-clone", copy)).outcome.receipt.resource_ref.id).toBe(copy.id);
  const previous = { id: ref.id, source: ref, expected_revision: edited.revision, expected_state_revision: 1 };
  const reverted = (await run("skill-restore-version", { ...operation("skill_revert"), ...previous })).outcome.receipt;
  expect((await run("skill-read", { ref: reverted.resource_ref })).page.text).toEqual(page.text);
  const change = { id: ref.id, expected_revision: reverted.resource_ref.revision, expected_state_revision: reverted.state_revision };
  const disabled = await run("skill-enable", { ...change, ...operation("disable"), enabled: false });
  expect((await run("skill-get", { id: ref.id })).descriptor.status.requested_enabled).toBe(false);
  await run("skill-trash", { ...change, ...operation("stale_trash") }, 3);
  const trashed = await run("skill-trash", { ...change, ...operation("trash_skill"), expected_state_revision: disabled.outcome.receipt.state_revision });
  expect((await run("skill-list", { lifecycle: "trashed" })).page.items.map((row: { ref: { id: string } }) => row.ref.id)).toContain(ref.id);
  await run("skill-restore", { ...change, ...operation("restore_skill"), expected_state_revision: trashed.outcome.receipt.state_revision });
  expect((await run("skill-get", { id: ref.id })).descriptor.status.lifecycle).toBe("live");
}, 90_000);

it("uses exact asset versions for editing and deleting, and keeps source files intact", async () => {
  const params = { ...asset("a"), name: "Script", description: "Notes", text: "Opening" };
  const { version } = await run("asset-create", params);
  expect((await run("asset-manifest", { version })).current_version).toEqual(version);
  expect((await run("asset-operation", asset("a"))).version).toEqual(version);
  expect((await run("asset-read", { version })).text).toBe("Opening");
  const path = join(home, "脚本.txt");
  await writeFile(path, "Ending");
  const update = { ...asset("b"), version, path, name: "Script", description: "Revised" };
  const next = (await run("asset-edit", update)).version;
  expect(next.revision).toBeGreaterThan(version.revision);
  expect((await run("asset-read", { version: next })).text).toBe("Ending");
  expect((await run("asset-list", {})).items[0].version).toEqual(next);
  expect((await run("asset-edit", { ...params, version, ...asset("c") }, 3)).current).toEqual({ version: next });
  const impact = await run("asset-delete-impact", { asset_id: next.asset_id });
  expect(impact).toMatchObject({ deletable: true, current_version: next });
  await run("asset-delete", { ...asset("d"), version: next });
  expect((await run("asset-list", {})).items).toEqual([]);
  expect(await readFile(path, "utf8")).toBe("Ending");
}, 120_000);

it("keeps the exact version returned by asset-list on a conversation draft across inspect", async () => {
  const name = "Opening scene";
  const saved = await run("asset-create", { ...asset("e"), name, description: "Script", text: "Opening" });
  const page = await run("asset-list", { filter: { query: name } });
  expect(page.items.map((row: { version: unknown }) => row.version)).toEqual([saved.version]);
  const assets = { publish_global: false, references: [page.items[0].version] };
  const identity = { schema_version: 1, task_session_id: `task_session_${"s".repeat(26)}` };
  const draft = await invoke("create", {
    kind: "agent", request: {
      ...identity, idempotency_key: `task_session_operation_${"a".repeat(26)}`,
      display_title: "Scene draft", output_policy: "global",
      creation_authorization: {
        schema_version: 1, execution_policy: { mode: "plan_review" }, capabilities: ["standard"],
        budget: { max_calls: 8 }, assets,
      },
    },
  });
  expect(draft.creation_assets).toEqual(assets);
  expect((await invoke("inspect", identity)).creation_assets).toEqual(assets);
}, 120_000);

it("searches verified material descriptions by meaning through the same asset-list filter as the desktop", async () => {
  const params = { ...asset("f"), name: "Clip notes", description: "雨夜的城市街道", text: "Not searched inside the source" };
  const { version } = await run("asset-create", params);
  const filter = { query: "rainy street", kind: "document" };
  expect((await run("asset-list", { filter })).items).toEqual([]);
  const result = await run("asset-list", { filter:{ ...filter, match: "semantic" } });
  expect(result.items).toContainEqual(expect.objectContaining({version, match:expect.objectContaining({terms:expect.arrayContaining(["街道"])})}));
  expect((await run("asset-list",{filter:{...filter,match:"semantic",query:"searched"}})).items).toEqual([]);
},90_000);
