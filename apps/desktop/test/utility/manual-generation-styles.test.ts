import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { standardInputSchema } from "@onepix/application";
import { FileTaskSessionStore, FsTaskStore } from "@onepix/persistence";
import { pipelineRequestSchema, type ResourceRevisionRef, type TaskRunV1 } from "@onepix/domain";
import type { CreationResourceSelectionIntent } from "@onepix/agent-contracts";
import { DesktopCreationEntry, type DesktopCreationEntryDependencies } from "../../src/utility/task-session/creation-entry.js";

const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });

it.each(["same preset", "changed preset", "same preset with retained knowledge", "same preset with old shot styles", "fixed two scenes"] as const)("dispatches another manual generation with the current style closure for a $0", async scenario => {
  const root = await mkdtemp(join(tmpdir(), "manual-generation-styles-"));
  roots.push(root);
  const clock = { now: () => new Date("2026-10-19T00:00:00Z") };
  const metadata = new FileTaskSessionStore(join(root, "agent"));
  const tasks = new FsTaskStore(join(root, "tasks"));
  const originalStyle: ResourceRevisionRef = { kind: "style", id: "neutral_style", scope: { kind: "global" }, revision: 1, digest: "a".repeat(64) };
  const obsoleteLayout: ResourceRevisionRef = { ...originalStyle, id: "obsolete_layout", revision: 0, digest: "b".repeat(64) };
  const nextStyle = scenario === "changed preset" ? { ...originalStyle, id: "selected_preset", digest: "c".repeat(64) } : originalStyle;
  const selection = { schema_version: 1 as const, preset: { ...nextStyle, kind: "style" as const } };
  const input = standardInputSchema.parse({
    schema_version: 2,
    ...(scenario==="fixed two scenes"?{mode:"fixed",text:"Opening scene.\nClosing scene.",split_mode:"line"}:{mode:"generate",text:"An original short story",n_scenes:2,narration_min_words:0,narration_max_words:50}),
    text_selection: { profile_id: `provider_profile_${"a".repeat(26)}`, provider_id: "fixture", model_id: "text" },
    visual: { profile_id: `provider_profile_${"a".repeat(26)}`, provider_id: "fixture", model_id: "image" },
    authoring: { schema_version: 1, narration: false, visual_kind: "image" }, speech: null,
    bgm: { mode: "none", music: null, volume: 0 }, execution: { runninghub_concurrency: 1 },
    template: { id: "onepix.1080x1920.image-default", version: "1.0.0", digest: "d".repeat(64) },
    template_params: null, video_fps: 30,
  });
  const request = pipelineRequestSchema.parse({ schema_version: 1, pipeline_id: "standard", pipeline_version: "1.0.0", input });
  const dependencies: DesktopCreationEntryDependencies = {
    root: join(root, "agent"), clock, metadata, tasks,
    workspaces: { load: async task_id => ({ schema_version: 1, task_id, display_title: "Manual story", output_policy: "global", created_at: clock.now().toISOString(), updated_at: clock.now().toISOString() }) },
    resources: { resolve: async () => ({ pages: [], diagnostics: [], stylePins: [originalStyle, obsoleteLayout], styleRoot: originalStyle }) },
    snapshots: { retainForTasks: async () => ({ activate: async () => {}, release: async () => {} }) },
    artifacts: { list: async () => [], get: async () => undefined },
    kernel: {
      cancel: async () => {},
      startWithAcceptance(task_id, dispatched, options) {
        // This test replaces only the external pipeline outcome. Real admission,
        // generation history, resource checks and persisted run identity stay in place.
        const run: TaskRunV1 = { schema_version: 1, task_id, pipeline_id: dispatched.pipeline_id, pipeline_version: dispatched.pipeline_version,
          provider_invocation_scope: options!.provider_invocation_scope, origin: options!.origin,
          status: "failed", error: { code: "WORKFLOW_FAILED", message: "Controlled external failure", retryable: false },
          created_at: clock.now().toISOString(), updated_at: clock.now().toISOString() };
        const completion = tasks.saveRun(run);
        return { accepted: completion, completion };
      },
    },
  };
  const entry = new DesktopCreationEntry(dependencies);
  await entry.start("task_original_style_generation", request);
  const original = (await entry.originalAdmission("task_original_style_generation"))!;
  expect(original.document).toMatchObject({continuity:{requirements:[],visual_pins:[],voice_pins:[]}});
  let before = (await entry.sessions.get(original.task_session_id))!;
  expect(before.operations[0]?.status).toBe("failed");
  expect(before.document.resource_bindings).toEqual([{ ref: originalStyle, dependencies: [obsoleteLayout] }]);
  const retainedBindings = scenario === "same preset with retained knowledge"
    ? [{ ref: { ...originalStyle, kind: "knowledge" as const, id: "source_knowledge" } }] : [];
  if (retainedBindings.length) {
    await entry.sessions.reviseDocument({ task_session_id: original.task_session_id, expected_revision: before.revision,
      operation_id: "retain_source_knowledge", document: { ...before.document, revision: before.document.revision + 1,
        resource_bindings: [...retainedBindings, ...before.document.resource_bindings] } });
    before = (await entry.sessions.get(original.task_session_id))!;
  }

  const observedSelection = scenario === "same preset with old shot styles"
    ? { ...selection, shots: [{ shot_id: "shot_0", components: { layout: selection.preset } }, { shot_id: "shot_1", components: { layout: selection.preset } }] }
    : selection;
  if (scenario === "same preset with old shot styles") {
    await entry.sessions.reviseDocument({ task_session_id: original.task_session_id, expected_revision: before.revision,
      operation_id: "preserve_completed_shot_styles", document: { ...before.document, revision: before.document.revision + 1,
        style_selection: observedSelection } });
    before = (await entry.sessions.get(original.task_session_id))!;
  }
  const observed: CreationResourceSelectionIntent = {
    schema_version: 1, rendering_fallback: null, style_root: nextStyle, style_pins: [nextStyle], style_selection: observedSelection,
    choices: [{ request: { kind: "exact", ref: nextStyle }, observation: { automatic_context_suppressed: false, observations: [], selection: { from: { kind: "exact" }, ref: nextStyle } } }],
  };
  dependencies.resources = {
    observe: async () => observed,
    resolve: async () => ({ pages: [], diagnostics: [], stylePins: [nextStyle], styleRoot: nextStyle, styleSelection: observedSelection }),
    recheck: async () => {},
  };
  const retry = pipelineRequestSchema.parse({ ...request, input: { ...input, authoring: { ...input.authoring!, style: nextStyle } } });
  await entry.start("task_current_style_generation", retry, original.task_session_id);

  const admitted = (await entry.originalAdmission("task_current_style_generation"))!;
  expect(admitted.document.resource_bindings).toEqual([...retainedBindings, { ref: nextStyle }]);
  expect(admitted.document.style_selection).toEqual(selection);
  expect((await tasks.loadRun("task_current_style_generation"))?.origin).toEqual({ kind: "creation", operation_id: admitted.operation_id, task_session_id: original.task_session_id });
  expect(await entry.sessions.store.getDocument(original.task_session_id, before.document.revision)).toEqual(before.document);
  expect(await entry.originalAdmission("task_original_style_generation")).toEqual(original);
  await entry.start("task_current_style_generation", retry, original.task_session_id);
  expect((await entry.sessions.get(original.task_session_id))?.operations).toHaveLength(2);
}, 60_000);
