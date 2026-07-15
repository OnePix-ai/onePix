import {
  link,
  mkdir,
  mkdtemp,
  realpath,
  rename,
  rm,
  symlink,
  truncate,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import {
  LayeredResourceResolver,
  MAX_RESOURCE_BYTES,
} from "@onepix/persistence";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fsAudit = vi.hoisted(() => ({
  beforeOpen: undefined as ((path: string) => Promise<void>) | undefined,
  beforeOpenPath: undefined as string | undefined,
  forbidReadFilePath: undefined as string | undefined,
  operations: [] as Array<{ kind: "close" | "open"; path: string }>,
  readCalls: 0,
  readFileCalls: 0,
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    open: async (...args: Parameters<typeof actual.open>) => {
      const path = String(args[0]);
      fsAudit.operations.push({ kind: "open", path });
      if (fsAudit.beforeOpen !== undefined && fsAudit.beforeOpenPath === path) {
        const callback = fsAudit.beforeOpen;
        fsAudit.beforeOpen = undefined;
        fsAudit.beforeOpenPath = undefined;
        await callback(path);
      }
      const handle = await actual.open(...args);
      const originalClose = handle.close.bind(handle);
      const originalRead = handle.read.bind(handle);
      const originalReadFile = handle.readFile.bind(handle);
      Object.defineProperties(handle, {
        close: {
          configurable: true,
          value: async () => {
            try {
              await originalClose();
            } finally {
              fsAudit.operations.push({ kind: "close", path });
            }
          },
        },
        read: {
          configurable: true,
          value: async (
            buffer: Buffer,
            offset: number,
            length: number,
            position: number,
          ) => {
            fsAudit.readCalls += 1;
            return originalRead(buffer, offset, length, position);
          },
        },
        readFile: {
          configurable: true,
          value: async (...readArgs: Parameters<typeof handle.readFile>) => {
            if (fsAudit.forbidReadFilePath === path) {
              fsAudit.readFileCalls += 1;
              throw Object.assign(new Error("audited unbounded resource readFile call"), {
                code: "EIO",
              });
            }
            return originalReadFile(...readArgs);
          },
        },
      });
      return handle;
    },
  };
});

const RESOURCE = "templates/1080x1920/image_default.html";
const FIXTURE_HASH = "f16d05ec6b29248d2c61adb1e9263f78e4f7bace1b955014a2d17872cfe4064d";

async function put(root: string, relativePath: string, bytes: string): Promise<string> {
  const path = join(root, relativePath);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, bytes);
  return path;
}

async function captureFailure(operation: Promise<unknown>): Promise<unknown> {
  try {
    await operation;
  } catch (error) {
    return error;
  }
  throw new Error("Expected operation to fail");
}

function expectStorageFailure(error: unknown, ...forbidden: string[]): void {
  expect(error).toMatchObject({
    code: "STORAGE_FAILED",
    message: "Storage operation failed",
    retryable: false,
  });
  for (const value of forbidden) {
    expect(String(error)).not.toContain(value);
  }
}

describe("LayeredResourceResolver", () => {
  let parent = "";
  let userRoot = "";
  let legacyRoot = "";
  let packagedRoot = "";

  beforeEach(async () => {
    parent = await realpath(await mkdtemp(join(tmpdir(), "onepix-resources-")));
    userRoot = join(parent, "user");
    legacyRoot = join(parent, "legacy");
    packagedRoot = join(parent, "packaged");
    await Promise.all([mkdir(userRoot), mkdir(legacyRoot), mkdir(packagedRoot)]);
    fsAudit.beforeOpen = undefined;
    fsAudit.beforeOpenPath = undefined;
    fsAudit.forbidReadFilePath = undefined;
    fsAudit.operations.length = 0;
    fsAudit.readCalls = 0;
    fsAudit.readFileCalls = 0;
  });

  afterEach(async () => {
    await rm(parent, { force: true, recursive: true });
  });

  it("resolves user resources before imported legacy data and packaged resources", async () => {
    await Promise.all([
      put(packagedRoot, RESOURCE, "packaged"),
      put(legacyRoot, RESOURCE, "legacy"),
      put(userRoot, RESOURCE, "fixture"),
    ]);
    const resolver = new LayeredResourceResolver({ legacyRoot, packagedRoot, userRoot });

    const resolved = await resolver.resolve(RESOURCE);

    expect(resolved).toEqual({
      path: await realpath(join(userRoot, RESOURCE)),
      relative_path: RESOURCE,
      sha256: FIXTURE_HASH,
      source: "user",
    });
  });

  it("uses bounded handle reads for resource bytes", async () => {
    const path = await put(userRoot, RESOURCE, "fixture");
    const resolver = new LayeredResourceResolver({ legacyRoot, packagedRoot, userRoot });
    fsAudit.forbidReadFilePath = path;

    await expect(resolver.resolve(RESOURCE)).resolves.toMatchObject({ sha256: FIXTURE_HASH });
    expect(fsAudit.readFileCalls).toBe(0);
    expect(fsAudit.readCalls).toBeGreaterThan(0);
  });

  it("falls back in layer order and returns undefined when no layer contains the resource", async () => {
    const legacyPath = await put(legacyRoot, RESOURCE, "legacy");
    await put(packagedRoot, RESOURCE, "packaged");
    const resolver = new LayeredResourceResolver({ legacyRoot, packagedRoot, userRoot });

    await expect(resolver.resolve(RESOURCE)).resolves.toMatchObject({
      path: await realpath(legacyPath),
      source: "legacy",
    });
    await expect(resolver.resolve("missing.txt")).resolves.toBeUndefined();
  });

  it("rejects traversal and malformed relative paths", async () => {
    const resolver = new LayeredResourceResolver({ legacyRoot, packagedRoot, userRoot });
    const invalidPaths = [
      "../outside.txt",
      "/absolute.txt",
      "a\\b",
      "a//b",
      "a/./b",
      "file.txt:stream",
      "con.txt",
      "trailing.",
      "trailing ",
    ];

    for (const path of invalidPaths) {
      expectStorageFailure(await captureFailure(resolver.resolve(path)), path);
    }
  });

  it("rejects symlinks that escape or alias within a resource layer", async () => {
    const outside = await put(parent, "outside.txt", "outside-secret");
    const path = join(userRoot, "linked.txt");
    await symlink(outside, path, "file");
    await put(packagedRoot, "linked.txt", "safe-packaged-fallback");
    const resolver = new LayeredResourceResolver({ legacyRoot, packagedRoot, userRoot });

    expectStorageFailure(await captureFailure(resolver.resolve("linked.txt")), "outside-secret", outside);
  });

  it("fails closed on a high-precedence intermediate directory symlink", async () => {
    const outsideTemplates = join(parent, "outside-templates");
    await mkdir(outsideTemplates);
    await put(outsideTemplates, "resource.txt", "outside-secret");
    await symlink(outsideTemplates, join(userRoot, "templates"), "dir");
    await put(packagedRoot, "templates/resource.txt", "safe-packaged-fallback");
    const resolver = new LayeredResourceResolver({ legacyRoot, packagedRoot, userRoot });

    expectStorageFailure(
      await captureFailure(resolver.resolve("templates/resource.txt")),
      "outside-secret",
      outsideTemplates,
    );
  });

  it("retains the parent guard while acquiring each intermediate child", async () => {
    await put(userRoot, "templates/resource.txt", "fixture");
    const resolver = new LayeredResourceResolver({ legacyRoot, packagedRoot, userRoot });

    await resolver.resolve("templates/resource.txt");

    const childOpen = fsAudit.operations.findIndex(
      ({ kind, path }) => kind === "open" && path === join(userRoot, "templates"),
    );
    const firstParentClose = fsAudit.operations.findIndex(
      ({ kind, path }) => kind === "close" && path === userRoot,
    );
    expect(childOpen).toBeGreaterThanOrEqual(0);
    expect(firstParentClose).toBeGreaterThan(childOpen);
  });

  it("fails closed if an intermediate entry is replaced while opening", async () => {
    await Promise.all([
      put(userRoot, "templates/resource.txt", "fixture"),
      put(packagedRoot, "templates/resource.txt", "safe-packaged-fallback"),
    ]);
    const resolver = new LayeredResourceResolver({ legacyRoot, packagedRoot, userRoot });
    const templates = join(userRoot, "templates");
    fsAudit.beforeOpenPath = templates;
    fsAudit.beforeOpen = async () => {
      await rename(templates, join(userRoot, "templates-original"));
      await put(userRoot, "templates/resource.txt", "replacement");
    };

    expectStorageFailure(
      await captureFailure(resolver.resolve("templates/resource.txt")),
      "replacement",
      "safe-packaged-fallback",
    );
    expect(fsAudit.operations.some(({ path }) => path.startsWith(packagedRoot))).toBe(false);
  });

  it("rejects hard links, non-regular resources, and oversized files", async () => {
    const outside = await put(parent, "outside.txt", "outside-secret");
    await link(outside, join(userRoot, "hard-link.txt"));
    await mkdir(join(userRoot, "directory-resource"));
    const oversized = await put(userRoot, "oversized.bin", "x");
    await truncate(oversized, MAX_RESOURCE_BYTES + 1);
    const resolver = new LayeredResourceResolver({ legacyRoot, packagedRoot, userRoot });

    expectStorageFailure(await captureFailure(resolver.resolve("hard-link.txt")), "outside-secret");
    expectStorageFailure(await captureFailure(resolver.resolve("directory-resource")));
    expectStorageFailure(await captureFailure(resolver.resolve("oversized.bin")));
  });

  it("pins canonical roots and rejects symlink roots", async () => {
    const linkedRoot = join(parent, "linked-root");
    await symlink(userRoot, linkedRoot, "dir");

    expectStorageFailure(
      await captureFailure(Promise.resolve().then(() =>
        new LayeredResourceResolver({
          legacyRoot,
          packagedRoot,
          userRoot: linkedRoot,
        }))),
      linkedRoot,
    );
  });
});
