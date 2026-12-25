import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// @ts-expect-error Executable Node scripts intentionally have no declaration files.
import { deriveProviderCoreToolchainPolicy, parseBoundedTree, POLICY_ROOTS } from "../../scripts/quality/provider-core/toolchain-policy-runtime.mjs";
// @ts-expect-error Executable Node scripts intentionally have no declaration files.
import { readProviderCoreCandidatePolicySource } from "../../scripts/quality/provider-core/toolchain-policy.mjs";
// @ts-expect-error Task 2 provides repository-scoped installed tooling identity.
import { resolveInstalledToolingIdentity } from "../../scripts/quality/provider-core/installed-tooling.mjs";

const candidate = "a".repeat(40);
const repositoryRoot = "/controlled/repository";
const context = Object.freeze({
  candidate,
  gitEnvironment: Object.freeze({ LANG: "C" }),
  gitExecutable: "/usr/bin/git",
  lockfile: "lockfile-bytes",
  repositoryRoot,
});

function blobId(bytes: Buffer): string {
  return createHash("sha1")
    .update(`blob ${bytes.length}\0`)
    .update(bytes)
    .digest("hex");
}

function policyFiles(workflow: string) {
  const files = new Map<string, Buffer>([
    ["package.json", Buffer.from('{"packageManager":"pnpm@11.7.0"}')],
    ["pnpm-lock.yaml", Buffer.from("lockfileVersion: '9.0'\n")],
    [
      "scripts/quality/provider-core/toolchain-policy.json",
      Buffer.from(JSON.stringify({
        actionSetupSha: "f40ffcd9367d9f12939873eb1018b921a783ffaa",
        kind: "provider-core-toolchain-policy-manifest",
        lockfileVersion: "9.0",
        pnpmVersion: "11.7.0",
        schemaVersion: 1,
        workflows: [{
          actions: [{
            count: 1,
            uses:
              "pnpm/action-setup@f40ffcd9367d9f12939873eb1018b921a783ffaa",
          }],
          path: ".github/workflows/gate.yml",
          setupCount: 1,
          sha256: createHash("sha256").update(workflow).digest("hex"),
        }],
      })),
    ],
    [".github/workflows/gate.yml", Buffer.from(workflow)],
  ]);
  return Object.freeze([...files.entries()].map(([path, bytes]) => Object.freeze({
    blobId: blobId(bytes),
    contentBase64: bytes.toString("base64"),
    path,
  })));
}

type RepositoryPolicyManifest = {
  workflows: Array<{
    actions: Array<{ count: number; uses: string }>;
    path: string;
    setupCount: number;
    sha256: string;
  }>;
};

async function repositoryPolicySource(
  mutateManifest?: (manifest: RepositoryPolicyManifest) => void,
) {
  const root = new URL("../../", import.meta.url);
  const workflowNames = (await readdir(new URL(".github/workflows/", root)))
    .filter((name) => /\.(?:yaml|yml)$/u.test(name))
    .sort();
  const paths = [
    "package.json",
    "pnpm-lock.yaml",
    "scripts/quality/provider-core/toolchain-policy.json",
    ...workflowNames.map((name) => `.github/workflows/${name}`),
  ];
  const files = await Promise.all(paths.map(async (path) => {
    let bytes = await readFile(new URL(path, root));
    if (path === "scripts/quality/provider-core/toolchain-policy.json" && mutateManifest !== undefined) {
      const manifest = JSON.parse(bytes.toString("utf8")) as RepositoryPolicyManifest;
      mutateManifest(manifest);
      bytes = Buffer.from(`${JSON.stringify(manifest)}\n`);
    }
    return Object.freeze({
      blobId: blobId(bytes),
      contentBase64: bytes.toString("base64"),
      path,
    });
  }));
  return Object.freeze({
    candidate,
    files: Object.freeze(files),
    kind: "provider-core-candidate-policy-source",
    schemaVersion: 2,
  });
}

function desktopBuildPolicy(manifest: RepositoryPolicyManifest) {
  const workflow = manifest.workflows.find(
    ({ path }) => path === ".github/workflows/desktop-build.yml",
  );
  if (workflow === undefined) throw new Error("desktop-build policy is missing");
  return workflow;
}

function firstDesktopBuildAction(manifest: RepositoryPolicyManifest) {
  const action = desktopBuildPolicy(manifest).actions[0];
  if (action === undefined) throw new Error("desktop-build Action policy is missing");
  return action;
}

function treeWithEntries(count: number): Buffer {
  return Buffer.from(Array.from({ length: count }, (_value, index) => {
    const path = index === 0
      ? "package.json"
      : index === 1
        ? "pnpm-lock.yaml"
        : index === 2
          ? "scripts/quality/provider-core/toolchain-policy.json"
          : `.github/workflows/${String(index).padStart(2, "0")}.yml`;
    return `100644 blob ${String(index).padStart(40, "0")} 1\t${path}\0`;
  }).join(""));
}

function recordingGit(
  calls: Array<{ readonly args: readonly string[]; readonly env: Readonly<Record<string, string>>; readonly executable: string }>,
  listing: Buffer,
) {
  return async (call: { readonly args: readonly string[]; readonly env: Readonly<Record<string, string>>; readonly executable: string }) => {
    calls.push(call);
    if (call.args.includes("ls-tree")) return listing;
    throw new Error("unexpected batch read");
  };
}

describe("PROVIDER_CORE semantic toolchain policy", () => {
  it("derives the exact current repository workflow policy", async () => {
    await expect(deriveProviderCoreToolchainPolicy(await repositoryPolicySource()))
      .resolves.toMatchObject({ candidate });
  });

  it("rejects changed installer workflow bytes even with the same pinned Actions", async () => {
    const source = await repositoryPolicySource();
    const files = source.files.map((file) => {
      if (file.path !== ".github/workflows/rc-test-installers.yml") return file;
      const bytes = Buffer.concat([Buffer.from(file.contentBase64, "base64"), Buffer.from("\n# unreviewed change\n")]);
      return { ...file, blobId: blobId(bytes), contentBase64: bytes.toString("base64") };
    });
    await expect(deriveProviderCoreToolchainPolicy({ ...source, files }))
      .rejects.toThrow("PROVIDER_CORE candidate policy source is invalid");
  });

  it.each([
    ["Action identity", (manifest: RepositoryPolicyManifest) => {
      const action = firstDesktopBuildAction(manifest);
      action.uses = `${action.uses.slice(0, -1)}${action.uses.endsWith("0") ? "1" : "0"}`;
    }],
    ["Action count", (manifest: RepositoryPolicyManifest) => {
      firstDesktopBuildAction(manifest).count += 1;
    }],
    ["workflow SHA", (manifest: RepositoryPolicyManifest) => {
      const workflow = desktopBuildPolicy(manifest);
      workflow.sha256 = `${workflow.sha256.slice(0, -1)}${workflow.sha256.endsWith("0") ? "1" : "0"}`;
    }],
    ["setup count", (manifest: RepositoryPolicyManifest) => {
      desktopBuildPolicy(manifest).setupCount += 1;
    }],
  ] as const)("rejects repository policy drift in %s", async (_name, mutateManifest) => {
    await expect(deriveProviderCoreToolchainPolicy(
      await repositoryPolicySource(mutateManifest),
    )).rejects.toThrow("PROVIDER_CORE candidate policy source is invalid");
  });

  it.each([
    ["a missing terminal NUL", "100644 blob " + "a".repeat(40) + " 1\tpackage.json"],
    ["an empty internal record", "100644 blob " + "a".repeat(40) + " 1\tpackage.json\0\0"],
  ])("rejects ls-tree output with %s", (_name, listing) => {
    expect(() => parseBoundedTree(Buffer.from(listing)))
      .toThrow("PROVIDER_CORE candidate policy source is invalid");
  });

  it("enforces entry bounds before one batch blob read", async () => {
    const calls: Array<{
      readonly args: readonly string[];
      readonly env: Readonly<Record<string, string>>;
      readonly executable: string;
    }> = [];

    await expect(readProviderCoreCandidatePolicySource(context, {
      runGit: recordingGit(calls, treeWithEntries(65)),
    })).rejects.toThrow("PROVIDER_CORE candidate policy source exceeds file limit");

    expect(calls.map((call) => call.args)).toEqual([
      ["-C", repositoryRoot, "ls-tree", "-rz", "-l", candidate, "--", ...POLICY_ROOTS],
    ]);
  });

  it("reads an allowed tree with one batch read", async () => {
    const workflow = [
      "jobs:",
      "  verify:",
      "    steps:",
      '      - uses: "pnp\\u006d/action-setup@f40ffcd9367d9f12939873eb1018b921a783ffaa"',
      "        with:",
      '          version: "11.7.0"',
    ].join("\n");
    const files = policyFiles(workflow);
    const calls: string[][] = [];
    const source = await readProviderCoreCandidatePolicySource(context, {
      async readBatch({ entries }: { readonly entries: readonly { readonly blobId: string; readonly path: string }[] }) {
        calls.push(entries.map((entry) => entry.path));
        return files;
      },
      async runGit() {
        return Buffer.from(files.map((file) => {
          const bytes = Buffer.from(file.contentBase64, "base64");
          return `100644 blob ${file.blobId} ${bytes.length}\t${file.path}\0`;
        }).join(""));
      },
    });

    expect(calls).toEqual([files.map((file) => file.path).sort()]);
    await expect(deriveProviderCoreToolchainPolicy(source)).resolves.toMatchObject({
      candidate,
      workflowSetupCount: 1,
    });
  });

  it.each([
    [
      "unknown",
      "      - uses: actions/checkout@" + "1".repeat(40),
    ],
    [
      "duplicate",
      "      - uses: pnpm/action-setup@f40ffcd9367d9f12939873eb1018b921a783ffaa\n        with: { version: \"11.7.0\" }",
    ],
  ])("rejects an %s full-SHA Action outside the exact manifest multiset", async (_name, extraStep) => {
    const workflow = [
      "jobs:",
      "  verify:",
      "    steps:",
      "      - uses: \"pnp\\u006d/action-setup@f40ffcd9367d9f12939873eb1018b921a783ffaa\"",
      "        with: { version: \"11.7.0\" }",
      extraStep,
    ].join("\n");
    await expect(deriveProviderCoreToolchainPolicy(Object.freeze({
      candidate,
      files: policyFiles(workflow),
      kind: "provider-core-candidate-policy-source",
      schemaVersion: 2,
    }))).rejects.toThrow(/PROVIDER_CORE.*policy|PROVIDER_CORE.*workflow/iu);
  });

  it("rejects a missing Action from the exact manifest multiset", async () => {
    const workflow = "jobs:\n  verify:\n    steps: []\n";
    await expect(deriveProviderCoreToolchainPolicy(Object.freeze({
      candidate,
      files: policyFiles(workflow),
      kind: "provider-core-candidate-policy-source",
      schemaVersion: 2,
    }))).rejects.toThrow(/PROVIDER_CORE.*policy|PROVIDER_CORE.*workflow/iu);
  });

  it.each([
    ["alias", "steps: &steps []\nother: *steps\n"],
    ["custom tag", "steps:\n  - uses: !unsafe pnpm/action-setup@f40ffcd9367d9f12939873eb1018b921a783ffaa\n"],
    ["duplicate key", "steps:\n  - uses: a/a@f40ffcd9367d9f12939873eb1018b921a783ffaa\n    uses: pnpm/action-setup@f40ffcd9367d9f12939873eb1018b921a783ffaa\n"],
    ["multiple documents", "steps: []\n---\nsteps: []\n"],
    ["non-string uses", "steps:\n  - uses: 42\n"],
    ["unpinned action", "steps:\n  - uses: pnpm/action-setup@v4\n"],
  ])("rejects %s workflow syntax or semantic policy", async (_name, workflow) => {
    await expect(deriveProviderCoreToolchainPolicy(Object.freeze({
      candidate,
      files: policyFiles(workflow),
      kind: "provider-core-candidate-policy-source",
      schemaVersion: 2,
    }))).rejects.toThrow(/PROVIDER_CORE.*policy|PROVIDER_CORE.*workflow/iu);
  });

  it("rejects a candidate workflow count beyond the manifest allowance", async () => {
    const workflow = [
      "steps:",
      "  - uses: pnpm/action-setup@f40ffcd9367d9f12939873eb1018b921a783ffaa",
      "    with: { version: 11.7.0 }",
      "  - uses: pnpm/action-setup@f40ffcd9367d9f12939873eb1018b921a783ffaa",
      "    with: { version: 11.7.0 }",
    ].join("\n");
    await expect(deriveProviderCoreToolchainPolicy(Object.freeze({
      candidate,
      files: policyFiles(workflow),
      kind: "provider-core-candidate-policy-source",
      schemaVersion: 2,
    }))).rejects.toThrow(/PROVIDER_CORE.*policy|PROVIDER_CORE.*workflow/iu);
  });
});

describe("PROVIDER_CORE installed tooling identity", () => {
  it("reads a peer-qualified root lock identity without predicting a virtual-store path", async () => {
    const { devDependencies } = JSON.parse(
      await readFile(new URL("../../package.json", import.meta.url), "utf8"),
    ) as { devDependencies: { vitest: string } };
    expect(devDependencies.vitest).toMatch(/^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/u);
    expect(resolveInstalledToolingIdentity({
      lockfile: join(process.cwd(), "pnpm-lock.yaml"),
      repositoryRoot: process.cwd(),
    }, "vitest")).toMatchObject({
      name: "vitest",
      version: devDependencies.vitest,
    });
  });

  it.each([
    "/controlled/repository/node_modules/.pnpm/a_b@1.2.3/node_modules/a/package.json",
    "/controlled/repository/node_modules/.pnpm/this-is-a-deliberately-configured-long-virtual-store-name/node_modules/a/package.json",
    "/controlled/repository/node_modules/.pnpm/a@1.2.3_peer@4.5.6/node_modules/a/package.json",
  ])("accepts the installed package layout %s without predicting its directory", (manifestPath) => {
    const identity = resolveInstalledToolingIdentity(context, "a", {
      assertVirtualStoreLockMatches() {},
      createRequire: () => ({ resolve: () => manifestPath }),
      existsSync: () => true,
      lstatSync: () => ({ isSymbolicLink: () => false }),
      readJson: () => ({ name: "a", version: "1.2.3" }),
      readLockedIdentity: () => ({ name: "a", version: "1.2.3" }),
      realpathSync: (path: string) => path,
    });
    expect(identity).toMatchObject({ manifestPath, name: "a", version: "1.2.3" });
  });

  it("accepts a bin-only package without requiring a default entry", () => {
    const manifestPath =
      "/controlled/repository/node_modules/.pnpm/tool@1.2.3/node_modules/tool/package.json";
    const binPath =
      "/controlled/repository/node_modules/.pnpm/tool@1.2.3/node_modules/tool/bin/tool";
    const identity = resolveInstalledToolingIdentity(context, "tool", {
      assertVirtualStoreLockMatches() {},
      createRequire: () => ({
        resolve(specifier: string) {
          if (specifier === "tool/package.json") return manifestPath;
          throw Object.assign(new Error("missing default entry"), {
            code: "MODULE_NOT_FOUND",
          });
        },
      }),
      existsSync: (path: string) =>
        path === manifestPath || path === binPath,
      lstatSync: () => ({
        isDirectory: () => false,
        isFile: () => true,
        isSymbolicLink: () => false,
      }),
      readJson: () => ({
        bin: { tool: "bin/tool" },
        name: "tool",
        version: "1.2.3",
      }),
      readLockedIdentity: () => ({
        name: "tool",
        version: "1.2.3",
      }),
      realpathSync: (path: string) => path,
    });
    expect(identity).toMatchObject({
      manifestPath,
      name: "tool",
      version: "1.2.3",
    });
  });

  it("accepts a worker-only package without requiring a default entry or bin", () => {
    const manifestPath =
      "/controlled/repository/node_modules/.pnpm/tool@1.2.3/node_modules/tool/package.json";
    const identity = resolveInstalledToolingIdentity(context, "tool", {
      assertVirtualStoreLockMatches() {},
      createRequire: () => ({
        resolve(specifier: string) {
          if (specifier === "tool/package.json") return manifestPath;
          throw Object.assign(new Error("missing default entry"), {
            code: "MODULE_NOT_FOUND",
          });
        },
      }),
      existsSync: (path: string) => path === manifestPath,
      lstatSync: () => ({
        isDirectory: () => false,
        isFile: () => true,
        isSymbolicLink: () => false,
      }),
      readJson: () => ({
        name: "tool",
        version: "1.2.3",
      }),
      readLockedIdentity: () => ({
        name: "tool",
        version: "1.2.3",
      }),
      realpathSync: (path: string) => path,
    });
    expect(identity).toMatchObject({
      manifestPath,
      name: "tool",
      version: "1.2.3",
    });
  });

  it.each([
    "/controlled/repository/node_modules/tool/internal/package.json",
    "/controlled/repository/node_modules/other/package.json",
    "/controlled/repository/vendor/tool/package.json",
  ])("rejects a manifest outside the direct installed package root: %s",
    (manifestPath) => {
      expect(() => resolveInstalledToolingIdentity(context, "tool", {
        assertVirtualStoreLockMatches() {},
        createRequire: () => ({
          resolve: () => manifestPath,
        }),
        existsSync: () => true,
        lstatSync: () => ({
          isSymbolicLink: () => false,
        }),
        readJson: () => ({
          name: "tool",
          version: "1.2.3",
        }),
        readLockedIdentity: () => ({
          name: "tool",
          version: "1.2.3",
        }),
        realpathSync: (path: string) => path,
      })).toThrow("PROVIDER_CORE tooling package identity is invalid");
    });

  it.each([
    ["symlink escape", "/outside/a/package.json", { name: "a", version: "1.2.3" }, { name: "a", version: "1.2.3" }],
    ["wrong nearest name", "/controlled/repository/node_modules/a/package.json", { name: "other", version: "1.2.3" }, { name: "a", version: "1.2.3" }],
    ["wrong nearest version", "/controlled/repository/node_modules/a/package.json", { name: "a", version: "9.9.9" }, { name: "a", version: "1.2.3" }],
  ])("fails closed for %s", (_name, manifestPath, manifest, locked) => {
    expect(() => resolveInstalledToolingIdentity(context, "a", {
      assertVirtualStoreLockMatches() {},
      createRequire: () => ({ resolve: () => manifestPath }),
      existsSync: () => true,
      lstatSync: () => ({ isSymbolicLink: () => false }),
      readJson: () => manifest,
      readLockedIdentity: () => locked,
      realpathSync: (path: string) => path,
    })).toThrow(/PROVIDER_CORE.*tooling|PROVIDER_CORE.*package/iu);
  });

  it("fails closed when the active virtual-store lock differs from the committed lock", () => {
    expect(() => resolveInstalledToolingIdentity(context, "a", {
      assertVirtualStoreLockMatches() { throw new TypeError("PROVIDER_CORE tooling virtual store lock is invalid"); },
      createRequire: () => ({ resolve: () => "/controlled/repository/node_modules/a/package.json" }),
      existsSync: () => true,
      lstatSync: () => ({ isSymbolicLink: () => false }),
      readJson: () => ({ name: "a", version: "1.2.3" }),
      readLockedIdentity: () => ({ name: "a", version: "1.2.3" }),
      realpathSync: (path: string) => path,
    })).toThrow("PROVIDER_CORE tooling virtual store lock is invalid");
  });

  it("rejects an exported nested manifest even when it copies the locked identity", () => {
    const packageRoot = "/controlled/repository/node_modules/a";
    const nestedManifest = `${packageRoot}/internal/package.json`;
    expect(() => resolveInstalledToolingIdentity(context, "a", {
      assertVirtualStoreLockMatches() {},
      createRequire: () => ({
        resolve: (specifier: string) => specifier === "a"
          ? `${packageRoot}/dist/index.js`
          : nestedManifest,
      }),
      existsSync: (path: string) => path === `${packageRoot}/package.json`,
      lstatSync: () => ({ isSymbolicLink: () => false }),
      readJson: (path: string) => path === nestedManifest
        ? { name: "a", version: "1.2.3" }
        : { name: "other", version: "1.2.3" },
      readLockedIdentity: () => ({ name: "a", version: "1.2.3" }),
      realpathSync: (path: string) => path,
    })).toThrow(/PROVIDER_CORE.*tooling|PROVIDER_CORE.*package/iu);
  });
});
