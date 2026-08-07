import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { parse } from "yaml";
import { describe, expect, it } from "vitest";

const repositoryRoot = resolve(import.meta.dirname, "../..");
const runtimePath = join(repositoryRoot, "scripts", "run-m5e-tests.runtime.mjs");

async function loadRuntime() {
  expect(existsSync(runtimePath)).toBe(true);
  if (!existsSync(runtimePath)) return undefined;
  return import(pathToFileURL(runtimePath).href) as Promise<{
    assertNoM5EProductionMaterial(path: string, bytes: Uint8Array): void;
    scanM5EProductionSources(root: string): Promise<string>;
  }>;
}

describe("M5E production and local-only boundaries", () => {
  it.each([
    ["apps/desktop/src/utility/index.ts", "process.env.DASHSCOPE_API_KEY", /secret|key/iu],
    ["apps/desktop/src/utility/index.ts", "A white square moves slowly", /prompt/iu],
    ["apps/desktop/src/utility/index.ts", "createTestOnlyProviderHttpGrant()", /test|grant/iu],
    ["apps/desktop/src/utility/index.ts", "process.env.ONEPIX_M4_FIXTURE_CAPABILITIES", /fixture/iu],
    ["apps/desktop/src/utility/index.ts", "const raw_response = body", /raw|response/iu],
    ["apps/desktop/src/utility/index.ts", "reference/python/runtime.py", /Python|reference/iu],
    ["apps/desktop/out/main.js", "scripts/run-m5e-gate.mjs", /M5E|gate|script/iu],
  ])("rejects forbidden release material in %s", async (path, source, message) => {
    const runtime = await loadRuntime();
    if (runtime === undefined) return;
    expect(() => runtime.assertNoM5EProductionMaterial(path, Buffer.from(source)))
      .toThrow(message);
  });

  it("scans only bounded production and package material", async () => {
    const runtime = await loadRuntime();
    if (runtime === undefined) return;
    const root = await mkdtemp(join(tmpdir(), "onepix-m5e-production-"));
    try {
      await mkdir(join(root, "apps", "desktop", "src"), { recursive: true });
      await mkdir(join(root, "packages", "provider-adapters", "src"), { recursive: true });
      await mkdir(join(root, "release"), { recursive: true });
      await writeFile(join(root, "apps", "desktop", "src", "main.ts"),
        "export const production = true;\n");
      await writeFile(join(root, "packages", "provider-adapters", "src", "adapter.ts"),
        "export const adapter = true;\n");
      await writeFile(join(root, "release", "main.js"),
        "exports.production = true;\n");
      await expect(runtime.scanM5EProductionSources(root)).resolves.toBe("pass");

      await writeFile(join(root, "release", "main.js"),
        "exports.prompt = 'A white square moves slowly';\n");
      await expect(runtime.scanM5EProductionSources(root)).rejects.toThrow(/prompt/iu);
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });

  it("keeps all M5E runner entrypoints local-only", async () => {
    const paths = [
      "scripts/m5e-audit.mjs",
      "scripts/m5e-audit.runtime.mjs",
      "scripts/run-m5e-check.runtime.mjs",
      "scripts/run-m5e-tests.runtime.mjs",
      "scripts/run-m5e-tests.mjs",
      "scripts/run-m5e-coverage.mjs",
      "scripts/run-m5e-repeat.mjs",
      "scripts/run-m5e-gate.mjs",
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
    expect(source).not.toContain("../Pixelle-Video/reference");
  });

  it("publishes the five exact local package commands", async () => {
    const manifest = JSON.parse(await readFile(join(repositoryRoot, "package.json"), "utf8"));
    expect(manifest.scripts).toMatchObject({
      "m5e:audit": "node scripts/m5e-audit.mjs",
      "m5e:gate": "node scripts/run-m5e-gate.mjs",
      "test:m5e": "node scripts/run-m5e-tests.mjs",
      "test:m5e:coverage": "node scripts/run-m5e-coverage.mjs",
      "test:m5e:repeat": "node scripts/run-m5e-repeat.mjs",
    });
  });

  it("documents the honest local and trusted M5E release contract", async () => {
    const documentation = await Promise.all([
      "README.md",
      "docs/migration/m5e-completion-audit.md",
    ].map(async (path) => ({
      path,
      source: await readFile(join(repositoryRoot, path), "utf8"),
    })));
    const requiredTerms = [
      "pnpm m5e:gate",
      "pnpm m5e:audit",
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

    const audit = documentation[1]?.source ?? "";
    expect(audit).toContain("approve_paid_media_smoke");
    expect(audit).toContain("gh secret set DASHSCOPE_API_KEY");
    expect(audit).toContain("gh workflow run desktop-build.yml");
    expect(audit).toContain("gh attestation verify");
  });

  it("uploads no generated media from the trusted release lane", async () => {
    const workflow = parse(await readFile(
      join(repositoryRoot, ".github", "workflows", "desktop-build.yml"),
      "utf8",
    )) as {
      jobs: Record<string, {
        steps?: Array<{ name?: string; with?: Record<string, unknown> }>;
      }>;
    };
    const media = workflow.jobs["m5e-media-rc"];
    expect(media).toBeDefined();
    const upload = media?.steps?.find(({ name }) => name === "Upload M5E media evidence");
    expect(upload?.with?.path).toBe(
      "test-results/m5e/trusted/media-rc.json\n" +
      "test-results/m5e/trusted/m5e-media-subject.json\n",
    );
    expect(JSON.stringify(upload)).not.toMatch(/\.(?:mp4|mov|mkv|webm)|release\//iu);
  });
});
