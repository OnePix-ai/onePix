import { mkdtemp, mkdir, readFile, realpath, rm, readdir } from "node:fs/promises";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, expect, it } from "vitest";
import { unwrapResource } from "@onepix/application";
import { FsArtifactStore, FsProjectRepository, FsTaskStore, TaskResourceStore, recoverInterruptedAgentStoreWrites } from "@onepix/persistence";
import { FfmpegRuntimeResolver } from "@onepix/media/node";
import { renderTextMeasurementsSchema } from "@onepix/media";
import { ToolRegistry } from "@onepix/tools";
import { createDesktopCreationResourceSources } from "../../src/utility/resources/sources.js";
import { createDesktopCreationResourceHost } from "../../src/utility/resources/host.js";
import { styleRepresentativeManifestSchema, TaskBoundSkillRuntime, type SkillRuntimeGrants, type SkillResourceBody } from "@onepix/library-management";
import { canonicalAgentJson, withAgentRecordLease } from "../../../../packages/persistence/src/agent-record-file.js";
import { source } from "../../../../packages/resources/test/style-profile-fixture.js";

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
const clock = { now: () => new Date("2026-09-09T00:00:00Z") };
const access = { actor: "agent", task_scope: { kind: "global" }, allow_global: true } as const;
const context = (id: string) => ({ ...access, operation_id: `resource_operation_${id}`, timestamp: clock.now().toISOString() });
const mutationContext = (id: string) => ({ ...context(id), allow_global_write: true });
async function setup(existingRoot?: string) {
  const root = existingRoot ?? await realpath(await mkdtemp(join(tmpdir(), "onepix-resource-host-"))); if (!existingRoot) roots.push(root);
  const tasksRoot = join(root, "tasks"), managedPlaneRoot = join(root, "planes"); await mkdir(managedPlaneRoot, { recursive: true });
  const artifacts = new FsArtifactStore(tasksRoot, clock), resources = new TaskResourceStore(tasksRoot), projects = new FsProjectRepository(join(root, "projects"));
  const fixtures = JSON.parse(await readFile(resolve("packages/media/test/fixtures/composition-style/representative-captures.json"), "utf8")) as { captures: { file: string; original_capture: { text_measurements: unknown[]; host: { png_sha256: string } } }[] };
  const calls = { renders: 0, evaluation: 0, skills: 0 }; let id = 0;
  const skillState: { grants: SkillRuntimeGrants | undefined; evaluate: boolean } = { grants: undefined, evaluate: false };
  const tools = new ToolRegistry();
  const styleExecution = { controller: new AbortController(), contexts: [] as unknown[] };
  const resourceSignal = new AbortController().signal;
  const sources = await createDesktopCreationResourceSources({
    now: () => "2026-10-21T00:00:00Z", signal: resourceSignal, deferredKnowledgeSignal: resourceSignal,
    root, resourcesRoot: resolve("resources"), policyKeys: { knowledge: "1".repeat(64), style: "2".repeat(64), skill: "3".repeat(64) },
  });
  const host = await createDesktopCreationResourceHost({ sources, root, tasksRoot, resourcesRoot: resolve("resources"), managedPlaneRoot, artifacts, resources, projects, clock,
    resolveStyleExecution: async context => { styleExecution.contexts.push(structuredClone(context)); return { signal: styleExecution.controller.signal }; },
    runtime: await new FfmpegRuntimeResolver().resolve({ isPackaged: false, repositoryRoot: resolve(".") }), utilityRoot: root,
    ids: { nextTaskId: () => `task_${String(++id).padStart(26, "0")}`, nextRenderRequestId: () => `render_${String(++id).padStart(26, "0")}`, nextCorrelationId: () => `correlation_${String(++id).padStart(26, "0")}` },
    bridge: { render: async payload => {
      calls.renders++;
      const fixture = fixtures.captures.find(value => value.file === `representative-${payload.request.measure_text?.[0]}.png`)!;
      const png = new Uint8Array(await readFile(resolve("packages/media/test/fixtures/composition-style", fixture.file)));
      return { schema_version: 1, task_id: payload.request.task_id, correlation_id: payload.request.correlation_id, width: 1080, height: 1920, has_alpha: true, png: png.buffer, png_sha256: fixture.original_capture.host.png_sha256, text_measurements: renderTextMeasurementsSchema.parse(fixture.original_capture.text_measurements), diagnostics: [], render_duration_ms: 30 };
    } },
    // Explicit test host grant lookup; scope equality alone is not production task authority.
    resolveSkillGrants: async ctx => { calls.skills++; expect([access, { ...access, allow_global_write: true }]).toContainEqual(ctx); return skillState.grants; },
    skillEvaluation: { reconcile: async (_context, request) => { calls.evaluation++;
      // Controlled bound judgments solely enable fixture versions for host assembly tests.
      if (skillState.evaluate) return { status: "ok", value: { ...request.binding, state: "completed", cases: request.examples.map(example => ({ id: example.id, checks: example.criteria.map(criterion => ({ id: criterion.id, passed: true, evidence: "Controlled host assembly fixture judgment; not production model evaluation." })) })) } };
      return { status: "ok", value: { ...request.binding, state: "unavailable", issues: ["No model evaluation was authorized in this constructor fixture"] } }; } },
  });
  return { root, host, calls, artifacts, resources, tasksRoot, skillState, tools, sources, styleExecution };
}

it("constructs the three actual owners and toolkit without eagerly evaluating or rendering package resources", async () => {
  const f = await setup();
  expect(f.host.catalog).toBe(f.sources.catalog);
  expect(f.host.files).toBe(f.sources.files);
  expect(f.host.repositories).toBe(f.sources.repositories);
  expect(f.host.owners.knowledge).toBe(f.sources.knowledge);
  const page = unwrapResource(await f.host.catalog.list(access, { scope: access.task_scope, kinds: [], query: "", lifecycle: "live", defaults_only: false, limit: 64 }));
  expect(page.total_count).toBe((await f.sources.inventory.headers()).length); expect(f.calls).toEqual({ renders: 0, evaluation: 0, skills: 0 });
  for (const kind of ["style", "knowledge", "skill"] as const) expect(f.host.toolkit.operations.some(operation => operation.id === `resources.${kind}.mutate`)).toBe(true);
  const ref = page.items.find(value => value.ref.id === "brief.outcome")!.ref;
  unwrapResource(await f.host.availability.ensure(access, ref));
  expect(unwrapResource(await f.host.owners.knowledge.search(access, ref, { query: "第一次手冲咖啡", limit: 8 })).items[0]!.citation.resource_ref).toEqual(ref);
  expect(f.calls.renders).toBe(0); expect(f.calls.evaluation).toBe(0);
}, 90_000);

it("renders a real custom style preview through the assembled renderer and common kernel and recovers its original result", async () => {
  const f = await setup(), owner = f.host.owners.style, original = source();
  const identity = { kind: "style", scope: access.task_scope, id: "style.actual-preview" } as const;
  unwrapResource(await owner.mutate(mutationContext("style-create"), { schema_version: 1, action: "create", identity, fields: { name: "中文实景样式", summary: "原始文字层渲染与实际媒体合成", applicability: { stages: [], tags: [], languages: [], condition: "" } }, body: original.body, reason: "Create an editable actual representative style" }));
  const initial = unwrapResource(await owner.get(access, identity))!;
  expect(initial.state.status.effective_ref).toBeNull();
  const validate = { schema_version: 1, action: "validate", identity, expected_revision: 0, expected_state_revision: initial.state.state_revision, reason: "Check actual fonts and source" };
  unwrapResource(await owner.mutate(mutationContext("style-validate"), validate));
  const validated = unwrapResource(await owner.get(access, identity))!;
  expect(validated.state.status.validation.state).toBe("passed"); expect(validated.state.status.effective_ref).toBeNull();
  const project = { schema_version: 1, action: "rebuild_projection", identity, expected_revision: 0, expected_state_revision: validated.state.state_revision, reason: "Render and verify the representative video" };
  const projected = unwrapResource(await owner.mutate(mutationContext("style-preview"), project));
  expect(projected.settlement).toBe("settled"); expect(f.calls.renders).toBe(2);
  const ready = unwrapResource(await owner.get(access, identity))!;
  expect(ready.state.status.effective_ref).toEqual(initial.content.metadata.ref);
  const manifestRef = ready.state.status.projection.manifest_ref!;
  const manifest = styleRepresentativeManifestSchema.parse(JSON.parse(new TextDecoder().decode((await f.resources.resolve(manifestRef)).bytes)));
  expect(manifest.admission.request.style).toEqual(initial.content.metadata.ref);
  const { executeSettingsResource } = await import("../../src/utility/resources/settings-service.js");
  const media = await executeSettingsResource({ host: f.sources,
    context: { ...context("style-preview-media"), actor: "user" },
    action: { kind: "style_preview_media", ref: { ...initial.content.metadata.ref, kind: "style" } },
    previewResources: f.resources, check: async () => {} });
  expect(media).toMatchObject({kind:"style_preview_media_descriptor",
    video:{digest:manifest.video.record.sha256,path:manifest.video.record.path,media_type:"video/mp4"},
    thumbnail:{digest:manifest.thumbnail.record.sha256,path:manifest.thumbnail.record.path}});
  expect(manifest.video.record.size).toBeGreaterThan(0); expect(manifest.thumbnail.record.size).toBeGreaterThan(0);
  expect(manifest.thumbnail).toMatchObject({ width: 360, height: 640 });
  expect((await new FsTaskStore(f.tasksRoot).loadMetadata(manifestRef.task_id))?.status).toBe("completed");
  expect(await new FsTaskStore(f.tasksRoot).loadRun(manifestRef.task_id)).toBeUndefined();
  const restarted = await setup(f.root);
  expect(unwrapResource(await restarted.host.owners.style.mutate(mutationContext("style-preview"), project))).toEqual(projected);
  expect(unwrapResource(await restarted.host.owners.style.get(access, identity))).toEqual(ready);
  expect(restarted.calls.renders).toBe(0);
  expect((await restarted.resources.resolve(manifestRef)).bytes).toEqual((await f.resources.resolve(manifestRef)).bytes);
}, 120_000);

it("recovers a genuinely abandoned host lease before accepting work and preserves original resource evidence", async () => {
  const f = await setup();
  const catalog = unwrapResource(await f.host.catalog.list(access, { scope: access.task_scope, kinds: ["knowledge"], query: "", lifecycle: "live", defaults_only: false, limit: 64 }));
  const ref = catalog.items.find(value => value.ref.id === "brief.outcome")!.ref;
  const receipt = unwrapResource(await f.host.availability.ensure(access, ref));
  const key = createHash("sha256").update(canonicalAgentJson(receipt.binding)).digest("hex");
  const namespace = "system-resource-availability-v1";
  const directory = join(f.root, namespace);
  const snapshot = async () => Promise.all((await readdir(directory)).filter(name => /^r[a-f0-9]{58}\.json$/u.test(name)).sort().map(async name => ({ name, bytes: await readFile(join(directory, name)) })));
  const original = await snapshot();
  expect(original.length).toBeGreaterThan(0);
  // Each Node process installs the same verified native port before acquiring.
  const script = `import ${JSON.stringify(resolve("tests/support/configure-record-lease.ts"))};\nimport { withAgentRecordLease } from ${JSON.stringify(resolve("packages/persistence/src/agent-record-file.ts"))};\nawait withAgentRecordLease(process.argv[1], 'system-resource-availability-v1', process.argv[2], async () => { process.stdout.write('lease-held\\n'); await new Promise(() => { setInterval(() => {}, 1000); }); });`;
  const child = spawn(process.execPath, ["--import", resolve("scripts/register-typescript-relative-loader.mjs"), "--input-type=module", "-e", script, f.root, key], { stdio: ["ignore", "pipe", "pipe"] });
  let stderr = "", bodyFailed = false, bodyError: unknown, held = false;
  const childErrors: unknown[] = [];
  child.on("error", error => { childErrors.push(error); });
  child.stderr.on("data", chunk => { stderr += chunk.toString(); });
  const closed = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(resolve => child.once("close", (code, signal) => resolve({ code, signal })));
  const pipes = Promise.all([once(child.stdout, "end"), once(child.stdout, "close"), once(child.stderr, "end"), once(child.stderr, "close")]).then(() => undefined, error => { childErrors.push(error); });
  const readiness = new AbortController();
  const timer = setTimeout(() => readiness.abort(Error(`Owner readiness timed out: ${stderr}`)), 10_000);
  try {
    const [chunk] = await Promise.race([
      once(child.stdout, "data", { signal: readiness.signal }),
      closed.then(terminal => { throw Error(`Owner closed before acquiring: ${JSON.stringify(terminal)} ${stderr}`); }),
    ]);
    expect(chunk.toString()).toContain("lease-held");
    held = true;
    expect(child.exitCode).toBeNull();
    expect(child.signalCode).toBeNull();
    expect(await snapshot()).toEqual(original);
  } catch (error) {
    bodyFailed = true; bodyError = error;
  } finally {
    clearTimeout(timer); readiness.abort();
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    const terminal = await closed;
    await pipes;
    if (held && (terminal.code !== null || terminal.signal !== "SIGKILL")) childErrors.push(Error(`Original owner termination changed: ${JSON.stringify(terminal)}`));
  }
  const failures = [...(bodyFailed ? [bodyError] : []), ...childErrors];
  if (failures.length === 1) throw failures[0];
  if (failures.length) throw new AggregateError(failures, "Original native lease owner failed");
  expect(stderr).toBe("");
  await withAgentRecordLease(f.root, namespace, key, async () => {
    expect(await snapshot()).toEqual(original);
  });
  expect(await recoverInterruptedAgentStoreWrites(f.root)).toEqual({ quarantined: 0 });
  expect(await snapshot()).toEqual(original);
  const restarted = await setup(f.root);
  await restarted.sources.ensureKnowledge();
  expect(unwrapResource(await restarted.host.availability.ensure(access, ref))).toEqual(receipt);
  expect((await readdir(join(f.root, "system-resource-availability-v1"))).some(name => name.endsWith(".lease"))).toBe(false);
  expect(restarted.calls).toEqual({ renders: 0, evaluation: 0, skills: 0 });
  expect(await snapshot()).toEqual(original);
}, 120_000);


it("assembles the actual same-owner Skill dependency runtime and honors original grant and source revocation", async () => {
  const f = await setup(), owner = f.host.owners.skill;
  expect(f.calls.skills).toBe(0); expect(f.calls.evaluation).toBe(0);
  f.skillState.grants = { tools: f.tools, commands: [], capabilities: ["text"], permissions: { browser: false, scripts: false, credential_slots: [], network_hosts: [], workspace_prefixes: [] } };
  f.skillState.evaluate = true;
  const fields = { name: "Original text method", summary: "Preserve original facts", applicability: { stages: ["script"], tags: [], languages: ["en"], condition: "Text editing" } };
  const leafIdentity = { id: "writing.leaf", kind: "skill", scope: access.task_scope } as const;
  const reference = unwrapResource(await f.host.files.put({ ...access, allow_global_write: true }, leafIdentity, { media_type: "text/plain", bytes: new TextEncoder().encode("Preserve both original colors without adding claims.") }));
  function body(id: string): SkillResourceBody {
    return { schema_version: 1, manifest: { schema_version: 2, id, version: "1.0.0", description: "Keep original facts", capabilities: ["text"], dependencies: { commands: [], skills: [] }, permissions: { browser: false, scripts: false, credential_slots: [], network_hosts: [], workspace_prefixes: [] }, execution: { worker_role: "editor", max_turns: 1, max_retries: 0, completion_artifact_kinds: ["text"] } }, markdown: `---\nname: ${id}\ndescription: Keep original facts\n---\nPreserve all source facts. Follow references.`, files: [], resource_dependencies: [], examples: [{ id: "facts", execution: { kind: "text" }, input: "A is red. B is blue.", criteria: [{ id: "facts", instruction: "Both original colors remain." }] }] };
  }
  async function create(input: SkillResourceBody) {
    const identity = { id: input.manifest.id, kind: "skill" as const, scope: access.task_scope };
    unwrapResource(await owner.mutate(mutationContext(`skill-save-${identity.id.replaceAll(".", "-")}`), { schema_version: 1, action: "create", identity, fields, body: input, reason: "Save actual host source" }));
    const current = unwrapResource(await owner.get(access, identity))!;
    const result = unwrapResource(await owner.mutate(mutationContext(`skill-validate-${identity.id.replaceAll(".", "-")}`), { schema_version: 1, action: "validate", identity, expected_revision: 0, expected_state_revision: current.state.state_revision, reason: "Check actual dependency closure" }));
    expect(result.completion_receipt?.result).toMatchObject({ validation: "passed", enabled: true });
    return current.content.metadata.ref;
  }
  const leafBody = body(leafIdentity.id); leafBody.files = [{ path: "references/facts.txt", encoding: "utf8", ref: reference }];
  const leaf = await create(leafBody), parentBody = body("writing.parent");
  parentBody.manifest = { ...parentBody.manifest, dependencies: { commands: [], skills: [{ id: leaf.id, version: "1.0.0" }] } }; parentBody.resource_dependencies = [leaf];
  const parent = await create(parentBody), parentIdentity = { kind: "skill", id: parent.id, scope: parent.scope } as const;
  expect(f.host.skillRuntime).toBeInstanceOf(TaskBoundSkillRuntime);
  const loaded = unwrapResource(await owner.loadEffective(access, parentIdentity));
  expect(loaded?.ref).toEqual(parent);
  const closure = await f.host.skillRuntime.snapshot(access, [leaf]);
  expect(closure.skills[0]!.ref).toEqual(leaf);
  expect(closure.skills[0]!.bundle.files.find(file => file.path === "references/facts.txt")?.content).toBe("Preserve both original colors without adding claims.");
  expect(f.calls.evaluation).toBe(2); expect(f.calls.renders).toBe(0);

  f.skillState.grants = undefined;
  expect(await owner.loadEffective(access, parentIdentity)).toMatchObject({ status: "error", error: { code: "validation_failed" } });
  const before = f.calls.evaluation;
  const current = unwrapResource(await owner.get(access, parentIdentity))!;
  const noGrant = unwrapResource(await owner.mutate(mutationContext("skill-revalidate-no-grant"), { schema_version: 1, action: "validate", identity: parentIdentity, expected_revision: 0, expected_state_revision: current.state.state_revision, reason: "Original grant was removed" }));
  expect(noGrant.completion_receipt?.result).toMatchObject({ validation: "failed" }); expect(f.calls.evaluation).toBe(before);
  f.skillState.grants = { tools: f.tools, commands: [], capabilities: ["text"], permissions: leafBody.manifest.permissions };
  const retry = unwrapResource(await owner.get(access, parentIdentity))!;
  const restored = unwrapResource(await owner.mutate(mutationContext("skill-revalidate-restored-grant"), { schema_version: 1, action: "validate", identity: parentIdentity, expected_revision: 0, expected_state_revision: retry.state.state_revision, reason: "Original grant is available again" }));
  expect(restored.completion_receipt?.result).toMatchObject({ validation: "passed", enabled: true });
  expect(unwrapResource(await owner.loadEffective(access, parentIdentity))?.ref).toEqual(parent);
  const afterRestore = f.calls.evaluation;
  await f.host.skillRuntime.snapshot(access, [leaf]);
  const leafCurrent = unwrapResource(await owner.get(access, leafIdentity))!;
  unwrapResource(await owner.mutate(mutationContext("skill-disable-leaf"), { schema_version: 1, action: "set_enabled", identity: leafIdentity, expected_revision: 0, expected_state_revision: leafCurrent.state.state_revision, enabled: false, reason: "Original dependency is revoked" }));
  await expect(f.host.skillRuntime.snapshot(access, [leaf])).rejects.toThrow(/effective/);
  expect(await owner.loadEffective(access, parentIdentity)).toMatchObject({ status: "error", error: { code: "validation_failed" } });
  expect(f.calls.evaluation).toBe(afterRestore); expect(f.calls.renders).toBe(0);
}, 90_000);


it("honors the original cancelled style execution before creating preview task or rendering", async () => {
  const f = await setup(), owner = f.host.owners.style, original = source();
  const identity = { kind: "style", scope: access.task_scope, id: "style.cancelled-preview" } as const;
  unwrapResource(await owner.mutate(mutationContext("style-create"), { schema_version: 1, action: "create", identity, fields: { name: "中文实景样式", summary: "原始文字层渲染与实际媒体合成", applicability: { stages: [], tags: [], languages: [], condition: "" } }, body: original.body, reason: "Create an editable actual representative style" }));
  const initial = unwrapResource(await owner.get(access, identity))!;
  expect(initial.state.status.effective_ref).toBeNull();
  const validate = { schema_version: 1, action: "validate", identity, expected_revision: 0, expected_state_revision: initial.state.state_revision, reason: "Check actual fonts and source" };
  unwrapResource(await owner.mutate(mutationContext("style-validate"), validate));
  const validated = unwrapResource(await owner.get(access, identity))!;
  expect(validated.state.status.validation.state).toBe("passed"); expect(validated.state.status.effective_ref).toBeNull();
  const project = { schema_version: 1, action: "rebuild_projection", identity, expected_revision: 0, expected_state_revision: validated.state.state_revision, reason: "Render and verify the representative video" };
  f.styleExecution.controller.abort(Error("original creator cancelled"));
  await owner.mutate(mutationContext("style-preview"), project);
  expect(f.styleExecution.contexts).toEqual([mutationContext("style-preview")]);
  expect(f.calls.renders).toBe(0);
  const current = unwrapResource(await owner.get(access, identity))!;
  expect(current.state.status.projection.state).not.toBe("ready");
  expect(current.state.status.effective_ref).toBeNull();
  expect(await readdir(f.tasksRoot).catch((error: NodeJS.ErrnoException) => { if(error.code === "ENOENT") return []; throw error; })).toEqual([]);
}, 60_000);
