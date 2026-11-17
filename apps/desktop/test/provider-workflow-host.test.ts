import { createHash } from "node:crypto";
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createServer as createHttpServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { request as undiciRequest } from "undici";

import { afterEach, describe, expect, it, vi } from "vitest";

const downloadLookup = vi.hoisted(() => vi.fn());

vi.mock("node:dns/promises", async (importOriginal) => ({
  ...await importOriginal<typeof import("node:dns/promises")>(),
  lookup: downloadLookup,
}));

import { NodeDownloadHttpPort, type DownloadRequest } from "@onepix/media/node";
import { FsArtifactStore } from "@onepix/persistence";

import type {
  CredentialLease,
  CredentialResolverPort,
  ProviderConfigSnapshot,
  ProviderProfileId,
  ProviderProfileDraft,
  ProviderRegistryLease,
  SafeProviderProfileV4,
} from "@onepix/model-ports";
import {
  generationArtifactRefSchema,
  generationResourceRefSchema,
  providerProfileDraftSchema,
  ProviderOperationError,
  type SpeechArtifactWriterPort,
} from "@onepix/model-ports";
import {
  WorkflowTaskBindingStore,
  comfyUiWorkflowBundleSchema,
  compiledRunningHubWorkflowSourceSchema,
  createProviderConfigSnapshot,
  ImmutableProviderRegistrySnapshot,
  refreshRunningHubWorkflow,
  runningHubMappingDigest,
  runningHubWorkflowBundleSchema,
  WorkflowSpeechAdapter,
  workflowCatalogSchema,
  type ProviderSemaphoreClock,
  type RunningHubWorkflowBundle,
} from "@onepix/provider-adapters";
import type {
  ComfyUiTransportPort,
  WorkflowResultMaterializer,
} from "@onepix/provider-adapters";
import {
  type ProviderHttpRequest,
  ProviderEndpointPolicy,
  ProviderHttpTransport,
} from "@onepix/provider-adapters/node";

import { UtilityProviderHost } from "../src/utility/provider/host.js";
import type { UtilityEdgeSpeechRuntime } from "../src/utility/speech/edge-runtime.js";
import type { UtilityWorkflowCatalog } from "../src/utility/provider/workflow-catalog.js";
import { ProviderConfigurationCoordinator } from
  "../src/main/provider-configuration-coordinator.js";
import { withProviderHttpTransportRequestExecutor } from
  "../../../packages/provider-adapters/src/internal/provider-http-transport-test-seam.js";

const repositoryRoot = new URL("../../..", import.meta.url).pathname;
const resourcesRoot = join(repositoryRoot, "resources");
const roots: string[] = [];
async function workflowUserDataRoot(prefix: string): Promise<string> {
  const home = await mkdtemp(join(tmpdir(), prefix));
  roots.push(home);
  const root = join(home, ".onepix");
  await mkdir(root);
  return root;
}
const providerServers: Array<{ close(): Promise<void> }> = [];
const profileId = "provider_profile_01j00000000000000000000000" as ProviderProfileId;
const taskId = "task_01j00000000000000000000000" as const;
const otherTaskId = "task_01j00000000000000000000001" as const;

function profileDraft(profile: SafeProviderProfileV4): ProviderProfileDraft { return providerProfileDraftSchema.parse(profile) as ProviderProfileDraft; }

afterEach(async () => {
  vi.restoreAllMocks();
  downloadLookup.mockReset();
  await Promise.all(providerServers.splice(0).map((server) => server.close()));
  await Promise.all(roots.splice(0).map((root) =>
    rm(root, { force: true, recursive: true })
  ));
});

class Clock implements ProviderSemaphoreClock {
  clearTimeout(handle: unknown): void {
    clearTimeout(handle as NodeJS.Timeout);
  }

  now(): number {
    return 0;
  }

  setTimeout(callback: () => void, delayMs: number): unknown {
    return setTimeout(callback, delayMs);
  }
}

const credentialResolver: CredentialResolverPort = {
  async resolve(): Promise<CredentialLease> {
    throw new Error("Registry preparation must remain offline");
  },
};

function comfyProfile(): SafeProviderProfileV4 {
  const adapter = { id: "comfyui", version: "1.0.0" } as const;
  return {
    adapter,
    alias: "Local ComfyUI",
    config: {},
    credential_kind: "none",
    display_name: "Local ComfyUI",
    enabled: true,
    endpoint: {
      kind: "comfyui-local",
      origin: "http://127.0.0.1:8188",
      progress: "http",
      proxy: null,
    },
    limits: {
      concurrency: 1,
      connect_timeout_ms: 100,
      first_byte_timeout_ms: 100,
      idle_timeout_ms: 100,
      max_attempts: 1,
      retry_base_delay_ms: 1,
      retry_max_delay_ms: 1,
      total_timeout_ms: 1_000,
    },
    models: [{
      adapter,
      capabilities: ["workflow"],
      input_modalities: ["text", "image", "audio", "video"],
      model_id: "workflow-runtime",
      output_modalities: ["image", "audio", "video"],
      parameter_schema: {},
      provider_id: "comfyui.local",
      verified: true,
      version: "1.0.0",
    }],
    profile_id: profileId,
    provider_id: "comfyui.local",
    result_origins: [],
    template_id: "comfyui-local",
    template_version: 1,
  };
}

function edgeProfile(enabled = true): SafeProviderProfileV4 {
  const adapter = { id: "edge-speech", version: "1.0.0" } as const;
  return {
    adapter,
    alias: "Edge Speech",
    config: {},
    credential_kind: "none",
    display_name: "Edge Speech",
    enabled,
    endpoint: {
      kind: "edge-speech",
      origin: "https://speech.platform.bing.com",
      proxy: null,
    },
    limits: {
      concurrency: 1,
      connect_timeout_ms: 100,
      first_byte_timeout_ms: 100,
      idle_timeout_ms: 100,
      max_attempts: 3,
      retry_base_delay_ms: 1,
      retry_max_delay_ms: 10,
      total_timeout_ms: 1_000,
    },
    models: [{
      adapter,
      capabilities: ["speech"],
      input_modalities: ["text"],
      model_id: "edge-read-aloud",
      output_modalities: ["audio"],
      parameter_schema: {},
      provider_id: "edge-speech",
      verified: true,
      version: "1.0.0",
    }],
    profile_id: "provider_profile_01j00000000000000000000001",
    provider_id: "edge-speech",
    result_origins: [],
    template_id: "edge-speech",
    template_version: 1,
  };
}

function runningHubProfile(): SafeProviderProfileV4 {
  return {
    ...comfyProfile(),
    adapter: { id: "runninghub", version: "1.0.0" },
    alias: "RunningHub Workflows",
    credential_kind: "bearer",
    credential_ref: "credential_01j00000000000000000000000",
    endpoint: { kind: "https", origin: "https://www.runninghub.cn", proxy: null },
    models: [{
      ...comfyProfile().models[0]!,
      adapter: { id: "runninghub", version: "1.0.0" },
      provider_id: "runninghub",
    }],
    provider_id: "runninghub",
    result_origins: ["https://www.runninghub.cn"],
    template_id: "runninghub",
  };
}

async function runningHubFixture(
  workflowId: "image-flux" | "image-sdxl",
  profile = runningHubProfile(),
) {
  const catalog = workflowCatalogSchema.parse(JSON.parse(
    await readFile(join(resourcesRoot, "workflows", "compiled", "catalog.json"), "utf8"),
  ));
  const descriptor = catalog.entries.find((entry) =>
    entry.descriptor.provider_id === "runninghub" &&
    entry.descriptor.workflow_id === workflowId
  )?.descriptor;
  if (descriptor === undefined) throw new Error("RunningHub fixture descriptor is missing");
  const source = compiledRunningHubWorkflowSourceSchema.parse(JSON.parse(
    await readFile(
      join(resourcesRoot, "workflows", "compiled", "runninghub", `${workflowId}.json`),
      "utf8",
    ),
  ));
  const graph = comfyUiWorkflowBundleSchema.parse(JSON.parse(
    await readFile(
      join(resourcesRoot, "workflows", "compiled", "comfyui", "image-flux.json"),
      "utf8",
    ),
  )).graph;
  const mapping = await refreshRunningHubWorkflow(
    profile,
    source,
    descriptor,
    {
      http: {
        async request() {
          return {
            body: new TextEncoder().encode(JSON.stringify({
              code: 0,
              data: { prompt: JSON.stringify(graph) },
              msg: "success",
            })),
            headers: {},
            status: 200,
          };
        },
      },
    },
    new AbortController().signal,
  );
  return { descriptor, mapping, source };
}

function snapshot(
  profile: SafeProviderProfileV4,
  revision = 1,
): ProviderConfigSnapshot {
  return createProviderConfigSnapshot({
    defaults: profile.enabled ? {
      workflow: {
        model_id: "workflow-runtime",
        profile_id: profile.profile_id,
        provider_id: profile.provider_id,
        workflow_id: "image-flux",
      },
    } : {},
    profiles: [profile],
    revision,
    agent_defaults: {},
    schema_version: 6,
  });
}

function workflowSnapshot(
  profiles: readonly SafeProviderProfileV4[],
  revision = 1,
): ProviderConfigSnapshot {
  const profile = profiles.find(({ enabled }) => enabled);
  return createProviderConfigSnapshot({
    defaults: profile === undefined ? {} : {
      workflow: {
        model_id: "workflow-runtime",
        profile_id: profile.profile_id,
        provider_id: profile.provider_id,
        workflow_id: "image-flux",
      },
    },
    profiles,
    revision,
    agent_defaults: {},
    schema_version: 6,
  });
}

function edgeSnapshot(
  profile: SafeProviderProfileV4,
  revision = 1,
): ProviderConfigSnapshot {
  return createProviderConfigSnapshot({
    defaults: profile.enabled ? {
      speech: {
        model_id: "edge-read-aloud",
        profile_id: profile.profile_id,
        provider_id: "edge-speech",
      },
    } : {},
    profiles: [profile],
    revision,
    agent_defaults: {},
    schema_version: 6,
  });
}

const speechArtifactWriter: SpeechArtifactWriterPort = {
  async write(): Promise<never> {
    throw new Error("Speech execution is not part of ProviderHost composition");
  },
};

function emptySnapshot(): ProviderConfigSnapshot {
  return createProviderConfigSnapshot({
    defaults: {},
    profiles: [],
    revision: 2,
    agent_defaults: {},
    schema_version: 6,
  });
}

function inertTransport(): ComfyUiTransportPort {
  const unused = async (): Promise<never> => {
    throw new Error("Workflow execution is not part of registry preparation");
  };
  return {
    deletePending: unused,
    history: unused,
    interrupt: unused,
    queue: unused,
    submit: unused,
    upload: unused,
    viewUrl() {
      throw new Error("Workflow execution is not part of registry preparation");
    },
    waitForCompletion: unused,
  };
}

const materializer: WorkflowResultMaterializer = {
  async materialize() {
    throw new Error("Workflow execution is not part of registry preparation");
  },
};

function trackRegistryLeases(): {
  readonly leases: ProviderRegistryLease[];
  readonly releaseCalls: () => number;
} {
  const originalRetain = ImmutableProviderRegistrySnapshot.prototype.retain;
  const leases: ProviderRegistryLease[] = [];
  let releases = 0;
  vi.spyOn(ImmutableProviderRegistrySnapshot.prototype, "retain")
    .mockImplementation(function (this: ImmutableProviderRegistrySnapshot) {
      const lease = originalRetain.call(this);
      const tracked = Object.freeze({
        ...lease,
        release() {
          releases += 1;
          lease.release();
        },
      });
      leases.push(tracked);
      return tracked;
    });
  return { leases, releaseCalls: () => releases };
}

async function completeRunningHubFixtures(profile: SafeProviderProfileV4): Promise<{
  readonly catalog: UtilityWorkflowCatalog;
  readonly mappings: readonly RunningHubWorkflowBundle[];
}> {
  const userDataRoot = await workflowUserDataRoot("onepix-workflow-refresh-");
  const { loadUtilityWorkflowCatalog } = await import(
    "../src/utility/provider/workflow-catalog.js"
  );
  const catalog = await loadUtilityWorkflowCatalog({
    onePixRoot: userDataRoot,
    resourcesRoot,
  });
  const graph = comfyUiWorkflowBundleSchema.parse(JSON.parse(
    await readFile(
      join(resourcesRoot, "workflows", "compiled", "comfyui", "image-flux.json"),
      "utf8",
    ),
  )).graph;
  const descriptors = new Map(catalog.entries.map((entry) => [
    entry.descriptor.workflow_id,
    entry.descriptor,
  ]));
  const mappings: RunningHubWorkflowBundle[] = [];
  for (const source of catalog.runningHubSources) {
    const descriptor = descriptors.get(source.workflow_id);
    if (descriptor === undefined) throw new Error("RunningHub fixture descriptor is missing");
    mappings.push(await refreshRunningHubWorkflow(
      profile,
      source,
      descriptor,
      {
        http: {
          async request() {
            return {
              body: new TextEncoder().encode(JSON.stringify({
                code: 0,
                data: { prompt: JSON.stringify(graph) },
                msg: "success",
              })),
              headers: {},
              status: 200,
            };
          },
        },
      },
      new AbortController().signal,
    ));
  }
  return {
    catalog: {
      ...catalog,
      runningHubMappings: Object.freeze([
        mappings.find(({ descriptor }) =>
          descriptor.workflow_id === "image-flux"
        )!,
      ]),
    },
    mappings: Object.freeze(mappings),
  };
}

function createRunningHubRefreshHost(input: {
  readonly catalog: UtilityWorkflowCatalog;
  readonly profile: SafeProviderProfileV4;
  readonly publish: (mappings: readonly RunningHubWorkflowBundle[]) => Promise<void>;
  readonly refresh: typeof refreshRunningHubWorkflow;
}): UtilityProviderHost {
  let prepared = 0;
  return new UtilityProviderHost({
    clock: new Clock(),
    credentialResolver,
    ids: {
      preparedProviderRegistryId: () =>
        `provider_prepared_${(prepared++).toString(36).padStart(26, "0")}`,
    },
    workflows: {
      bindings: new WorkflowTaskBindingStore(),
      catalog: input.catalog,
      clientId: () => "client_01j00000000000000000000000",
      createComfyUiRuntime() {
        throw new Error("ComfyUI runtime must not be created for RunningHub");
      },
      publishRunningHubMappings: input.publish,
      refreshRunningHubWorkflow: input.refresh,
      resources: {
        async resolve() {
          throw new Error("Workflow execution is not part of registry preparation");
        },
      },
      runningHubMaterializer: materializer,
    },
  });
}

describe("Utility workflow provider composition", () => {
  it("rejects an empty RunningHub source set before announcing or performing refresh work", async () => {
    const profile = runningHubProfile();
    let started = false, refreshed = false;
    const host = createRunningHubRefreshHost({
      profile, catalog: { entries: [], comfyUiBundles: [], runningHubSources: [], runningHubMappings: [] },
      publish: async () => { throw Error("Empty refresh cannot publish"); },
      refresh: async () => { refreshed = true; throw Error("Empty refresh cannot dispatch"); },
    });
    try {
      await expect(host.prepareWorkflowRefresh(profile.profile_id, snapshot(profile), new AbortController().signal, () => { started = true; }))
        .rejects.toMatchObject({ code: "WORKFLOW_MAPPING_STALE" });
      expect(started).toBe(false);
      expect(refreshed).toBe(false);
    } finally { host.dispose(); }
  });

  it("loads only strict packaged workflow resources from the supplied package root", async () => {
    const userDataRoot = await workflowUserDataRoot("onepix-workflow-user-");
    const { loadUtilityWorkflowCatalog } = await import(
      "../src/utility/provider/workflow-catalog.js"
    );

    const catalog = await loadUtilityWorkflowCatalog({
      onePixRoot: userDataRoot,
      resourcesRoot,
    });

    expect(catalog.entries).toHaveLength(29);
    expect(catalog.comfyUiBundles).toHaveLength(6);
    expect(catalog.runningHubSources).toHaveLength(21);
    expect(catalog.runningHubMappings).toEqual([]);
    const serialized = JSON.stringify(catalog.entries);
    expect(serialized).not.toContain("graph");
    expect(serialized).not.toContain("remote_workflow_ref");
    expect(serialized).not.toMatch(/workflow_id":"[0-9]+/u);
  });

  it("activates only a current source/provider/workflow/mapping-bound RunningHub overlay", async () => {
    const userDataRoot = await workflowUserDataRoot("onepix-workflow-overlay-");
    const { loadUtilityWorkflowCatalog, workflowMappingPath } = await import(
      "../src/utility/provider/workflow-catalog.js"
    );
    const catalogValue = workflowCatalogSchema.parse(JSON.parse(
      await readFile(join(resourcesRoot, "workflows", "compiled", "catalog.json"), "utf8"),
    ));
    const descriptor = catalogValue.entries.find((entry) =>
      entry.descriptor.provider_id === "runninghub" &&
      entry.descriptor.workflow_id === "image-flux"
    )?.descriptor;
    if (descriptor === undefined) throw new Error("RunningHub fixture descriptor is missing");
    const source = compiledRunningHubWorkflowSourceSchema.parse(JSON.parse(
      await readFile(join(resourcesRoot, "workflows", "compiled", "runninghub", "image-flux.json"), "utf8"),
    ));
    const profile: SafeProviderProfileV4 = {
      ...comfyProfile(),
      adapter: { id: "runninghub", version: "1.0.0" },
      alias: "RunningHub Workflows",
      credential_kind: "bearer",
      credential_ref: "credential_01j00000000000000000000000",
      endpoint: { kind: "https", origin: "https://www.runninghub.cn", proxy: null },
      models: [{
        ...comfyProfile().models[0]!,
        adapter: { id: "runninghub", version: "1.0.0" },
        provider_id: "runninghub",
      }],
      provider_id: "runninghub",
      result_origins: ["https://www.runninghub.cn"],
      template_id: "runninghub",
    };
    const graph = comfyUiWorkflowBundleSchema.parse(JSON.parse(
      await readFile(join(resourcesRoot, "workflows", "compiled", "comfyui", "image-flux.json"), "utf8"),
    )).graph;
    const mapping = await refreshRunningHubWorkflow(
      profile,
      source,
      descriptor,
      {
        http: {
          async request() {
            return {
              body: new TextEncoder().encode(JSON.stringify({
                code: 0,
                data: { prompt: JSON.stringify(graph) },
                msg: "success",
              })),
              headers: {},
              status: 200,
            };
          },
        },
      },
      new AbortController().signal,
    );
    const mappingPath = workflowMappingPath(userDataRoot);
    await mkdir(join(userDataRoot, "data"), { recursive: true });
    await writeFile(mappingPath, JSON.stringify({ bundles: [mapping], schema_version: 1 }));

    const current = await loadUtilityWorkflowCatalog({
      onePixRoot: userDataRoot,
      resourcesRoot,
    });
    expect(current.runningHubMappings).toEqual([mapping]);
    const host = new UtilityProviderHost({
      clock: new Clock(),
      credentialResolver,
      ids: {
        preparedProviderRegistryId: () =>
          "provider_prepared_01j00000000000000000000000",
      },
      workflows: {
        bindings: new WorkflowTaskBindingStore(),
        catalog: current,
        clientId: () => "client_01j00000000000000000000000",
        createComfyUiRuntime() {
          throw new Error("ComfyUI runtime must not be created for RunningHub");
        },
        resources: {
          async resolve() {
            throw new Error("Workflow execution is not part of registry preparation");
          },
        },
        runningHubMaterializer: materializer,
      },
    });
    await host.applyStartupSnapshot(snapshot(profile));
    const lease = host.retainCurrent();
    expect(lease.workflow_catalog.map(({ workflow }) => workflow.workflow_id))
      .toEqual(["image-flux"]);
    lease.release();
    host.dispose();

    await writeFile(mappingPath, JSON.stringify({
      bundles: [{ ...mapping, source_sha256: createHash("sha256").update("stale").digest("hex") }],
      schema_version: 1,
    }));
    const stale = await loadUtilityWorkflowCatalog({
      onePixRoot: userDataRoot,
      resourcesRoot,
    });
    expect(stale.runningHubMappings).toEqual([]);
  });

  it("rejects the complete overlay when one present mapping is stale", async () => {
    const userDataRoot = await workflowUserDataRoot("onepix-workflow-mixed-overlay-");
    const { loadUtilityWorkflowCatalog, workflowMappingPath } = await import(
      "../src/utility/provider/workflow-catalog.js"
    );
    const first = await runningHubFixture("image-flux");
    const second = await runningHubFixture("image-sdxl");
    const mappingPath = workflowMappingPath(userDataRoot);
    await mkdir(join(userDataRoot, "data"), { recursive: true });
    await writeFile(mappingPath, JSON.stringify({
      bundles: [
        first.mapping,
        { ...second.mapping, source_sha256: "0".repeat(64) },
      ],
      schema_version: 1,
    }));

    const catalog = await loadUtilityWorkflowCatalog({
      onePixRoot: userDataRoot,
      resourcesRoot,
    });

    expect(catalog.runningHubMappings).toEqual([]);
  });

  it("allows a valid partial overlay to omit unmapped workflows", async () => {
    const userDataRoot = await workflowUserDataRoot("onepix-workflow-partial-overlay-");
    const { loadUtilityWorkflowCatalog, workflowMappingPath } = await import(
      "../src/utility/provider/workflow-catalog.js"
    );
    const fixture = await runningHubFixture("image-flux");
    const mappingPath = workflowMappingPath(userDataRoot);
    await mkdir(join(userDataRoot, "data"), { recursive: true });
    await writeFile(mappingPath, JSON.stringify({
      bundles: [fixture.mapping],
      schema_version: 1,
    }));

    const catalog = await loadUtilityWorkflowCatalog({
      onePixRoot: userDataRoot,
      resourcesRoot,
    });

    expect(catalog.runningHubMappings).toEqual([fixture.mapping]);
  });

  it("restores a task-owned RunningHub mapping after a fresh host activates a newer digest", async () => {
    const profileA = runningHubProfile();
    const profileB: SafeProviderProfileV4 = {
      ...profileA,
      credential_ref: "credential_01j00000000000000000000001",
    };
    const fixtureA = await runningHubFixture("image-flux", profileA);
    const secondaryA = await runningHubFixture("image-sdxl", profileA);
    const fixtureB = await runningHubFixture("image-flux", profileB);
    const secondaryB = await runningHubFixture("image-sdxl", profileB);
    expect(fixtureB.mapping.provider_digest).not.toBe(fixtureA.mapping.provider_digest);

    let document: unknown;
    const persistence = {
      async load(): Promise<unknown> {
        return structuredClone(document);
      },
      async update(transform: (current: unknown) => unknown): Promise<void> {
        document = structuredClone(transform(structuredClone(document)));
      },
    };
    const paths: string[] = [];
    const requestExecutor = async (url: string | URL) => {
      const path = new URL(String(url)).pathname;
      paths.push(path);
      const body = path === "/task/openapi/create"
        ? { code: 0, data: { taskId: "123456789" }, msg: "success" }
        : {
            code: 0,
            data: [{ fileType: "png", fileUrl: "https://media.example.test/output.png" }],
            msg: "success",
          };
      return {
        body: (async function* () {
          yield new TextEncoder().encode(JSON.stringify(body));
        })(),
        headers: {},
        statusCode: 200,
      } as never;
    };
    const executionCredentialResolver: CredentialResolverPort = {
      async resolve() {
        return {
          async use(consumer) {
            const secret = new TextEncoder().encode("fixture-secret");
            try {
              return await consumer(secret);
            } finally {
              secret.fill(0);
            }
          },
        };
      },
    };
    const createHost = (
      bindings: WorkflowTaskBindingStore,
      mappings: readonly RunningHubWorkflowBundle[],
      sources: readonly (typeof fixtureA.source)[],
    ) => new UtilityProviderHost({
      clock: new Clock(),
      createHttpTransport: () => new ProviderHttpTransport(
        withProviderHttpTransportRequestExecutor({
          credentialResolver: executionCredentialResolver,
          endpointPolicy: new ProviderEndpointPolicy({
            lookup: async () => [{ address: "93.184.216.34", family: 4 }],
          }),
        }, requestExecutor as never),
      ),
      credentialResolver: executionCredentialResolver,
      ids: {
        preparedProviderRegistryId: () =>
          "provider_prepared_01j00000000000000000000000",
      },
      workflows: {
        bindings,
        catalog: {
          comfyUiBundles: [],
          entries: mappings.map((mapping) => ({
            availability: "ready" as const,
            descriptor: mapping.descriptor,
          })),
          runningHubMappings: mappings,
          runningHubSources: sources,
        },
        clientId: () => "client_01j00000000000000000000000",
        createComfyUiRuntime() {
          throw new Error("ComfyUI runtime must not be created for RunningHub");
        },
        resources: {
          async resolve() {
            return {
              content_type: "image/png",
              filename: "input.png",
              size: 3,
              stream: (async function* () { yield new Uint8Array([1, 2, 3]); })(),
            };
          },
        },
        runningHubMaterializer: {
          async materialize(input) {
            return generationArtifactRefSchema.parse({
              digest: "d".repeat(64),
              id: "art_01j00000000000000000000000",
              kind: input.kind,
              schema_version: 1,
              task_id: input.task_id,
            });
          },
        },
      },
    });
    const providerSnapshotA = snapshot(profileA);
    const providerSnapshotB = snapshot(profileB);
    const selection = {
      model_id: "workflow-runtime",
      profile_id: profileId,
      provider_id: "runninghub",
      workflow_id: "image-flux",
    } as const;
    const parameters = Object.fromEntries(fixtureA.mapping.inputs
      .filter(({ source }) => source === "parameter")
      .map(({ parameter }) => [parameter, parameter === "seed" ? 42 : "fixture"]));
    const hostA = createHost(
      new WorkflowTaskBindingStore(persistence),
      [fixtureA.mapping, secondaryA.mapping],
      [fixtureA.source, secondaryA.source],
    );
    await hostA.applyStartupSnapshot(providerSnapshotA);
    const leaseA = hostA.retainCurrent();
    const workflowA = leaseA.resolveWorkflow(selection, "image-flux");
    const submission = await workflowA.submit({
      artifacts: [],
      correlation_id: "correlation_01j00000000000000000000000",
      parameters,
      resources: [],
      selection,
      task_id: taskId,
    }, new AbortController().signal);
    leaseA.release();

    const hostB = createHost(
      new WorkflowTaskBindingStore(persistence),
      [fixtureB.mapping, secondaryB.mapping],
      [fixtureB.source, secondaryB.source],
    );
    await hostB.applyStartupSnapshot(providerSnapshotB);
    const current = hostB.retainCurrent();
    expect(current.workflow_catalog.map(({ workflow }) => workflow.digest)).toEqual([
      fixtureB.mapping.descriptor.digest,
      secondaryB.mapping.descriptor.digest,
    ]);
    current.release();

    const restored = await hostB.restore(providerSnapshotA, taskId);
    expect(restored.workflow_catalog.map(({ workflow }) => workflow))
      .toEqual([fixtureA.mapping.descriptor]);
    const workflowRestored = restored.resolveWorkflow(selection, "image-flux");
    await expect(workflowRestored.collect({
      correlation_id: "correlation_01j00000000000000000000001",
      external_task_ref: submission.external_task_ref,
      profile_id: selection.profile_id,
      task_id: taskId,
    }, new AbortController().signal)).resolves.toMatchObject({
      artifacts: [expect.objectContaining({ task_id: taskId })],
      external_task_ref: "123456789",
      task_id: taskId,
    });
    restored.release();

    expect(paths.filter((path) => path === "/task/openapi/create")).toHaveLength(1);
    expect(paths.filter((path) => path === "/task/openapi/outputs")).toHaveLength(1);
    hostA.dispose();
    hostB.dispose();
  });

  it("activates only workflow mappings with a matching provider digest", async () => {
    const profile = runningHubProfile();
    const first = await runningHubFixture("image-flux", profile);
    const second = await runningHubFixture("image-sdxl", profile);
    const staleProvisional = runningHubWorkflowBundleSchema.parse({
      ...second.mapping,
      descriptor: { ...second.mapping.descriptor, digest: "0".repeat(64) },
      provider_digest: "f".repeat(64),
    });
    const stale = runningHubWorkflowBundleSchema.parse({
      ...staleProvisional,
      descriptor: {
        ...staleProvisional.descriptor,
        digest: runningHubMappingDigest(staleProvisional),
      },
    });
    const host = new UtilityProviderHost({
      clock: new Clock(),
      credentialResolver,
      ids: {
        preparedProviderRegistryId: () =>
          "provider_prepared_01j00000000000000000000000",
      },
      workflows: {
        bindings: new WorkflowTaskBindingStore(),
        catalog: {
          comfyUiBundles: [],
          entries: [
            { availability: "mapping-required", descriptor: first.descriptor },
            { availability: "mapping-required", descriptor: second.descriptor },
          ],
          runningHubMappings: [first.mapping, stale],
          runningHubSources: [first.source, second.source],
        },
        clientId: () => "client_01j00000000000000000000000",
        createComfyUiRuntime() {
          throw new Error("ComfyUI runtime must not be created for RunningHub");
        },
        resources: {
          async resolve() {
            throw new Error("Workflow execution is not part of registry preparation");
          },
        },
        runningHubMaterializer: materializer,
      },
    });

    try {
      await host.applyStartupSnapshot(snapshot(profile));
      const current = host.retainCurrent();
      try {
        expect(current.workflow_catalog.map(({ workflow }) => workflow)).toEqual([first.mapping.descriptor]);
      } finally { current.release(); }
    } finally { host.dispose(); }
  });

  it("removes a RunningHub provider from the current registry while preserving its original workflow mapping", async () => {
    const profile = runningHubProfile();
    const fixture = await runningHubFixture("image-flux", profile);
    const configured = snapshot(profile);
    const removed = emptySnapshot();
    const selection = configured.defaults.workflow!;
    const options = {
      catalog: {
        comfyUiBundles: [],
        entries: [{ availability: "mapping-required" as const, descriptor: fixture.descriptor }],
        runningHubMappings: [fixture.mapping],
        runningHubSources: [fixture.source],
      },
      profile,
      publish: async () => { throw new Error("Removing a provider must not rewrite its workflow mappings"); },
      refresh: refreshRunningHubWorkflow,
    };
    const host = createRunningHubRefreshHost(options);
    const restarted = createRunningHubRefreshHost(options);
    await host.applyStartupSnapshot(configured);
    const pinned = host.retainCurrent();
    try {
      const candidate = await host.prepareSnapshot(removed);
      await host.activatePrepared(candidate.prepared_id);
      const current = host.retainCurrent();
      try { expect(current.workflow_catalog).toEqual([]); } finally { current.release(); }
      expect(pinned.resolveWorkflow(selection, "image-flux")).toBeDefined();
      expect(pinned.workflow_catalog.map(({ workflow }) => workflow)).toEqual([fixture.mapping.descriptor]);

      await restarted.applyStartupSnapshot(removed);
      const restored = await restarted.restore(configured);
      try {
        expect(restored.workflow_catalog.map(({ workflow }) => workflow)).toEqual([fixture.mapping.descriptor]);
        expect(restarted.currentSnapshotId()).toBe(removed.snapshot_id);
      } finally { restored.release(); }
    } finally {
      pinned.release();
      host.dispose();
      restarted.dispose();
    }
  });

  it("refreshes the complete source set with four workers, defers one publication, and retains the old lease", async () => {
    const profile = {
      ...runningHubProfile(),
      limits: { ...runningHubProfile().limits, concurrency: 8 },
    };
    const fixtures = await completeRunningHubFixtures(profile);
    const mappingsByWorkflow = new Map(fixtures.mappings.map((mapping) => [
      mapping.descriptor.workflow_id,
      mapping,
    ]));
    const published: Array<readonly RunningHubWorkflowBundle[]> = [];
    let active = 0;
    let calls = 0;
    let maximumActive = 0;
    const refresh: typeof refreshRunningHubWorkflow = async (
      _profile,
      source,
      _descriptor,
      _dependencies,
      signal,
    ) => {
      calls += 1;
      active += 1;
      maximumActive = Math.max(maximumActive, active);
      try {
        await new Promise<void>((resolve) => setImmediate(resolve));
        if (signal.aborted) throw signal.reason;
        const mapping = mappingsByWorkflow.get(source.workflow_id);
        if (mapping === undefined) throw new Error("Fixture mapping is missing");
        return mapping;
      } finally {
        active -= 1;
      }
    };
    const host = createRunningHubRefreshHost({
      catalog: fixtures.catalog,
      profile,
      publish: async (mappings) => { published.push(mappings); },
      refresh,
    });
    const currentSnapshot = snapshot(profile);
    const candidateSnapshot = snapshot(profile, 2);
    await host.applyStartupSnapshot(currentSnapshot);
    const oldLease = host.retainCurrent();
    let startupEvents = 0;

    const prepared = await host.prepareWorkflowRefresh(
      profile.profile_id,
      candidateSnapshot,
      new AbortController().signal,
      workload => { expect(calls).toBe(0); expect(workload).toEqual({ source_count: 21, concurrency: 4 }); startupEvents += 1; },
    );

    expect(startupEvents).toBe(1);
    expect(calls).toBe(fixtures.catalog.runningHubSources.length);
    expect(calls).toBe(21);
    expect(maximumActive).toBe(4);
    expect(published).toEqual([]);
    expect(host.currentSnapshotId()).toBe(currentSnapshot.snapshot_id);
    expect(oldLease.workflow_catalog.map(({ workflow }) => workflow.workflow_id))
      .toEqual(["image-flux"]);
    expect(prepared).toMatchObject({
      profile_id: profile.profile_id,
      snapshot_id: candidateSnapshot.snapshot_id,
      workflow_availability: {
        mapping_required: 0,
        ready: 21,
        total: 21,
        unsupported_output: 0,
      },
    });

    await host.activatePrepared(prepared.prepared_id);

    expect(published).toHaveLength(1);
    expect(published[0]).toHaveLength(21);
    expect(host.currentSnapshotId()).toBe(candidateSnapshot.snapshot_id);
    const newLease = host.retainCurrent();
    expect(newLease.workflow_catalog).toHaveLength(21);
    expect(oldLease.workflow_catalog.map(({ workflow }) => workflow.workflow_id))
      .toEqual(["image-flux"]);
    newLease.release();
    oldLease.release();
    host.dispose();
  });

  it("isolates identical RunningHub workflow mappings across prepare, activation, refresh, and restore", async () => {
    const profileA = runningHubProfile();
    const profileB: SafeProviderProfileV4 = {
      ...profileA,
      alias: "RunningHub Secondary",
      credential_ref: "credential_01j00000000000000000000001",
      profile_id: "provider_profile_01j00000000000000000000001",
    };
    const refreshedA: SafeProviderProfileV4 = {
      ...profileA,
      credential_ref: "credential_01j00000000000000000000002",
    };
    const currentA = await runningHubFixture("image-flux", profileA);
    const currentB = await runningHubFixture("image-flux", profileB);
    const removed = await runningHubFixture("image-flux", {
      ...profileA,
      alias: "Removed RunningHub",
      credential_ref: "credential_01j00000000000000000000003",
      profile_id: "provider_profile_01j00000000000000000000003",
    });
    const refreshed = await completeRunningHubFixtures(refreshedA);
    const refreshedByWorkflow = new Map(refreshed.mappings.map((mapping) => [
      mapping.descriptor.workflow_id,
      mapping,
    ]));
    const published: Array<readonly RunningHubWorkflowBundle[]> = [];
    const host = createRunningHubRefreshHost({
      catalog: {
        ...refreshed.catalog,
        runningHubMappings: [currentA.mapping, currentB.mapping, removed.mapping],
      },
      profile: profileA,
      publish: async (mappings) => { published.push(mappings); },
      refresh: async (_profile, source) => {
        const mapping = refreshedByWorkflow.get(source.workflow_id);
        if (mapping === undefined) throw new Error("Refreshed mapping is missing");
        return mapping;
      },
    });
    const currentSnapshot = workflowSnapshot([profileA, profileB]);
    const candidateSnapshot = workflowSnapshot([refreshedA, profileB], 2);

    await host.applyStartupSnapshot(currentSnapshot);
    const initial = host.retainCurrent();
    expect(initial.workflow_catalog.filter(({ profile_id }) =>
      profile_id === profileA.profile_id || profile_id === profileB.profile_id
    )).toHaveLength(2);
    initial.release();

    const prepared = await host.prepareWorkflowRefresh(
      profileA.profile_id,
      candidateSnapshot,
      new AbortController().signal,
    );
    await host.activatePrepared(prepared.prepared_id);

    expect(published).toHaveLength(1);
    expect(published[0]?.some(({ provider_digest }) =>
      provider_digest === currentB.mapping.provider_digest
    )).toBe(true);
    expect(published[0]?.some(({ provider_digest }) =>
      provider_digest === currentA.mapping.provider_digest
    )).toBe(false);
    expect(published[0]?.some(({ provider_digest }) =>
      provider_digest === removed.mapping.provider_digest
    )).toBe(true);
    const active = host.retainCurrent();
    expect(active.workflow_catalog.filter(({ profile_id, workflow }) =>
      (profile_id === refreshedA.profile_id || profile_id === profileB.profile_id) &&
      workflow.workflow_id === "image-flux"
    )).toHaveLength(2);
    active.release();

    const restored = await host.restore(candidateSnapshot, otherTaskId);
    expect(restored.workflow_catalog.filter(({ profile_id, workflow }) =>
      (profile_id === refreshedA.profile_id || profile_id === profileB.profile_id) &&
      workflow.workflow_id === "image-flux"
    )).toHaveLength(2);
    restored.release();
    host.dispose();
  });

  it("accepts exact mappings for enabled and disabled configured RunningHub profiles", async () => {
    const profileA = runningHubProfile();
    const profileB: SafeProviderProfileV4 = {
      ...profileA,
      alias: "RunningHub Dormant",
      credential_ref: "credential_01j00000000000000000000001",
      enabled: false,
      profile_id: "provider_profile_01j00000000000000000000001",
    };
    const fixtureA = await runningHubFixture("image-flux", profileA);
    const fixtureB = await runningHubFixture("image-flux", profileB);
    const host = createRunningHubRefreshHost({
      catalog: {
        comfyUiBundles: [],
        entries: [{ availability: "mapping-required", descriptor: fixtureA.descriptor }],
        runningHubMappings: [fixtureA.mapping, fixtureB.mapping],
        runningHubSources: [fixtureA.source],
      },
      profile: profileA,
      publish: async () => undefined,
      refresh: refreshRunningHubWorkflow,
    });

    await host.applyStartupSnapshot(workflowSnapshot([profileA, profileB]));
    const current = host.retainCurrent();
    expect(current.workflow_catalog.map(({ profile_id }) => profile_id))
      .toEqual([profileA.profile_id]);
    current.release();

    const enabledB = { ...profileB, enabled: true };
    const disabledA = { ...profileA, enabled: false };
    const prepared = await host.prepareSnapshot(
      workflowSnapshot([disabledA, enabledB], 2),
    );
    await host.activatePrepared(prepared.prepared_id);
    const activated = host.retainCurrent();
    expect(activated.workflow_catalog.map(({ profile_id }) => profile_id))
      .toEqual([profileB.profile_id]);
    activated.release();
    host.dispose();
  });

  it("retains exact mappings while all configured RunningHub profiles are disabled", async () => {
    const profileA = { ...runningHubProfile(), enabled: false };
    const profileB: SafeProviderProfileV4 = {
      ...profileA,
      alias: "RunningHub Dormant",
      credential_ref: "credential_01j00000000000000000000001",
      profile_id: "provider_profile_01j00000000000000000000001",
    };
    const fixtureA = await runningHubFixture("image-flux", profileA);
    const fixtureB = await runningHubFixture("image-flux", profileB);
    const host = createRunningHubRefreshHost({
      catalog: {
        comfyUiBundles: [],
        entries: [{ availability: "mapping-required", descriptor: fixtureA.descriptor }],
        runningHubMappings: [fixtureA.mapping, fixtureB.mapping],
        runningHubSources: [fixtureA.source],
      },
      profile: profileA,
      publish: async () => undefined,
      refresh: refreshRunningHubWorkflow,
    });

    await host.applyStartupSnapshot(workflowSnapshot([profileA, profileB]));
    const enabledA = { ...profileA, enabled: true };
    const prepared = await host.prepareSnapshot(
      workflowSnapshot([enabledA, profileB], 2),
    );
    await host.activatePrepared(prepared.prepared_id);
    const activated = host.retainCurrent();
    expect(activated.workflow_catalog.map(({ profile_id }) => profile_id))
      .toEqual([profileA.profile_id]);
    activated.release();
    host.dispose();
  });

  it("keeps unconfigured RunningHub mappings out of a disabled registry", async () => {
    const profileA = { ...runningHubProfile(), enabled: false };
    const profileB: SafeProviderProfileV4 = {
      ...profileA,
      alias: "RunningHub Dormant",
      credential_ref: "credential_01j00000000000000000000001",
      profile_id: "provider_profile_01j00000000000000000000001",
    };
    const unconfiguredProfile: SafeProviderProfileV4 = {
      ...profileA,
      alias: "RunningHub Unconfigured",
      credential_ref: "credential_01j00000000000000000000002",
      profile_id: "provider_profile_01j00000000000000000000002",
    };
    const fixture = await runningHubFixture("image-flux", unconfiguredProfile);
    const host = createRunningHubRefreshHost({
      catalog: {
        comfyUiBundles: [],
        entries: [{ availability: "mapping-required", descriptor: fixture.descriptor }],
        runningHubMappings: [fixture.mapping],
        runningHubSources: [fixture.source],
      },
      profile: profileA,
      publish: async () => undefined,
      refresh: refreshRunningHubWorkflow,
    });

    try {
      await host.applyStartupSnapshot(workflowSnapshot([profileA, profileB]));
      const current = host.retainCurrent();
      try { expect(current.workflow_catalog).toEqual([]); } finally { current.release(); }
    } finally { host.dispose(); }
  });

  it("reuses mappings refreshed while disabled when coordinator apply enables the profile", async () => {
    const configuredProfile = { ...runningHubProfile(), enabled: false };
    const { credential_ref: _configuredCredential, ...starterProfile } =
      configuredProfile;
    const enabledProfile = { ...configuredProfile, enabled: true };
    const fixtures = await completeRunningHubFixtures(configuredProfile);
    const mappingsByWorkflow = new Map(fixtures.mappings.map((mapping) => [
      mapping.descriptor.workflow_id,
      mapping,
    ]));
    const host = createRunningHubRefreshHost({
      catalog: { ...fixtures.catalog, runningHubMappings: [] },
      profile: configuredProfile,
      publish: async () => undefined,
      refresh: async (_profile, source) =>
        mappingsByWorkflow.get(source.workflow_id)!,
    });
    let current = snapshot(starterProfile);
    let settingsCandidate: {
      readonly prepared_settings_id: string;
      readonly profile: SafeProviderProfileV4;
      readonly snapshot: ProviderConfigSnapshot;
    } | undefined;
    const settings = {
      async commitPrepared(preparedSettingsId: string) {
        if (settingsCandidate?.prepared_settings_id !== preparedSettingsId) {
          throw new Error("Unexpected settings candidate");
        }
        current = settingsCandidate.snapshot;
        const committed = settingsCandidate;
        settingsCandidate = undefined;
        return committed;
      },
      current: () => current,
      async discardPrepared(preparedSettingsId: string) {
        if (settingsCandidate?.prepared_settings_id === preparedSettingsId) {
          settingsCandidate = undefined;
        }
      },
      async prepareModelRefresh(profileId: string, models: SafeProviderProfileV4["models"]) {
        if (profileId !== configuredProfile.profile_id) throw new Error("Unexpected profile");
        return this.prepareUpsert({ ...current.profiles[0]!, models });
      },
      async prepareUpsert(draft: ProviderProfileDraft) {
        const nextProfile: SafeProviderProfileV4 = {
          ...configuredProfile,
          ...draft,
          profile_id: starterProfile.profile_id,
        };
        const nextSnapshot = snapshot(nextProfile, current.revision + 1);
        settingsCandidate = {
          prepared_settings_id: `settings-${String(nextSnapshot.revision)}`,
          profile: nextProfile,
          snapshot: nextSnapshot,
        };
        return settingsCandidate;
      },
    };

    await host.applyStartupSnapshot(current);
    const coordinator = new ProviderConfigurationCoordinator({
      initialSnapshotId: current.snapshot_id,
      settings,
      utility: {
        activeSnapshotId: () => host.currentSnapshotId(),
        activatePrepared: (preparedId) => host.activatePrepared(preparedId),
        discardPrepared: (preparedId) => host.discardPrepared(preparedId),
        prepareSnapshot: (value) => host.prepareSnapshot(value),
        prepareWorkflowRefresh: (refreshProfileId, value) =>
          host.prepareWorkflowRefresh(
            refreshProfileId,
            value,
            new AbortController().signal,
          ),
        restartAndApply: (value) => host.applyStartupSnapshot(value),
      },
    });

    await expect(coordinator.apply(profileDraft(configuredProfile))).resolves.toMatchObject({
      credential_ref: configuredProfile.credential_ref,
      enabled: false,
      profile_id: configuredProfile.profile_id,
    });
    await expect(coordinator.refreshWorkflows(configuredProfile.profile_id))
      .resolves.toMatchObject({ profile_id: configuredProfile.profile_id });
    await expect(coordinator.apply(profileDraft(enabledProfile))).resolves.toMatchObject({
      enabled: true,
      profile_id: enabledProfile.profile_id,
    });
    expect(coordinator.isReady(current.snapshot_id)).toBe(true);
    const lease = host.retainCurrent();
    expect(lease.workflow_catalog).toHaveLength(21);
    lease.release();
    host.dispose();
  });

  it("enables credential-free ComfyUI through the coordinator once packaged workflows register", async () => {
    const bundle = comfyUiWorkflowBundleSchema.parse(JSON.parse(
      await readFile(
        join(resourcesRoot, "workflows", "compiled", "comfyui", "image-flux.json"),
        "utf8",
      ),
    ));
    const disabledProfile = { ...comfyProfile(), enabled: false };
    const enabledProfile = comfyProfile();
    let current = snapshot(disabledProfile);
    let settingsCandidate: {
      readonly prepared_settings_id: string;
      readonly profile: SafeProviderProfileV4;
      readonly snapshot: ProviderConfigSnapshot;
    } | undefined;
    let runtimeCreations = 0;
    let prepared = 0;
    const host = new UtilityProviderHost({
      clock: new Clock(),
      credentialResolver,
      ids: {
        preparedProviderRegistryId: () =>
          `provider_prepared_${(prepared++).toString(36).padStart(26, "0")}`,
      },
      workflows: {
        bindings: new WorkflowTaskBindingStore(),
        catalog: {
          comfyUiBundles: [bundle],
          entries: [{ availability: "ready", descriptor: bundle.descriptor }],
          runningHubMappings: [],
          runningHubSources: [],
        },
        clientId: () => "client_01j00000000000000000000000",
        createComfyUiRuntime: () => {
          runtimeCreations += 1;
          return {
            materializer: {
              async materialize() {
                throw new Error("Workflow execution is not part of configuration");
              },
            },
            transport: inertTransport(),
          };
        },
        resources: {
          async resolve() {
            throw new Error("Workflow execution is not part of configuration");
          },
        },
        runningHubMaterializer: materializer,
      },
    });
    const settings = {
      async commitPrepared(preparedSettingsId: string) {
        if (settingsCandidate?.prepared_settings_id !== preparedSettingsId) {
          throw new Error("Unexpected settings candidate");
        }
        current = settingsCandidate.snapshot;
        const committed = settingsCandidate;
        settingsCandidate = undefined;
        return committed;
      },
      current: () => current,
      async discardPrepared(preparedSettingsId: string) {
        if (settingsCandidate?.prepared_settings_id === preparedSettingsId) {
          settingsCandidate = undefined;
        }
      },
      async prepareUpsert(draft: ProviderProfileDraft) {
        const nextProfile: SafeProviderProfileV4 = {
          ...disabledProfile,
          ...draft,
          profile_id: disabledProfile.profile_id,
        };
        settingsCandidate = {
          prepared_settings_id: "settings-comfyui-enable",
          profile: nextProfile,
          snapshot: snapshot(nextProfile, current.revision + 1),
        };
        return settingsCandidate;
      },
    };

    await host.applyStartupSnapshot(current);
    expect(runtimeCreations).toBe(0);
    const coordinator = new ProviderConfigurationCoordinator({
      initialSnapshotId: current.snapshot_id,
      settings,
      utility: {
        activeSnapshotId: () => host.currentSnapshotId(),
        activatePrepared: (preparedId) => host.activatePrepared(preparedId),
        discardPrepared: (preparedId) => host.discardPrepared(preparedId),
        prepareSnapshot: (value) => host.prepareSnapshot(value),
        prepareWorkflowRefresh: (refreshProfileId, value) =>
          host.prepareWorkflowRefresh(
            refreshProfileId,
            value,
            new AbortController().signal,
          ),
        restartAndApply: (value) => host.applyStartupSnapshot(value),
      },
    });

    await expect(coordinator.apply(profileDraft(enabledProfile))).resolves.toMatchObject({
      enabled: true,
      profile_id: enabledProfile.profile_id,
    });
    expect(runtimeCreations).toBe(1);
    const lease = host.retainCurrent();
    expect(lease.workflow_catalog.map(({ workflow }) => workflow.workflow_id))
      .toContain("image-flux");
    lease.release();
    host.dispose();
  });

  it("keeps a disabled legacy ComfyUI Speech profile dormant without creating a runtime", async () => {
    const legacy = comfyProfile();
    const profile: SafeProviderProfileV4 = {
      ...legacy,
      enabled: false,
      models: legacy.models.map((model) => ({
        ...model,
        capabilities: ["speech", "workflow"],
      })),
    };
    const host = new UtilityProviderHost({
      clock: new Clock(),
      credentialResolver,
      ids: {
        preparedProviderRegistryId: () =>
          "provider_prepared_01j00000000000000000000000",
      },
    });

    await expect(host.applyStartupSnapshot(snapshot(profile))).resolves.toMatchObject({
      snapshot_id: expect.stringMatching(/^provider_snapshot_[a-f0-9]{64}$/u),
    });
    const lease = host.retainCurrent();
    expect(lease.catalog[0]?.model.capabilities).toEqual(["speech", "workflow"]);
    expect(lease.workflow_catalog).toEqual([]);
    expect(() => lease.resolveSpeech({
      model_id: "workflow-runtime",
      profile_id: profile.profile_id,
      provider_id: "comfyui.local",
    })).toThrowError(ProviderOperationError);
    lease.release();
    host.dispose();
  });

  it("composes enabled Edge Speech without probing and retires its runtime after the last old lease", async () => {
    const probes: Array<ReturnType<typeof vi.fn>> = [];
    const disposals: Array<ReturnType<typeof vi.fn>> = [];
    const createEdgeRuntime = vi.fn((_profile: SafeProviderProfileV4): UtilityEdgeSpeechRuntime => {
      const connectionProbe = vi.fn(async () => undefined);
      const dispose = vi.fn();
      probes.push(connectionProbe);
      disposals.push(dispose);
      return {
        connectionProbe,
        dispose,
        network: { probe: vi.fn(async () => true) },
        transport: {
          async synthesize(input) {
            return { bytes: new Uint8Array([1]), format: input.format };
          },
        },
      };
    });
    const host = new UtilityProviderHost({
      clock: new Clock(),
      credentialResolver,
      ids: {
        preparedProviderRegistryId: () =>
          "provider_prepared_01j00000000000000000000000",
      },
      speech: {
        artifactWriter: speechArtifactWriter,
        createEdgeRuntime,
        probe: vi.fn(async () => ({
          channels: 1,
          duration_seconds: 1,
          sample_rate: 24_000,
        })),
        workflowFinalizer: {
          async finalize(): Promise<never> {
            throw new Error("Workflow Speech is not part of this test");
          },
        },
      },
    });

    const originalSnapshot = edgeSnapshot(edgeProfile());
    await host.applyStartupSnapshot(originalSnapshot);
    expect(createEdgeRuntime).toHaveBeenCalledOnce();
    expect(probes[0]).not.toHaveBeenCalled();
    const oldLease = host.retainCurrent();
    expect(oldLease.resolveSpeech({
      model_id: "edge-read-aloud",
      profile_id: edgeProfile().profile_id,
      provider_id: "edge-speech",
    })).toBeDefined();
    await expect(host.testConnection(
      edgeProfile().profile_id,
      new AbortController().signal,
    )).resolves.toMatchObject({
      model_id: "edge-read-aloud",
      provider_id: "edge-speech",
    });
    expect(probes[0]).toHaveBeenCalledOnce();

    await host.applyStartupSnapshot(edgeSnapshot({
      ...edgeProfile(),
      display_name: "Edge Speech Updated",
    }, 2));
    expect(createEdgeRuntime).toHaveBeenCalledTimes(2);
    expect(disposals[0]).not.toHaveBeenCalled();
    oldLease.release();
    expect(disposals[0]).toHaveBeenCalledOnce();
    expect(disposals[1]).not.toHaveBeenCalled();

    const restored = await host.restore(originalSnapshot, taskId);
    expect(createEdgeRuntime).toHaveBeenCalledTimes(3);
    expect(restored.resolveSpeech({
      model_id: "edge-read-aloud",
      profile_id: edgeProfile().profile_id,
      provider_id: "edge-speech",
    })).toBeDefined();
    restored.release();
    expect(disposals[2]).toHaveBeenCalledOnce();
    expect(disposals[1]).not.toHaveBeenCalled();
    host.dispose();
    expect(disposals[1]).toHaveBeenCalledOnce();
  });

  it("keeps disabled Edge and non-Edge profiles from creating an Edge runtime", async () => {
    const createEdgeRuntime = vi.fn();
    const host = new UtilityProviderHost({
      clock: new Clock(),
      credentialResolver,
      ids: {
        preparedProviderRegistryId: () =>
          "provider_prepared_01j00000000000000000000000",
      },
      speech: {
        artifactWriter: speechArtifactWriter,
        createEdgeRuntime,
        probe: vi.fn(async () => ({
          channels: 1,
          duration_seconds: 1,
          sample_rate: 24_000,
        })),
        workflowFinalizer: {
          async finalize(): Promise<never> {
            throw new Error("Workflow Speech is unavailable");
          },
        },
      },
    });

    await host.applyStartupSnapshot(snapshot({ ...comfyProfile(), enabled: false }));
    await host.applyStartupSnapshot(edgeSnapshot(edgeProfile(false), 2));
    expect(createEdgeRuntime).not.toHaveBeenCalled();
    const lease = host.retainCurrent();
    expect(() => lease.resolveSpeech({
      model_id: "edge-read-aloud",
      profile_id: edgeProfile().profile_id,
      provider_id: "edge-speech",
    })).toThrowError(ProviderOperationError);
    lease.release();
    host.dispose();
  });

  it("resolves Speech-capable ComfyUI from the shared workflow finalizer dependency", async () => {
    const bundles = await Promise.all(["image-flux", "tts-edge"].map(async (workflowId) =>
      comfyUiWorkflowBundleSchema.parse(JSON.parse(await readFile(
        join(resourcesRoot, "workflows", "compiled", "comfyui", `${workflowId}.json`),
        "utf8",
      )))
    ));
    const legacy = comfyProfile();
    const profile: SafeProviderProfileV4 = {
      ...legacy,
      models: legacy.models.map((model) => ({
        ...model,
        capabilities: ["speech", "workflow"],
      })),
    };
    const createEdgeRuntime = vi.fn();
    const host = new UtilityProviderHost({
      clock: new Clock(),
      credentialResolver,
      ids: {
        preparedProviderRegistryId: () =>
          "provider_prepared_01j00000000000000000000000",
      },
      speech: {
        artifactWriter: speechArtifactWriter,
        createEdgeRuntime,
        probe: vi.fn(async () => ({
          channels: 1,
          duration_seconds: 1,
          sample_rate: 24_000,
        })),
        workflowFinalizer: {
          async finalize(): Promise<never> {
            throw new Error("Speech execution is not part of composition");
          },
        },
      },
      workflows: {
        bindings: new WorkflowTaskBindingStore(),
        catalog: {
          comfyUiBundles: bundles,
          entries: bundles.map((bundle) => ({
            availability: "ready" as const,
            descriptor: bundle.descriptor,
          })),
          runningHubMappings: [],
          runningHubSources: [],
        },
        clientId: () => "client_01j00000000000000000000000",
        createComfyUiRuntime: () => ({
          materializer: {
            async materialize(): Promise<never> {
              throw new Error("Workflow execution is not part of composition");
            },
          },
          transport: inertTransport(),
        }),
        resources: {
          async resolve(): Promise<never> {
            throw new Error("Workflow execution is not part of composition");
          },
        },
        runningHubMaterializer: materializer,
      },
    });

    await host.applyStartupSnapshot(snapshot(profile));
    const lease = host.retainCurrent();
    expect(lease.resolveSpeech({
      model_id: "workflow-runtime",
      profile_id: profile.profile_id,
      provider_id: "comfyui.local",
    })).toBeInstanceOf(WorkflowSpeechAdapter);
    expect(createEdgeRuntime).not.toHaveBeenCalled();
    lease.release();
    host.dispose();
  });

  it("tests ComfyUI with exactly one bounded queue request and sanitizes failures", async () => {
    const tracked = trackRegistryLeases();
    const bundle = comfyUiWorkflowBundleSchema.parse(JSON.parse(
      await readFile(
        join(resourcesRoot, "workflows", "compiled", "comfyui", "image-flux.json"),
        "utf8",
      ),
    ));
    let queueCalls = 0;
    let failQueue = false;
    const transport: ComfyUiTransportPort = {
      ...inertTransport(),
      async queue() {
        queueCalls += 1;
        if (failQueue) {
          throw new Error("http://127.0.0.1:8188 private queue response");
        }
        return { pending_prompt_ids: [], running_prompt_ids: [] };
      },
    };
    const host = new UtilityProviderHost({
      clock: new Clock(),
      credentialResolver,
      ids: {
        preparedProviderRegistryId: () =>
          "provider_prepared_01j00000000000000000000000",
      },
      workflows: {
        bindings: new WorkflowTaskBindingStore(),
        catalog: {
          comfyUiBundles: [bundle],
          entries: [{ availability: "ready", descriptor: bundle.descriptor }],
          runningHubMappings: [],
          runningHubSources: [],
        },
        clientId: () => "client_01j00000000000000000000000",
        createComfyUiRuntime: () => ({
          materializer: {
            async materialize() {
              throw new Error("Workflow execution is not part of connection testing");
            },
          },
          transport,
        }),
        resources: {
          async resolve() {
            throw new Error("Workflow execution is not part of connection testing");
          },
        },
        runningHubMaterializer: materializer,
      },
    });
    await host.applyStartupSnapshot(snapshot(comfyProfile()));

    await expect(host.testConnection(profileId, new AbortController().signal))
      .resolves.toEqual({
        mode: "remote-safe",
        model_id: "workflow-runtime",
        provider_id: "comfyui.local",
      });
    expect(queueCalls).toBe(1);
    expect(tracked.leases).toHaveLength(1);
    expect(tracked.releaseCalls()).toBe(1);

    failQueue = true;
    const failure = await host.testConnection(
      profileId,
      new AbortController().signal,
    ).catch((error: unknown) => error);
    expect(failure).toMatchObject({
      code: "UPSTREAM_UNAVAILABLE",
      message: "Provider operation failed",
    });
    expect(JSON.stringify(failure)).not.toMatch(/127\.0\.0\.1|private|queue response/u);
    expect(queueCalls).toBe(2);
    expect(tracked.leases).toHaveLength(2);
    expect(tracked.releaseCalls()).toBe(2);

    const controller = new AbortController();
    controller.abort();
    await expect(host.testConnection(profileId, controller.signal))
      .rejects.toMatchObject({ code: "CANCELLED" });
    expect(queueCalls).toBe(2);
    expect(tracked.leases).toHaveLength(3);
    expect(tracked.releaseCalls()).toBe(3);
    host.dispose();
  });

  it("retains the probed Registry across concurrent activation until the probe completes", async () => {
    const tracked = trackRegistryLeases();
    const profile = comfyProfile();
    const bundle = comfyUiWorkflowBundleSchema.parse(JSON.parse(
      await readFile(
        join(resourcesRoot, "workflows", "compiled", "comfyui", "image-flux.json"),
        "utf8",
      ),
    ));
    let completeProbe = (): void => {
      throw new Error("Probe completion is unavailable");
    };
    let markProbeStarted = (): void => {
      throw new Error("Probe start is unavailable");
    };
    const probeStarted = new Promise<void>((resolve) => {
      markProbeStarted = resolve;
    });
    const probeCompletion = new Promise<void>((resolve) => {
      completeProbe = resolve;
    });
    const transport: ComfyUiTransportPort = {
      ...inertTransport(),
      async queue() {
        markProbeStarted();
        await probeCompletion;
        return { pending_prompt_ids: [], running_prompt_ids: [] };
      },
    };
    const preparedIds = [
      "provider_prepared_01j00000000000000000000000",
      "provider_prepared_01j00000000000000000000001",
    ];
    let preparedId = 0;
    const host = new UtilityProviderHost({
      clock: new Clock(),
      credentialResolver,
      ids: {
        preparedProviderRegistryId: () => preparedIds[preparedId++]!,
      },
      workflows: {
        bindings: new WorkflowTaskBindingStore(),
        catalog: {
          comfyUiBundles: [bundle],
          entries: [{ availability: "ready", descriptor: bundle.descriptor }],
          runningHubMappings: [],
          runningHubSources: [],
        },
        clientId: () => "client_01j00000000000000000000000",
        createComfyUiRuntime: () => ({
          materializer: {
            async materialize() {
              throw new Error("Workflow execution is not part of connection testing");
            },
          },
          transport,
        }),
        resources: {
          async resolve() {
            throw new Error("Workflow execution is not part of connection testing");
          },
        },
        runningHubMaterializer: materializer,
      },
    });
    await host.applyStartupSnapshot(snapshot(profile));

    const pendingProbe = host.testConnection(profileId, new AbortController().signal);
    await probeStarted;
    expect(tracked.leases).toHaveLength(1);
    expect(tracked.releaseCalls()).toBe(0);
    const probedRegistry = tracked.leases[0]!;

    await host.applyStartupSnapshot(snapshot(profile, 2));
    expect(tracked.releaseCalls()).toBe(0);
    expect(() => probedRegistry.resolveWorkflow({
      model_id: "workflow-runtime",
      profile_id: profile.profile_id,
      provider_id: "comfyui.local",
      workflow_id: "image-flux",
    }, "image-flux")).not.toThrow();

    completeProbe();
    await expect(pendingProbe).resolves.toEqual({
      mode: "remote-safe",
      model_id: "workflow-runtime",
      provider_id: "comfyui.local",
    });
    expect(tracked.releaseCalls()).toBe(1);
    expect(() => probedRegistry.resolveWorkflow({
      model_id: "workflow-runtime",
      profile_id: profile.profile_id,
      provider_id: "comfyui.local",
      workflow_id: "image-flux",
    }, "image-flux")).toThrow("Provider registry is unavailable");
    host.dispose();
  });

  it("tests RunningHub with one authenticated metadata probe and mutates no active state", async () => {
    const profile = runningHubProfile();
    const fixture = await runningHubFixture("image-flux", profile);
    const graph = comfyUiWorkflowBundleSchema.parse(JSON.parse(
      await readFile(
        join(resourcesRoot, "workflows", "compiled", "comfyui", "image-flux.json"),
        "utf8",
      ),
    )).graph;
    const requests: ProviderHttpRequest[] = [];
    let publications = 0;
    const providerSnapshot = snapshot(profile);
    const host = new UtilityProviderHost({
      clock: new Clock(),
      createHttpTransport: () => ({
        async request(request: ProviderHttpRequest) {
          requests.push(request);
          return {
            body: new TextEncoder().encode(JSON.stringify({
              code: 0,
              data: { prompt: JSON.stringify(graph) },
              msg: "success",
            })),
            headers: {},
            status: 200,
          };
        },
      }) as unknown as ProviderHttpTransport,
      credentialResolver,
      ids: {
        preparedProviderRegistryId: () =>
          "provider_prepared_01j00000000000000000000000",
      },
      workflows: {
        bindings: new WorkflowTaskBindingStore(),
        catalog: {
          comfyUiBundles: [],
          entries: [{ availability: "mapping-required", descriptor: fixture.descriptor }],
          runningHubMappings: [fixture.mapping],
          runningHubSources: [fixture.source],
        },
        clientId: () => "client_01j00000000000000000000000",
        createComfyUiRuntime() {
          throw new Error("ComfyUI runtime must not be created for RunningHub");
        },
        publishRunningHubMappings: async () => {
          publications += 1;
        },
        resources: {
          async resolve() {
            throw new Error("Workflow execution is not part of connection testing");
          },
        },
        runningHubMaterializer: materializer,
      },
    });
    await host.applyStartupSnapshot(providerSnapshot);
    const before = host.retainCurrent();
    const beforeWorkflows = before.workflow_catalog;
    before.release();

    await expect(host.testConnection(profileId, new AbortController().signal))
      .resolves.toEqual({
        mode: "remote-safe",
        model_id: "workflow-runtime",
        provider_id: "runninghub",
      });

    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      credential: {
        credential_ref: profile.credential_ref,
        placements: [{ kind: "bearer" }, { field: "apiKey", kind: "json-string" }],
      },
      json: { workflowId: fixture.source.source.workflow_id },
      method: "POST",
      operation: "read",
      path: "/api/openapi/getJsonApiFormat",
      redirectPolicy: "reject",
    });
    expect(requests[0]?.headers).not.toHaveProperty("authorization");
    expect(publications).toBe(0);
    expect(host.currentSnapshotId()).toBe(providerSnapshot.snapshot_id);
    const after = host.retainCurrent();
    expect(after.workflow_catalog).toEqual(beforeWorkflows);
    after.release();
    host.dispose();
  });

  it.each([307, 308])(
    "rejects RunningHub connection-test redirect $status after one authenticated wire request",
    async (status) => {
      const profile = runningHubProfile();
      const fixture = await runningHubFixture("image-flux", profile);
      const secretValue = "connection-test-secret";
      const wireRequests: Array<{
        readonly authorization: string | undefined;
        readonly body: unknown;
        readonly method: string | undefined;
        readonly path: string | undefined;
      }> = [];
      const server = await startProviderHttpServer(async (request, response) => {
        wireRequests.push({
          authorization: request.headers.authorization,
          body: JSON.parse(new TextDecoder().decode(await readProviderRequestBody(request))),
          method: request.method,
          path: request.url,
        });
        response.writeHead(status, { location: "/api/openapi/getJsonApiFormat" });
        response.end();
      });
      let bindingDocument: unknown;
      let bindingUpdates = 0;
      const bindings = new WorkflowTaskBindingStore({
        async load() {
          return structuredClone(bindingDocument);
        },
        async update(transform) {
          bindingUpdates += 1;
          bindingDocument = structuredClone(transform(structuredClone(bindingDocument)));
        },
      });
      let publications = 0;
      let preparedIds = 0;
      const executionCredentialResolver: CredentialResolverPort = {
        async resolve() {
          return {
            async use(consumer) {
              const secret = new TextEncoder().encode(secretValue);
              try {
                return await consumer(secret);
              } finally {
                secret.fill(0);
              }
            },
          };
        },
      };
      const providerSnapshot = snapshot(profile);
      const host = new UtilityProviderHost({
        clock: new Clock(),
        createHttpTransport: () => new ProviderHttpTransport(
          withProviderHttpTransportRequestExecutor({
            credentialResolver: executionCredentialResolver,
            endpointPolicy: new ProviderEndpointPolicy({
              lookup: async () => [{ address: "93.184.216.34", family: 4 }],
            }),
          }, async (url, options) => {
            const localOptions = { ...options };
            delete localOptions.dispatcher;
            return undiciRequest(
              `${server.origin}${new URL(String(url)).pathname}`,
              localOptions,
            );
          }),
        ),
        credentialResolver: executionCredentialResolver,
        ids: {
          preparedProviderRegistryId: () => {
            preparedIds += 1;
            return "provider_prepared_01j00000000000000000000000";
          },
        },
        workflows: {
          bindings,
          catalog: {
            comfyUiBundles: [],
            entries: [{ availability: "mapping-required", descriptor: fixture.descriptor }],
            runningHubMappings: [fixture.mapping],
            runningHubSources: [fixture.source],
          },
          clientId: () => "client_01j00000000000000000000000",
          createComfyUiRuntime() {
            throw new Error("ComfyUI runtime must not be created for RunningHub");
          },
          publishRunningHubMappings: async () => {
            publications += 1;
          },
          resources: {
            async resolve() {
              throw new Error("Workflow execution is not part of connection testing");
            },
          },
          runningHubMaterializer: materializer,
        },
      });
      await host.applyStartupSnapshot(providerSnapshot);
      const before = host.retainCurrent();
      const beforeWorkflows = before.workflow_catalog;
      before.release();
      const preparedIdsBeforeTest = preparedIds;

      const failure = await host.testConnection(
        profileId,
        new AbortController().signal,
      ).catch((error: unknown) => error);

      expect(failure).toMatchObject({
        code: "UPSTREAM_REJECTED",
        message: "Provider operation failed",
      });
      const safeFailure = failure as { readonly code: string; readonly message: string };
      expect(JSON.stringify({
        code: safeFailure.code,
        message: safeFailure.message,
      })).not.toMatch(
        /connection-test-secret|runninghub\.cn|getJsonApiFormat|workflowId/u,
      );
      expect(wireRequests).toEqual([{
        authorization: `Bearer ${secretValue}`,
        body: {
          apiKey: secretValue,
          workflowId: fixture.source.source.workflow_id,
        },
        method: "POST",
        path: "/api/openapi/getJsonApiFormat",
      }]);
      expect({ bindingDocument, bindingUpdates, preparedIds, publications }).toEqual({
        bindingDocument: undefined,
        bindingUpdates: 0,
        preparedIds: preparedIdsBeforeTest,
        publications: 0,
      });
      expect(host.currentSnapshotId()).toBe(providerSnapshot.snapshot_id);
      const after = host.retainCurrent();
      expect(after.workflow_catalog).toEqual(beforeWorkflows);
      after.release();
      host.dispose();
    },
  );

  it("caps refresh at configured concurrency and discard leaves mapping and Registry current", async () => {
    const profile = {
      ...runningHubProfile(),
      limits: { ...runningHubProfile().limits, concurrency: 2 },
    };
    const fixtures = await completeRunningHubFixtures(profile);
    const mappingsByWorkflow = new Map(fixtures.mappings.map((mapping) => [
      mapping.descriptor.workflow_id,
      mapping,
    ]));
    let active = 0;
    let maximumActive = 0;
    let publications = 0;
    const refresh: typeof refreshRunningHubWorkflow = async (
      _profile,
      source,
      _descriptor,
      _dependencies,
      signal,
    ) => {
      active += 1;
      maximumActive = Math.max(maximumActive, active);
      try {
        await new Promise<void>((resolve) => setImmediate(resolve));
        if (signal.aborted) throw signal.reason;
        return mappingsByWorkflow.get(source.workflow_id)!;
      } finally {
        active -= 1;
      }
    };
    const host = createRunningHubRefreshHost({
      catalog: fixtures.catalog,
      profile,
      publish: async () => { publications += 1; },
      refresh,
    });
    const currentSnapshot = snapshot(profile);
    await host.applyStartupSnapshot(currentSnapshot);
    const oldLease = host.retainCurrent();
    const prepared = await host.prepareWorkflowRefresh(
      profile.profile_id,
      snapshot(profile, 2),
      new AbortController().signal,
    );

    expect(maximumActive).toBe(2);
    expect(publications).toBe(0);
    await host.discardPrepared(prepared.prepared_id);
    expect(publications).toBe(0);
    expect(host.currentSnapshotId()).toBe(currentSnapshot.snapshot_id);
    const currentLease = host.retainCurrent();
    expect(currentLease.workflow_catalog.map(({ workflow }) => workflow.workflow_id))
      .toEqual(["image-flux"]);
    expect(oldLease.workflow_catalog.map(({ workflow }) => workflow.workflow_id))
      .toEqual(["image-flux"]);
    currentLease.release();
    oldLease.release();
    host.dispose();
  });

  it("keeps the current mapping and Registry when any source refresh fails", async () => {
    const profile = runningHubProfile();
    const fixtures = await completeRunningHubFixtures(profile);
    const mappingsByWorkflow = new Map(fixtures.mappings.map((mapping) => [
      mapping.descriptor.workflow_id,
      mapping,
    ]));
    let publications = 0;
    const refresh: typeof refreshRunningHubWorkflow = async (
      _profile,
      source,
      _descriptor,
      _dependencies,
      signal,
    ) => {
      await new Promise<void>((resolve) => setImmediate(resolve));
      if (source.workflow_id === "image-sdxl") {
        throw new Error("Fixture metadata failure");
      }
      if (signal.aborted) throw signal.reason;
      return mappingsByWorkflow.get(source.workflow_id)!;
    };
    const host = createRunningHubRefreshHost({
      catalog: fixtures.catalog,
      profile,
      publish: async () => { publications += 1; },
      refresh,
    });
    const currentSnapshot = snapshot(profile);
    await host.applyStartupSnapshot(currentSnapshot);

    await expect(host.prepareWorkflowRefresh(
      profile.profile_id,
      snapshot(profile, 2),
      new AbortController().signal,
    )).rejects.toMatchObject({ code: "WORKFLOW_MAPPING_STALE" });

    expect(publications).toBe(0);
    expect(host.currentSnapshotId()).toBe(currentSnapshot.snapshot_id);
    const currentLease = host.retainCurrent();
    expect(currentLease.workflow_catalog.map(({ workflow }) => workflow.workflow_id))
      .toEqual(["image-flux"]);
    await expect(host.activatePrepared(
      "provider_prepared_00000000000000000000000001",
    )).rejects.toMatchObject({ code: "CONFIG_INVALID" });
    currentLease.release();
    host.dispose();
  });

  it("does not activate the candidate when mapping publication rollback fails", async () => {
    const profile = runningHubProfile();
    const fixtures = await completeRunningHubFixtures(profile);
    const mappingsByWorkflow = new Map(fixtures.mappings.map((mapping) => [
      mapping.descriptor.workflow_id,
      mapping,
    ]));
    let publications = 0;
    const refresh: typeof refreshRunningHubWorkflow = async (
      _profile,
      source,
    ) => mappingsByWorkflow.get(source.workflow_id)!;
    const host = createRunningHubRefreshHost({
      catalog: fixtures.catalog,
      profile,
      publish: async () => {
        publications += 1;
        throw new AggregateError(
          [new Error("Publication failed"), new Error("Rollback failed")],
          "RunningHub mapping rollback failed",
        );
      },
      refresh,
    });
    const currentSnapshot = snapshot(profile);
    await host.applyStartupSnapshot(currentSnapshot);
    const oldLease = host.retainCurrent();
    const prepared = await host.prepareWorkflowRefresh(
      profile.profile_id,
      snapshot(profile, 2),
      new AbortController().signal,
    );

    await expect(host.activatePrepared(prepared.prepared_id))
      .rejects.toMatchObject({ code: "CONFIG_INVALID" });

    expect(publications).toBe(1);
    expect(host.currentSnapshotId()).toBe(currentSnapshot.snapshot_id);
    const currentLease = host.retainCurrent();
    expect(currentLease.workflow_catalog.map(({ workflow }) => workflow.workflow_id))
      .toEqual(["image-flux"]);
    expect(oldLease.workflow_catalog.map(({ workflow }) => workflow.workflow_id))
      .toEqual(["image-flux"]);
    currentLease.release();
    oldLease.release();
    host.dispose();
  });

  it("resolves only request-owned workflow resource refs", async () => {
    const { createUtilityWorkflowResourceResolver } = await import(
      "../src/utility/provider/workflow-resources.js"
    );
    const ref = generationResourceRefSchema.parse({
      digest: createHash("sha256").update("resource").digest("hex"),
      id: "res_01j00000000000000000000000",
      schema_version: 1,
      task_id: taskId,
    });
    let calls = 0;
    const resolver = createUtilityWorkflowResourceResolver({
      async resolve() {
        calls += 1;
        return {
          bytes: new Uint8Array([1, 2, 3]),
          displayName: "input.png",
          mediaType: "image/png",
          reference: ref,
          size: 3,
        };
      },
    });

    await expect(resolver.resolve({ ref, task_id: otherTaskId }, new AbortController().signal))
      .rejects.toThrow();
    expect(calls).toBe(0);
    const resolved = await resolver.resolve({ ref, task_id: taskId }, new AbortController().signal);
    const chunks: Uint8Array[] = [];
    for await (const chunk of resolved.stream) chunks.push(chunk);
    expect(resolved).toMatchObject({
      content_type: "image/png",
      filename: "input.png",
      size: 3,
    });
    expect(chunks).toEqual([new Uint8Array([1, 2, 3])]);
  });

  it("commits exact-capability ComfyUI output through ArtifactStore", async () => {
    const { createComfyUiWorkflowResultMaterializer } = await import(
      "../src/utility/provider/workflow-resources.js"
    );
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
    const digest = createHash("sha256").update(bytes).digest("hex");
    const puts: unknown[] = [];
    const materializer = createComfyUiWorkflowResultMaterializer({
      artifactStore: {
        async put(input) {
          puts.push(input);
          return {
            created_at: "2026-07-31T00:00:00.000Z",
            kind: input.kind,
            path: input.path,
            schema_version: 1,
            sha256: digest,
            size: input.bytes.byteLength,
            task_id: input.task_id,
          };
        },
      },
      ids: {
        nextArtifactId: () => "art_01j00000000000000000000000",
      },
      transport: {
        async readView() {
          return { body: bytes, content_type: "image/png" };
        },
      },
    });

    await expect(materializer.materialize({
      content_type: "image/png",
      kind: "image",
      output: { filename: "fixture.png", subfolder: "outputs", type: "output" },
      task_id: taskId,
    }, new AbortController().signal)).resolves.toEqual({
      digest,
      id: "art_01j00000000000000000000000",
      kind: "image",
      schema_version: 1,
      task_id: taskId,
    });
    expect(puts).toEqual([expect.objectContaining({
      bytes,
      kind: "image",
      path: "workflow/art_01j00000000000000000000000.png",
      task_id: taskId,
    })]);
  });

  it("routes RunningHub remote output through verified provider-output materialization", async () => {
    const { createRunningHubWorkflowResultMaterializer } = await import(
      "../src/utility/provider/workflow-resources.js"
    );
    const calls: unknown[] = [];
    const digest = "a".repeat(64);
    const materializer = createRunningHubWorkflowResultMaterializer({
      createDownloader(context) {
        expect(context).toMatchObject({
          correlationId: "correlation_01j00000000000000000000000",
          taskId,
        });
        return {
          async materializeOutput(input) {
            calls.push(input);
            return generationArtifactRefSchema.parse({ ...input.output, digest });
          },
        };
      },
      ids: {
        nextArtifactId: () => "art_01j00000000000000000000001",
        nextCorrelationId: () => "correlation_01j00000000000000000000000",
      },
    });

    await expect(materializer.materialize({
      content_type: "video/mp4",
      kind: "video",
      task_id: taskId,
      url: "https://rh-images.xiaoyaoyou.com/output.mp4",
    }, new AbortController().signal)).resolves.toEqual({
      digest,
      id: "art_01j00000000000000000000001",
      kind: "video",
      schema_version: 1,
      task_id: taskId,
    });
    expect(calls).toEqual([{
      expectedMime: "video/mp4",
      mediaKind: "video",
      output: {
        id: "art_01j00000000000000000000001",
        kind: "video",
        schema_version: 1,
        task_id: taskId,
      },
      source: "https://rh-images.xiaoyaoyou.com/output.mp4",
    }]);
  });

  it("rejects an unreviewed RunningHub output before creating a downloader", async () => {
    const { createRunningHubWorkflowResultMaterializer } = await import(
      "../src/utility/provider/workflow-resources.js"
    );
    let downloaderCreations = 0;
    const materializer = createRunningHubWorkflowResultMaterializer({
      createDownloader() {
        downloaderCreations += 1;
        throw new Error("Unreviewed output must not create a downloader");
      },
      ids: {
        nextArtifactId: () => "art_01j00000000000000000000001",
        nextCorrelationId: () => "correlation_01j00000000000000000000000",
      },
    });

    await expect(materializer.materialize({
      content_type: "image/png",
      kind: "image",
      task_id: taskId,
      url: "https://unreviewed.example/output.png?signature=secret",
    }, new AbortController().signal)).rejects.toMatchObject({
      failure: {
        code: "OUTPUT_REJECTED",
        correlation_id: "correlation_01j00000000000000000000000",
        phase: "download",
        retryable: false,
      },
    });
    expect(downloaderCreations).toBe(0);
  });

  it("maps a production downloader cross-origin redirect denial to safe OUTPUT_REJECTED", async () => {
    const approvedUrl =
      "https://rh-images.xiaoyaoyou.com/output.png?signature=approved-secret";
    const redirectUrl =
      "https://redirect.evil.example/output.png?signature=redirect-secret";
    const redirectBody = "private redirect response body";
    const publicAddress = "93.184.216.34";
    const providerPaths: string[] = [];
    const downloadRequests: DownloadRequest[] = [];
    const mediaRoot = await mkdtemp(join(tmpdir(), "onepix-runninghub-media-"));
    const tasksRoot = await mkdtemp(join(tmpdir(), "onepix-runninghub-artifacts-"));
    roots.push(mediaRoot, tasksRoot);
    await Promise.all([chmod(mediaRoot, 0o700), chmod(tasksRoot, 0o700)]);

    downloadLookup.mockResolvedValue([{ address: publicAddress, family: 4 }]);
    vi.spyOn(NodeDownloadHttpPort.prototype, "request").mockImplementation(
      async (request) => {
        downloadRequests.push(request);
        if (request.hostname !== "rh-images.xiaoyaoyou.com") {
          throw new Error("Cross-origin redirect target was fetched");
        }
        return {
          body: (async function* () {
            yield new TextEncoder().encode(redirectBody);
          })(),
          cancel: () => undefined,
          connectedAddress: publicAddress,
          connectedFamily: "IPv4",
          rawHeaders: [["location", redirectUrl]],
          status: 302,
        };
      },
    );

    const profile = runningHubProfile();
    const fixture = await runningHubFixture("image-flux", profile);
    const artifactStore = new FsArtifactStore(tasksRoot, {
      now: () => new Date("2026-08-01T00:00:00.000Z"),
    });
    const {
      createRunningHubWorkflowResultMaterializer,
      createVerifiedProviderOutputDownloaderFactory,
    } = await import("../src/utility/provider/workflow-resources.js");
    const runningHubMaterializer = createRunningHubWorkflowResultMaterializer({
      createDownloader: createVerifiedProviderOutputDownloaderFactory({
        artifactStore,
        resolveRuntime: async () => {
          throw new Error("Redirect rejection must not resolve FFmpeg");
        },
        timeoutMs: 1_000,
        utilityRoot: mediaRoot,
      }),
      ids: {
        nextArtifactId: () => "art_01j00000000000000000000001",
        nextCorrelationId: () => "correlation_01j00000000000000000000002",
      },
    });
    const executionCredentialResolver: CredentialResolverPort = {
      async resolve() {
        return {
          async use(consumer) {
            const secret = new TextEncoder().encode("fixture-secret");
            try {
              return await consumer(secret);
            } finally {
              secret.fill(0);
            }
          },
        };
      },
    };
    const providerExecutor = async (url: string | URL) => {
      const path = new URL(String(url)).pathname;
      providerPaths.push(path);
      let body: unknown;
      if (path === "/task/openapi/create") {
        body = { code: 0, data: { taskId: "123456789" }, msg: "success" };
      } else if (path === "/task/openapi/outputs") {
        body = {
          code: 0,
          data: [{ fileType: "png", fileUrl: approvedUrl }],
          msg: "success",
        };
      } else {
        throw new Error("Unexpected RunningHub request");
      }
      return {
        body: (async function* () {
          yield new TextEncoder().encode(JSON.stringify(body));
        })(),
        headers: {},
        statusCode: 200,
      } as never;
    };
    const host = new UtilityProviderHost({
      clock: new Clock(),
      createHttpTransport: () => new ProviderHttpTransport(
        withProviderHttpTransportRequestExecutor({
          credentialResolver: executionCredentialResolver,
          endpointPolicy: new ProviderEndpointPolicy({
            lookup: async () => [{ address: publicAddress, family: 4 }],
          }),
        }, providerExecutor as never),
      ),
      credentialResolver: executionCredentialResolver,
      ids: {
        preparedProviderRegistryId: () =>
          "provider_prepared_01j00000000000000000000000",
      },
      workflows: {
        bindings: new WorkflowTaskBindingStore(),
        catalog: {
          comfyUiBundles: [],
          entries: [{ availability: "ready", descriptor: fixture.mapping.descriptor }],
          runningHubMappings: [fixture.mapping],
          runningHubSources: [fixture.source],
        },
        clientId: () => "client_01j00000000000000000000000",
        createComfyUiRuntime() {
          throw new Error("ComfyUI runtime must not be created for RunningHub");
        },
        resources: {
          async resolve() {
            throw new Error("RunningHub fixture has no resource input");
          },
        },
        runningHubMaterializer,
      },
    });
    await host.applyStartupSnapshot(snapshot(profile));
    const retained = host.retainCurrent();
    const selection = {
      model_id: "workflow-runtime",
      profile_id: profile.profile_id,
      provider_id: "runninghub",
      workflow_id: "image-flux",
    } as const;
    const workflow = retained.resolveWorkflow(selection, "image-flux");
    const parameters = Object.fromEntries(fixture.mapping.inputs
      .filter(({ source }) => source === "parameter")
      .map(({ parameter }) => [parameter, parameter === "seed" ? 42 : "fixture"]));
    const submission = await workflow.submit({
      artifacts: [],
      correlation_id: "correlation_01j00000000000000000000000",
      parameters,
      resources: [],
      selection,
      task_id: taskId,
    }, new AbortController().signal);

    const failure = await workflow.collect({
      correlation_id: "correlation_01j00000000000000000000001",
      external_task_ref: submission.external_task_ref,
      profile_id: selection.profile_id,
      task_id: taskId,
    }, new AbortController().signal).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(ProviderOperationError);
    expect(failure).toMatchObject({
      failure: {
        code: "OUTPUT_REJECTED",
        correlation_id: "correlation_01j00000000000000000000001",
        detail: "RunningHub workflow operation failed",
        phase: "download",
        provider_id: "runninghub",
        retryable: false,
      },
    });
    expect(providerPaths.filter((path) => path === "/task/openapi/create"))
      .toHaveLength(1);
    expect(providerPaths.filter((path) => path === "/task/openapi/outputs"))
      .toHaveLength(1);
    expect(downloadRequests).toHaveLength(1);
    expect(downloadRequests[0]).toMatchObject({
      hostname: "rh-images.xiaoyaoyou.com",
      requestTarget: "/output.png?signature=approved-secret",
    });
    expect(await artifactStore.list(taskId)).toEqual([]);
    expect(await readdir(tasksRoot)).toEqual([]);
    expect(await readdir(mediaRoot)).toEqual([]);
    const diagnostics = JSON.stringify((failure as ProviderOperationError).failure);
    for (const sensitive of [
      "rh-images.xiaoyaoyou.com",
      "approved-secret",
      "redirect.evil.example",
      "redirect-secret",
      redirectBody,
    ]) {
      expect(diagnostics).not.toContain(sensitive);
    }
    retained.release();
    host.dispose();
  });

  it("builds ComfyUI registrations by adapter identity and keeps an active task lease after activation", async () => {
    const bundle = comfyUiWorkflowBundleSchema.parse(JSON.parse(
      await readFile(join(resourcesRoot, "workflows", "compiled", "comfyui", "image-flux.json"), "utf8"),
    ));
    let prepared = 0;
    const host = new UtilityProviderHost({
      clock: new Clock(),
      credentialResolver,
      ids: {
        preparedProviderRegistryId: () =>
          `provider_prepared_${(prepared++).toString(36).padStart(26, "0")}`,
      },
      workflows: {
        bindings: new WorkflowTaskBindingStore(),
        catalog: {
          comfyUiBundles: [bundle],
          entries: [{ availability: "ready", descriptor: bundle.descriptor }],
          runningHubMappings: [],
          runningHubSources: [],
        },
        clientId: () => "client_01j00000000000000000000000",
        createComfyUiRuntime: () => ({
          materializer: {
            async materialize() {
              throw new Error("Workflow execution is not part of registry preparation");
            },
          },
          transport: inertTransport(),
        }),
        resources: {
          async resolve() {
            throw new Error("Workflow execution is not part of registry preparation");
          },
        },
        runningHubMaterializer: materializer,
      },
    });

    await host.applyStartupSnapshot(snapshot(comfyProfile()));
    const activeCatalog = await host.listWorkflowCatalog();
    expect(activeCatalog).toEqual([{
      availability: "ready",
      descriptor: bundle.descriptor,
    }]);
    expect(Object.isFrozen(activeCatalog)).toBe(true);
    expect(Object.isFrozen(activeCatalog[0])).toBe(true);
    const retained = host.retainCurrent();
    expect(retained.workflow_catalog.map(({ workflow }) => workflow.workflow_id))
      .toContain("image-flux");
    const selected = activeCatalog[0]!.descriptor;
    const exactSelection = {
      model_id: selected.model_id,
      profile_id: comfyProfile().profile_id,
      provider_id: selected.provider_id,
      workflow_id: selected.workflow_id,
    };
    const port = retained.resolveWorkflow(exactSelection, selected.workflow_id);

    await host.applyStartupSnapshot(emptySnapshot());
    await expect(host.listWorkflowCatalog()).resolves.toEqual([]);
    expect(() => retained.resolveWorkflow(exactSelection, selected.workflow_id)).not.toThrow();
    expect(port).toBeDefined();
    retained.release();
    host.dispose();
  });
});

async function startProviderHttpServer(
  handler: (
    request: IncomingMessage,
    response: ServerResponse,
  ) => void | Promise<void>,
): Promise<{ close(): Promise<void>; origin: string }> {
  const server = createHttpServer((request, response) => {
    void Promise.resolve(handler(request, response)).catch(() => {
      response.destroy();
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.listen(0, "127.0.0.1", resolve);
    server.once("error", reject);
  });
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("Provider HTTP fixture did not expose an address");
  }
  const fixture = {
    async close() {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => {
        server.close((error) => error === undefined ? resolve() : reject(error));
      });
    },
    origin: `http://127.0.0.1:${address.port}`,
  };
  providerServers.push(fixture);
  return fixture;
}

async function readProviderRequestBody(request: IncomingMessage): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  for await (const chunk of request) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }
  return Buffer.concat(chunks);
}
