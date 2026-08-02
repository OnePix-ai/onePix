import { readFile, readdir, stat } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createScanner, SyntaxKind, type Scanner } from "typescript/unstable/ast";
import { describe, expect, it } from "vitest";

const repositoryRoot = fileURLToPath(new URL("../../", import.meta.url));
const capabilitySpecifier =
  "@onepix/provider-adapters/node/utility-media-http-boundary";
const capabilityModule = join(
  repositoryRoot,
  "packages/provider-adapters/src/node/utility-media-http-boundary",
);
const plannedProductionConsumers = Object.freeze([
  "apps/desktop/src/utility/provider/direct-media-resources.ts",
]);
const allowedTestSeams = Object.freeze([
  "packages/provider-adapters/src/internal/provider-media-http-transport-test-seam.ts",
]);
const allowedConsumers = Object.freeze([
  ...plannedProductionConsumers,
  ...allowedTestSeams,
]);
const productionRoots = Object.freeze([
  "apps/desktop/src",
  "packages/provider-adapters/src",
]);

interface ScannedToken {
  readonly kind: SyntaxKind;
  readonly value: string;
}

describe("provider media capability import boundary", () => {
  it("fixes the only planned production consumer to the Task 6 Utility composition path", () => {
    expect(plannedProductionConsumers).toEqual([
      "apps/desktop/src/utility/provider/direct-media-resources.ts",
    ]);
    expect(allowedTestSeams).toEqual([
      "packages/provider-adapters/src/internal/provider-media-http-transport-test-seam.ts",
    ]);
  });

  it("rejects every current production import or re-export outside that exact path", async () => {
    const consumers: string[] = [];
    for (let rootIndex = 0; rootIndex < productionRoots.length; rootIndex += 1) {
      const sourceRoot = join(repositoryRoot, productionRoots[rootIndex]!);
      const files = await sourceFiles(sourceRoot);
      for (let fileIndex = 0; fileIndex < files.length; fileIndex += 1) {
        const path = files[fileIndex]!;
        const specifiers = importsFromSource(await readFile(path, "utf8"));
        for (let importIndex = 0; importIndex < specifiers.length; importIndex += 1) {
          if (isCapabilityImport(path, specifiers[importIndex]!)) {
            consumers.push(relative(repositoryRoot, path));
          }
        }
      }
    }

    consumers.sort();
    expect(unauthorizedConsumers(consumers)).toEqual([]);

    const plannedPath = join(repositoryRoot, plannedProductionConsumers[0]!);
    const task6Exists = await stat(plannedPath).then(
      () => true,
      () => false,
    );
    if (!task6Exists) expect(consumers).toEqual([]);
  });

  it("classifies provider and vendor consumers as violations", () => {
    expect(unauthorizedConsumers([
      plannedProductionConsumers[0]!,
      allowedTestSeams[0]!,
      "packages/provider-adapters/src/runninghub/adapter.ts",
    ])).toEqual(["packages/provider-adapters/src/runninghub/adapter.ts"]);
  });

  it("detects static, dynamic, type-only, and re-export capability references", () => {
    expect(importsFromSource(`
      import { createProviderMediaHttpBoundary } from "${capabilitySpecifier}";
      export type { ProviderMediaHttpBoundary } from "${capabilitySpecifier}";
      type Boundary = import("${capabilitySpecifier}").ProviderMediaHttpBoundary;
      const lazy = import("${capabilitySpecifier}");
    `)).toEqual([capabilitySpecifier]);
  });
});

async function sourceFiles(directory: string): Promise<readonly string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const nested = await Promise.all(entries.map(async (entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return entry.isFile() && /\.tsx?$/u.test(entry.name) ? [path] : [];
  }));
  return nested.flat();
}

function importsFromSource(source: string): readonly string[] {
  const imports = new Set<string>();
  const tokens = scanTokens(source);
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]!;
    if (
      (token.kind !== SyntaxKind.ImportKeyword && token.kind !== SyntaxKind.ExportKeyword) ||
      tokens[index - 1]?.kind === SyntaxKind.DotToken
    ) {
      continue;
    }
    const next = tokens[index + 1];
    const following = tokens[index + 2];
    if (token.kind === SyntaxKind.ImportKeyword && next?.kind === SyntaxKind.OpenParenToken) {
      if (following?.kind !== SyntaxKind.StringLiteral) {
        if (isMethodNamedImport(tokens, index + 1)) continue;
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
      if (current.kind === SyntaxKind.SemicolonToken) break;
      if (
        current.kind === SyntaxKind.FromKeyword &&
        tokens[cursor + 1]?.kind === SyntaxKind.StringLiteral
      ) {
        imports.add(tokens[cursor + 1]!.value);
        break;
      }
    }
  }
  return [...imports];
}

function scanTokens(source: string): readonly ScannedToken[] {
  const scanner: Scanner = createScanner(true, undefined, source);
  const tokens: ScannedToken[] = [];
  const expressionEndTokens = new Set<SyntaxKind>([
    SyntaxKind.CloseBraceToken,
    SyntaxKind.CloseBracketToken,
    SyntaxKind.CloseParenToken,
    SyntaxKind.Identifier,
    SyntaxKind.NumericLiteral,
    SyntaxKind.StringLiteral,
    SyntaxKind.ThisKeyword,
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
    if (kind === SyntaxKind.EndOfFile) return tokens;
    tokens.push({ kind, value: scanner.getTokenValue() });
    previous = kind;
  }
}

function isMethodNamedImport(tokens: readonly ScannedToken[], openParen: number): boolean {
  let depth = 0;
  for (let index = openParen; index < tokens.length; index += 1) {
    const kind = tokens[index]!.kind;
    if (kind === SyntaxKind.OpenParenToken) depth += 1;
    if (kind !== SyntaxKind.CloseParenToken) continue;
    depth -= 1;
    if (depth !== 0) continue;
    const next = tokens[index + 1]?.kind;
    return next === SyntaxKind.ColonToken || next === SyntaxKind.OpenBraceToken;
  }
  return false;
}

function isCapabilityImport(sourcePath: string, specifier: string): boolean {
  if (specifier === capabilitySpecifier) return true;
  if (!specifier.startsWith(".")) return false;
  return stripModuleExtension(resolve(dirname(sourcePath), specifier)) === capabilityModule;
}

function stripModuleExtension(path: string): string {
  return path.replace(/\.(?:js|mjs|cjs|ts|mts|cts)$/u, "");
}

function unauthorizedConsumers(consumers: readonly string[]): readonly string[] {
  return consumers.filter((path) => !allowedConsumers.includes(path));
}
