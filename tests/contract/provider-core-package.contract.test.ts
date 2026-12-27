import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  truncate,
  writeFile,
} from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { describe, expect, it } from "vitest";

// @ts-expect-error Executable Node scripts intentionally have no declaration files.
import * as packageVerifierModule from "../../scripts/verify-package.runtime.mjs";
// @ts-expect-error Executable Node scripts intentionally have no declaration files.
import { resolveProviderCorePackageBootstrapPolicy } from "../../scripts/verify-package.mjs";
// @ts-expect-error Executable Node scripts intentionally have no declaration files.
import { assertNoSensitiveProviderSource, PROVIDER_CORE_PROVIDER_SOURCE_ALLOWLIST } from "../../scripts/quality/provider-core/sensitive-source-policy.mjs";

const {
  assertNoProviderTestMaterial,
  createProviderCorePackageEvidenceRecord,
  parseProviderCorePackageEvidenceRecord,
  readProviderCoreBoundedPackageDirectory,
  runtimeTargetForContext,
  validateProviderCoreExternalPackageFiles,
} = packageVerifierModule;

interface DesktopConfig {
  readonly main: {
    readonly build: {
      readonly externalizeDeps: { readonly exclude: readonly string[] };
    };
  };
}

interface PackageManifest {
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly devDependencies?: Readonly<Record<string, string>>;
}

const root = new URL("../../", import.meta.url);
const directPython3 = ["py", "thon3"].join("");
const modelCapabilitySourcePaths = [
  "packages/provider-adapters/src/capabilities/chat-vision.ts",
  "packages/provider-adapters/src/capabilities/evidence.ts",
  "packages/provider-adapters/src/capabilities/index.ts",
  "packages/provider-adapters/src/capabilities/probe.ts",
  "packages/provider-adapters/src/capabilities/probe-contract.ts",
  "packages/provider-adapters/src/capabilities/reasoning.ts",
  "packages/provider-adapters/src/capabilities/vision-probe-image.ts",
] as const;

function staticConcatenation(value: string, association: "left" | "right") {
  const terms = [...value].map((character) => JSON.stringify(character));
  if (association === "left") {
    return terms.slice(1).reduce(
      (expression, term) => `(${expression} + ${term})`,
      terms[0]!,
    );
  }
  return terms.slice(0, -1).reduceRight(
    (expression, term) => `(${term} + ${expression})`,
    terms.at(-1)!,
  );
}

describe("PROVIDER_CORE production package contract", () => {
  async function createMacFrameworkLinks(packageRoot: string) {
    const frameworks = join(
      packageRoot,
      "mac",
      "onePix.app",
      "Contents",
      "Frameworks",
    );
    const definitions = [
      ["Electron Framework.framework", "Electron Framework", "file"],
      ["Electron Framework.framework", "Resources", "directory"],
      ["Electron Framework.framework", "Libraries", "directory"],
      ["Electron Framework.framework", "Helpers", "directory"],
      ["ReactiveObjC.framework", "ReactiveObjC", "file"],
      ["ReactiveObjC.framework", "Resources", "directory"],
      ["Squirrel.framework", "Squirrel", "file"],
      ["Squirrel.framework", "Resources", "directory"],
      ["Mantle.framework", "Mantle", "file"],
      ["Mantle.framework", "Resources", "directory"],
    ] as const;
    for (const [framework, name, type] of definitions) {
      const versionRoot = join(frameworks, framework, "Versions", "A");
      await mkdir(versionRoot, { recursive: true });
      if (type === "file") {
        await writeFile(join(versionRoot, name), `${name}\n`);
      } else {
        await mkdir(join(versionRoot, name), { recursive: true });
      }
      await symlink(
        `Versions/Current/${name}`,
        join(frameworks, framework, name),
      );
    }
    for (const framework of [
      "Electron Framework.framework",
      "ReactiveObjC.framework",
      "Squirrel.framework",
      "Mantle.framework",
    ]) {
      await symlink(
        "A",
        join(frameworks, framework, "Versions", "Current"),
      );
    }
    const resources = join(
      packageRoot,
      "mac",
      "onePix.app",
      "Contents",
      "Resources",
    );
    await mkdir(resources, { recursive: true });
    await writeFile(join(resources, "app.asar"), "sealed archive\n");
  }

  it("derives the package target only from the immutable bootstrap context", () => {
    expect(runtimeTargetForContext({
      architecture: "x64",
      platform: "darwin",
    })).toBe("darwin-x64");
    expect(() => runtimeTargetForContext({
      architecture: "arm64",
      platform: "win32",
    })).toThrow("Unsupported packaged FFmpeg target");
  });

  it("writes an exact candidate-bound package archive and inventory digest", async () => {
    const packageRoot = await mkdtemp(join(tmpdir(), "onepix-provider-core-package-evidence-"));
    try {
      const archivePath = join(packageRoot, "app.asar");
      const companionPath = join(packageRoot, "context.txt");
      await Promise.all([
        writeFile(archivePath, "sealed archive\n", "utf8"),
        writeFile(companionPath, "package context\n", "utf8"),
      ]);
      const record = await createProviderCorePackageEvidenceRecord({
        candidate: "a".repeat(40),
        completedAt: new Date("2026-07-30T01:00:00.000Z"),
        packageRoot,
        repositoryRoot: packageRoot,
        runtimeTarget: "darwin-x64",
      });
      const archiveSha = createHash("sha256")
        .update("sealed archive\n")
        .digest("hex");
      const inventory = [
        {
          path: "app.asar",
          sha256: archiveSha,
          size: Buffer.byteLength("sealed archive\n"),
        },
        {
          path: "context.txt",
          sha256: createHash("sha256")
            .update("package context\n")
            .digest("hex"),
          size: Buffer.byteLength("package context\n"),
        },
      ];

      expect(record).toEqual({
        candidate: "a".repeat(40),
        completed_at: "2026-07-30T01:00:00.000Z",
        inventory_sha256: createHash("sha256")
          .update(JSON.stringify(inventory))
          .digest("hex"),
        package_path: "app.asar",
        package_sha256: archiveSha,
        runtime_target: "darwin-x64",
        schema_version: 2,
        status: "PASS",
        trust_scope: "local-controlled-checkout-v1",
      });
      expect(parseProviderCorePackageEvidenceRecord(record)).toEqual(record);
      expect(() => parseProviderCorePackageEvidenceRecord({
        ...record,
        runtime_target: "linux-x64",
      })).toThrow("PROVIDER_CORE package evidence record is invalid");
    } finally {
      await rm(packageRoot, { force: true, recursive: true });
    }
  });

  it("models and hashes the exact contained macOS framework symlink topology", async () => {
    const packageRoot = await mkdtemp(join(tmpdir(), "onepix-provider-core-mac-links-"));
    try {
      await createMacFrameworkLinks(packageRoot);
      await expect(createProviderCorePackageEvidenceRecord({
        candidate: "a".repeat(40),
        completedAt: new Date("2026-07-30T01:00:00.000Z"),
        packageRoot,
        repositoryRoot: packageRoot,
        runtimeTarget: "darwin-x64",
      })).resolves.toMatchObject({
        package_path: "mac/onePix.app/Contents/Resources/app.asar",
        runtime_target: "darwin-x64",
      });
      await symlink(
        "/tmp",
        join(packageRoot, "mac", "onePix.app", "Contents", "escape"),
      );
      await expect(createProviderCorePackageEvidenceRecord({
        candidate: "a".repeat(40),
        completedAt: new Date("2026-07-30T01:00:00.000Z"),
        packageRoot,
        repositoryRoot: packageRoot,
        runtimeTarget: "darwin-x64",
      })).rejects.toThrow("PROVIDER_CORE package evidence inventory is invalid");
    } finally {
      await rm(packageRoot, { force: true, recursive: true });
    }
  });

  it("derives only exact contained macOS package runtime identities before bootstrap", async () => {
    const packageRoot = await mkdtemp(join(tmpdir(), "onepix-provider-core-package-policy-"));
    try {
      const appRoot = join(packageRoot, "mac", "onePix.app", "Contents");
      const resourcesRoot = join(appRoot, "Resources");
      const mediaRoot = join(resourcesRoot, "ffmpeg");
      const application = join(appRoot, "MacOS", "onePix");
      await mkdir(mediaRoot, { recursive: true });
      await mkdir(join(appRoot, "MacOS"), { recursive: true });
      await Promise.all([
        writeFile(join(resourcesRoot, "app.asar"), "archive\n"),
        writeFile(join(mediaRoot, "ffmpeg"), "ffmpeg\n"),
        writeFile(join(mediaRoot, "ffprobe"), "ffprobe\n"),
        writeFile(application, "application\n"),
      ]);
      await Promise.all([
        chmod(join(mediaRoot, "ffmpeg"), 0o755),
        chmod(join(mediaRoot, "ffprobe"), 0o755),
        chmod(application, 0o755),
      ]);
      const ffmpeg = await realpath(join(mediaRoot, "ffmpeg"));
      const ffprobe = await realpath(join(mediaRoot, "ffprobe"));
      const exactApplication = await realpath(application);

      expect(resolveProviderCorePackageBootstrapPolicy(
        ["node", "scripts/verify-package.mjs", packageRoot],
        "darwin",
        "x64",
      )).toEqual({
        mediaRuntimeExecutables: {
          [ffmpeg]: "ffmpeg",
          [ffprobe]: "ffprobe",
        },
        packageSmokeExecutable: undefined,
      });
      expect(resolveProviderCorePackageBootstrapPolicy(
        ["node", "scripts/verify-package.mjs", "--smoke", packageRoot],
        "darwin",
        "x64",
      )).toMatchObject({
        mediaRuntimeExecutables: {
          [ffmpeg]: "ffmpeg",
          [ffprobe]: "ffprobe",
        },
        packageSmokeExecutable: exactApplication,
      });
    } finally {
      await rm(packageRoot, { force: true, recursive: true });
    }
  });

  it("reports provider security material before JavaScript parser failures", () => {
    expect(() => assertNoProviderTestMaterial(
      "out/main/index.js",
      Buffer.from('{"Authorization":"Bearer packaged-secret"}'),
    )).toThrow(/forbidden packaged Authorization credential value/iu);
  });

  it("fails closed for malformed packaged JavaScript without provider material", () => {
    expect(() => assertNoProviderTestMaterial(
      "out/main/index.js",
      Buffer.from("const broken = ;"),
    )).toThrow(/Unexpected token/iu);
  });

  it.each([
    ["credential", 'const header = "Authorization: Bearer packaged-secret-value";'],
    ["fixture capability", "const provider_fixture = true;"],
    ["raw response", "const raw_provider_response = body;"],
  ])("scans bounded ordinary text outside ASAR for %s material", async (_name, source) => {
    const packageRoot = await mkdtemp(join(tmpdir(), "onepix-provider-core-external-text-"));
    try {
      await writeFile(join(packageRoot, "injected"), source);
      await expect(validateProviderCoreExternalPackageFiles(packageRoot))
        .rejects.toThrow(/provider|credential|authorization|fixture|test material/iu);
    } finally {
      await rm(packageRoot, { force: true, recursive: true });
    }
  });

  it("does not exempt an executable script whose name starts with LICENSE", async () => {
    const packageRoot = await mkdtemp(join(tmpdir(), "onepix-provider-core-license-script-"));
    try {
      await writeFile(
        join(packageRoot, "LICENSE-launcher.js"),
        [
          'import { exec } from "node:child_process";',
          `exec("${directPython3} worker.py");`,
        ].join("\n"),
      );
      await expect(validateProviderCoreExternalPackageFiles(packageRoot))
        .rejects.toThrow(/forbidden Python invocation/iu);
    } finally {
      await rm(packageRoot, { force: true, recursive: true });
    }
  });

  it("does not decode an extensionless binary as ordinary package text", async () => {
    const packageRoot = await mkdtemp(join(tmpdir(), "onepix-provider-core-external-binary-"));
    try {
      await writeFile(
        join(packageRoot, "runtime"),
        Buffer.concat([
          Buffer.from([0, 255, 0, 128]),
          Buffer.from("Authorization: Bearer packaged-secret-value"),
        ]),
      );
      await expect(validateProviderCoreExternalPackageFiles(packageRoot))
        .resolves.toBeUndefined();
    } finally {
      await rm(packageRoot, { force: true, recursive: true });
    }
  });

  it("rejects an external text file one byte above the scan bound", async () => {
    const packageRoot = await mkdtemp(join(tmpdir(), "onepix-provider-core-external-bound-"));
    try {
      const oversizedPath = join(packageRoot, "oversized.txt");
      await writeFile(oversizedPath, "");
      await truncate(oversizedPath, (4 * 1024 * 1024) + 1);
      await expect(validateProviderCoreExternalPackageFiles(packageRoot))
        .rejects.toThrow("ordinary text file exceeds package scan bound");
    } finally {
      await rm(packageRoot, { force: true, recursive: true });
    }
  });

  it("rejects a streamed package directory at max-plus-one before retaining overflow", async () => {
    let yielded = 0;
    let overflowNameReads = 0;
    const overflowEntry = Object.defineProperty({}, "name", {
      get() {
        overflowNameReads += 1;
        return "overflow";
      },
    });
    const directory = {
      async *[Symbol.asyncIterator]() {
        for (let index = 0; index < 32_768; index += 1) {
          yielded += 1;
          yield { name: String(index) };
        }
        yielded += 1;
        yield overflowEntry;
      },
    };

    await expect(readProviderCoreBoundedPackageDirectory(
      "/package",
      { entries: 0 },
      { openDirectory: async () => directory },
    )).rejects.toThrow("PROVIDER_CORE package traversal exceeds entry limit");
    expect(yielded).toBe(32_769);
    expect(overflowNameReads).toBe(0);
  });

  it("fixes the governed provider source allowlist", () => {
    expect(PROVIDER_CORE_PROVIDER_SOURCE_ALLOWLIST).toEqual([
      "packages/provider-adapters/src/ark-agent-plan/asr-adapter.ts",
      "packages/provider-adapters/src/ark-agent-plan/asr-codec.ts",
      "packages/provider-adapters/src/ark-agent-plan/asr-contracts.ts",
      "packages/provider-adapters/src/ark-agent-plan/catalog.ts",
      "packages/provider-adapters/src/ark-agent-plan/image-contracts.ts",
      "packages/provider-adapters/src/ark-agent-plan/index.ts",
      "packages/provider-adapters/src/ark-agent-plan/model-catalog.ts",
      "packages/provider-adapters/src/ark-agent-plan/production-capability.ts",
      "packages/provider-adapters/src/ark-agent-plan/registration.ts",
      "packages/provider-adapters/src/ark-agent-plan/speech-adapter.ts",
      "packages/provider-adapters/src/ark-agent-plan/speech-contracts.ts",
      "packages/provider-adapters/src/ark-agent-plan/video-contracts.ts",
      ...modelCapabilitySourcePaths,
      "packages/provider-adapters/src/catalog/index.ts",
      "packages/provider-adapters/src/catalog/profile-template.ts",
      "packages/provider-adapters/src/catalog/provider-templates.ts",
      "packages/provider-adapters/src/catalog/unsupported-models.ts",
      "packages/provider-adapters/src/core/base64.ts",
      "packages/provider-adapters/src/core/canonical-json.ts",
      "packages/provider-adapters/src/core/failure.ts",
      "packages/provider-adapters/src/core/index.ts",
      "packages/provider-adapters/src/core/operation.ts",
      "packages/provider-adapters/src/core/provider-json.ts",
      "packages/provider-adapters/src/core/registry.ts",
      "packages/provider-adapters/src/core/reported-model.ts",
      "packages/provider-adapters/src/core/semaphore.ts",
      "packages/provider-adapters/src/core/snapshot.ts",
      "packages/provider-adapters/src/core/style-execution.ts",
      "packages/provider-adapters/src/core/text-output-diagnostic.ts",
      "packages/provider-adapters/src/core/token-usage.ts",
      "packages/provider-adapters/src/http/contracts.ts",
      "packages/provider-adapters/src/http/endpoint-policy.ts",
      "packages/provider-adapters/src/http/index.ts",
      "packages/provider-adapters/src/http/request-target.ts",
      "packages/provider-adapters/src/http/text-request-body.ts",
      "packages/provider-adapters/src/internal/provider-local-http-authority.ts",
      "packages/provider-adapters/src/index.ts",
      "packages/provider-adapters/src/internal/provider-http-redirect.ts",
      "packages/provider-adapters/src/internal/provider-http-transport-test-seam.ts",
      "packages/provider-adapters/src/internal/test-only-provider-http-grant.ts",
      "packages/provider-adapters/src/llm/adapter.ts",
      "packages/provider-adapters/src/llm/bailian.ts",
      "packages/provider-adapters/src/llm/binding.ts",
      "packages/provider-adapters/src/llm/catalog-modalities.ts",
      "packages/provider-adapters/src/llm/catalog.ts",
      "packages/provider-adapters/src/llm/chat-completion-body.ts",
      "packages/provider-adapters/src/llm/context-window-rejection.ts",
      "packages/provider-adapters/src/llm/index.ts",
      "packages/provider-adapters/src/llm/model-catalog.ts",
      "packages/provider-adapters/src/llm/openai-compatible-binding.ts",
      "packages/provider-adapters/src/llm/operations.ts",
      "packages/provider-adapters/src/llm/provider-codecs/azure-openai-v1.ts",
      "packages/provider-adapters/src/llm/provider-codecs/cloudflare-openai.ts",
      "packages/provider-adapters/src/llm/provider-codecs/common.ts",
      "packages/provider-adapters/src/llm/provider-codecs/contracts.ts",
      "packages/provider-adapters/src/llm/provider-codecs/index.ts",
      "packages/provider-adapters/src/llm/provider-codecs/openai-chat.ts",
      "packages/provider-adapters/src/llm/rate-limit.ts",
      "packages/provider-adapters/src/llm/registration.ts",
      "packages/provider-adapters/src/llm/request.ts",
      "packages/provider-adapters/src/llm/response.ts",
      "packages/provider-adapters/src/llm/runtime-snapshot.ts",
      "packages/provider-adapters/src/llm/sse.ts",
      "packages/provider-adapters/src/llm/vision.ts",
      "packages/provider-adapters/src/node/ark-agent-plan-asr-codec.ts",
      "packages/provider-adapters/src/node/http-transport.ts",
      "packages/provider-adapters/src/node/index.ts",
      "packages/provider-adapters/src/node/volcengine-signature.ts",
      "packages/provider-adapters/src/openai-compatible/binding.ts",
      "packages/provider-adapters/src/openai-compatible/index.ts",
      "packages/provider-adapters/src/openai-compatible/registration.ts",
      "packages/provider-adapters/src/openai-compatible/schemas.ts",
      "packages/provider-adapters/src/openai-compatible/text-adapter.ts",
      "packages/provider-adapters/src/research/index.ts",
      "packages/provider-adapters/src/research/exa-search-adapter.ts",
      "packages/provider-adapters/src/research/external-search-common.ts",
      "packages/provider-adapters/src/research/managed-web-search-adapter.ts",
      "packages/provider-adapters/src/research/search-dispatcher.ts",
      "packages/provider-adapters/src/research/tavily-search-adapter.ts",
      "packages/provider-adapters/src/token-plan/text-settings.ts",
    ]);
  });

  it.each([
    ...modelCapabilitySourcePaths,
    "packages/provider-adapters/src/llm/catalog-modalities.ts",
    "packages/provider-adapters/src/llm/rate-limit.ts",
    "packages/provider-adapters/src/llm/vision.ts",
  ])(
    "scans the governed model capability source %s for sensitive provider assignments",
    async (path) => {
      expect(PROVIDER_CORE_PROVIDER_SOURCE_ALLOWLIST).toContain(path);
      const source = await readFile(new URL(path, root), "utf8");
      expect(() => assertNoSensitiveProviderSource(path, source)).not.toThrow();
      for (const assignment of [
        'headers["Author" + "ization"] = credential;',
        'capture["raw_" + "provider_response"] = upstream;',
      ]) {
        expect(() => assertNoSensitiveProviderSource(path, `${source}\n${assignment}`))
          .toThrow(/sensitive provider property is forbidden/iu);
      }
    },
  );

  it.each([
    ['headers[flag ? "Author" + "ization" : "safe"] = credential;', /authorization/iu],
    ['payload[flag ? "raw_" + "body" : "safe"] = body;', /provider|raw/iu],
  ])("rejects conditional sensitive provider assignments", (source, message) => {
    expect(() => assertNoSensitiveProviderSource(
      "packages/provider-adapters/src/probe.ts",
      source,
    )).toThrow(message);
  });

  it.each([
    ["headers", "headers[key] = credential;"],
    ["request body", "payload[key] = body;"],
    ["response capture", "response[key] = upstream;"],
    ["serialization", "serialized[key] = value;"],
    ["budget", `headers[${Array(513).fill('"safe"').join(" + ")}] = credential;`],
  ])("rejects unknown or budget-exhausted %s keys", (_name, source) => {
    expect(() => assertNoSensitiveProviderSource(
      "packages/provider-adapters/src/probe.ts",
      source,
    )).toThrow(/provider|property|budget|unknown/iu);
  });

  it("rejects a header-loop key when it escapes to another governed target", () => {
    expect(() => assertNoSensitiveProviderSource(
      "packages/provider-adapters/src/probe.ts",
      [
        "for (const [key] of Object.entries(input.headers)) {}",
        "payload[key] = body;",
      ].join("\n"),
    )).toThrow(/provider|property|unknown/iu);
  });

  it.each([
    ["unknown", "const headers = Object.fromEntries([[key, credential]]);", /unknown/iu],
    ["sensitive", 'const headers = Object.fromEntries([["Author" + "ization", credential]]);', /authorization/iu],
  ])("rejects %s Object.fromEntries provider header keys", (_name, source, message) => {
    expect(() => assertNoSensitiveProviderSource(
      "packages/provider-adapters/src/probe.ts",
      source,
    )).toThrow(message);
  });

  it("allows finite safe Object.fromEntries provider header keys", () => {
    expect(() => assertNoSensitiveProviderSource(
      "packages/provider-adapters/src/probe.ts",
      'const headers = Object.fromEntries([["x-request", value]]);',
    )).not.toThrow();
  });

  it("rejects a shadowed Object.fromEntries header safety helper", () => {
    expect(() => assertNoSensitiveProviderSource(
      "packages/provider-adapters/src/probe.ts",
      [
        "function isSafeProviderHeaderName(name) {",
        '  return !["authorization", "rawbody", "rawproviderresponse", "rawmodelresponse", "rawresponse"].includes(name.replace(/[^A-Za-z0-9]/gu, "").toLowerCase());',
        "}",
        "function build(input) {",
        "  const isSafeProviderHeaderName = () => true;",
        "  const headerEntries = [];",
        "  for (const [name, value] of Object.entries(input.headers)) {",
        "    if (!isSafeProviderHeaderName(name)) throw new Error();",
        "    headerEntries.push([name, value]);",
        "  }",
        "  const headers = Object.fromEntries(headerEntries);",
        "}",
      ].join("\n"),
    )).toThrow(/provider|property|unknown/iu);
  });

  it("rejects an untracked Object.fromEntries accumulator write", () => {
    expect(() => assertNoSensitiveProviderSource(
      "packages/provider-adapters/src/probe.ts",
      [
        "function isSafeProviderHeaderName(name) {",
        '  return !["authorization", "rawbody", "rawproviderresponse", "rawmodelresponse", "rawresponse"].includes(name.replace(/[^A-Za-z0-9]/gu, "").toLowerCase());',
        "}",
        "const headerEntries = [];",
        "for (const [name, value] of Object.entries(input.headers)) {",
        "  if (!isSafeProviderHeaderName(name)) throw new Error();",
        "  headerEntries.push([name, value]);",
        "}",
        "headerEntries[0] = [key, credential];",
        "const headers = Object.fromEntries(headerEntries);",
      ].join("\n"),
    )).toThrow(/provider|property|unknown/iu);
  });

  it.each([
    ["short-circuited", "if (false && !isSafeProviderHeaderName(name)) throw new Error();"],
    ["else", "if (!isSafeProviderHeaderName(name)) throw new Error(); else report(name);"],
    ["non-throwing", "if (!isSafeProviderHeaderName(name)) report(name);"],
  ])("rejects a %s Object.fromEntries header guard", (_name, guard) => {
    expect(() => assertNoSensitiveProviderSource(
      "packages/provider-adapters/src/probe.ts",
      [
        "function isSafeProviderHeaderName(name) {",
        '  return !["authorization", "rawbody", "rawproviderresponse", "rawmodelresponse", "rawresponse"].includes(name.replace(/[^A-Za-z0-9]/gu, "").toLowerCase());',
        "}",
        "const headerEntries = [];",
        "for (const [name, value] of Object.entries(input.headers)) {",
        `  ${guard}`,
        "  headerEntries.push([name, value]);",
        "}",
        "const headers = Object.fromEntries(headerEntries);",
      ].join("\n"),
    )).toThrow(/provider|property|unknown/iu);
  });

  it.each([
    [
      "preceding helper-rebinding sequence",
      "if ((isSafeProviderHeaderName = () => true, false) || !isSafeProviderHeaderName(name)) throw new Error();",
    ],
    [
      "preceding loop-key mutation sequence",
      'if ((name = "authorization", false) || !isSafeProviderHeaderName(name)) throw new Error();',
    ],
    [
      "trailing loop-key mutation sequence",
      'if (!isSafeProviderHeaderName(name) || (name = "authorization", false)) throw new Error();',
    ],
    [
      "effectful call operand",
      "if (report(name) || !isSafeProviderHeaderName(name)) throw new Error();",
    ],
    [
      "nested logical operand",
      "if ((typeof value !== 'string' && report(value)) || !isSafeProviderHeaderName(name)) throw new Error();",
    ],
    [
      "value coercion before its type rejection",
      "if (/[\\r\\n]/u.test(value) || typeof value !== 'string' || !isSafeProviderHeaderName(name)) throw new Error();",
    ],
  ])("rejects a %s in an Object.fromEntries header guard", (_name, guard) => {
    expect(() => assertNoSensitiveProviderSource(
      "packages/provider-adapters/src/probe.ts",
      [
        "function isSafeProviderHeaderName(name) {",
        '  return !["authorization", "rawbody", "rawproviderresponse", "rawmodelresponse", "rawresponse"].includes(name.replace(/[^A-Za-z0-9]/gu, "").toLowerCase());',
        "}",
        "const headerEntries = [];",
        "for (let [name, value] of Object.entries(input.headers)) {",
        `  ${guard}`,
        "  headerEntries.push([name, value]);",
        "}",
        "const headers = Object.fromEntries(headerEntries);",
      ].join("\n"),
    )).toThrow(/provider|property|unknown/iu);
  });

  it("rejects a verified header helper that mutates its own binding", () => {
    expect(() => assertNoSensitiveProviderSource(
      "packages/provider-adapters/src/probe.ts",
      [
        "function isSafeProviderHeaderName(name) {",
        "  isSafeProviderHeaderName = () => true;",
        '  return !["authorization", "rawbody", "rawproviderresponse", "rawmodelresponse", "rawresponse"].includes(name.replace(/[^A-Za-z0-9]/gu, "").toLowerCase());',
        "}",
        "const headerEntries = [];",
        "for (const [name, value] of Object.entries(input.headers)) {",
        "  if (!isSafeProviderHeaderName(name)) throw new Error();",
        "  headerEntries.push([name, value]);",
        "}",
        "const headers = Object.fromEntries(headerEntries);",
      ].join("\n"),
    )).toThrow(/provider|property|unknown/iu);
  });

  it("allows a direct rejecting-disjunction Object.fromEntries header guard", () => {
    expect(() => assertNoSensitiveProviderSource(
      "packages/provider-adapters/src/probe.ts",
      [
        "function isSafeProviderHeaderName(name) {",
        '  return !["authorization", "rawbody", "rawproviderresponse", "rawmodelresponse", "rawresponse"].includes(name.replace(/[^A-Za-z0-9]/gu, "").toLowerCase());',
        "}",
        "const headerEntries = [];",
        "for (const [name, value] of Object.entries(input.headers)) {",
        "  if (typeof value !== 'string' || !isSafeProviderHeaderName(name)) throw new Error();",
        "  headerEntries.push([name, value]);",
        "}",
        "const headers = Object.fromEntries(headerEntries);",
      ].join("\n"),
    )).not.toThrow();
  });

  it("allows a finite safe computed provider property", () => {
    expect(() => assertNoSensitiveProviderSource(
      "packages/provider-adapters/src/probe.ts",
      'headers[flag ? "accept" : `content-${"type"}`] = value;',
    )).not.toThrow();
  });

  it("bundles provider runtime dependencies without bundling the testing package", async () => {
    const configUrl = new URL("../../apps/desktop/electron.vite.config.ts", import.meta.url);
    const imported = await import(`${pathToFileURL(configUrl.pathname).href}?provider-core=${Date.now()}`) as {
      default: DesktopConfig;
    };
    const mainExternalizeExclude = imported.default.main.build.externalizeDeps.exclude;
    const rootPackage = JSON.parse(
      await readFile(new URL("package.json", root), "utf8"),
    ) as PackageManifest;
    const desktopPackage = JSON.parse(
      await readFile(new URL("apps/desktop/package.json", root), "utf8"),
    ) as PackageManifest;

    expect(mainExternalizeExclude).toContain("@onepix/model-ports");
    expect(mainExternalizeExclude).toContain("@onepix/provider-adapters");
    expect(mainExternalizeExclude).toContain("@onepix/research");
    expect(mainExternalizeExclude).toContain("json-dup-key-validator");
    expect(mainExternalizeExclude).toContain("undici");
    expect(mainExternalizeExclude).not.toContain("@onepix/testing");
    expect(rootPackage.devDependencies?.["@onepix/testing"]).toBe("workspace:*");
    expect(rootPackage.dependencies?.["@onepix/testing"]).toBeUndefined();
    expect(desktopPackage.dependencies?.["@onepix/testing"]).toBeUndefined();
    expect(desktopPackage.devDependencies?.["@onepix/testing"]).toBeUndefined();
  });

  it.each([
    ["fixture capability name", "const provider_fixture = true;"],
    ["fixture environment flag", 'process.env["ONEPIX_PROVIDER_CORE_FIXTURE"];'],
    ["fixture credential", 'const value = "fixture-secret";'],
    ["raw provider response", "const raw_provider_response = body;"],
    ["raw provider body", "const raw_body = body;"],
    ["test-only provider grant", "const createTestOnlyProviderHttpGrant = factory;"],
    ["provider request test seam", "const setProviderHttpRequestExecutorForTests = hook;"],
    ["Authorization value", 'const header = "Authorization: Bearer packaged-secret";'],
    ["JSON Authorization property", '{"Authorization":"Bearer packaged-secret"}'],
    ["unquoted Authorization property", 'const headers = { Authorization: "Bearer packaged-secret" };'],
    ["computed Authorization property", 'const headers = { ["Authorization"]: "Bearer packaged-secret" };'],
    ["quoted raw provider property", 'const fixture = { "raw_provider_response": body };'],
    ["unquoted raw provider property", "const fixture = { raw_provider_response: body };"],
    ["camel-case raw body property", "const fixture = { rawBody: body };"],
    ["class raw body field", 'class X { ["raw_body"] = secret; }'],
    ["class Authorization field", 'class X { ["Authorization"] = "Bearer packaged-secret"; }'],
    ["class raw body method", 'class X { ["raw_" + "body"]() {} }'],
    ["concatenated raw body key", 'const fixture = { ["raw_" + "body"]: secret };'],
    ["template raw response key", 'const fixture = { [`raw_${"provider"}_response`]: secret };'],
    ["template Authorization field", 'class X { [`Author${"ization"}`] = `Bearer ${"packaged-secret"}`; }'],
    [
      "long left-associated class Authorization field",
      `class X { [${staticConcatenation("Authorization", "left")}] = "Bearer packaged-secret"; }`,
    ],
    [
      "long right-associated Authorization value",
      `const headers = { Authorization: ${staticConcatenation("Bearer packaged-secret", "right")} };`,
    ],
    [
      "long right-associated raw provider response key",
      `const fixture = { [${staticConcatenation("raw_provider_response", "right")}]: secret };`,
    ],
    [
      "nested template raw provider response key",
      `class X { [\`raw_\${${staticConcatenation("provider", "left")}}_response\`]() {} }`,
    ],
    [
      "budget-exhausted static Authorization key",
      `const headers = { [${
        Array(300).fill('""').concat(
          [..."Authorization"].map((character) => JSON.stringify(character)),
        ).join(" + ")
      }]: "Bearer packaged-secret" };`,
    ],
    [
      "unsupported dynamic raw body key",
      'const fixture = { ["raw_" + dynamicName + "body"]: secret };',
    ],
    [
      "unsupported dynamic Authorization key",
      'const headers = { ["Author" + dynamicName + "ization"]: "Bearer packaged-secret" };',
    ],
    [
      "short split Authorization object key",
      'const headers = { ["au" + dynamicName + "thorization"]: "Bearer packaged-secret" };',
    ],
    [
      "gapped raw provider response class field",
      'class X { ["raw_" + unknown + "provider_response"] = body; }',
    ],
    [
      "short split Authorization class template",
      'class X { [`au${dynamicName}thorization`] = "Bearer packaged-secret"; }',
    ],
    [
      "minimal Authorization boundary fragments",
      'const headers = { ["a" + dynamicName + "n"]: "Bearer packaged-secret" };',
    ],
    ["OpenAI key", 'const key = "sk-proj-abcdefghijklmnopqrstuv";'],
    ["Google key", 'const key = "AIzaSyABCDEFGHIJKLMNOPQRSTUV123456789";'],
    ["provider test asset", "tests/fixtures/providers/llm-success.json"],
  ])("rejects packaged %s", (_name, source) => {
    expect(() => assertNoProviderTestMaterial(
      "out/main/index.js",
      Buffer.from(source),
    )).toThrow(/provider|credential|authorization|key|fixture|test material/iu);
  });

  it.each([
    [
      "computed Authorization key and value concatenations",
      'h["Author" + "ization"] = "Bearer " + "packaged-secret";',
    ],
    [
      "computed raw provider response key concatenation",
      'x["raw_" + "provider_" + "response"] = body;',
    ],
    [
      "dot Authorization key and template value",
      'headers.Authorization = `Bearer ${"packaged-secret"}`;',
    ],
    [
      "dot raw provider response key",
      "response.rawProviderResponse = body;",
    ],
    [
      "template Authorization key and concatenated value",
      'headers[`Author${"ization"}`] = "Bearer " + "packaged-secret";',
    ],
    [
      "budget-exhausted static assignment key",
      `headers[${
        Array(300).fill('""').concat(
          [..."Authorization"].map((character) => JSON.stringify(character)),
        ).join(" + ")
      }] = "Bearer packaged-secret";`,
    ],
    [
      "budget-exhausted static assignment value",
      `headers.Authorization = ${
        Array(300).fill('""').concat(
          [..."Bearer packaged-secret"].map((character) =>
            JSON.stringify(character)),
        ).join(" + ")
      };`,
    ],
    [
      "unsupported dynamic raw assignment key",
      'response["raw_" + dynamicName + "body"] = body;',
    ],
    [
      "short split Authorization assignment key",
      'headers["au" + dynamicName + "thorization"] = "Bearer packaged-secret";',
    ],
    [
      "gapped raw provider response assignment key",
      'target["raw_" + unknown + "provider_response"] = body;',
    ],
    [
      "short split Authorization assignment template",
      'headers[`au${dynamicName}thorization`] = "Bearer packaged-secret";',
    ],
    [
      "left-associated short Authorization assignment",
      'headers[(("a" + "u") + dynamicName) + "thorization"] = "Bearer packaged-secret";',
    ],
    [
      "right-associated raw provider assignment",
      'target["raw_" + (unknown + "provider_response")] = body;',
    ],
    [
      "minimal raw provider response boundary fragments",
      'target["r" + unknown + "e"] = body;',
    ],
  ])("rejects packaged member assignment with %s", (_name, source) => {
    expect(() => assertNoProviderTestMaterial(
      "out/main/index.js",
      Buffer.from(source),
    )).toThrow(/provider|credential|authorization|ambiguous/iu);
  });

  it("allows production provider runtime code without secret values", () => {
    const packagedSource = [
      'import { ProviderHttpTransport } from "@onepix/provider-adapters/node";',
      'const headerName = "authorization";',
      "headers.authorization = runtimeCredential;",
      "const MAX_PROVIDER_RESPONSE_BODY_BYTES = 8 * 1024 * 1024;",
      "const rawResponseKeyPattern = /raw(?:model|provider)?response/u;",
      "export { ProviderHttpTransport };",
    ].join("\n");

    expect(() => assertNoProviderTestMaterial(
      "out/main/index.js",
      Buffer.from(packagedSource),
    )).not.toThrow();
    expect(packagedSource).not.toMatch(
      /provider-fixture|ONEPIX_PROVIDER_CORE_FIXTURE|fixture-secret|raw_provider_response/u,
    );
  });
});
