import { describe, expect, it, vi } from "vitest";
import { creationCliSchemas, runAgentCli } from "../src/cli.js";

const scope = { kind: "project", project_id: "project_" + "p".repeat(26) };
const read = { schema_version: 1, scope };
const write = { ...read, operation_id: "resource_operation_user_01" };
const version = { scope, asset_id: "sample", revision: 1, digest: "e".repeat(64) };
const asset = { ...read, operation_id: "material_operation_" + "f".repeat(32) };
const ref = { kind: "knowledge", scope, id: "notes", revision: 2, digest: "a".repeat(64) };
const fields = { name: "Examples", summary: "", applicability: { stages: [], tags: [], languages: [], condition: "" } };
const state = { ...write, id: "notes", expected_revision: 2, expected_state_revision: 3 };

async function run(command: string, input: unknown, validate = true, code?: string) {
  const stdout: string[] = [];
  const execute = vi.fn(async () => { throw Object.assign(Error("private secret"), { code }); });
  const exit = await runAgentCli([...(validate ? ["validate"] : []), command, "request.json"], {
    readText: async () => JSON.stringify(input), stdout: value => stdout.push(value), stderr: () => {},
  }, { execute });
  if (validate) expect(execute).not.toHaveBeenCalled();
  return { exit, output: JSON.parse(stdout.join("")) };
}

describe("library management CLI", () => {
  it.each([
    ["asset-list", read],
    ["asset-list", { ...read, filter: { query: "summer" } }],
    ["asset-create", { ...asset, name: "Script", description: "", text: "Hello" }],
    ["asset-import", { ...asset, name: "Photo", description: "", path: "/collection/image.jpg" }],
    ["asset-edit", { ...asset, version, name: "New", description: "", path: "C:\\项目\\asset.png" }],
    ["asset-preview", { ...read, version }],
    ["asset-manifest", { ...read, version }],
    ["asset-read-file", { ...read, version, entry_id: "definition", offset: 3, limit: 1024 }],
    ["asset-delete-impact", { ...read, asset_id: version.asset_id }],
    ["asset-delete", { ...asset, version }],
    ["knowledge-collections", read],
    ["knowledge-operation", write],
    ["skill-operation", write],
    ["knowledge-documents", { ...read, collection_id: "notes" }],
    ["knowledge-collection-save", { ...write, id: "notes", expected_revision: null, fields, description: "" }],
    ["knowledge-document-save", { ...write, id: "doc", expected_revision: 1, fields, collection_ref: ref, text: "hello" }],
    ["knowledge-import", { ...write, collection_ref: ref, path: "/collection/doc.md" }],
    ["knowledge-read-section", { ...read, ref, section_id: "text" }],
    ["knowledge-trash", state],
    ["knowledge-restore-version", { ...state, source: ref }],
    ["skill-list", read],
    ["skill-validate", state],
    ["skill-enable", { ...state, enabled: false }],
    ["skill-get-default", read],
    ["skill-set-default", { ...write, expected_revision: 1, target: null }],
    ["skill-import", { ...write, path: "/src/demo.skill" }],
    ["skill-export", { ...read, ref: { ...ref, kind: "skill" }, path: "/out/demo.zip" }],
    ["skill-effect-status", { ...read, effect_operation_id: write.operation_id }],
    ["skill-cancel", { ...write, effect_operation_id: "resource_operation_other" }],
  ] as const)("admits %s with current scope and revision offline", async (command, input) => {
    expect(await run(command, input)).toMatchObject({ exit: 0, output: { status: "valid" } });
  });
  it.each([
    ["asset-delete", { ...asset, asset_id: "sample" }],
    ["asset-delete", { ...asset, version: { ...version, scope: { kind: "global" } } }],
    ["asset-edit", { ...asset, version, name: "X", description: "", path: "/data/in", text: "Y" }],
    ["asset-import", { ...asset, handle: "material_import_" + "a".repeat(32), name: "X", description: "" }],
    ["asset-preview", { ...read, version, limit: 1048577 }],
    ["asset-list", { ...read, filter: { file_path: "/test" } }],
    ["knowledge-import", { ...write, path: "/input/file.md" }],
    ["knowledge-import", { ...write, collection_ref: { ...ref, scope: { kind: "global" } }, path: "/input/file.md" }],
    ["knowledge-trash", { ...write, id: "doc", expected_revision: 2 }],
    ["knowledge-document-save", { ...read, id: "doc", expected_revision: 2, fields, collection_ref: ref, text: "x" }],
    ["knowledge-restore-version", { ...state, source: { ...ref, id: "other" } }],
    ["skill-save", { ...state, body: {}, fields }],
    ["skill-import", { ...write, path: "relative.zip" }],
    ["skill-list", { ...read, actor: "user" }],
    ["skill-operation", { ...write, operation_id: "resource_operation_settle_not_public" }],
    ["skill-read", { ...read, ref }],
    ["skill-trash", { ...state, kind: "save_skill" }],
    ["skill-validate", { ...state, operation_id: "resource_operation_settle_forged" }],
  ] as const)("rejects invalid or ambiguous %s before touching any host", async (command, input) => {
    expect((await run(command, input)).exit).toBe(2);
  });
  it("does not expose a generic settings or IPC invocation command", () => {
    expect(Object.keys(creationCliSchemas)).not.toContain("settings");
  });
  it("allows asset-scopes without a request file", async () => {
    expect(await runAgentCli(["validate", "asset-scopes"], {
      readText: async () => { throw Error(); }, stdout: () => {}, stderr: () => {},
    })).toBe(0);
  });
  it("reports file collisions with safe actionable details", async () => {
    const result = await run("skill-export", { ...read, ref: { ...ref, kind: "skill" }, path: "/out/demo.zip" }, false, "LIBRARY_DESTINATION_EXISTS");
    expect(result).toMatchObject({ exit: 3, output: { error: "LIBRARY_DESTINATION_EXISTS" } });
    expect(JSON.stringify(result)).not.toMatch(/private|secret|demo.zip/);
  });
});
