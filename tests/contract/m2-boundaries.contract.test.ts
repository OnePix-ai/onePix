import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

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
const fileSystemOrProcess = /^(?:node:)?(?:child_process|fs)(?:\/|$)/u;

const boundaries: readonly PackageBoundary[] = [
  {
    allowedImports: new Set(["zod"]),
    forbidden: noForbiddenImports,
    path: "packages/domain",
  },
  {
    allowedImports: new Set(["@onepix/domain"]),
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
    allowedImports: new Set(["@onepix/application", "@onepix/domain", "node:crypto", "zod"]),
    forbidden: noForbiddenImports,
    path: "packages/pipelines",
  },
  {
    forbidden: [electron, providerOrAgentFramework, persistence, fileSystemOrProcess],
    path: "packages/agent-contracts",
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
  excludedDirectories?: ReadonlySet<string>,
): Promise<readonly string[]> {
  const imports = new Set<string>();
  const packageRoot = resolve(directory, "..");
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
      new URL(`${boundary.sourcePath ?? `${boundary.path}/src`}/`, root).pathname,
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
      new URL(`${boundary.sourcePath ?? `${boundary.path}/src`}/`, root).pathname,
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

describe("M2 import scanner", () => {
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

  it("rejects a relative import that escapes its package", async () => {
    const temporaryRoot = await mkdtemp(join(tmpdir(), "onepix-boundary-"));
    const packageRoot = join(temporaryRoot, "package");
    const sourceRoot = join(packageRoot, "src");
    const nestedRoot = join(sourceRoot, "nested");
    await mkdir(nestedRoot, { recursive: true });
    await writeFile(join(nestedRoot, "escape.ts"), 'import "../../../outside.js";\n', "utf8");

    try {
      await expect(importedModules(sourceRoot)).rejects.toThrow(
        "Relative import escapes package boundary",
      );
    } finally {
      await rm(temporaryRoot, { force: true, recursive: true });
    }
  });
});
