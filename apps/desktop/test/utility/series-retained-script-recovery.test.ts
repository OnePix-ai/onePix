import { expect, it } from "vitest";
import { creationAdmissionIdentity, type CreationAdmissionV2 } from "@onepix/agent-contracts";
import { pipelineRequestSchema, resourceRefSchema, seriesCreationDocumentSchema } from "@onepix/domain";
import { seriesProductionFixture } from "../../../../packages/application/test/series-production-fixture.js";
import { productionDigest } from "../../../../packages/node-engine/src/internal/utility/short-drama/files.js";
import { NativeProductionStageStore } from "../../../../packages/node-engine/src/internal/utility/short-drama/records.js";
import { NativeSeriesHost } from "../../../../packages/node-engine/src/internal/utility/series/host.js";
import { buildSeriesScriptRequest, NativeSeriesScriptOwner } from "../../../../packages/node-engine/src/internal/utility/series/script-owner.js";
import { assetHostFixture } from "./asset-preparation-host-fixture.js";

const runtime = (taskId: string) => ({ taskId, emitProgress: async () => {}, externalTaskRef: () => undefined,
  registerExternalTaskRef: async () => { throw Error("No external tasks in script preparation"); },
});

async function fixture(options: { corrupt?: boolean; selectionChanged?: boolean; inputChanged?: boolean; currentNull?: boolean } = {}) {
  const { input, screenplay } = await seriesProductionFixture(["E1"]);
  const seed = await assetHostFixture();
  const signal = new AbortController().signal;
  const oldDocument = seriesCreationDocumentSchema.parse({
    schema_version: 2, work_kind: "series", id: "retained_script_work", revision: 0,
    brief: { title: "Series", objective: "One episode", language: "en" }, artifacts: [], resource_bindings: [], series: {},
  });
  const withWork = (document: typeof oldDocument) => ({
    ...structuredClone(input), work: { id: document.id, revision: document.revision, digest: productionDigest(document) },
  });
  const makeAdmission = (taskId: string, document: typeof oldDocument, value: ReturnType<typeof withWork>): CreationAdmissionV2 => {
    const request = pipelineRequestSchema.parse({ schema_version: 1, pipeline_id: "series-production", pipeline_version: "1.0.0", input: value });
    const admission: CreationAdmissionV2 = {
      ...seed.f.admission, task_id: taskId, operation_id: `op_${taskId}`, scope: "project", project_id: input.manifest.project_id,
      document, input_revision: document.revision, request, input_digest: productionDigest(request), budget: { ...seed.f.admission.budget, max_calls: null },
    };
    admission.identity_digest = productionDigest(creationAdmissionIdentity(admission));
    return admission;
  };
  const previousInput = withWork(oldDocument);
  const previous = makeAdmission("task_retained_series_original", oldDocument, previousInput);
  const delivery = resourceRefSchema.parse({ schema_version: 1, task_id: previous.task_id, id: `res_${"d".repeat(26)}`, digest: "d".repeat(64) });
  const document = { ...oldDocument, revision: 1, series: { delivery } };
  const targetInput = withWork(document);
  if (options.inputChanged) targetInput.scripts[0]!.context.outline.objective = "Different screenplay requirements";
  if (options.selectionChanged) targetInput.script_model = { ...targetInput.script_model!, model_id: "different-model" };
  const target = makeAdmission("task_retained_series_resume", document, targetInput);
  const sourceRequest = buildSeriesScriptRequest(previousInput, previous.provider_snapshot!.digest);
  const { artifacts: backing, resources } = seed.nativeOptions;
  const targetStorage = options.currentNull ? (await assetHostFixture()).nativeOptions.artifacts : backing;
  const storage = (taskId: string) => taskId === target.task_id ? targetStorage : backing;
  const artifacts: typeof backing = {
    list: async taskId => (await storage(taskId).list(taskId)).filter(row => row.task_id === taskId),
    get: (taskId, path) => storage(taskId).get(taskId, path),
    put: value => storage(value.task_id).put(value),
  };
  const originals = new Map([[previous.task_id, previous], [target.task_id, target]]);
  const originalAdmission = async (id: string) => originals.get(id);
  const originalStages = new NativeProductionStageStore({ admission: previous, artifacts, originalAdmission });
  const prepare = new NativeSeriesScriptOwner({
    authorize: async () => {}, model: { prepare: async () => ({ screenplay, requires: [], changes: [] }) },
    retained: { read: async () => undefined, save: async value => {
      const bundle = options.corrupt ? { ...value, digest: "1".repeat(64) } : value;
      await originalStages.retain(`series_script_bundle_${value.input_digest}`, bundle, signal);
    } },
  });
  await prepare.prepare(sourceRequest, signal);
  if (options.currentNull) {
    const targetStages = new NativeProductionStageStore({ admission: target, artifacts, originalAdmission });
    await targetStages.retain(`series_script_bundle_${productionDigest(sourceRequest)}`, null, signal);
  }
  const host = new NativeSeriesHost({
    root: "/unused", entry: () => ({ originalAdmission, sessions: { get: async () => ({ operations: [] }) } } as never),
    artifacts, resources, projects: { get: async () => ({ root_identity: "test_series_project", revision: 0 }) },
    acceptance: { assertCurrent: async () => {} },
  } as never);
  // Source authorization uses the native read port. Keep the fixture focused on the script cache.
  host.authorize = async (admission, _signal, purpose) => {
    if (originals.get(admission.task_id) !== admission || admission === previous && purpose !== "read") throw Error("fixture_source_denied");
  };
  return { host, target, targetInput, signal, snapshot: seed.f.snapshot };
}

it("proves the selected original root's complete identical script bundle without a provider", async () => {
  const { host, target, signal } = await fixture();
  await expect(host.canReusePriorScripts(target, signal)).resolves.toBe(true);
});

it.each([{ corrupt: true }, { selectionChanged: true }, { inputChanged: true }])("rejects ineligible prior scripts %j", async options => {
  const { host, target, signal } = await fixture(options);
  await expect(host.canReusePriorScripts(target, signal)).resolves.toBe(false);
});

it("advances actual script preparation to capability checks without resolving the script model", async () => {
  const { host, target, targetInput, signal, snapshot } = await fixture();
  const lease = {
    snapshot, snapshot_id: snapshot.snapshot_id,
    resolveText() { throw Error("Script model must not be resolved"); },
    productionCapabilities() { throw Error("Reached episode capability checks"); },
  };
  await expect(host.factory.create(lease as never).services.series.prepareScripts({
    schema_version: 1, task_id: target.task_id, input: targetInput, provider_snapshot: null, resolved: null, scripts: null, shared_assets: null,
    episodes: null, sealed: null, journal: null, assessment: null, output: null, verified: false,
  }, signal, runtime(target.task_id))).rejects.toThrow("Reached episode capability checks");
});

it("allows series pipeline preflight without resolving the model when scripts are already verified", async () => {
  const { host, target, targetInput, signal, snapshot } = await fixture();
  const lease = {
    snapshot, snapshot_id: snapshot.snapshot_id,
    resolveText() { throw Error("Script model must not be resolved"); },
  };
  await expect(host.factory.create(lease as never).services.series.preflight({
    schema_version: 1, task_id: target.task_id, input: targetInput, provider_snapshot: null, resolved: null, scripts: null, shared_assets: null,
    episodes: null, sealed: null, journal: null, assessment: null, output: null, verified: false,
  }, signal, runtime(target.task_id))).resolves.toBeUndefined();
});

it("rejects a null current script bundle without falling back to an older bundle", async () => {
  const { host, target, targetInput, signal, snapshot } = await fixture({ currentNull: true });
  const lease = {
    snapshot, snapshot_id: snapshot.snapshot_id,
    resolveText() { throw Error("Script model must not be resolved"); },
    productionCapabilities() { throw Error("Older bundle must not replace invalid current evidence"); },
  };
  await expect(host.factory.create(lease as never).services.series.prepareScripts({
    schema_version: 1, task_id: target.task_id, input: targetInput, provider_snapshot: null, resolved: null, scripts: null, shared_assets: null,
    episodes: null, sealed: null, journal: null, assessment: null, output: null, verified: false,
  }, signal, runtime(target.task_id))).rejects.toMatchObject({ issues: [expect.objectContaining({
    code: "invalid_type", expected: "object", path: [],
  })] });
});
