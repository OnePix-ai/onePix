import { expect, it } from "vitest";

it("assembles human Style and Skill owners from the same creator sources without preparing an effect for a save", async () => {
  const { mkdir, mkdtemp, realpath, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join, resolve } = await import("node:path");
  const { createSettingsResourceOwners } = await import("../../src/utility/resources/settings-host.js");
  const { createDesktopCreationResourceSources } = await import("../../src/utility/resources/sources.js");
  const { FileSettingsEffectControl } = await import("../../src/utility/resources/settings-effect-control.js");
  const { MemoryResourceOwner } = await import("@onepix/library-management");
  const { TaskResourceStore } = await import("@onepix/persistence");
  const { executeSettingsResource } = await import("../../src/utility/resources/settings-service.js");
  const root = await realpath(await mkdtemp(join(tmpdir(), "onepix-settings-host-")));
  try {
    await mkdir(join(root, "managed"));
    const sources = await createDesktopCreationResourceSources({now:()=>"2026-10-21T00:00:00Z",signal:new AbortController().signal, root, resourcesRoot: resolve("resources"), policyKeys: { knowledge: "1".repeat(64), style: "2".repeat(64), skill: "3".repeat(64) } });
    const context = { actor: "user" as const, task_scope: { kind: "global" as const }, allow_global: true, operation_id: "resource_operation_settings_host_save", timestamp: "2026-09-27T00:00:00Z" };
    const control = new FileSettingsEffectControl(root);
    let mediaRuntimeResolutions = 0;
    const owners = await createSettingsResourceOwners({ sources, context, signal: new AbortController().signal, check: async () => {}, control, root, tasksRoot: join(root, "tasks"), resourcesRoot: resolve("resources"), managedPlaneRoot: join(root, "managed"), artifacts: {} as never, resources: new TaskResourceStore(join(root, "tasks")), projects: { get: async () => undefined }, runtime: async () => { mediaRuntimeResolutions++; throw Error("save must not resolve FFmpeg"); }, utilityRoot: join(root, "media"), clock: { now: () => new Date(context.timestamp) }, bridge: {} as never, ids: { nextTaskId: () => `task_${"e".repeat(26)}`, nextCorrelationId: () => `correlation_${"e".repeat(26)}`, nextRenderRequestId: () => `render_${"e".repeat(26)}` }, agentRuntime: { beginSkillEvaluation: async () => { throw Error("save must not capture a model"); }, restoreSkillEvaluation: async () => { throw Error("save must not call a model"); } } as never, publicationSignal: new AbortController().signal });
    const memory = new MemoryResourceOwner({ ...sources.ownerDependencies.memory, evidence: { resolve: async () => undefined }, publications: sources.repositories.memory });
    const fields = { name: "Text method", summary: "Candidate", applicability: { stages: [], tags: [], languages: [], condition: "" } };
    const body = { schema_version: 1 as const, manifest: { schema_version: 2 as const, id: "skill.host", version: "1.0.0", description: "Edit text", capabilities: ["text"], dependencies: { commands: [], skills: [] }, permissions: { browser: false, scripts: false, credential_slots: [], network_hosts: [], workspace_prefixes: [] }, execution: { worker_role: "editor", max_turns: 1, max_retries: 0, completion_artifact_kinds: ["text"] } }, markdown: "---\nname: skill.host\ndescription: Edit text\n---\nEdit only supplied text.", files: [], resource_dependencies: [], examples: [{ id: "case", input: "Original", execution: { kind: "text" as const }, criteria: [{ id: "fact", instruction: "Keep original fact" }] }] };
    const saved = await executeSettingsResource({ host: sources, owners, memory, context, action: { kind: "save_skill", id: "skill.host", expected_revision: null, fields, body }, check: async () => {} });
    expect(saved).toMatchObject({ kind: "mutation", outcome: { receipt: { resource_ref: { kind: "skill", id: "skill.host", revision: 0 } } } });
    expect(await control.read(context.operation_id)).toBeUndefined();
    expect(mediaRuntimeResolutions).toBe(0);
  } finally { await rm(root, { recursive: true, force: true }); }
}, 60000);
