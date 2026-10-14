import {
  link,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  symlink,
  truncate,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, sep } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import type { SafeProviderProfileV4 } from "@onepix/model-ports";
import {
  comfyUiWorkflowBundleSchema,
  compiledRunningHubWorkflowSourceSchema,
  refreshRunningHubWorkflow,
  workflowCatalogSchema,
} from "@onepix/provider-adapters";

const fsAudit = vi.hoisted(() => ({
  afterRead: undefined as ((path: string) => Promise<void>) | undefined,
  afterReadPath: undefined as string | undefined,
  afterTemporarySync: undefined as ((path: string) => Promise<void>) | undefined,
  beforePublicationRename: undefined as (
    (temporary: string, target: string) => Promise<void>
  ) | undefined,
  restoreRenameFailure: undefined as Error | undefined,
  temporaryUnlinkCalls: 0,
  temporaryUnlinkFailure: undefined as Error | undefined,
  temporaryUnlinkFailureAt: undefined as number | undefined,
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    open: async (...args: Parameters<typeof actual.open>) => {
      const path = String(args[0]);
      const handle = await actual.open(...args);
      const originalRead = handle.read.bind(handle);
      const originalReadFile = handle.readFile.bind(handle);
      const originalSync = handle.sync.bind(handle);
      const afterRead = async () => {
        if (fsAudit.afterRead !== undefined && fsAudit.afterReadPath === path) {
          const callback = fsAudit.afterRead;
          fsAudit.afterRead = undefined;
          fsAudit.afterReadPath = undefined;
          await callback(path);
        }
      };
      Object.defineProperties(handle, {
        read: {
          configurable: true,
          value: async (
            buffer: Uint8Array,
            offset: number,
            length: number,
            position: number,
          ) => {
            const result = await originalRead(buffer, offset, length, position);
            await afterRead();
            return result;
          },
        },
        readFile: {
          configurable: true,
          value: async (...readArgs: Parameters<typeof handle.readFile>) => {
            const result = await originalReadFile(...readArgs);
            await afterRead();
            return result;
          },
        },
        sync: {
          configurable: true,
          value: async () => {
            await originalSync();
            if (
              fsAudit.afterTemporarySync !== undefined &&
              basename(path).startsWith(".workflow-mappings.") &&
              basename(path).endsWith(".tmp")
            ) {
              const callback = fsAudit.afterTemporarySync;
              fsAudit.afterTemporarySync = undefined;
              await callback(path);
            }
          },
        },
      });
      return handle;
    },
    rename: async (...args: Parameters<typeof actual.rename>) => {
      const temporary = String(args[0]);
      const target = String(args[1]);
      if (
        fsAudit.restoreRenameFailure !== undefined &&
        basename(temporary).startsWith(".workflow-mappings.") &&
        basename(temporary).endsWith(".bak") &&
        basename(target) === "workflow-mappings.json"
      ) {
        throw fsAudit.restoreRenameFailure;
      }
      if (
        fsAudit.beforePublicationRename !== undefined &&
        basename(temporary).startsWith(".workflow-mappings.") &&
        basename(temporary).endsWith(".tmp") &&
        basename(target) === "workflow-mappings.json"
      ) {
        const callback = fsAudit.beforePublicationRename;
        fsAudit.beforePublicationRename = undefined;
        await callback(temporary, target);
      }
      return actual.rename(...args);
    },
    unlink: async (...args: Parameters<typeof actual.unlink>) => {
      const path = String(args[0]);
      if (
        basename(path).startsWith(".workflow-mappings.") &&
        basename(path).endsWith(".tmp")
      ) {
        fsAudit.temporaryUnlinkCalls += 1;
        if (
          fsAudit.temporaryUnlinkFailure !== undefined &&
          fsAudit.temporaryUnlinkCalls === fsAudit.temporaryUnlinkFailureAt
        ) {
          throw fsAudit.temporaryUnlinkFailure;
        }
      }
      return actual.unlink(...args);
    },
  };
});

const repositoryRoot = new URL("../../..", import.meta.url).pathname;
const resourcesRoot = join(repositoryRoot, "resources");
const roots: string[] = [];

afterEach(async () => {
  fsAudit.afterRead = undefined;
  fsAudit.afterReadPath = undefined;
  fsAudit.afterTemporarySync = undefined;
  fsAudit.beforePublicationRename = undefined;
  fsAudit.restoreRenameFailure = undefined;
  fsAudit.temporaryUnlinkCalls = 0;
  fsAudit.temporaryUnlinkFailure = undefined;
  fsAudit.temporaryUnlinkFailureAt = undefined;
  await Promise.all(roots.splice(0).map((root) =>
    rm(root, { force: true, recursive: true })
  ));
});

function runningHubProfile(): SafeProviderProfileV4 {
  const adapter = { id: "runninghub", version: "1.0.0" } as const;
  return {
    adapter,
    alias: "RunningHub",
    config: {},
    credential_kind: "bearer",
    credential_ref: "credential_01j00000000000000000000000",
    display_name: "RunningHub",
    enabled: true,
    endpoint: { kind: "https", origin: "https://www.runninghub.cn", proxy: null },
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
      provider_id: "runninghub",
      verified: true,
      version: "1.0.0",
    }],
    profile_id: "provider_profile_01j00000000000000000000000",
    provider_id: "runninghub",
    result_origins: ["https://www.runninghub.cn"],
    template_id: "runninghub",
    template_version: 1,
  };
}

async function currentMapping(profile = runningHubProfile()) {
  const catalog = workflowCatalogSchema.parse(JSON.parse(
    await import("node:fs/promises").then(({ readFile }) =>
      readFile(join(resourcesRoot, "workflows", "compiled", "catalog.json"), "utf8")
    ),
  ));
  const descriptor = catalog.entries.find((entry) =>
    entry.descriptor.provider_id === "runninghub" &&
    entry.descriptor.workflow_id === "image-flux"
  )?.descriptor;
  if (descriptor === undefined) throw new Error("RunningHub fixture descriptor is missing");
  const source = compiledRunningHubWorkflowSourceSchema.parse(JSON.parse(
    await import("node:fs/promises").then(({ readFile }) =>
      readFile(
        join(resourcesRoot, "workflows", "compiled", "runninghub", "image-flux.json"),
        "utf8",
      )
    ),
  ));
  const graph = comfyUiWorkflowBundleSchema.parse(JSON.parse(
    await import("node:fs/promises").then(({ readFile }) =>
      readFile(
        join(resourcesRoot, "workflows", "compiled", "comfyui", "image-flux.json"),
        "utf8",
      )
    ),
  )).graph;
  return refreshRunningHubWorkflow(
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
}

async function tempRoot(prefix: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), prefix));
  roots.push(root);
  const onePixRoot = join(root, ".onepix");
  await mkdir(join(onePixRoot, "runtime-v1"), { recursive: true });
  return onePixRoot;
}

async function overlayPath(root: string, text: string | Uint8Array): Promise<string> {
  const directory = dataRoot(root);
  await mkdir(directory, { recursive: true });
  const path = join(directory, "workflow-mappings.json");
  await writeFile(path, text);
  return path;
}

async function mappingIds(userDataRoot: string): Promise<string[]> {
  const { loadUtilityWorkflowCatalog } = await import(
    "../src/utility/provider/workflow-catalog.js"
  );
  const catalog = await loadUtilityWorkflowCatalog({
    onePixRoot: userDataRoot,
    resourcesRoot,
  });
  return catalog.runningHubMappings.map(({ descriptor }) => descriptor.workflow_id);
}

function dataRoot(root: string): string {
  return join(root, "runtime-v1", "data");
}

async function publicationArtifactFiles(root: string): Promise<string[]> {
  const found: string[] = [];
  const visit = async (directory: string): Promise<void> => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        await visit(path);
      } else if (
        entry.isFile() &&
        entry.name.startsWith(".workflow-mappings.") &&
        (entry.name.endsWith(".tmp") || entry.name.endsWith(".bak"))
      ) {
        found.push(path);
      }
    }
  };
  await visit(root);
  return found;
}

describe("Utility workflow mapping filesystem policy", () => {
  it("rejects intermediate and final symlinks, sibling escapes, and multi-link files", async () => {
    const mapping = await currentMapping();
    const value = JSON.stringify({ bundles: [mapping], schema_version: 1 });

    const intermediateRoot = await tempRoot("onepix-mapping-intermediate-");
    const realDirectory = join(intermediateRoot, "real-onepix");
    await mkdir(realDirectory);
    await writeFile(join(realDirectory, "workflow-mappings.json"), value);
    await symlink(
      realDirectory,
      dataRoot(intermediateRoot),
      process.platform === "win32" ? "junction" : "dir",
    );
    await expect(mappingIds(intermediateRoot)).resolves.toEqual([]);

    const siblingRoot = await tempRoot("onepix-mapping-escape-root-");
    const sibling = await tempRoot("onepix-mapping-escape-sibling-");
    await writeFile(join(sibling, "workflow-mappings.json"), value);
    await symlink(
      sibling,
      dataRoot(siblingRoot),
      process.platform === "win32" ? "junction" : "dir",
    );
    await expect(mappingIds(siblingRoot)).resolves.toEqual([]);

    const finalRoot = await tempRoot("onepix-mapping-final-");
    const finalDirectory = dataRoot(finalRoot);
    await mkdir(finalDirectory);
    const finalTarget = join(finalDirectory, "owned-mapping.json");
    await writeFile(finalTarget, value);
    await symlink(finalTarget, join(finalDirectory, "workflow-mappings.json"), "file");
    await expect(mappingIds(finalRoot)).resolves.toEqual([]);

    const linkedRoot = await tempRoot("onepix-mapping-linked-");
    const linkedPath = await overlayPath(linkedRoot, value);
    await link(linkedPath, join(dataRoot(linkedRoot), "mapping-copy.json"));
    await expect(mappingIds(linkedRoot)).resolves.toEqual([]);
  });

  it("rejects malformed, duplicate-key, oversized, and non-UTF8 overlays", async () => {
    const root = await tempRoot("onepix-mapping-invalid-");
    const invalidValues = [
      "{",
      '{"bundles":[],"bundles":[],"schema_version":1}',
      new Uint8Array([0xc3, 0x28]),
      new Uint8Array((4 * 1024 * 1024) + 1).fill(0x20),
    ] as const;

    for (const value of invalidValues) {
      await overlayPath(root, value);
      await expect(mappingIds(root)).resolves.toEqual([]);
    }
  });

  it.each([
    "identity replacement",
    "size change",
    "same-size rewrite",
  ] as const)("rejects a mapping file changed during read by %s", async (mutation) => {
    const root = await tempRoot(`onepix-mapping-race-${mutation.replaceAll(" ", "-")}-`);
    const mapping = await currentMapping();
    const valid = JSON.stringify({ bundles: [mapping], schema_version: 1 });
    const invalid = valid.replace('"schema_version":1', '"schema_version":2');
    expect(Buffer.byteLength(invalid)).toBe(Buffer.byteLength(valid));
    const path = await overlayPath(root, valid);
    fsAudit.afterReadPath = await realpath(path);
    fsAudit.afterRead = async () => {
      if (mutation === "identity replacement") {
        const replacement = join(dataRoot(root), "replacement.json");
        await writeFile(replacement, invalid);
        await rename(replacement, path);
      } else if (mutation === "size change") {
        await truncate(path, Buffer.byteLength(valid) - 1);
      } else {
        await writeFile(path, invalid);
      }
    };

    await expect(mappingIds(root)).resolves.toEqual([]);
    expect(fsAudit.afterRead).toBeUndefined();
  });

  it("does not interpret an exact sibling path as the approved user-data root", async () => {
    const root = await tempRoot("onepix-mapping-root-");
    const mapping = await currentMapping();
    await overlayPath(root, JSON.stringify({ bundles: [mapping], schema_version: 1 }));
    const escapedRoot = `${root}${sep}..${sep}${basename(root)}`;

    await expect(mappingIds(escapedRoot)).rejects.toThrow();
  });

  it("accepts a valid bounded regular mapping file", async () => {
    const root = await tempRoot("onepix-mapping-valid-");
    const mapping = await currentMapping();
    const text = JSON.stringify({ bundles: [mapping], schema_version: 1 });
    await overlayPath(root, text);

    await expect(mappingIds(root)).resolves.toEqual(["image-flux"]);
  });

  it("ignores damaged old mappings and publishes only in the current runtime namespace", async () => {
    const home = await tempRoot("onepix-mapping-old-isolation-");
    const root = join(home, ".onepix");
    await mkdir(root);
    const oldPath = join(root, "data", "workflow-mappings.json");
    await mkdir(join(root, "data"));
    await writeFile(oldPath, "broken old mapping");
    const { loadUtilityWorkflowCatalog, publishUtilityWorkflowMappings } = await import(
      "../src/utility/provider/workflow-catalog.js"
    );
    await expect(loadUtilityWorkflowCatalog({ onePixRoot: root, resourcesRoot }))
      .resolves.toMatchObject({ runningHubMappings: [] });
    const mapping = await currentMapping();
    await publishUtilityWorkflowMappings(root, [mapping]);
    await expect(mappingIds(root)).resolves.toEqual(["image-flux"]);
    await expect(readFile(join(root, "runtime-v1", "data", "workflow-mappings.json"), "utf8"))
      .resolves.toContain('"image-flux"');
    await expect(readFile(oldPath, "utf8")).resolves.toBe("broken old mapping");
  });

  it("publishes a valid mapping atomically without leaving temporary files", async () => {
    const root = await tempRoot("onepix-mapping-publish-");
    await mkdir(dataRoot(root));
    const mapping = await currentMapping();
    const { publishUtilityWorkflowMappings } = await import(
      "../src/utility/provider/workflow-catalog.js"
    );

    await publishUtilityWorkflowMappings(root, [mapping]);

    await expect(mappingIds(root)).resolves.toEqual(["image-flux"]);
    await expect(publicationArtifactFiles(root)).resolves.toEqual([]);
  });

  it("persists identical workflow IDs for two exact RunningHub profiles", async () => {
    const root = await tempRoot("onepix-mapping-multi-profile-");
    await mkdir(dataRoot(root));
    const firstProfile = runningHubProfile();
    const secondProfile: SafeProviderProfileV4 = {
      ...firstProfile,
      alias: "RunningHub Secondary",
      credential_ref: "credential_01j00000000000000000000001",
      profile_id: "provider_profile_01j00000000000000000000001",
    };
    const mappings = await Promise.all([
      currentMapping(firstProfile),
      currentMapping(secondProfile),
    ]);
    const { loadUtilityWorkflowCatalog, publishUtilityWorkflowMappings } = await import(
      "../src/utility/provider/workflow-catalog.js"
    );

    await publishUtilityWorkflowMappings(root, mappings);
    const reloaded = await loadUtilityWorkflowCatalog({
      onePixRoot: root,
      resourcesRoot,
    });

    expect(reloaded.runningHubMappings).toHaveLength(2);
    expect(new Set(reloaded.runningHubMappings.map(({ provider_digest }) => provider_digest)))
      .toEqual(new Set(mappings.map(({ provider_digest }) => provider_digest)));
  });

  it("fails closed and cleans staging when the publication parent becomes a symlink", async () => {
    const root = await tempRoot("onepix-mapping-publish-race-");
    await mkdir(dataRoot(root));
    const mapping = await currentMapping();
    const originalParent = join(root, "original-onepix");
    const replacementParent = join(root, "replacement-onepix");
    const { publishUtilityWorkflowMappings } = await import(
      "../src/utility/provider/workflow-catalog.js"
    );
    fsAudit.afterTemporarySync = async () => {
      await rename(dataRoot(root), originalParent);
      await mkdir(replacementParent);
      await symlink(
        replacementParent,
        dataRoot(root),
        process.platform === "win32" ? "junction" : "dir",
      );
    };

    await expect(publishUtilityWorkflowMappings(root, [mapping]))
      .rejects.toThrow("RunningHub mapping persistence failed");

    expect(fsAudit.afterTemporarySync).toBeUndefined();
    await expect(readdir(replacementParent)).resolves.toEqual([]);
    await expect(publicationArtifactFiles(root)).resolves.toEqual([]);
  });

  it("removes a staged mapping when the destination parent changes at rename", async () => {
    const root = await tempRoot("onepix-mapping-rename-race-empty-");
    await mkdir(dataRoot(root));
    const mapping = await currentMapping();
    const originalParent = join(root, "original-onepix");
    const replacementParent = dataRoot(root);
    const { publishUtilityWorkflowMappings } = await import(
      "../src/utility/provider/workflow-catalog.js"
    );
    fsAudit.beforePublicationRename = async () => {
      await rename(replacementParent, originalParent);
      await mkdir(replacementParent);
    };

    await expect(publishUtilityWorkflowMappings(root, [mapping]))
      .rejects.toThrow("RunningHub mapping persistence failed");

    expect(fsAudit.beforePublicationRename).toBeUndefined();
    await expect(readdir(replacementParent)).resolves.toEqual([]);
    await expect(mappingIds(root)).resolves.toEqual([]);
    await expect(publicationArtifactFiles(root)).resolves.toEqual([]);
  });

  it("restores the prior mapping when the destination parent changes at rename", async () => {
    const root = await tempRoot("onepix-mapping-rename-race-prior-");
    await mkdir(dataRoot(root));
    const mapping = await currentMapping();
    const originalParent = join(root, "original-onepix");
    const replacementParent = dataRoot(root);
    const { publishUtilityWorkflowMappings } = await import(
      "../src/utility/provider/workflow-catalog.js"
    );
    await publishUtilityWorkflowMappings(root, [mapping]);
    fsAudit.beforePublicationRename = async () => {
      await rename(replacementParent, originalParent);
      await mkdir(replacementParent);
    };

    await expect(publishUtilityWorkflowMappings(root, []))
      .rejects.toThrow("RunningHub mapping persistence failed");

    expect(fsAudit.beforePublicationRename).toBeUndefined();
    await expect(mappingIds(root)).resolves.toEqual(["image-flux"]);
    await expect(publicationArtifactFiles(root)).resolves.toEqual([]);
  });

  it("distinguishes a non-ENOENT temporary cleanup failure from publication failure", async () => {
    const root = await tempRoot("onepix-mapping-rollback-unlink-");
    await mkdir(dataRoot(root));
    const mapping = await currentMapping();
    const originalParent = join(root, "original-onepix");
    const replacementParent = dataRoot(root);
    const cleanupFailure = new Error("Injected temporary unlink failure");
    const { publishUtilityWorkflowMappings } = await import(
      "../src/utility/provider/workflow-catalog.js"
    );
    fsAudit.beforePublicationRename = async () => {
      await rename(replacementParent, originalParent);
      await mkdir(replacementParent);
    };
    fsAudit.temporaryUnlinkFailure = cleanupFailure;
    fsAudit.temporaryUnlinkFailureAt = 2;

    const failure = await publishUtilityWorkflowMappings(root, [mapping]).then(
      () => undefined,
      (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(AggregateError);
    expect(failure).toMatchObject({ message: "RunningHub mapping rollback failed" });
    expect((failure as AggregateError).errors).toHaveLength(2);
    expect((failure as AggregateError).errors[1]).toBe(cleanupFailure);
    await expect(mappingIds(root)).resolves.toEqual([]);
    await expect(publicationArtifactFiles(root)).resolves.toEqual([]);
  });

  it("distinguishes prior-target restore failure and does not report publication success", async () => {
    const root = await tempRoot("onepix-mapping-rollback-restore-");
    await mkdir(dataRoot(root));
    const mapping = await currentMapping();
    const originalParent = join(root, "original-onepix");
    const replacementParent = dataRoot(root);
    const restoreFailure = new Error("Injected prior-target restore failure");
    const { publishUtilityWorkflowMappings } = await import(
      "../src/utility/provider/workflow-catalog.js"
    );
    await publishUtilityWorkflowMappings(root, [mapping]);
    fsAudit.beforePublicationRename = async () => {
      await rename(replacementParent, originalParent);
      await mkdir(replacementParent);
    };
    fsAudit.restoreRenameFailure = restoreFailure;

    const failure = await publishUtilityWorkflowMappings(root, []).then(
      () => undefined,
      (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(AggregateError);
    expect(failure).toMatchObject({ message: "RunningHub mapping rollback failed" });
    expect((failure as AggregateError).errors).toHaveLength(2);
    expect((failure as AggregateError).errors[1]).toBe(restoreFailure);
    await expect(mappingIds(root)).resolves.toEqual([]);
    expect(await publicationArtifactFiles(root)).toHaveLength(1);
    expect((await publicationArtifactFiles(root))[0]).toMatch(/\.bak$/u);
  });
});
