import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

import { describe, expect, it } from "vitest";

// @ts-expect-error Executable Node scripts intentionally have no declaration files.
import { assertNoProviderTestMaterial } from "../../scripts/verify-package.mjs";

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
