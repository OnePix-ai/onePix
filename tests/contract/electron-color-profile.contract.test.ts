import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { parse } from "@babel/parser";
import { describe, expect, it } from "vitest";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

const entrypoints = [
  {
    importPath: "./electron-color-profile.js",
    path: join(repositoryRoot, "apps/desktop/src/main/index.ts"),
    startup: "bootstrap",
  },
  {
    importPath: "../../../apps/desktop/src/main/electron-color-profile.js",
    path: join(
      repositoryRoot,
      "tests/visual/fixtures/template-visual-electron-main.ts",
    ),
    startup: "main",
  },
] as const;

const trackedElectronLaunchers = [
  {
    expectedArguments: 2,
    path: join(repositoryRoot, "tests/e2e/app-launch.electron.spec.ts"),
  },
  {
    expectedArguments: 1,
    path: join(repositoryRoot, "tests/e2e/quick-create.electron.spec.ts"),
  },
  {
    expectedArguments: 1,
    path: join(repositoryRoot, "tests/visual/templates.electron.spec.ts"),
  },
  {
    expectedArguments: 1,
    path: join(repositoryRoot, "scripts/verify-package.mjs"),
  },
] as const;

describe("Electron color-profile startup integration", () => {
  it.each(entrypoints)(
    "applies sRGB before $startup starts in $path",
    async ({ importPath, path, startup }) => {
      const source = await readFile(path, "utf8");
      const body = parse(source, {
        plugins: ["typescript"],
        sourceType: "module",
      }).program.body;

      expect(hasNamedImport(body, importPath)).toBe(true);

      const applicationIndex = body.findIndex(
        (statement) => profileApplicationBinding(statement) !== undefined,
      );
      const applicationBinding = profileApplicationBinding(
        body[applicationIndex],
      );
      const startupIndex = body.findIndex(
        (statement) => containsIdentifierCall(statement, startup),
      );
      const startupStatement = body[startupIndex];
      const startupDeclaration = body.find(
        (statement) =>
          nodeType(statement) === "FunctionDeclaration" &&
          identifierName(objectField(statement, "id")) === startup,
      );

      expect(applicationIndex, "top-level color-profile application").toBeGreaterThanOrEqual(0);
      expect(startupIndex, `top-level ${startup} invocation`).toBeGreaterThanOrEqual(0);
      expect(applicationIndex, "color profile must be fixed before startup").toBeLessThan(
        startupIndex,
      );
      expect(nodeType(startupStatement), "startup readiness guard").toBe(
        "IfStatement",
      );
      expect(
        identifierName(objectField(startupStatement, "test")),
        "startup must run only in the profiled process",
      ).toBe(applicationBinding);
      expect(
        containsMemberCall(startupDeclaration, "app", "whenReady"),
        `${startup} readiness boundary`,
      ).toBe(true);
    },
  );

  it.each(trackedElectronLaunchers)(
    "launches every tracked Electron process with sRGB in $path",
    async ({ expectedArguments, path }) => {
      const source = await readFile(path, "utf8");
      const ast = parse(source, {
        plugins: ["typescript", "jsx"],
        sourceType: "module",
      });

      expect(
        countStringLiteral(ast, "--force-color-profile=srgb"),
        "tracked Electron launch arguments",
      ).toBe(expectedArguments);
    },
  );
});

function hasNamedImport(
  body: readonly unknown[],
  importPath: string,
): boolean {
  return body.some((statement) => {
    if (
      nodeType(statement) !== "ImportDeclaration" ||
      objectField(objectField(statement, "source"), "value") !== importPath
    ) {
      return false;
    }
    const specifiers = objectField(statement, "specifiers");
    return (
      Array.isArray(specifiers) &&
      specifiers.some(
        (specifier) =>
          nodeType(specifier) === "ImportSpecifier" &&
          identifierName(objectField(specifier, "imported")) ===
            "applyDeterministicElectronColorProfile",
      )
    );
  });
}

function profileApplicationBinding(statement: unknown): unknown {
  if (nodeType(statement) !== "VariableDeclaration") {
    return undefined;
  }
  const declarations = objectField(statement, "declarations");
  if (!Array.isArray(declarations) || declarations.length !== 1) {
    return undefined;
  }
  const declaration = declarations[0];
  const call = objectField(declaration, "init");
  if (
    nodeType(call) !== "CallExpression" ||
    identifierName(objectField(call, "callee")) !==
      "applyDeterministicElectronColorProfile"
  ) {
    return undefined;
  }
  const argumentsValue = objectField(call, "arguments");
  if (!Array.isArray(argumentsValue) || argumentsValue.length !== 2) {
    return undefined;
  }
  const processArguments = argumentsValue[1];
  if (
    identifierName(argumentsValue[0]) !== "app" ||
    nodeType(processArguments) !== "MemberExpression" ||
    objectField(processArguments, "computed") !== false ||
    identifierName(objectField(processArguments, "object")) !== "process" ||
    identifierName(objectField(processArguments, "property")) !== "argv"
  ) {
    return undefined;
  }
  return identifierName(objectField(declaration, "id"));
}

function containsIdentifierCall(value: unknown, name: string): boolean {
  return containsNode(value, (node) =>
    nodeType(node) === "CallExpression" &&
    identifierName(objectField(node, "callee")) === name
  );
}

function containsMemberCall(
  value: unknown,
  owner: string,
  member: string,
): boolean {
  return containsNode(value, (node) => {
    if (nodeType(node) !== "CallExpression") {
      return false;
    }
    const callee = objectField(node, "callee");
    return (
      nodeType(callee) === "MemberExpression" &&
      objectField(callee, "computed") === false &&
      identifierName(objectField(callee, "object")) === owner &&
      identifierName(objectField(callee, "property")) === member
    );
  });
}

function containsNode(
  value: unknown,
  predicate: (node: unknown) => boolean,
): boolean {
  if (predicate(value)) {
    return true;
  }
  if (Array.isArray(value)) {
    return value.some((entry) => containsNode(entry, predicate));
  }
  if (value === null || typeof value !== "object") {
    return false;
  }
  return Object.values(value).some((entry) => containsNode(entry, predicate));
}

function countStringLiteral(value: unknown, literal: string): number {
  let count = 0;
  visitNodes(value, (node) => {
    if (
      nodeType(node) === "StringLiteral" &&
      objectField(node, "value") === literal
    ) {
      count += 1;
    }
  });
  return count;
}

function visitNodes(value: unknown, visitor: (node: unknown) => void): void {
  visitor(value);
  if (Array.isArray(value)) {
    for (const entry of value) {
      visitNodes(entry, visitor);
    }
    return;
  }
  if (value === null || typeof value !== "object") {
    return;
  }
  for (const entry of Object.values(value)) {
    visitNodes(entry, visitor);
  }
}

function nodeType(value: unknown): unknown {
  return objectField(value, "type");
}

function identifierName(value: unknown): unknown {
  return nodeType(value) === "Identifier" ? objectField(value, "name") : undefined;
}

function objectField(value: unknown, field: string): unknown {
  return value !== null && typeof value === "object"
    ? (value as Record<string, unknown>)[field]
    : undefined;
}
