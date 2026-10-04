import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { createScanner, SyntaxKind, type Scanner } from "typescript/unstable/ast";
import { describe, expect, it } from "vitest";

interface PackageBoundary {
  readonly allowedImports?: ReadonlySet<string>;
  readonly excludedSourceDirectories?: ReadonlySet<string>;
  readonly forbidden: readonly RegExp[];
  readonly path: string;
  readonly sourcePath?: string;
}

interface PackageManifest {
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly devDependencies?: Readonly<Record<string, string>>;
  readonly exports?: Readonly<Record<string, string>>;
  readonly peerDependencies?: Readonly<Record<string, string>>;
}

const root = new URL("../../", import.meta.url);
const noForbiddenImports: readonly RegExp[] = [];
const providerOrAgentFramework =
  /(?:^|[/@-])(?:ai|ai-sdk|anthropic|autogen|aws-sdk|bedrock|cohere|crewai|generative-ai|genai|google|groq|groq-sdk|huggingface|langchain|langgraph|llamaindex|mastra|mistral|ollama|openai|semantic-kernel)(?:$|[/@-])/iu;
const electron = /(?:^|[/@-])electron(?:$|[/@-])/iu;
const react = /(?:^|[/@-])react(?:$|[/@-])/iu;
const persistence =
  /(?:^|[/@-])(?:better-sqlite3|drizzle|level|persistence|prisma|redis|sequelize|sqlite|typeorm)(?:$|[/@-])/iu;
const fileSystemOrProcess = /^(?:node:)?(?:child_process|fs|process)(?:\/|$)/u;

const boundaries: readonly PackageBoundary[] = [
  {
    allowedImports: new Set(["zod"]),
    forbidden: noForbiddenImports,
    path: "packages/domain",
  },
  {
    allowedImports: new Set(["@onepix/domain", "zod"]),
    forbidden: noForbiddenImports,
    path: "packages/application",
  },
  {
    excludedSourceDirectories: new Set(["node"]),
    forbidden: [electron, react, providerOrAgentFramework, fileSystemOrProcess],
    path: "packages/resources",
    sourcePath: "packages/resources/src",
  },
  {
    forbidden: [electron, react, providerOrAgentFramework],
    path: "packages/resources",
    sourcePath: "packages/resources/src/node",
  },
  {
    excludedSourceDirectories: new Set(["node"]),
    forbidden: [electron, react, providerOrAgentFramework, fileSystemOrProcess],
    path: "packages/media",
    sourcePath: "packages/media/src",
  },
  {
    forbidden: [electron, react, providerOrAgentFramework],
    path: "packages/media",
    sourcePath: "packages/media/src/node",
  },
  {
    forbidden: [electron, react, providerOrAgentFramework, persistence, fileSystemOrProcess],
    path: "packages/model-ports",
    sourcePath: "packages/model-ports/src",
  },
  {
    allowedImports: new Set([
      "@onepix/application",
      "@onepix/domain",
      "@onepix/media",
      "@onepix/model-ports",
      "node:crypto",
      "zod",
    ]),
    forbidden: noForbiddenImports,
    path: "packages/pipelines",
  },
  {
    forbidden: [electron, providerOrAgentFramework, persistence, fileSystemOrProcess],
    path: "packages/agent-contracts",
  },
  {
    allowedImports: new Set([
      "@onepix/agent-contracts",
      "@onepix/model-ports",
      "@openai/agents",
      "zod",
    ]),
    forbidden: [electron, react, persistence, fileSystemOrProcess],
    path: "packages/agent-runtime",
  },
  {
    forbidden: [electron, react, providerOrAgentFramework, fileSystemOrProcess],
    path: "packages/tools",
  },
  {
    forbidden: [electron, react, providerOrAgentFramework, fileSystemOrProcess],
    path: "packages/skills",
  },
  {
    forbidden: [electron, react, providerOrAgentFramework, fileSystemOrProcess],
    path: "packages/memory",
  },
  {
    forbidden: [electron, react, providerOrAgentFramework, fileSystemOrProcess],
    path: "packages/retrieval",
  },
];

function packageName(specifier: string): string {
  if (specifier.startsWith("node:")) {
    return specifier;
  }
  const segments = specifier.split("/");
  return specifier.startsWith("@") ? segments.slice(0, 2).join("/") : segments[0]!;
}

async function sourceFiles(
  directory: string,
  excludedDirectories: ReadonlySet<string> = new Set(),
): Promise<readonly string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const nested = await Promise.all(
    entries.map(async (entry) => {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        return excludedDirectories.has(entry.name) ? [] : sourceFiles(path, excludedDirectories);
      }
      return entry.isFile() && /\.tsx?$/u.test(entry.name) ? [path] : [];
    }),
  );
  return nested.flat();
}

interface ScannedToken {
  readonly kind: SyntaxKind;
  readonly text: string;
  readonly value: string;
}

function scanTokens(source: string): readonly ScannedToken[] {
  const scanner: Scanner = createScanner(true, undefined, source);
  const tokens: ScannedToken[] = [];
  const expressionEndTokens = new Set<SyntaxKind>([
    SyntaxKind.BigIntLiteral,
    SyntaxKind.CloseBraceToken,
    SyntaxKind.CloseBracketToken,
    SyntaxKind.CloseParenToken,
    SyntaxKind.FalseKeyword,
    SyntaxKind.Identifier,
    SyntaxKind.MinusMinusToken,
    SyntaxKind.NoSubstitutionTemplateLiteral,
    SyntaxKind.NullKeyword,
    SyntaxKind.NumericLiteral,
    SyntaxKind.PlusPlusToken,
    SyntaxKind.PrivateIdentifier,
    SyntaxKind.StringLiteral,
    SyntaxKind.ThisKeyword,
    SyntaxKind.TrueKeyword,
  ]);
  let previous: SyntaxKind | undefined;
  for (;;) {
    let kind = scanner.scan();
    if (
      (kind === SyntaxKind.SlashToken || kind === SyntaxKind.SlashEqualsToken) &&
      (previous === undefined || !expressionEndTokens.has(previous))
    ) {
      kind = scanner.reScanSlashToken();
    }
    if (kind === SyntaxKind.EndOfFile) {
      break;
    }
    tokens.push({ kind, text: scanner.getTokenText(), value: scanner.getTokenValue() });
    previous = kind;
  }
  return tokens;
}

function importsFromSource(source: string): readonly string[] {
  const imports = new Set<string>();
  const tokens = scanTokens(source);
  for (const [index, token] of tokens.entries()) {
    if (token.kind !== SyntaxKind.ImportKeyword && token.kind !== SyntaxKind.ExportKeyword) {
      continue;
    }
    const next = tokens[index + 1];
    const following = tokens[index + 2];
    if (token.kind === SyntaxKind.ImportKeyword && next?.kind === SyntaxKind.OpenParenToken) {
      if (following?.kind !== SyntaxKind.StringLiteral) {
        throw new TypeError("Dynamic imports must use string literals");
      }
      imports.add(following.value);
      continue;
    }
    if (token.kind === SyntaxKind.ImportKeyword && next?.kind === SyntaxKind.StringLiteral) {
      imports.add(next.value);
      continue;
    }
    for (let cursor = index + 1; cursor < tokens.length; cursor += 1) {
      const current = tokens[cursor]!;
      if (current.kind === SyntaxKind.SemicolonToken) {
        break;
      }
      if (
        current.kind === SyntaxKind.FromKeyword &&
        tokens[cursor + 1]?.kind === SyntaxKind.StringLiteral
      ) {
        imports.add(tokens[cursor + 1]!.value);
        break;
      }
      if (
        token.kind === SyntaxKind.ImportKeyword &&
        current.text === "require" &&
        tokens[cursor + 1]?.kind === SyntaxKind.OpenParenToken &&
        tokens[cursor + 2]?.kind === SyntaxKind.StringLiteral
      ) {
        imports.add(tokens[cursor + 2]!.value);
        break;
      }
    }
  }
  return [...imports];
}

async function importedModules(
  directory: string,
  packageRoot: string,
  excludedDirectories?: ReadonlySet<string>,
): Promise<readonly string[]> {
  const imports = new Set<string>();
  for (const path of await sourceFiles(directory, excludedDirectories)) {
    for (const specifier of importsFromSource(await readFile(path, "utf8"))) {
      if (specifier.startsWith(".")) {
        const target = resolve(dirname(path), specifier);
        const displacement = relative(packageRoot, target);
        if (
          displacement === ".." ||
          displacement.startsWith(`..${sep}`) ||
          isAbsolute(displacement)
        ) {
          throw new TypeError(`Relative import escapes package boundary: ${specifier}`);
        }
        continue;
      }
      if (isAbsolute(specifier)) {
        throw new TypeError(`Absolute imports are not allowed: ${specifier}`);
      }
      imports.add(packageName(specifier));
    }
  }
  return [...imports].sort();
}

async function loadManifest(packagePath: string): Promise<PackageManifest> {
  return JSON.parse(await readFile(new URL(`${packagePath}/package.json`, root), "utf8")) as PackageManifest;
}

function declaredDependencies(manifest: PackageManifest): ReadonlySet<string> {
  return new Set([
    ...Object.keys(manifest.dependencies ?? {}),
    ...Object.keys(manifest.devDependencies ?? {}),
    ...Object.keys(manifest.peerDependencies ?? {}),
  ]);
}

describe.each(boundaries)("$path dependency boundaries", (boundary) => {
  it("accepts only permitted source imports, including type-only and dynamic imports", async () => {
    const imports = await importedModules(
      fileURLToPath(new URL(`${boundary.sourcePath ?? `${boundary.path}/src`}/`, root)),
      fileURLToPath(new URL(`${boundary.path}/`, root)),
      boundary.excludedSourceDirectories,
    );

    if (boundary.allowedImports !== undefined) {
      expect(imports.filter((specifier) => !boundary.allowedImports!.has(specifier))).toEqual([]);
    }
    expect(
      imports.filter((specifier) => boundary.forbidden.some((pattern) => pattern.test(specifier))),
    ).toEqual([]);
  });

  it("declares source dependencies and contains no forbidden manifest dependency", async () => {
    const imports = await importedModules(
      fileURLToPath(new URL(`${boundary.sourcePath ?? `${boundary.path}/src`}/`, root)),
      fileURLToPath(new URL(`${boundary.path}/`, root)),
      boundary.excludedSourceDirectories,
    );
    const manifest = await loadManifest(boundary.path);
    const declared = declaredDependencies(manifest);
    const thirdPartyImports = imports.filter((specifier) => !specifier.startsWith("node:"));

    expect(thirdPartyImports.filter((specifier) => !declared.has(specifier))).toEqual([]);
    if (boundary.allowedImports !== undefined) {
      expect([...declared].filter((specifier) => !boundary.allowedImports!.has(specifier))).toEqual([]);
    }
    if (boundaries.findIndex((candidate) => candidate.path === boundary.path) === boundaries.indexOf(boundary)) {
      expect(
        [...declared].filter((specifier) =>
          boundary.forbidden.some((pattern) => pattern.test(specifier)),
        ),
      ).toEqual([]);
    }
  });
});

describe("Deterministic core import scanner", () => {
  it("discovers static, dynamic, type-only, and re-export module specifiers", () => {
    expect(
      importsFromSource(`
        import type { DomainType } from "@onepix/domain";
        export { runtimeValue } from "runtime-package/subpath";
        const lazy = import("dynamic-package");
        type ImportedType = import("type-package").ImportedType;
      `),
    ).toEqual(["@onepix/domain", "runtime-package/subpath", "dynamic-package", "type-package"]);
  });

  it("fails closed for a non-literal dynamic import", () => {
    expect(() => importsFromSource("const adapter = import(providerName);")).toThrow(
      "Dynamic imports must use string literals",
    );
  });

  it("classifies representative Provider SDK and Agent framework packages", () => {
    const forbiddenPackages = [
      "@aws-sdk/client-bedrock-runtime",
      "@google/generative-ai",
      "@huggingface/inference",
      "ai",
      "groq-sdk",
      "langgraph",
      "ollama",
    ];

    expect(forbiddenPackages.filter((name) => !providerOrAgentFramework.test(name))).toEqual([]);
  });

  it("allows the Agent framework import only in the isolated runtime package", async () => {
    const packageEntries = await readdir(new URL("../../packages/", import.meta.url), {
      withFileTypes: true,
    });
    const agentFrameworkImportOwners: string[] = [];
    for (const entry of packageEntries) {
      if (!entry.isDirectory()) continue;
      const packagePath = `packages/${entry.name}`;
      let files: readonly string[];
      try {
        files = await sourceFiles(
          fileURLToPath(new URL(`../../${packagePath}/src/`, import.meta.url)),
        );
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
        throw error;
      }
      const imports = new Set<string>();
      for (const file of files) {
        for (const specifier of importsFromSource(await readFile(file, "utf8"))) {
          imports.add(packageName(specifier));
        }
      }
      if (imports.has("@openai/agents")) {
        agentFrameworkImportOwners.push(packagePath);
      }
    }

    expect(agentFrameworkImportOwners.sort()).toEqual(["packages/agent-runtime"]);
  });

  it("classifies process modules as browser-root forbidden imports", () => {
    expect(
      ["process", "node:process", "fs", "node:fs/promises", "child_process"].filter(
        (name) => !fileSystemOrProcess.test(name),
      ),
    ).toEqual([]);
  });

  it("classifies every supported filesystem module spelling as browser-root forbidden", () => {
    expect(
      [
        "fs",
        "fs/promises",
        "node:fs",
        "node:fs/promises",
      ].filter((name) => !fileSystemOrProcess.test(name)),
    ).toEqual([]);
  });

  it("@onepix/testing remains a root-only development dependency", async () => {
    const [rootManifest, desktopManifest] = await Promise.all([
      loadManifest("."),
      loadManifest("apps/desktop"),
    ]);
    expect(rootManifest.dependencies?.["@onepix/testing"]).toBeUndefined();
    expect(rootManifest.devDependencies?.["@onepix/testing"]).toBe("workspace:*");
    expect(desktopManifest.dependencies?.["@onepix/testing"]).toBeUndefined();
    expect(desktopManifest.devDependencies?.["@onepix/testing"]).toBeUndefined();
  });

  it("excludes Node adapters from browser-root scanning and scans them separately", async () => {
    const temporaryRoot = await mkdtemp(join(tmpdir(), "onepix-boundary-"));
    const packageRoot = join(temporaryRoot, "package");
    const sourceRoot = join(packageRoot, "src");
    const nodeRoot = join(sourceRoot, "node");
    await mkdir(nodeRoot, { recursive: true });
    await writeFile(join(sourceRoot, "index.ts"), "export const browserEntry = true;\n", "utf8");
    await writeFile(join(nodeRoot, "adapter.ts"), 'import "node:fs/promises";\n', "utf8");

    try {
      await expect(importedModules(sourceRoot, packageRoot, new Set(["node"]))).resolves.toEqual([]);
      await expect(importedModules(nodeRoot, packageRoot)).resolves.toEqual(["node:fs/promises"]);
    } finally {
      await rm(temporaryRoot, { force: true, recursive: true });
    }
  });

  it("accepts Node-subpath relative imports within the package boundary", async () => {
    const temporaryRoot = await mkdtemp(join(tmpdir(), "onepix-boundary-"));
    const packageRoot = join(temporaryRoot, "package");
    const nodeRoot = join(packageRoot, "src", "node");
    await mkdir(nodeRoot, { recursive: true });
    await writeFile(join(packageRoot, "shared.ts"), "export const shared = true;\n", "utf8");
    await writeFile(join(nodeRoot, "adapter.ts"), 'import "../../shared.js";\n', "utf8");

    try {
      await expect(importedModules(nodeRoot, packageRoot)).resolves.toEqual([]);
    } finally {
      await rm(temporaryRoot, { force: true, recursive: true });
    }
  });

  it("rejects a relative import that escapes its package", async () => {
    const temporaryRoot = await mkdtemp(join(tmpdir(), "onepix-boundary-"));
    const packageRoot = join(temporaryRoot, "package");
    const sourceRoot = join(packageRoot, "src");
    const nestedRoot = join(sourceRoot, "nested");
    await mkdir(nestedRoot, { recursive: true });
    await writeFile(join(nestedRoot, "escape.ts"), 'import "../../../outside.js";\n', "utf8");

    try {
      await expect(importedModules(sourceRoot, packageRoot)).rejects.toThrow(
        "Relative import escapes package boundary",
      );
    } finally {
      await rm(temporaryRoot, { force: true, recursive: true });
    }
  });

  it("exposes only the approved Media resources package entries and dependencies", async () => {
    const media = await loadManifest("packages/media");
    const resources = await loadManifest("packages/resources");
    const modelPorts = await loadManifest("packages/model-ports");

    expect(media.dependencies).toEqual({
      "@onepix/application": "workspace:*",
      "@onepix/domain": "workspace:*",
      pngjs: "7.0.0",
      zod: "4.4.3",
    });
    expect(media.exports).toEqual({ ".": "./src/index.ts", "./node": "./src/node/index.ts" });
    expect(resources.dependencies).toEqual({
      "@onepix/application": "workspace:*",
      parse5: "8.0.0",
      postcss: "8.5.6",
      "postcss-value-parser": "4.2.0",
      zod: "4.4.3",
    });
    expect(resources.exports).toEqual({
      ".": "./src/index.ts",
      "./node": "./src/node/index.ts",
    });
    expect(modelPorts.dependencies).toEqual({
      "@onepix/application": "workspace:*",
      "@onepix/domain": "workspace:*",
      zod: "4.4.3",
    });
    expect(modelPorts.exports).toEqual({
      ".": "./src/index.ts",
      "./provider-profile-id": "./src/provider/profile-id.ts",
    });
  });
});
