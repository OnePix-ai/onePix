import { realpathSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

import {
  isCallExpression,
  isExportDeclaration,
  isExternalModuleReference,
  isIdentifier,
  isImportDeclaration,
  isImportEqualsDeclaration,
  isImportExpression,
  isImportTypeNode,
  isLiteralTypeNode,
  isNoSubstitutionTemplateLiteral,
  isPropertyAccessExpression,
  isStringLiteral,
  ScriptKind,
  type Node,
  type SourceFile,
  type StringLiteralLikeNode,
} from "typescript/unstable/ast";
import { API, type Project, type Snapshot } from "typescript/unstable/sync";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const repositoryRoot = fileURLToPath(new URL("../../", import.meta.url));
const repositoryTsconfig = join(repositoryRoot, "tsconfig.json");
const capabilitySpecifier =
  "@onepix/provider-adapters/node/utility-media-http-boundary";
const capabilityFile = realpathSync(join(
  repositoryRoot,
  "packages/provider-adapters/src/node/utility-media-http-boundary.ts",
));
const plannedProductionConsumers = Object.freeze([
  "packages/node-engine/src/internal/utility/provider/direct-media-resources.ts",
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
  "packages/node-engine/src",
]);
const executableModuleExtensions = Object.freeze([
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
]);
const declarationModuleSuffixes = Object.freeze([".d.ts", ".d.mts", ".d.cts"]);

interface OpenCompilerProject {
  readonly api: API;
  readonly project: Project;
  readonly snapshot: Snapshot;
}

interface ModuleReference {
  readonly literal: StringLiteralLikeNode;
  readonly specifier: string;
}

interface SourceCompilerProject extends OpenCompilerProject {
  readonly root: string;
  readonly sourceFileNames: readonly string[];
  readonly temporaryRoot: string;
}

type FixtureProject = SourceCompilerProject;

let repositoryCompiler: SourceCompilerProject;
let fixtureCompiler: FixtureProject;
const resolutionIndexes = new Map<string, ReadonlyMap<string, readonly string[]>>();

beforeAll(async () => {
  repositoryCompiler = await createRepositoryProject();
  fixtureCompiler = await createFixtureProject();
  const repositorySources = productionSourceFiles(repositoryCompiler);
  resolutionIndexes.set(
    projectKey(repositoryCompiler.project),
    await buildResolutionIndex(
      repositoryCompiler.project,
      repositorySources,
      repositoryCompiler.root,
    ),
  );
  const fixtureSources = fixtureSourceFiles(fixtureCompiler).filter(
    (sourceFile) => !basename(sourceFile.fileName).startsWith("invalid-"),
  );
  resolutionIndexes.set(
    projectKey(fixtureCompiler.project),
    await buildResolutionIndex(
      fixtureCompiler.project,
      fixtureSources,
      dirname(fixtureCompiler.root),
    ),
  );
});

afterAll(async () => {
  resolutionIndexes.clear();
  closeCompilerProject(fixtureCompiler);
  closeCompilerProject(repositoryCompiler);
  if (fixtureCompiler !== undefined) {
    await rm(fixtureCompiler.temporaryRoot, { force: true, recursive: true });
  }
  if (repositoryCompiler !== undefined) {
    await rm(repositoryCompiler.temporaryRoot, { force: true, recursive: true });
  }
});

describe("provider media capability import boundary", () => {
  it("fixes the only planned production consumer to the shared Utility composition path", () => {
    expect(plannedProductionConsumers).toEqual([
      "packages/node-engine/src/internal/utility/provider/direct-media-resources.ts",
    ]);
    expect(allowedTestSeams).toEqual([
      "packages/provider-adapters/src/internal/provider-media-http-transport-test-seam.ts",
    ]);
  });

  it("discovers the actual node-engine defining consumer in the protected production source inventory", () => {
    const definingConsumer =
      "packages/node-engine/src/internal/utility/provider/direct-media-resources.ts";
    const sources = productionSourceFiles(repositoryCompiler);
    expect(sources.map((sourceFile) =>
      normalizePath(relative(repositoryRoot, realpathSync(sourceFile.fileName)))
    )).toContain(definingConsumer);
    expect(capabilityConsumers(repositoryCompiler.project, sources)).toContain(definingConsumer);
  });

  it("rejects every current production import or re-export outside that exact path", async () => {
    const consumers = capabilityConsumers(
      repositoryCompiler.project,
      productionSourceFiles(repositoryCompiler),
    );

    expect(unauthorizedConsumers(consumers)).toEqual([]);

    expect(consumers).toContain(plannedProductionConsumers[0]!);
    expect(consumers.filter((consumer) => !allowedTestSeams.includes(consumer)))
      .toEqual(plannedProductionConsumers);
  });

  it("keeps the production and test-seam allowlists exact", () => {
    expect(unauthorizedConsumers([
      plannedProductionConsumers[0]!,
      allowedTestSeams[0]!,
      "apps/desktop/src/utility/provider/direct-media-resources.ts",
      "packages/node-engine/src/internal/utility/provider/direct-media-resources.mts",
      "packages/node-engine/src/internal/utility/provider/nested/direct-media-resources.ts",
      "packages/node-engine/src/direct-media-resources.ts",
      "apps/desktop/src/utility/provider/direct-media-resources.mts",
      "packages/provider-adapters/src/internal/provider-media-http-transport-test-seam.cts",
      "packages/provider-adapters/src/runninghub/adapter.ts",
      "packages/provider-adapters/src/internal/nested/provider-media-http-transport-test-seam.ts",
    ])).toEqual([
      "apps/desktop/src/utility/provider/direct-media-resources.ts",
      "packages/node-engine/src/internal/utility/provider/direct-media-resources.mts",
      "packages/node-engine/src/internal/utility/provider/nested/direct-media-resources.ts",
      "packages/node-engine/src/direct-media-resources.ts",
      "apps/desktop/src/utility/provider/direct-media-resources.mts",
      "packages/provider-adapters/src/internal/provider-media-http-transport-test-seam.cts",
      "packages/provider-adapters/src/runninghub/adapter.ts",
      "packages/provider-adapters/src/internal/nested/provider-media-http-transport-test-seam.ts",
    ]);
  });

  it("discovers and rejects forbidden loaders in every executable module extension", () => {
    const protectedRoot = join(fixtureCompiler.root, "protected");
    const sourceFiles = fixtureSourceFiles(fixtureCompiler).filter((sourceFile) => {
      const realFile = tryRealpath(sourceFile.fileName);
      return realFile !== undefined && dirname(realFile) === protectedRoot;
    });
    const consumers = capabilityConsumers(fixtureCompiler.project, sourceFiles);

    expect({
      discovered: sourceFiles.map((sourceFile) =>
        normalizePath(relative(protectedRoot, sourceFile.fileName))
      ).sort(),
      rejected: consumers.map((consumer) => basename(consumer)).sort(),
    }).toEqual({
      discovered: [
        "forbidden.cjs",
        "forbidden.cts",
        "forbidden.js",
        "forbidden.jsx",
        "forbidden.mjs",
        "forbidden.mts",
        "forbidden.ts",
        "forbidden.tsx",
      ],
      rejected: [
        "forbidden.cjs",
        "forbidden.cts",
        "forbidden.js",
        "forbidden.jsx",
        "forbidden.mjs",
        "forbidden.mts",
        "forbidden.ts",
        "forbidden.tsx",
      ],
    });
    expect(unauthorizedConsumers(consumers)).toEqual(consumers);
  });

  it.each([
    ["build", "build/forbidden.cts"],
    ["coverage", "coverage/forbidden.cjs"],
    ["dist", "dist/forbidden.js"],
    ["node_modules", "node_modules/dependency/forbidden.ts"],
    ["out", "out/forbidden.mjs"],
    ["playwright-report", "playwright-report/forbidden.js"],
    ["release", "release/forbidden.jsx"],
    ["test-results", "test-results/forbidden.mts"],
  ] as const)(
    "discovers and rejects a forbidden boundary import in a nested %s directory",
    (_directoryName, relativeFileName) => {
      const sourcePath = join(fixtureCompiler.root, "protected", relativeFileName);

      expect(fixtureCompiler.sourceFileNames).toContain(sourcePath);
      const sourceFile = fixtureCompiler.project.program.getSourceFile(sourcePath);
      if (sourceFile === undefined) {
        throw new TypeError(`Fixture source is missing: ${relativeFileName}`);
      }
      const consumers = capabilityConsumers(fixtureCompiler.project, [sourceFile]);

      expect(consumers).toHaveLength(1);
      expect(unauthorizedConsumers(consumers)).toEqual(consumers);
    },
  );

  it("fails closed on a symlinked executable file beneath a protected root", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-media-symlink-file-"));
    const protectedRoot = join(root, "protected");
    const sourceTarget = join(root, "outside.ts");

    try {
      await mkdir(protectedRoot);
      await writeFile(sourceTarget, `import "${capabilitySpecifier}";\n`, "utf8");
      await symlink(sourceTarget, join(protectedRoot, "linked.ts"), "file");

      await expect(executableSourceFileNames([protectedRoot])).rejects.toThrow(TypeError);
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });

  it("fails closed on a symlinked directory beneath a protected root", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-media-symlink-directory-"));
    const protectedRoot = join(root, "protected");
    const sourceTarget = join(root, "outside");

    try {
      await mkdir(protectedRoot);
      await mkdir(sourceTarget);
      await writeFile(
        join(sourceTarget, "forbidden.ts"),
        `import "${capabilitySpecifier}";\n`,
        "utf8",
      );
      await symlink(sourceTarget, join(protectedRoot, "linked"), "dir");

      await expect(executableSourceFileNames([protectedRoot])).rejects.toThrow(TypeError);
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });

  it.each([
    ["forbidden.ts", ScriptKind.TS],
    ["forbidden.tsx", ScriptKind.TSX],
    ["forbidden.mts", ScriptKind.TS],
    ["forbidden.cts", ScriptKind.TS],
    ["forbidden.js", ScriptKind.JS],
    ["forbidden.jsx", ScriptKind.JSX],
    ["forbidden.mjs", ScriptKind.JS],
    ["forbidden.cjs", ScriptKind.JS],
  ])("parses and resolves a protected %s loader with its extension script kind", (
    fileName,
    expectedScriptKind,
  ) => {
    const sourceFile = fixtureCompiler.project.program.getSourceFile(
      join(fixtureCompiler.root, "protected", fileName),
    );
    expect(sourceFile?.scriptKind).toBe(expectedScriptKind);
    if (sourceFile === undefined) throw new TypeError(`Fixture source is missing: ${fileName}`);

    const references = moduleReferencesFromSource(sourceFile);
    expect(references).toHaveLength(1);
    expect(resolvedModuleFiles(fixtureCompiler.project, references[0]!)).toContain(
      capabilityFile,
    );
    expect(isCapabilityReference(fixtureCompiler.project, references[0]!)).toBe(true);
  });

  it.each([
    ["static import", "package-import.ts", 2],
    ["re-export", "package-reexport.ts", 1],
    ["import type node", "package-import-type.ts", 1],
    ["dynamic import", "package-dynamic.ts", 2],
    ["CommonJS require", "package-require.ts", 2],
    ["import equals require", "package-import-equals.ts", 1],
  ])("detects %s capability references", (_syntax, fileName, expectedCount) => {
    const references = fixtureReferences(fileName);

    expect(references).toHaveLength(expectedCount);
    expect(references.every((reference) =>
      isCapabilityReference(fixtureCompiler.project, reference)
    )).toBe(true);
  });

  it.each([
    ["relative path", "relative.ts"],
    ["tsconfig alias", "alias.ts"],
    ["relative CommonJS path", "relative-require.ts"],
    ["tsconfig CommonJS alias", "alias-require.ts"],
  ])("resolves a %s to the real capability module", (_syntax, fileName) => {
    const references = fixtureReferences(fileName);

    expect(references).toHaveLength(1);
    if (fileName.includes("require")) {
      const resolutionIndex = resolutionIndexes.get(projectKey(fixtureCompiler.project));
      expect([...resolutionIndex?.keys() ?? []]).toContain(referenceKey(references[0]!));
      expect(
        resolutionIndex?.get(referenceKey(references[0]!)),
      ).toContain(capabilityFile);
    }
    expect(resolvedModuleFiles(fixtureCompiler.project, references[0]!)).toContain(
      capabilityFile,
    );
    expect(isCapabilityReference(fixtureCompiler.project, references[0]!)).toBe(true);
  });

  it.each([
    ["dynamic import concatenation", "invalid-dynamic-concatenation.ts"],
    ["dynamic import interpolation", "invalid-dynamic-interpolation.ts"],
    ["dynamic import identifier", "invalid-dynamic-identifier.ts"],
    ["dynamic import conditional", "invalid-dynamic-conditional.ts"],
    ["dynamic import extra argument", "invalid-dynamic-extra-argument.ts"],
    ["require concatenation", "invalid-require-concatenation.ts"],
    ["module.require interpolation", "invalid-module-require-interpolation.ts"],
    ["require identifier", "invalid-require-identifier.ts"],
    ["require conditional", "invalid-require-conditional.ts"],
    ["module.require extra argument", "invalid-module-require-extra-argument.ts"],
    ["dynamic import concatenation in mts", "invalid-dynamic-concatenation.mts"],
    ["dynamic import interpolation in mjs", "invalid-dynamic-interpolation.mjs"],
    ["require conditional in cts", "invalid-require-conditional.cts"],
    ["module.require extra argument in cjs", "invalid-module-require-extra-argument.cjs"],
  ])("fails closed for %s", (_syntax, fileName) => {
    expect(() => fixtureReferences(fileName)).toThrow(TypeError);
  });

  it("does not mistake ordinary class methods named import for dynamic imports", () => {
    expect(fixtureReferences("ordinary-import-method.ts")).toEqual([]);
  });
});

function openCompilerProject(configPath: string): OpenCompilerProject {
  const api = new API({ cwd: repositoryRoot });
  try {
    const parsed = api.parseConfigFile(configPath);
    if (parsed.fileNames.length === 0) {
      throw new TypeError(`TypeScript project has no source files: ${configPath}`);
    }
    const snapshot = api.updateSnapshot({ openProjects: [configPath] });
    const project = snapshot.getProject(configPath) ?? snapshot.getProjects().find(
      (candidate) => realpathSync(candidate.configFileName) === realpathSync(configPath),
    );
    if (project === undefined) {
      snapshot.dispose();
      throw new TypeError(`TypeScript project could not be opened: ${configPath}`);
    }
    return { api, project, snapshot };
  } catch (error) {
    api.close();
    throw error;
  }
}

function closeCompilerProject(compiler: OpenCompilerProject | undefined): void {
  if (compiler === undefined) return;
  compiler.snapshot.dispose();
  compiler.api.close();
}

async function createRepositoryProject(): Promise<SourceCompilerProject> {
  const sourceRoots = productionRoots.map((root) => realpathSync(join(repositoryRoot, root)));
  const sourceFileNames = await executableSourceFileNames(sourceRoots);
  const temporaryRoot = realpathSync(
    await mkdtemp(join(tmpdir(), "onepix-media-repository-compiler-")),
  );
  const configPath = join(temporaryRoot, "tsconfig.json");

  try {
    await writeFile(configPath, JSON.stringify({
      compilerOptions: {
        allowJs: true,
        checkJs: false,
        noEmit: true,
      },
      extends: repositoryTsconfig,
      files: sourceFileNames,
      include: [],
    }), "utf8");
    return {
      ...openCompilerProject(configPath),
      root: repositoryRoot,
      sourceFileNames,
      temporaryRoot,
    };
  } catch (error) {
    await rm(temporaryRoot, { force: true, recursive: true });
    throw error;
  }
}

async function createFixtureProject(): Promise<FixtureProject> {
  const root = realpathSync(
    await mkdtemp(join(tmpdir(), "onepix-media-capability-boundary-")),
  );
  const sourceRoot = join(root, "sources");
  const fixtureTarget = join(root, "utility-media-http-boundary.ts");
  const targetFromFixture = "utility-media-http-boundary.ts";
  const relativeSpecifier = asModuleSpecifier(
    relative(sourceRoot, fixtureTarget).replace(/\.ts$/u, ""),
  );
  const protectedRelativeSpecifier = asModuleSpecifier(
    relative(join(sourceRoot, "protected"), fixtureTarget).replace(/\.ts$/u, ""),
  );
  const packagePrefix = capabilitySpecifier.slice(0, -"media-http-boundary".length);
  const sources = {
    "alias.ts": 'import type { ProviderMediaHttpBoundary } from "@fixture/utility-boundary";\n',
    "alias-require.ts": 'void require("@fixture/utility-boundary");\n',
    "invalid-dynamic-concatenation.ts":
      `void import("${packagePrefix}" + "media-http-boundary");\n`,
    "invalid-dynamic-concatenation.mts":
      `void import("${packagePrefix}" + "media-http-boundary");\n`,
    "invalid-dynamic-conditional.ts":
      `void import(enabled ? "${capabilitySpecifier}" : "node:path");\n`,
    "invalid-dynamic-extra-argument.ts":
      `void import("${capabilitySpecifier}", {});\n`,
    "invalid-dynamic-identifier.ts": "void import(specifier);\n",
    "invalid-dynamic-interpolation.ts":
      "void import(`@onepix/provider-adapters/node/utility-${suffix}`);\n",
    "invalid-dynamic-interpolation.mjs":
      "void import(`@onepix/provider-adapters/node/utility-${suffix}`);\n",
    "invalid-module-require-extra-argument.cjs":
      `void module.require("${capabilitySpecifier}", {});\n`,
    "invalid-module-require-extra-argument.ts":
      `void module.require("${capabilitySpecifier}", {});\n`,
    "invalid-module-require-interpolation.ts":
      "void module.require(`@onepix/provider-adapters/node/utility-${suffix}`);\n",
    "invalid-require-concatenation.ts":
      `void require("${packagePrefix}" + "media-http-boundary");\n`,
    "invalid-require-conditional.ts":
      `void require(enabled ? "${capabilitySpecifier}" : "node:path");\n`,
    "invalid-require-conditional.cts":
      `void require(enabled ? "${capabilitySpecifier}" : "node:path");\n`,
    "invalid-require-identifier.ts": "void require(specifier);\n",
    "ordinary-import-method.ts": `
      class Loader {
        import(value: string) { return value; }
      }
      new Loader().import("${capabilitySpecifier}");
    `,
    "package-dynamic.ts":
      `void import("${capabilitySpecifier}");\nvoid import(\`${capabilitySpecifier}\`);\n`,
    "package-import-equals.ts":
      `import boundary = require("${capabilitySpecifier}");\nvoid boundary;\n`,
    "package-import-type.ts":
      `type Boundary = import("${capabilitySpecifier}").ProviderMediaHttpBoundary;\n`,
    "package-import.ts": `
      import "${capabilitySpecifier}";
      import type { ProviderMediaHttpBoundary } from "${capabilitySpecifier}";
    `,
    "package-reexport.ts":
      `export type { ProviderMediaHttpBoundary } from "${capabilitySpecifier}";\n`,
    "package-require.ts":
      `void require("${capabilitySpecifier}");\nvoid module.require(\`${capabilitySpecifier}\`);\n`,
    "protected/build/forbidden.cts": `void require("${capabilitySpecifier}");\n`,
    "protected/coverage/forbidden.cjs": `void require("${capabilitySpecifier}");\n`,
    "protected/declared.d.cts":
      `export type { ProviderMediaHttpBoundary } from "${capabilitySpecifier}";\n`,
    "protected/declared.d.mts":
      `export type { ProviderMediaHttpBoundary } from "${capabilitySpecifier}";\n`,
    "protected/declared.d.ts":
      `export type { ProviderMediaHttpBoundary } from "${capabilitySpecifier}";\n`,
    "protected/dist/forbidden.js": `import "${capabilitySpecifier}";\n`,
    "protected/forbidden.cjs": `void module.require("${protectedRelativeSpecifier}");\n`,
    "protected/forbidden.cts": `void require("${protectedRelativeSpecifier}");\n`,
    "protected/forbidden.js": `import "${protectedRelativeSpecifier}";\n`,
    "protected/forbidden.js.map": "{}\n",
    "protected/forbidden.jsx": `export * from "${protectedRelativeSpecifier}";\n`,
    "protected/forbidden.mjs": `void import("${protectedRelativeSpecifier}");\n`,
    "protected/forbidden.mts": `void import("${protectedRelativeSpecifier}");\n`,
    "protected/forbidden.ts": `import "${protectedRelativeSpecifier}";\n`,
    "protected/forbidden.tsx": `export * from "${protectedRelativeSpecifier}";\n`,
    "protected/node_modules/dependency/forbidden.ts":
      `import "${capabilitySpecifier}";\n`,
    "protected/out/forbidden.mjs": `import "${capabilitySpecifier}";\n`,
    "protected/playwright-report/forbidden.js": `import "${capabilitySpecifier}";\n`,
    "protected/release/forbidden.jsx": `import "${capabilitySpecifier}";\n`,
    "protected/test-results/forbidden.mts": `import "${capabilitySpecifier}";\n`,
    "relative.ts":
      `import type { ProviderMediaHttpBoundary } from "${relativeSpecifier}";\n`,
    "relative-require.ts": `void require("${relativeSpecifier}");\n`,
  } as const;
  const configPath = join(root, "tsconfig.json");

  try {
    await mkdir(sourceRoot);
    await symlink(capabilityFile, fixtureTarget, "file");
    for (const [fileName, source] of Object.entries(sources)) {
      const sourcePath = join(sourceRoot, fileName);
      await mkdir(dirname(sourcePath), { recursive: true });
      await writeFile(sourcePath, source, "utf8");
    }
    const sourceFileNames = await executableSourceFileNames([sourceRoot]);
    await writeFile(configPath, JSON.stringify({
      compilerOptions: {
        baseUrl: ".",
        allowJs: true,
        checkJs: false,
        module: "ESNext",
        moduleResolution: "Bundler",
        noEmit: true,
        paths: {
          "@fixture/utility-boundary": [targetFromFixture],
        },
        skipLibCheck: true,
        strict: true,
        target: "ES2024",
        types: [],
      },
      files: sourceFileNames,
      include: [],
    }), "utf8");
    return {
      ...openCompilerProject(configPath),
      root: sourceRoot,
      sourceFileNames,
      temporaryRoot: root,
    };
  } catch (error) {
    await rm(root, { force: true, recursive: true });
    throw error;
  }
}

function fixtureReferences(fileName: string): readonly ModuleReference[] {
  const path = join(fixtureCompiler.root, fileName);
  const sourceFile = fixtureCompiler.project.program.getSourceFile(path);
  if (sourceFile === undefined) throw new TypeError(`Fixture source is missing: ${fileName}`);
  return moduleReferencesFromSource(sourceFile);
}

function fixtureSourceFiles(compiler: FixtureProject): readonly SourceFile[] {
  return compilerSourceFiles(compiler);
}

function productionSourceFiles(compiler: SourceCompilerProject): readonly SourceFile[] {
  return compilerSourceFiles(compiler);
}

function compilerSourceFiles(compiler: SourceCompilerProject): readonly SourceFile[] {
  return compiler.sourceFileNames.map((fileName) => {
    const sourceFile = compiler.project.program.getSourceFile(fileName);
    if (sourceFile === undefined) {
      throw new TypeError(`Compiler source is missing: ${fileName}`);
    }
    const expectedScriptKind = scriptKindForModule(fileName);
    if (sourceFile.scriptKind !== expectedScriptKind) {
      throw new TypeError(`Compiler source has the wrong script kind: ${fileName}`);
    }
    return sourceFile;
  });
}

async function executableSourceFileNames(
  roots: readonly string[],
): Promise<readonly string[]> {
  const nested = await Promise.all(roots.map(executableSourceFilesInDirectory));
  return nested.flat().sort();
}

async function executableSourceFilesInDirectory(
  directory: string,
): Promise<readonly string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const nested = await Promise.all(entries.map(async (entry) => {
    const path = join(directory, entry.name);
    if (entry.isSymbolicLink()) {
      throw new TypeError(`Protected source tree contains a symbolic link: ${path}`);
    }
    if (entry.isDirectory()) {
      return executableSourceFilesInDirectory(path);
    }
    if (entry.isFile()) {
      return moduleExtension(path) !== undefined ? [path] : [];
    }
    throw new TypeError(`Protected source tree contains an unsupported entry: ${path}`);
  }));
  return nested.flat();
}

function moduleExtension(fileName: string): string | undefined {
  if (declarationModuleSuffixes.some((suffix) => fileName.endsWith(suffix))) {
    return undefined;
  }
  return executableModuleExtensions.find((extension) => fileName.endsWith(extension));
}

function scriptKindForModule(fileName: string): ScriptKind {
  switch (moduleExtension(fileName)) {
    case ".ts":
    case ".mts":
    case ".cts":
      return ScriptKind.TS;
    case ".tsx":
      return ScriptKind.TSX;
    case ".js":
    case ".mjs":
    case ".cjs":
      return ScriptKind.JS;
    case ".jsx":
      return ScriptKind.JSX;
    default:
      throw new TypeError(`Unsupported compiler source extension: ${fileName}`);
  }
}

function capabilityConsumers(
  project: Project,
  sourceFiles: readonly SourceFile[],
): readonly string[] {
  const consumers = new Set<string>();
  for (let fileIndex = 0; fileIndex < sourceFiles.length; fileIndex += 1) {
    const sourceFile = sourceFiles[fileIndex]!;
    const references = moduleReferencesFromSource(sourceFile);
    for (let referenceIndex = 0; referenceIndex < references.length; referenceIndex += 1) {
      if (isCapabilityReference(project, references[referenceIndex]!)) {
        consumers.add(normalizePath(relative(repositoryRoot, realpathSync(sourceFile.fileName))));
      }
    }
  }
  return [...consumers].sort();
}

function moduleReferencesFromSource(sourceFile: SourceFile): readonly ModuleReference[] {
  const references: ModuleReference[] = [];
  const visit = (node: Node): void => {
    if (isImportDeclaration(node)) {
      references.push(moduleReference(node.moduleSpecifier, sourceFile, "static import"));
    } else if (isExportDeclaration(node) && node.moduleSpecifier !== undefined) {
      references.push(moduleReference(node.moduleSpecifier, sourceFile, "export from"));
    } else if (
      isImportEqualsDeclaration(node) &&
      isExternalModuleReference(node.moduleReference)
    ) {
      references.push(moduleReference(
        node.moduleReference.expression,
        sourceFile,
        "import equals require",
      ));
    } else if (isImportTypeNode(node)) {
      if (!isLiteralTypeNode(node.argument)) {
        throw invalidModuleArgument(sourceFile, "import type");
      }
      references.push(moduleReference(node.argument.literal, sourceFile, "import type"));
    } else if (isCallExpression(node) && isImportExpression(node.expression)) {
      references.push(callModuleReference(node.arguments, sourceFile, "dynamic import"));
    } else if (isCallExpression(node) && isCommonJsRequire(node.expression)) {
      references.push(callModuleReference(node.arguments, sourceFile, "CommonJS require"));
    }
    node.forEachChild(visit);
  };
  visit(sourceFile);
  return references;
}

function callModuleReference(
  argumentsList: readonly Node[],
  sourceFile: SourceFile,
  syntax: string,
): ModuleReference {
  if (argumentsList.length !== 1) throw invalidModuleArgument(sourceFile, syntax);
  return moduleReference(argumentsList[0]!, sourceFile, syntax);
}

function moduleReference(
  node: Node,
  sourceFile: SourceFile,
  syntax: string,
): ModuleReference {
  if (!isStringLiteral(node) && !isNoSubstitutionTemplateLiteral(node)) {
    throw invalidModuleArgument(sourceFile, syntax);
  }
  return Object.freeze({ literal: node, specifier: node.text });
}

function invalidModuleArgument(sourceFile: SourceFile, syntax: string): TypeError {
  return new TypeError(
    `${normalizePath(relative(repositoryRoot, sourceFile.fileName))}: ` +
    `${syntax} must use exactly one string literal or no-substitution template`,
  );
}

function isCommonJsRequire(node: Node): boolean {
  if (isIdentifier(node)) return node.text === "require";
  return isPropertyAccessExpression(node) &&
    isIdentifier(node.expression) &&
    node.expression.text === "module" &&
    isIdentifier(node.name) &&
    node.name.text === "require";
}

function isCapabilityReference(project: Project, reference: ModuleReference): boolean {
  const resolved = resolvedModuleFiles(project, reference);
  return resolved.includes(capabilityFile) || reference.specifier === capabilitySpecifier;
}

function resolvedModuleFiles(
  project: Project,
  reference: ModuleReference,
): readonly string[] {
  const files = new Set(directResolvedModuleFiles(project, reference));
  const indexed = resolutionIndexes.get(projectKey(project))?.get(referenceKey(reference)) ?? [];
  for (let fileIndex = 0; fileIndex < indexed.length; fileIndex += 1) {
    files.add(indexed[fileIndex]!);
  }
  return [...files];
}

function directResolvedModuleFiles(
  project: Project,
  reference: ModuleReference,
): readonly string[] {
  const symbol = project.checker.getSymbolAtLocation(reference.literal);
  if (symbol === undefined) return [];
  const files = new Set<string>();
  for (
    let declarationIndex = 0;
    declarationIndex < symbol.declarations.length;
    declarationIndex += 1
  ) {
    const declaration = symbol.declarations[declarationIndex]!.resolve(project);
    if (declaration === undefined) continue;
    const realFile = tryRealpath(declaration.getSourceFile().fileName);
    if (realFile !== undefined) files.add(realFile);
  }
  return [...files];
}

async function buildResolutionIndex(
  project: Project,
  sourceFiles: readonly SourceFile[],
  sourceRoot: string,
): Promise<ReadonlyMap<string, readonly string[]>> {
  const root = await mkdtemp(join(tmpdir(), "onepix-media-module-resolution-"));
  const probeRoot = join(root, "sources");
  const probes: Array<{
    readonly path: string;
    readonly references: readonly ModuleReference[];
  }> = [];
  let probeCompiler: OpenCompilerProject | undefined;

  try {
    await symlink(join(repositoryRoot, "node_modules"), join(root, "node_modules"), "dir");
    for (let sourceIndex = 0; sourceIndex < sourceFiles.length; sourceIndex += 1) {
      const sourceFile = sourceFiles[sourceIndex]!;
      const unresolved = moduleReferencesFromSource(sourceFile).filter(
        (reference) => directResolvedModuleFiles(project, reference).length === 0,
      );
      if (unresolved.length === 0) continue;
      const sourceRelative = relative(sourceRoot, sourceFile.fileName);
      if (
        sourceRelative === ".." ||
        sourceRelative.startsWith(`..${sep}`) ||
        isAbsolute(sourceRelative)
      ) {
        throw new TypeError(
          `Resolution probe source is outside its protected root: ${sourceRelative}`,
        );
      }
      const extension = moduleExtension(sourceRelative);
      if (extension === undefined) {
        throw new TypeError(`Resolution probe source extension is unsupported: ${sourceRelative}`);
      }
      const probePath = join(
        probeRoot,
        dirname(sourceRelative),
        `${basename(sourceRelative, extension)}.module-resolution-probe${extension}`,
      );
      await mkdir(dirname(probePath), { recursive: true });
      await writeFile(
        probePath,
        unresolved.map((reference) => `import ${JSON.stringify(reference.specifier)};`).join("\n"),
        "utf8",
      );
      probes.push({ path: probePath, references: unresolved });
    }

    if (probes.length === 0) return new Map();
    const configPath = join(root, "tsconfig.json");
    await writeFile(configPath, JSON.stringify({
      compilerOptions: {
        allowJs: true,
        checkJs: false,
        noEmit: true,
        rootDirs: [probeRoot, sourceRoot],
      },
      extends: project.configFileName,
      files: probes.map((probe) => probe.path),
      include: [],
    }), "utf8");
    probeCompiler = openCompilerProject(configPath);
    const index = new Map<string, readonly string[]>();
    for (let probeIndex = 0; probeIndex < probes.length; probeIndex += 1) {
      const probe = probes[probeIndex]!;
      const sourceFile = probeCompiler.project.program.getSourceFile(probe.path);
      if (sourceFile === undefined) {
        throw new TypeError(`TypeScript resolution probe is missing: ${probe.path}`);
      }
      if (sourceFile.scriptKind !== scriptKindForModule(probe.path)) {
        throw new TypeError(`TypeScript resolution probe has the wrong script kind: ${probe.path}`);
      }
      const imports = sourceFile.statements.filter(isImportDeclaration);
      if (imports.length !== probe.references.length) {
        throw new TypeError(`TypeScript resolution probe count mismatch: ${probe.path}`);
      }
      for (let importIndex = 0; importIndex < imports.length; importIndex += 1) {
        const probeReference = moduleReference(
          imports[importIndex]!.moduleSpecifier,
          sourceFile,
          "resolution probe import",
        );
        index.set(
          referenceKey(probe.references[importIndex]!),
          directResolvedModuleFiles(probeCompiler.project, probeReference),
        );
      }
    }
    return index;
  } finally {
    closeCompilerProject(probeCompiler);
    await rm(root, { force: true, recursive: true });
  }
}

function projectKey(project: Project): string {
  return realpathSync(project.configFileName);
}

function referenceKey(reference: ModuleReference): string {
  return [
    realpathSync(reference.literal.getSourceFile().fileName),
    reference.literal.getStart(),
    reference.literal.getEnd(),
  ].join(":");
}

function unauthorizedConsumers(consumers: readonly string[]): readonly string[] {
  return consumers.filter((path) => !allowedConsumers.includes(path));
}

function tryRealpath(path: string): string | undefined {
  try {
    return realpathSync(path);
  } catch {
    return undefined;
  }
}

function normalizePath(path: string): string {
  return path.split(sep).join("/");
}

function asModuleSpecifier(path: string): string {
  const normalized = normalizePath(path);
  return normalized.startsWith(".") ? normalized : `./${normalized}`;
}
