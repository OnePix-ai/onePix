import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import type { CreationTurnV2 } from "@onepix/agent-contracts";
import { createPipelineCommandDefinition } from "@onepix/agent-execution";
import { assetCatalogEntrySchema } from "@onepix/application";
import { MAX_CREATION_ASSET_REFERENCES, sameResourceScope, type AssetVersionRefV1, type CreationAuthorizationV1 } from "@onepix/domain";
import { FileTaskSessionStore } from "@onepix/persistence";
import { loadCurrentScriptToVideoSkill } from "../../../../tests/support/current-planning-skill.js";
import { DesktopCreationEntry } from "../../src/utility/task-session/creation-entry.js";
import { DesktopCreationRunnerFactory } from "../../src/utility/task-session/creation-runner-factory.js";
import { CreationTaskSessionService } from "../../src/utility/task-session/creation-service.js";
import { creationModelFixture } from "./creation-model-fixture.js";

const forbidden = (): never => { throw Error("Unexpected planning or production call"); };
const task_session_id = `task_session_${"a".repeat(26)}`;
const project_id = `project_${"p".repeat(26)}`;
const operation = (letter: string) => `task_session_operation_${letter.repeat(26)}`;
const authorization = (references: AssetVersionRefV1[]): CreationAuthorizationV1 => ({
  schema_version: 1, execution_policy: { mode: "direct" }, capabilities: ["creation.compose"],
  budget: { max_calls: 8 }, assets: { publish_global: false, references },
});

it("delivers only manually selected material versions to the live runner and replaces them on a new intent", async () => {
  const root = await mkdtemp(join(tmpdir(), "onepix-material-turn-"));
  try {
    const clock = { now: () => new Date("2026-12-18T00:00:00Z") };
    const metadata = new FileTaskSessionStore(root);
    const entry = new DesktopCreationEntry({
      root, metadata, clock, workspaces: { load: async () => undefined },
      tasks: { loadRun: async () => undefined, loadMetadata: async () => undefined },
      artifacts: { list: async () => [], get: async () => undefined },
      kernel: { cancel: forbidden, startWithAcceptance: forbidden }, snapshots: { retainForTasks: forbidden },
    });
    const service = new CreationTaskSessionService({
      entry, clock, metadata, planner: { approve: forbidden, cancel: forbidden, get: forbidden,
        plan: forbidden, recoverGenerate: forbidden, reject: forbidden },
    });
    const material = (name: string, scope: unknown) => assetCatalogEntrySchema.parse({
      version: { scope, asset_id: name, revision: 1, digest: "a".repeat(64) },
      name, kind: "media", view_ids: [], publication_operation_id: "publication", selected: true,
      media: [{ kind: "image", media_type: "image/png", byte_count: 101 }],
    });
    const global = material("Global", { kind: "global" });
    const local = material("Current", { kind: "project", project_id });
    const foreign = material("Selected", { kind: "project", project_id: `project_${"x".repeat(26)}` });
    const catalog = [global, local, foreign, material("Other", foreign.version.scope)];
    const turns: CreationTurnV2[] = [];
    const skill = await loadCurrentScriptToVideoSkill();
    const model = creationModelFixture({
      capabilities: { structured_json: true, native_tool_calls: false, vision: false },
      fitsContext: () => true,
      async decide(turn) {
        turns.push(turn);
        return { schema_version: 2, type: "reply", assistant_message: "Ready", rolling_summary: "Ready" };
      },
    });
    entry.controller.dependencies.runners = new DesktopCreationRunnerFactory({
      entry, runtime: model.runtime, skills: { resolve: () => skill }, verifyArtifact: forbidden,
      catalogChanges: async (scope, after) => ({ schema_version: 1, scope, system_inventory_digest: "a".repeat(64),
        after_revision: after, through_revision: after, catalog_revision: after, items: [] }),
      materialCatalog: { list: async scope => ({
        revision: 1, entries: catalog.filter(row => sameResourceScope(row.version.scope, scope)),
      }) },
      commands: async () => [createPipelineCommandDefinition({ start: forbidden })],
    });
    const versions = [local.version, foreign.version, global.version];
    const draft = await service.createAgent({
      schema_version: 1, task_session_id, idempotency_key: operation("a"), display_title: "Materials",
      project_id, output_policy: "project", creation_authorization: authorization(versions),
    });
    expect((await entry.initializations.get(task_session_id))?.local_tool_policy?.asset_access)
      .toMatchObject({ read_global: true, read_projects: [], references: versions });
    await service.send({ schema_version: 1, task_session_id, expected_revision: draft.revision,
      idempotency_key: operation("b"), message: "What did I select?" });
    expect(turns[0]?.asset_references).toEqual([local, foreign, global].map(({ version, name }) =>
      ({ version, name, status: "listed", kind: "image" })));

    const change = async (letter: string, references: AssetVersionRefV1[]) => {
      const state = (await entry.sessions.get(task_session_id))!;
      await service.creationNewIntent({
        schema_version: 1, task_session_id, operation_id: operation(letter), expected_revision: state.revision,
        document_revision: state.document.revision, expected_metadata_revision: (await metadata.get(task_session_id))!.revision,
        message: "Use the revised selection.", agent_composition: { schema_version: 3, source_selections: { knowledge: [], skills: [] } },
        creation_authorization: authorization(references),
      });
    };
    const extra = Array.from({ length: MAX_CREATION_ASSET_REFERENCES - 2 }, (_, index) =>
      material(`Selected_${index}`.padEnd(128, "x"), foreign.version.scope));
    catalog.push(...extra);
    const unavailable = { ...foreign.version, revision: 0, digest: "b".repeat(64) };
    const selected = [foreign, ...extra];
    await change("c", [...selected.map(row => row.version), unavailable]);
    expect(turns[1]?.asset_references).toEqual([
      ...selected.map(({ version, name }) => ({ version, name, status: "listed", kind: "image" })),
      { version: unavailable, status: "unavailable" },
    ]);
    await change("d", []);
    expect(turns).toHaveLength(3);
    expect(turns[2]?.asset_references).toBeUndefined();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 120_000);
