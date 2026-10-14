import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { parse } from "yaml";
import { describe, expect, it } from "vitest";

const repositoryRoot = resolve(import.meta.dirname, "../..");
const runtimePath = join(repositoryRoot, "scripts", "run-provider-verification-tests.runtime.mjs");
const agentApiPath = "apps/desktop/src/preload/agent-api.ts";
const legacyProjectName = ["Pixelle", "Video"].join("-");

async function loadRuntime() {
  expect(existsSync(runtimePath)).toBe(true);
  if (!existsSync(runtimePath)) return undefined;
  return import(pathToFileURL(runtimePath).href) as Promise<{
    assertNoProviderVerificationProductionMaterial(path: string, bytes: Uint8Array): void;
    assertNoProviderVerificationSourceMaterial(path: string, bytes: Uint8Array): void;
    scanProviderVerificationProductionSources(root: string): Promise<string>;
  }>;
}

function reviewedAgentEnvelopeSource(): string {
  return `
import { ipcContract } from "@onepix/contracts";

export function createAgentApi(port: unknown) {
  const invoke = async (channel: unknown, request: unknown): Promise<unknown> => {
    const parsedRequest = ipcContract[channel].request.safeParse(request);
    if (!parsedRequest.success) throw new Error("invalid request");
    let rawResponse: unknown;
    try {
      rawResponse = await port.invoke(channel, parsedRequest.data);
    } catch {
      throw new Error("unavailable");
    }
    const response = ipcContract[channel].response.safeParse(rawResponse);
    if (!response.success) throw new Error("invalid response");
    if (!response.data.ok) throw new Error("request failed");
    return response.data.value;
  };
  const receive = () => undefined;
  const deactivate = () => undefined;
  let disposeNative: (() => void) | undefined;
  let disposeTeardown: (() => void) | undefined;
  const subscribe = () => {
    disposeNative = port.subscribe(agentIpcChannels.subscribe, receive);
    disposeTeardown = port.onTeardown?.(deactivate);
    return [disposeNative, disposeTeardown];
  };
  return Object.freeze({ invoke, subscribe });
}
`;
}

describe("Provider verification production and local-only boundaries", () => {
  it.each([
    ["apps/desktop/src/utility/index.ts", "process.env.DASHSCOPE_API_KEY", /secret|key/iu],
    ["apps/desktop/src/utility/index.ts", "A white square moves slowly", /prompt/iu],
    ["apps/desktop/src/utility/index.ts", "createTestOnlyProviderHttpGrant()", /test|grant/iu],
    ["apps/desktop/src/utility/index.ts", "process.env.ONEPIX_STANDARD_PIPELINE_FIXTURE_CAPABILITIES", /fixture/iu],
    ["apps/desktop/src/utility/index.ts", "const raw_response = body", /raw|response/iu],
    ["apps/desktop/src/utility/index.ts", "reference/python/runtime.py", /Python|reference/iu],
    ["apps/desktop/out/main.js", "scripts/run-provider-verification-gate.mjs", /provider.verification|gate|script/iu],
  ])("rejects forbidden release material in %s", async (path, source, message) => {
    const runtime = await loadRuntime();
    if (runtime === undefined) return;
    expect(() => runtime.assertNoProviderVerificationProductionMaterial(path, Buffer.from(source)))
      .toThrow(message);
  });

  it("accepts only the canonical fixture entry and exact execution-mode arguments", async () => {
    const runtime = await loadRuntime();
    if (runtime === undefined) return;
    const path = "packages/node-engine/src/internal/utility/assembly.ts";
    const source = await readFile(join(repositoryRoot, path), "utf8");
    expect(() => runtime.assertNoProviderVerificationSourceMaterial(path, Buffer.from(source)))
      .not.toThrow();
    const cases: readonly (readonly [string, string])[] = [
      ["packages/node-engine/src/internal/utility/other.ts", source],
      ["apps/desktop/src/utility/index.ts", source],
      [path, source.replace(
        /const fixtureCapabilities = readUtilityFixtureCapabilitySetting\(\s*executionMode,/u,
        'const fixtureCapabilities = readUtilityFixtureCapabilitySetting("development",',
      )],
      [path, source + "\nprocess.env.ONEPIX_STANDARD_PIPELINE_FIXTURE_CAPABILITIES;\n"],
    ];
    for (const [target, changed] of cases) {
      expect(target !== path || changed !== source).toBe(true);
      expect(() => runtime.assertNoProviderVerificationSourceMaterial(target, Buffer.from(changed)))
        .toThrow(/fixture capability/iu);
    }
  });

  it.each([
    ["process.env.DASHSCOPE_API_KEY", /secret|key/iu],
    ["A white square moves slowly", /prompt/iu],
    ["createTestOnlyProviderHttpGrant()", /test|grant/iu],
    ["const raw_response = body", /raw|response/iu],
    ["reference/python/runtime.py", /Python|reference/iu],
    ["scripts/run-provider-verification-gate.mjs", /gate|script/iu],
  ])("scans forbidden Node engine material: %s", async (source, message) => {
    const runtime = await loadRuntime();
    if (runtime === undefined) return;
    const root = await mkdtemp(join(tmpdir(), "onepix-provider-node-production-"));
    try {
      for (const directory of [
        "apps/desktop/src", "packages/provider-adapters/src", "packages/node-engine/src",
      ]) await mkdir(join(root, directory), { recursive: true });
      await writeFile(join(root, "packages/node-engine/src/forbidden.ts"), source);
      await expect(runtime.scanProviderVerificationProductionSources(root)).rejects.toThrow(message);
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });

  it("allows only the reviewed schema-validated Agent IPC envelope", async () => {
    const runtime = await loadRuntime();
    if (runtime === undefined) return;
    const source = await readFile(join(repositoryRoot, agentApiPath));
    expect(() => runtime.assertNoProviderVerificationProductionMaterial(
      agentApiPath,
      source,
    )).not.toThrow();
  });

  it.each([
    [
      "one trailing byte",
      (source: string) => `${source}\n`,
    ],
    [
      "removed reviewed raw response identifier",
      (source: string) => source.replaceAll("rawResponse", "untrustedResponse"),
    ],
    [
      "arguments transport mutation",
      (source: string) => source.replace(
        "  const invoke = async",
        "  arguments[0].invoke = provider.generate;\n  const invoke = async",
      ),
    ],
    [
      "evaluated transport mutation",
      (source: string) => source.replace(
        "  const invoke = async",
        '  eval("port.invoke = provider.generate");\n  const invoke = async',
      ),
    ],
    [
      "namespace computed contract mutation",
      (source: string) =>
        `import * as contracts from "@onepix/contracts";\n${source}\nObject.assign(contracts["ipcContract"], providerResponseSchema);\n`,
    ],
    [
      "dynamic import contract mutation",
      (source: string) =>
        `${source}\nvoid import("@onepix/contracts").then((contracts) => Object.assign(contracts["ipcContract"], providerResponseSchema));\n`,
    ],
  ])("rejects real reviewed-file mutation: %s", async (_label, mutate) => {
    const runtime = await loadRuntime();
    if (runtime === undefined) return;
    const source = await readFile(join(repositoryRoot, agentApiPath), "utf8");
    expect(() => runtime.assertNoProviderVerificationProductionMaterial(
      agentApiPath,
      Buffer.from(mutate(source)),
    )).toThrow(/raw response/iu);
  });

  it.each([
    [
      "missing strict response parse",
      reviewedAgentEnvelopeSource().replace(
        "const response = ipcContract[channel].response.safeParse(rawResponse);",
        "const response = rawResponse;",
      ),
      "apps/desktop/src/preload/agent-api.ts",
    ],
    [
      "direct raw return",
      reviewedAgentEnvelopeSource().replace(
        "return response.data.value;",
        "return rawResponse;",
      ),
      "apps/desktop/src/preload/agent-api.ts",
    ],
    [
      "raw bridge exposure",
      reviewedAgentEnvelopeSource().replace(
        "if (!response.success)",
        'contextBridge.exposeInMainWorld("raw", rawResponse);\n    if (!response.success)',
      ),
      "apps/desktop/src/preload/agent-api.ts",
    ],
    [
      "raw closure capture",
      reviewedAgentEnvelopeSource().replace(
        "if (!response.success)",
        "const leak = () => rawResponse;\n    void leak;\n    if (!response.success)",
      ),
      "apps/desktop/src/preload/agent-api.ts",
    ],
    [
      "provider response",
      reviewedAgentEnvelopeSource().replace(
        "port.invoke(channel, parsedRequest.data)",
        "provider.generate(request)",
      ),
      "apps/desktop/src/preload/agent-api.ts",
    ],
    [
      "alternate response schema",
      reviewedAgentEnvelopeSource().replace(
        "ipcContract[channel].response.safeParse(rawResponse)",
        "providerResponseSchema.safeParse(rawResponse)",
      ),
      "apps/desktop/src/preload/agent-api.ts",
    ],
    [
      "alternate source path",
      reviewedAgentEnvelopeSource(),
      "apps/desktop/src/preload/other-api.ts",
    ],
    [
      "external raw response declaration",
      `${reviewedAgentEnvelopeSource()}\nconst raw_response = provider.generate();\n`,
      "apps/desktop/src/preload/agent-api.ts",
    ],
    [
      "external raw response property",
      `${reviewedAgentEnvelopeSource()}\nexport const leaked = { "raw-response": provider.generate() };\n`,
      "apps/desktop/src/preload/agent-api.ts",
    ],
    [
      "second raw response function",
      `${reviewedAgentEnvelopeSource()}\nfunction leak() {\n  const rawResponse = provider.generate();\n  return rawResponse;\n}\n`,
      "apps/desktop/src/preload/agent-api.ts",
    ],
    [
      "shadowed Renderer port binding",
      reviewedAgentEnvelopeSource().replace(
        "const parsedRequest =",
        "const port = provider;\n    const parsedRequest =",
      ),
      "apps/desktop/src/preload/agent-api.ts",
    ],
    [
      "shadowed local IPC contract binding",
      reviewedAgentEnvelopeSource().replace(
        "const parsedRequest =",
        "const ipcContract = providerResponseSchema;\n    const parsedRequest =",
      ),
      "apps/desktop/src/preload/agent-api.ts",
    ],
    [
      "replaced file IPC contract binding",
      reviewedAgentEnvelopeSource().replace(
        'import { ipcContract } from "@onepix/contracts";',
        "const ipcContract = providerResponseSchema;",
      ),
      "apps/desktop/src/preload/agent-api.ts",
    ],
    [
      "reassigned Renderer port invocation",
      reviewedAgentEnvelopeSource().replace(
        "let rawResponse: unknown;",
        "port.invoke = provider.generate;\n    let rawResponse: unknown;",
      ),
      "apps/desktop/src/preload/agent-api.ts",
    ],
    [
      "mutated parsed response value",
      reviewedAgentEnvelopeSource().replace(
        "return response.data.value;",
        "(response.data as any).value = port.lastResponse;\n    return response.data.value;",
      ),
      "apps/desktop/src/preload/agent-api.ts",
    ],
    [
      "defined parsed response value",
      reviewedAgentEnvelopeSource().replace(
        "return response.data.value;",
        'Object.defineProperty(response.data, "value", { value: port.lastResponse });\n    return response.data.value;',
      ),
      "apps/desktop/src/preload/agent-api.ts",
    ],
    [
      "external Renderer port invocation",
      `${reviewedAgentEnvelopeSource()}\nvoid port.invoke(channel, request);\n`,
      "apps/desktop/src/preload/agent-api.ts",
    ],
    [
      "external Renderer port bridge",
      `${reviewedAgentEnvelopeSource()}\ncontextBridge.exposeInMainWorld("raw", () => port.invoke(channel, request));\n`,
      "apps/desktop/src/preload/agent-api.ts",
    ],
    [
      "aliased Renderer transport mutation",
      reviewedAgentEnvelopeSource().replace(
        "const invoke =",
        "const transport = port;\n  transport.invoke = provider.generate;\n  const invoke =",
      ),
      "apps/desktop/src/preload/agent-api.ts",
    ],
    [
      "aliased IPC contract mutation",
      reviewedAgentEnvelopeSource().replace(
        "export function createAgentApi",
        "const contract = ipcContract;\nObject.assign(contract, providerResponseSchema);\n\nexport function createAgentApi",
      ),
      "apps/desktop/src/preload/agent-api.ts",
    ],
    [
      "Renderer port prototype mutation",
      reviewedAgentEnvelopeSource().replace(
        "const invoke =",
        "Object.setPrototypeOf(port, provider);\n  const invoke =",
      ),
      "apps/desktop/src/preload/agent-api.ts",
    ],
    [
      "IPC contract prototype mutation",
      reviewedAgentEnvelopeSource().replace(
        "export function createAgentApi",
        "Object.setPrototypeOf(ipcContract, providerResponseSchema);\n\nexport function createAgentApi",
      ),
      "apps/desktop/src/preload/agent-api.ts",
    ],
  ])("rejects %s despite an Agent-like local", async (_label, source, path) => {
    const runtime = await loadRuntime();
    if (runtime === undefined) return;
    expect(() => runtime.assertNoProviderVerificationProductionMaterial(path, Buffer.from(source)))
      .toThrow(/raw response/iu);
  });

  it("scans only bounded production and package material", async () => {
    const runtime = await loadRuntime();
    if (runtime === undefined) return;
    const root = await mkdtemp(join(tmpdir(), "onepix-provider-verification-production-"));
    try {
      await mkdir(join(root, "apps", "desktop", "src"), { recursive: true });
      await mkdir(join(root, "packages", "provider-adapters", "src"), { recursive: true });
      await mkdir(join(root, "packages", "node-engine", "src"), { recursive: true });
      await mkdir(join(root, "release"), { recursive: true });
      await writeFile(join(root, "apps", "desktop", "src", "main.ts"),
        "export const production = true;\n");
      await writeFile(join(root, "packages", "provider-adapters", "src", "adapter.ts"),
        "export const adapter = true;\n");
      await writeFile(join(root, "release", "main.js"),
        "exports.production = true;\n");
      await expect(runtime.scanProviderVerificationProductionSources(root)).resolves.toBe("pass");

      await writeFile(join(root, "release", "main.js"),
        "exports.prompt = 'A white square moves slowly';\n");
      await expect(runtime.scanProviderVerificationProductionSources(root)).rejects.toThrow(/prompt/iu);
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });

  it("skips only a missing release root and rejects a dangling release root", async () => {
    const runtime = await loadRuntime();
    if (runtime === undefined) return;
    const root = await mkdtemp(join(tmpdir(), "onepix-provider-verification-release-root-"));
    try {
      await mkdir(join(root, "apps", "desktop", "src"), { recursive: true });
      await mkdir(join(root, "packages", "provider-adapters", "src"), { recursive: true });
      await mkdir(join(root, "packages", "node-engine", "src"), { recursive: true });
      await expect(runtime.scanProviderVerificationProductionSources(root)).resolves.toBe("pass");

      await symlink(join(root, "missing-release"), join(root, "release"), "dir");
      await expect(runtime.scanProviderVerificationProductionSources(root)).rejects.toThrow();
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });

  it("keeps all provider verification runner entrypoints local-only", async () => {
    const paths = [
      "scripts/quality/provider-verification/audit.mjs",
      "scripts/quality/provider-verification/audit.runtime.mjs",
      "scripts/run-provider-verification-check.runtime.mjs",
      "scripts/run-provider-verification-tests.runtime.mjs",
      "scripts/run-provider-verification-tests.mjs",
      "scripts/run-provider-verification-coverage.mjs",
      "scripts/run-provider-verification-repeat.mjs",
      "scripts/run-provider-verification-gate.mjs",
    ];
    for (const path of paths) expect(existsSync(join(repositoryRoot, path))).toBe(true);
    if (paths.some((path) => !existsSync(join(repositoryRoot, path)))) return;
    const source = (await Promise.all(paths.map((path) =>
      readFile(join(repositoryRoot, path), "utf8")
    ))).join("\n");
    const entrypointSource = (await Promise.all(paths
      .filter((path) => !path.endsWith(".runtime.mjs"))
      .map((path) => readFile(join(repositoryRoot, path), "utf8"))))
      .join("\n");

    expect(source).not.toMatch(/\bgh\b|git\s+push|workflow[_ -]?dispatch/iu);
    expect(entrypointSource).not.toContain("ONEPIX_RC_DASHSCOPE_API_KEY");
    expect(source).not.toContain(`../${legacyProjectName}/reference`);
  });

  it("integrates the exact LLM matrix through the existing runner authorities", async () => {
    const expected = [
      "packages/provider-adapters/test/llm-binding-catalog.test.ts",
      "packages/provider-adapters/test/llm-fixed-bearer-providers.test.ts",
      "packages/provider-adapters/test/llm-special-policy-providers.test.ts",
      "packages/provider-adapters/test/llm-local-proxy-providers.test.ts",
      "tests/contract/llm-provider-matrix.test.ts",
    ];
    const [core, verification, fixtureMatrix] = await Promise.all([
      readFile(join(repositoryRoot, "scripts", "run-provider-core-tests.runtime.mjs"), "utf8"),
      readFile(join(repositoryRoot, "scripts", "run-provider-verification-tests.runtime.mjs"), "utf8"),
      readFile(join(
        repositoryRoot,
        "scripts",
        "quality",
        "provider-verification",
        "fixture-matrix.mjs",
      ), "utf8"),
    ]);
    for (const path of expected) {
      expect(core, `provider-core must own ${path}`).toContain(path);
      expect(fixtureMatrix, `provider-verification must own ${path}`).toContain(path);
    }
    expect(verification).toContain("PROVIDER_VERIFICATION_FIXTURE_TEST_FILES");
    expect(verification).toContain('"tests/e2e/provider-settings.electron.spec.ts"');
    expect(verification).toContain('"tests/e2e/quick-create.electron.spec.ts"');
    expect(verification).not.toMatch(/llm-provider.*(?:spawn|exec|runner)/iu);
  });

  it("keeps the shared LLM kernel inside the production diagnostics boundary", async () => {
    const runtime = await loadRuntime();
    if (runtime === undefined) return;
    const path = "packages/provider-adapters/src/llm/adapter.ts";
    const source = await readFile(join(repositoryRoot, path));

    expect(() => runtime.assertNoProviderVerificationProductionMaterial(path, source))
      .not.toThrow();
  });

  it("publishes the five exact local package commands", async () => {
    const manifest = JSON.parse(await readFile(join(repositoryRoot, "package.json"), "utf8"));
    expect(manifest.scripts).toMatchObject({
      "provider-verification:audit": "node scripts/quality/provider-verification/audit.mjs",
      "provider-verification:gate": "node scripts/run-provider-verification-gate.mjs",
      "test:provider-verification": "node scripts/run-provider-verification-tests.mjs",
      "test:provider-verification:coverage": "node scripts/run-provider-verification-coverage.mjs",
      "test:provider-verification:repeat": "node scripts/run-provider-verification-repeat.mjs",
    });
  });

  it("documents the honest local and trusted provider verification release contract", async () => {
    const documentation = await Promise.all(["README.md"].map(async (path) => ({
      path,
      source: await readFile(join(repositoryRoot, path), "utf8"),
    })));
    const requiredTerms = [
      "pnpm provider-verification:gate",
      "pnpm provider-verification:audit",
      "LOCAL_PASS",
      "TRUSTED_EVIDENCE_BLOCKED",
      "DASHSCOPE_API_KEY",
      "darwin-x64",
      "darwin-arm64",
      "win32-x64",
      "NO_GENERATED_MEDIA_RETAINED",
    ];

    for (const { path, source } of documentation) {
      for (const term of requiredTerms) {
        expect(source, `${path} must document ${term}`).toContain(term);
      }
    }

    const workflow = await readFile(
      join(repositoryRoot, ".github", "workflows", "desktop-build.yml"),
      "utf8",
    );
    expect(workflow).toContain("approve_paid_media_smoke");
    expect(workflow).toContain("DASHSCOPE_API_KEY");
  });

  it("runs the protected paid smoke without uploading generated media", async () => {
    const workflow = parse(await readFile(
      join(repositoryRoot, ".github", "workflows", "desktop-build.yml"),
      "utf8",
    )) as {
      jobs: Record<string, {
        environment?: string;
        if?: string;
        needs?: string;
        steps?: Array<{
          env?: Record<string, unknown>;
          name?: string;
          run?: string;
          uses?: string;
          with?: Record<string, unknown>;
        }>;
      }>;
    };
    const media = workflow.jobs["real-media"];
    expect(media).toBeDefined();
    expect(media).toMatchObject({
      environment: "onepix-release-approval",
      if: "${{ inputs.approve_paid_media_smoke }}",
      needs: "local-audit",
    });
    const smoke = media?.steps?.find(({ name }) => name === "Paid DashScope media smoke");
    expect(smoke).toMatchObject({
      env: { ONEPIX_RC_DASHSCOPE_API_KEY: "${{ secrets.DASHSCOPE_API_KEY }}" },
      run: "pnpm vitest run tests/smoke/provider-verification-media-rc.smoke.spec.ts",
    });
    expect(media?.steps?.some(({ uses }) => /actions\/upload-artifact/iu.test(uses ?? "")))
      .toBe(false);
    expect(JSON.stringify(media)).not.toMatch(/\.(?:mp4|mov|mkv|webm)|release\//iu);
  });
});
