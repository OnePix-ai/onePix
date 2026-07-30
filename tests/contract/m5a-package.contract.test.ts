import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { describe, expect, it } from "vitest";

// @ts-expect-error Executable Node scripts intentionally have no declaration files.
import * as packageVerifierModule from "../../scripts/verify-package.mjs";
// @ts-ignore Executable Node scripts intentionally have no declaration files.
import { assertNoSensitiveProviderSource, M5A_PROVIDER_SOURCE_ALLOWLIST } from "../../scripts/m5a/sensitive-source-policy.mjs";

const {
  assertNoProviderTestMaterial,
  createM5APackageEvidenceRecord,
  parseM5APackageEvidenceRecord,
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

describe("M5A production package contract", () => {
  it("writes an exact candidate-bound package archive and inventory digest", async () => {
    const packageRoot = await mkdtemp(join(tmpdir(), "onepix-m5a-package-evidence-"));
    try {
      const archivePath = join(packageRoot, "app.asar");
      const companionPath = join(packageRoot, "context.txt");
      await Promise.all([
        writeFile(archivePath, "sealed archive\n", "utf8"),
        writeFile(companionPath, "package context\n", "utf8"),
      ]);
      const record = await createM5APackageEvidenceRecord({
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
      expect(parseM5APackageEvidenceRecord(record)).toEqual(record);
      expect(() => parseM5APackageEvidenceRecord({
        ...record,
        runtime_target: "linux-x64",
      })).toThrow("M5A package evidence record is invalid");
    } finally {
      await rm(packageRoot, { force: true, recursive: true });
    }
  });

  it("fixes the governed provider source allowlist", () => {
    expect(M5A_PROVIDER_SOURCE_ALLOWLIST).toEqual([
      "packages/provider-adapters/src/core/canonical-json.ts",
      "packages/provider-adapters/src/core/failure.ts",
      "packages/provider-adapters/src/core/index.ts",
      "packages/provider-adapters/src/core/operation.ts",
      "packages/provider-adapters/src/core/registry.ts",
      "packages/provider-adapters/src/core/semaphore.ts",
      "packages/provider-adapters/src/core/snapshot.ts",
      "packages/provider-adapters/src/http/contracts.ts",
      "packages/provider-adapters/src/http/endpoint-policy.ts",
      "packages/provider-adapters/src/http/index.ts",
      "packages/provider-adapters/src/index.ts",
      "packages/provider-adapters/src/internal/provider-http-redirect.ts",
      "packages/provider-adapters/src/internal/provider-http-transport-test-seam.ts",
      "packages/provider-adapters/src/internal/test-only-provider-http-grant.ts",
      "packages/provider-adapters/src/node/http-transport.ts",
      "packages/provider-adapters/src/node/index.ts",
      "packages/provider-adapters/src/openai-compatible/index.ts",
      "packages/provider-adapters/src/openai-compatible/registration.ts",
      "packages/provider-adapters/src/openai-compatible/schemas.ts",
      "packages/provider-adapters/src/openai-compatible/text-adapter.ts",
    ]);
  });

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
    const imported = await import(`${pathToFileURL(configUrl.pathname).href}?m5a=${Date.now()}`) as {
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
    ["fixture environment flag", 'process.env["ONEPIX_M5A_FIXTURE"];'],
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
      /provider-fixture|ONEPIX_M5A_FIXTURE|fixture-secret|raw_provider_response/u,
    );
  });
});
