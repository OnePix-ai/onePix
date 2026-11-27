import { parse } from "@babel/parser";

export type TrackedElectronLauncher =
  | "exec-file"
  | "package-smoke"
  | "playwright";

interface EntrypointContract {
  importPath: string;
  profileInitializer?: string;
  startup: string;
}

interface EntrypointInspection {
  profileAppliedBeforeGuard: boolean;
  profileImport: boolean;
  readinessBeforeCreation: boolean;
  startupOnlyInReadyConsequent: boolean;
}

const startupCreationCalls = new Set([
  "createMainWindow",
  "createRenderWindowExecutor",
]);
const startupCreationConstructors = new Set([
  "BrowserWindow",
  "RenderWindowPool",
]);

export function electronViteChildArguments(
  script: string | undefined,
  command: "dev" | "preview",
): string[] | undefined {
  if (script === undefined) {
    return undefined;
  }
  const tokens = script.trim().split(/\s+/u);
  const separatorIndex = tokens.indexOf("--", 2);
  if (
    tokens[0] !== "electron-vite" ||
    tokens[1] !== command ||
    separatorIndex < 0
  ) {
    return undefined;
  }
  return tokens.slice(separatorIndex + 1);
}

export function inspectElectronColorProfileEntrypoint(
  source: string,
  contract: EntrypointContract,
): EntrypointInspection {
  const body = parseModule(source);
  const initializer = contract.profileInitializer === undefined
    ? body
    : functionStatements(body, contract.profileInitializer);
  const applicationIndex = initializer.findIndex(
    (statement) => profileApplicationBinding(statement) !== undefined,
  );
  const applicationBinding = profileApplicationBinding(initializer[applicationIndex]);
  const guardIndexes = initializer.flatMap((statement, index) =>
    isReadinessGuard(statement, applicationBinding) ? [index] : [],
  );
  const guardIndex =
    guardIndexes.length === 1 ? (guardIndexes[0] ?? -1) : -1;
  const guard = initializer[guardIndex];
  const statements = functionStatements(body, contract.startup);
  const readinessIndex = statements.findIndex(isAwaitedAppReadiness);
  const creationIndex = statements.findIndex(containsStartupCreation);
  const consequent = objectField(guard, "consequent");
  const alternate = objectField(guard, "alternate");

  return {
    profileAppliedBeforeGuard:
      applicationIndex >= 0 &&
      guardIndex >= 0 &&
      applicationIndex < guardIndex,
    profileImport: hasNamedImport(body, contract.importPath),
    readinessBeforeCreation:
      readinessIndex >= 0 &&
      creationIndex >= 0 &&
      readinessIndex < creationIndex,
    startupOnlyInReadyConsequent:
      guardIndex >= 0 &&
      (contract.profileInitializer === undefined ||
        countIdentifierCalls(body, contract.profileInitializer) === 1) &&
      countIdentifierCalls(consequent, contract.startup) === 1 &&
      countIdentifierCalls(alternate, contract.startup) === 0 &&
      countIdentifierCalls(body, contract.startup) === 1,
  };
}

export function trackedElectronLaunchArgumentArrays(
  source: string,
  launcher: TrackedElectronLauncher,
): Array<Array<string | null>> {
  const body = parseModule(source);
  const searchRoot =
    launcher === "package-smoke"
      ? body.find(
          (statement) =>
            nodeType(statement) === "FunctionDeclaration" &&
            identifierName(objectField(statement, "id")) ===
              "smokeUnpackedApplication",
        )
      : body;
  const argumentArrays: Array<Array<string | null>> = [];

  visitNodes(searchRoot, (node) => {
    if (nodeType(node) !== "CallExpression") {
      return;
    }
    const args =
      Array.isArray(objectField(node, "arguments"))
        ? objectField(node, "arguments") as unknown[]
        : [];
    const callee = objectField(node, "callee");
    let argumentArray: unknown;

    if (
      launcher === "playwright" &&
      nodeType(callee) === "MemberExpression" &&
      objectField(callee, "computed") === false &&
      identifierName(objectField(callee, "property")) === "launch" &&
      ["electron", "_electron"].includes(
        String(identifierName(objectField(callee, "object"))),
      )
    ) {
      argumentArray = objectProperty(args[0], "args");
    } else if (
      launcher === "exec-file" &&
      identifierName(callee) === "execFileAsync"
    ) {
      argumentArray = args[1];
    } else if (
      launcher === "package-smoke" &&
      identifierName(callee) === "spawn" &&
      identifierName(args[0]) === "executable"
    ) {
      argumentArray = args[1];
    }

    const values = staticArrayValues(argumentArray);
    if (values !== undefined) {
      argumentArrays.push(values);
    }
  });

  return argumentArrays;
}

function parseModule(source: string): unknown[] {
  return parse(source, {
    plugins: ["typescript", "jsx"],
    sourceType: "module",
  }).program.body;
}

function functionStatements(moduleBody: readonly unknown[], name: string): unknown[] {
  const declaration = moduleBody.find((statement) =>
    nodeType(statement) === "FunctionDeclaration" &&
    identifierName(objectField(statement, "id")) === name,
  );
  const statements = objectField(objectField(declaration, "body"), "body");
  return Array.isArray(statements) ? statements : [];
}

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

function profileApplicationBinding(statement: unknown): string | undefined {
  if (nodeType(statement) !== "VariableDeclaration") {
    return undefined;
  }
  const declarations = objectField(statement, "declarations");
  if (!Array.isArray(declarations) || declarations.length !== 1) {
    return undefined;
  }
  const declaration = declarations[0];
  const call = objectField(declaration, "init");
  const callArguments = objectField(call, "arguments");
  if (
    nodeType(call) !== "CallExpression" ||
    identifierName(objectField(call, "callee")) !==
      "applyDeterministicElectronColorProfile" ||
    !Array.isArray(callArguments) ||
    callArguments.length !== 2
  ) {
    return undefined;
  }
  const processArguments = callArguments[1];
  if (
    identifierName(callArguments[0]) !== "app" ||
    nodeType(processArguments) !== "MemberExpression" ||
    objectField(processArguments, "computed") !== false ||
    identifierName(objectField(processArguments, "object")) !== "process" ||
    identifierName(objectField(processArguments, "property")) !== "argv"
  ) {
    return undefined;
  }
  return identifierName(objectField(declaration, "id"));
}

function isReadinessGuard(
  statement: unknown,
  applicationBinding: string | undefined,
): boolean {
  return (
    applicationBinding !== undefined &&
    nodeType(statement) === "IfStatement" &&
    identifierName(objectField(statement, "test")) === applicationBinding
  );
}

function isAwaitedAppReadiness(statement: unknown): boolean {
  if (nodeType(statement) !== "ExpressionStatement") {
    return false;
  }
  const expression = objectField(statement, "expression");
  if (nodeType(expression) !== "AwaitExpression") {
    return false;
  }
  return isMemberCall(objectField(expression, "argument"), "app", "whenReady");
}

function containsStartupCreation(value: unknown): boolean {
  return containsNode(value, (node) => {
    if (
      nodeType(node) === "NewExpression" &&
      startupCreationConstructors.has(
        String(identifierName(objectField(node, "callee"))),
      )
    ) {
      return true;
    }
    if (nodeType(node) === "MemberExpression") {
      return (
        objectField(node, "computed") === false &&
        identifierName(objectField(node, "object")) === "session" &&
        identifierName(objectField(node, "property")) === "defaultSession"
      );
    }
    if (nodeType(node) !== "CallExpression") {
      return false;
    }
    if (
      startupCreationCalls.has(
        String(identifierName(objectField(node, "callee"))),
      )
    ) {
      return true;
    }
    return isMemberCall(node, "session", "fromPartition");
  });
}

function isMemberCall(
  value: unknown,
  owner: string,
  member: string,
): boolean {
  if (nodeType(value) !== "CallExpression") {
    return false;
  }
  const callee = objectField(value, "callee");
  return (
    nodeType(callee) === "MemberExpression" &&
    objectField(callee, "computed") === false &&
    identifierName(objectField(callee, "object")) === owner &&
    identifierName(objectField(callee, "property")) === member
  );
}

function objectProperty(value: unknown, name: string): unknown {
  if (nodeType(value) !== "ObjectExpression") {
    return undefined;
  }
  const properties = objectField(value, "properties");
  if (!Array.isArray(properties)) {
    return undefined;
  }
  const property = properties.find(
    (candidate) =>
      nodeType(candidate) === "ObjectProperty" &&
      identifierName(objectField(candidate, "key")) === name,
  );
  return objectField(property, "value");
}

function staticArrayValues(
  value: unknown,
): Array<string | null> | undefined {
  let array = value;
  if (nodeType(value) === "CallExpression") {
    const args = objectField(value, "arguments");
    if (
      identifierName(objectField(value, "callee")) !== "onePixElectronArgs" ||
      !Array.isArray(args) ||
      args.length !== 2
    ) {
      return undefined;
    }
    array = args[1];
  }
  if (nodeType(array) !== "ArrayExpression") {
    return undefined;
  }
  const elements = objectField(array, "elements");
  if (!Array.isArray(elements)) {
    return undefined;
  }
  return elements.map((element) =>
    nodeType(element) === "StringLiteral"
      ? String(objectField(element, "value"))
      : null
  );
}

function countIdentifierCalls(value: unknown, name: string): number {
  let count = 0;
  visitNodes(value, (node) => {
    if (
      nodeType(node) === "CallExpression" &&
      identifierName(objectField(node, "callee")) === name
    ) {
      count += 1;
    }
  });
  return count;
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

function identifierName(value: unknown): string | undefined {
  const name = objectField(value, "name");
  return nodeType(value) === "Identifier" && typeof name === "string"
    ? name
    : undefined;
}

function objectField(value: unknown, field: string): unknown {
  return value !== null && typeof value === "object"
    ? (value as Record<string, unknown>)[field]
    : undefined;
}
