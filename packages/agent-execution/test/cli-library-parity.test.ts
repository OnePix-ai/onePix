import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import {
  materialActionSchema, materialFileRequestSchema, settingsResourceActionSchema, taskResourceInputSchema,
} from "@onepix/contracts";
import { creationCliSchemas } from "../src/cli.js";
import { creationCliLibrarySchemas } from "../src/cli-library.js";

// Keys are desktop contract actions. New public actions need an explicit CLI mapping.
const materials = {
  list: ["asset-list"], read: ["asset-read"], operation: ["asset-operation"],
  create: ["asset-create"], import: ["asset-import"], edit: ["asset-edit"],
  delete_impact: ["asset-delete-impact"], delete: ["asset-delete"],
};
const files = {
  list_scopes: ["asset-scopes"], pick_import: ["asset-import", "asset-edit"],
  preview: ["asset-preview"], open_file: ["asset-read-file"], open_folder: ["asset-manifest"],
};
const resourceActions = {
  material: Object.values(materials).flat(), read_asset: ["asset-manifest"],
  list: ["skill-list", "knowledge-collections", "knowledge-documents"],
  get: ["knowledge-get", "skill-get"], read: ["knowledge-read", "skill-read"],
  read_section: ["knowledge-read-section"], read_skill_file: ["skill-read-file"],
  history: ["knowledge-history", "skill-history"], changes: ["library-changes"],
  get_default: ["knowledge-get-default", "skill-get-default"], set_default: ["knowledge-set-default", "skill-set-default"],
  save_collection: ["knowledge-collection-save"], save_document: ["knowledge-document-save"], save_skill: ["skill-save"],
  clone: ["knowledge-clone", "skill-clone"], restore_version: ["knowledge-restore-version", "skill-restore-version"],
  lifecycle: ["knowledge-validate", "knowledge-trash", "knowledge-restore", "knowledge-rebuild", "skill-validate", "skill-trash", "skill-restore"],
  set_enabled: ["knowledge-enable", "skill-enable"], prepare_system: ["knowledge-prepare"],
  effect_status: ["skill-effect-status"], effect_for_resource: ["skill-effect"], cancel_effect: ["skill-cancel"],
  // A CLI retry resends the retained JSON with its original ID, never another user's pending UI request.
  pending: ["knowledge-operation", "skill-operation"], retry: ["knowledge-operation", "skill-operation"],
};
const styleOnly = ["save_style", "style_preview_media", "prepare_style_preview", "upgrade_style"];
const requests = {
  settings: Object.values(resourceActions).flat(), list: ["resources"], read: ["resource-read"],
  resolve: ["resource-resolve"], import: ["knowledge-import"], import_skill: ["skill-import"], export_skill: ["skill-export"],
};

it("covers every desktop action in the three libraries and registers its CLI command", () => {
  for (const [schema, mapping, elsewhere] of [
    [materialActionSchema, materials, []], [materialFileRequestSchema, files, []],
    [settingsResourceActionSchema, resourceActions, styleOnly], [taskResourceInputSchema, requests, []],
  ] as const) {
    expect(schema.options.map(option => option.shape.kind.value).sort()).toEqual([...Object.keys(mapping), ...elsewhere].sort());
  }
  const commands = new Set([...Object.values(requests).flat(), ...Object.values(files).flat()]);
  for (const command of commands) expect(Object.hasOwn(creationCliSchemas, command), command).toBe(true);
  for (const command of Object.keys(creationCliLibrarySchemas)) expect(commands.has(command), command).toBe(true);
});

it("ships all library commands in the installed CLI Skill request reference", () => {
  const reference = readFileSync(new URL("../../../skills/onepix-cli-dev/references/requests.md", import.meta.url), "utf8");
  for (const name of Object.keys(creationCliLibrarySchemas)) expect(reference).toContain("`" + name + "`");
});

it("sends the same semantic asset request and cursor through the desktop and asset-list",()=>{
 const scope={kind:"global"};
 const filter={match:"semantic",query:"落日",kind:"video",source:"task",page_size:8,
   cursor:{catalog_revision:5,query_digest:"d".repeat(64),offset:8}};
 const action=materialActionSchema.parse({kind:"list",filter});
 expect(creationCliLibrarySchemas["asset-list"].parse({schema_version:1,scope,filter})).toEqual({library:"material",scope,action});
 expect(materialActionSchema.safeParse({kind:"list",filter:{...filter,match:"unknown"}}).success).toBe(false);
});
