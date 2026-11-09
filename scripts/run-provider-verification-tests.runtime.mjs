import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join, relative, resolve } from "node:path";

import { parse } from "@babel/parser";

import {
  createProviderCoreEvidenceStore,
  resetProviderCoreEvidenceRoot,
  writeProviderCoreEvidenceAtomic,
} from "./quality/provider-core/evidence-store.mjs";
import { acquireProviderCoreRepeatClaim } from "./quality/provider-core/repeat-claim.mjs";
import { canonicalJson, sha256 } from "./quality/provider-core/evidence-schema.mjs";
import {
  captureWorkflowProvidersRunnerSnapshot,
  createWorkflowProvidersRunnerContext,
  requireCleanWorkflowProvidersSnapshot,
  runWorkflowProvidersNodeCli,
} from "./quality/workflow-providers/runner.mjs";
import {
  assertNoSpeechProvidersProductionMaterial,
  assertNoSpeechProvidersSourceMaterial,
} from "./quality/speech-providers/package-policy.mjs";
import { scanSpeechProvidersProductionSources } from "./quality/speech-providers/audit.runtime.mjs";
import {
  PROVIDER_VERIFICATION_FIXTURE_REQUIREMENTS,
  PROVIDER_VERIFICATION_FIXTURE_TEST_FILES,
  createProviderVerificationFixtureMatrixRecord,
  parseProviderVerificationFixtureVitestReport,
} from "./quality/provider-verification/fixture-matrix.mjs";
import {
  PROVIDER_VERIFICATION_GATE_PHASES,
  PROVIDER_VERIFICATION_REPEAT_ATTEMPTS,
  createProviderVerificationAttemptRecord,
  createProviderVerificationAuditRecord,
  createProviderVerificationCoverageRecord,
  createProviderVerificationGateRecord,
  createProviderVerificationGenerationRecord,
  createProviderVerificationPhaseRecord,
  createProviderVerificationRepeatRecord,
} from "./quality/provider-verification/local-evidence.mjs";
import {
  PROVIDER_VERIFICATION_REPEAT_SAFE_RESULT_SHA256,
  PROVIDER_VERIFICATION_REPEAT_SCENARIOS,
  PROVIDER_VERIFICATION_REPEAT_TEST_FILES,
  PROVIDER_VERIFICATION_REPEAT_TEST_NAMES,
  parseProviderVerificationRepeatReport,
} from "./quality/provider-verification/repeat.mjs";
import {
  auditProviderVerification,
  validateProviderVerificationLocalEvidence,
} from "./quality/provider-verification/audit.runtime.mjs";
import {
  createProviderVerificationCheckEnvironment,
  validateProviderVerificationCheckPreflight,
} from "./run-provider-verification-check.runtime.mjs";
import { resolveProviderCorePackageBootstrapPolicy } from "./verify-package.mjs";

export const PROVIDER_VERIFICATION_PHASE_DEADLINE_MS = Object.freeze({
  check: 1_800_000,
  "provider-compatibility": 600_000,
  "provider-contracts": 60_000,
  "fixture-matrix": 600_000,
  coverage: 600_000,
  repeat: 900_000,
  // The selected files run serially: 1,170s of test allowances plus startup/cleanup.
  e2e: 1_800_000,
  "desktop-build": 300_000,
  "package-verification": 900_000,
  "native-smoke": 180_000,
  "production-scan": 120_000,
});

const maximumMachineReportBytes = 128 * 1_024 * 1_024;
const maximumProductionFileBytes = 16 * 1_024 * 1_024;
const reviewedAgentApiPath = "apps/desktop/src/preload/agent-api.ts";
const reviewedAgentApiSha256 =
  "d905fbff9f03b99fa1d55bac69bcdab3f8e920f05aae492b9fbea423030757b5";
const textExtensions = new Set([".cjs", ".js", ".json", ".mjs", ".py", ".ts"]);
const repeatNamePattern = PROVIDER_VERIFICATION_REPEAT_TEST_NAMES
  .map((name) => name.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"))
  .join("|");

export const PROVIDER_VERIFICATION_PROVIDER_COMPATIBILITY_TESTS = Object.freeze([
  "tests/contract/provider-legacy-compatibility.contract.test.ts",
  "packages/provider-adapters/test/dashscope-image.test.ts",
  "packages/provider-adapters/test/dashscope-video.test.ts",
  "packages/provider-adapters/test/dashscope-vision.test.ts",
  "packages/provider-adapters/test/kling-video.test.ts",
  "packages/provider-adapters/test/openai-compatible-text.test.ts",
  "packages/provider-adapters/test/openai-image.test.ts",
  "packages/provider-adapters/test/seedance-video.test.ts",
  "packages/provider-adapters/test/seedream-image.test.ts",
]);

function phaseBudget(phase, dependencies) {
  const clock = dependencies.phaseClock ?? Date.now;
  const durationMs = PROVIDER_VERIFICATION_PHASE_DEADLINE_MS[phase];
  const startedAt = clock();
  if (!Number.isSafeInteger(durationMs) || durationMs < 1 || !Number.isFinite(startedAt)) {
    throw new TypeError(`ProviderVerification ${phase} phase deadline is invalid`);
  }
  const deadlineAt = startedAt + durationMs;
  const remaining = () => {
    const value = Math.ceil(deadlineAt - clock());
    if (!Number.isSafeInteger(value) || value < 1) {
      throw new Error(`ProviderVerification ${phase} phase deadline exceeded`);
    }
    return value;
  };
  return Object.freeze({ remaining });
}

function childOutput(run) {
  return Buffer.concat([
    Buffer.isBuffer(run?.result?.stdout) ? run.result.stdout : Buffer.alloc(0),
    Buffer.isBuffer(run?.result?.stderr) ? run.result.stderr : Buffer.alloc(0),
  ]);
}

function combineRuns(runs) {
  return {
    externalConnections: runs.reduce(
      (total, run) => total + run.externalConnections,
      0,
    ),
    output: Buffer.concat(runs.map(childOutput)),
    paidOperations: 0,
  };
}

function parseMachineReport(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 2 || bytes.length > maximumMachineReportBytes) {
    throw new TypeError("ProviderVerification Vitest machine report is invalid");
  }
  try {
    const source = bytes.toString("utf8");
    if (!Buffer.from(source, "utf8").equals(bytes)) {
      throw new TypeError("ProviderVerification Vitest machine report is invalid");
    }
    const report = JSON.parse(source);
    if (
      report?.success !== true ||
      !Array.isArray(report.testResults) ||
      report.testResults.length < PROVIDER_VERIFICATION_FIXTURE_TEST_FILES.length ||
      report.testResults.length > 4_096
    ) throw new TypeError("ProviderVerification Vitest machine report is invalid");
    return report;
  } catch {
    throw new TypeError("ProviderVerification Vitest machine report is invalid");
  }
}

function selectedReportFile(value) {
  if (typeof value !== "string" || value.length < 1 || value.length > 4_096) {
    return null;
  }
  const normalized = value.replaceAll("\\", "/");
  const matches = PROVIDER_VERIFICATION_FIXTURE_TEST_FILES.filter((testFile) =>
    normalized === testFile || normalized.endsWith(`/${testFile}`)
  );
  return matches.length === 1 ? matches[0] : null;
}

export function validateProviderVerificationProviderContractReport(bytes) {
  const report = parseMachineReport(bytes);
  const selected = report.testResults.filter((result) =>
    selectedReportFile(result?.name) !== null
  );
  if (selected.length !== PROVIDER_VERIFICATION_FIXTURE_TEST_FILES.length) {
    throw new TypeError("ProviderVerification provider contract report is incomplete");
  }
  const parsed = parseProviderVerificationFixtureVitestReport(Buffer.from(JSON.stringify({
    success: true,
    testResults: selected,
  })));
  return Object.freeze({
    requirements: parsed.requirements,
    test_files: parsed.test_files,
    tests: parsed.tests,
  });
}

async function runNodeScript(context, script, args, options = {}) {
  return runWorkflowProvidersNodeCli(context, "node", "node", args, {
    ...options,
    nodeCliInvocation: () => ({
      args: [resolve(context.repositoryRoot, script), ...args],
      executable: context.nodeExecutable,
    }),
  });
}

function packageSmokeExecutable(context) {
  if (context.platform === "win32") {
    return join(context.repositoryRoot, "release", "win-unpacked", "onePix.exe");
  }
  return join(
    context.repositoryRoot,
    "release",
    context.architecture === "arm64" ? "mac-arm64" : "mac",
    "onePix.app",
    "Contents",
    "MacOS",
    "onePix",
  );
}

function packageBootstrapPolicy(context, args) {
  return resolveProviderCorePackageBootstrapPolicy(
    [
      context.nodeExecutable,
      resolve(context.repositoryRoot, "scripts", "verify-package.mjs"),
      ...args,
    ],
    context.platform,
    context.architecture,
  );
}

function developmentMediaRuntimeExecutables(context) {
  const directory = join(
    context.repositoryRoot,
    ".cache",
    "ffmpeg",
    `${context.platform}-${context.architecture}`,
  );
  const suffix = context.platform === "win32" ? ".exe" : "";
  return Object.freeze({
    [join(directory, `ffmpeg${suffix}`)]: "ffmpeg",
    [join(directory, `ffprobe${suffix}`)]: "ffprobe",
  });
}

function forbiddenProductionMessage(path, message) {
  throw new Error(`${path}: forbidden ProviderVerification ${message} material`);
}

function isReviewedAgentIpcEnvelope(path, bytes) {
  if (path !== reviewedAgentApiPath) return false;
  const sourceBytes = Buffer.from(bytes);
  if (
    createHash("sha256").update(sourceBytes).digest("hex") !==
      reviewedAgentApiSha256
  ) return false;
  const source = sourceBytes.toString("utf8");
  let ast;
  try {
    ast = parse(source, {
      plugins: ["typescript"],
      sourceType: "module",
    });
  } catch {
    return false;
  }
  let fileRawResponseMaterial = 0;
  walkAst(ast.program, (node) => {
    if (isRawResponseMaterial(node)) fileRawResponseMaterial += 1;
  });
  const ipcContractSpecifier = importedValueSpecifier(
    ast.program,
    "@onepix/contracts",
    "ipcContract",
  );
  if (
    ipcContractSpecifier === undefined ||
    !hasOnlyBinding(ast.program, "ipcContract", ipcContractSpecifier.local) ||
    hasRootMutation(ast.program, "ipcContract")
  ) return false;
  const createAgentApi = ast.program.body
    .find((node) =>
      node.type === "ExportNamedDeclaration" &&
      node.declaration?.type === "FunctionDeclaration" &&
      node.declaration.id?.name === "createAgentApi"
    )?.declaration;
  if (
    createAgentApi?.type !== "FunctionDeclaration" ||
    createAgentApi.params.length !== 1 ||
    !isIdentifier(createAgentApi.params[0], "port")
  ) return false;
  if (
    !hasOnlyBinding(createAgentApi, "port", createAgentApi.params[0]) ||
    hasRootMutation(createAgentApi.body, "port")
  ) return false;
  const invokeDeclaration = createAgentApi.body.body.find((node) =>
    node.type === "VariableDeclaration" &&
    node.kind === "const" &&
    node.declarations.length === 1 &&
    isIdentifier(node.declarations[0]?.id, "invoke")
  );
  const invoke = invokeDeclaration?.declarations[0]?.init;
  if (
    invoke?.type !== "ArrowFunctionExpression" ||
    invoke.async !== true ||
    invoke.params.length !== 2 ||
    !isIdentifier(invoke.params[0], "channel") ||
    !isIdentifier(invoke.params[1], "request") ||
    invoke.body.type !== "BlockStatement"
  ) return false;

  const statements = invoke.body.body;
  const rawIndex = statements.findIndex(isUnknownRawResponseDeclaration);
  if (
    rawIndex !== 2 ||
    statements.length !== 8 ||
    !isIpcRequestParse(statements[0]) ||
    !isFailureGuard(
      statements[1],
      (test) => isStaticMember(
        test,
        "success",
        (object) => isIdentifier(object, "parsedRequest"),
      ),
    ) ||
    !isPortInvokeAssignment(statements[rawIndex + 1]) ||
    !isIpcResponseParse(statements[rawIndex + 2]) ||
    !isFailureGuard(
      statements[rawIndex + 3],
      (test) => isStaticMember(
        test,
        "success",
        (object) => isIdentifier(object, "response"),
      ),
    ) ||
    !isFailureGuard(
      statements[rawIndex + 4],
      (test) => isStaticMember(
        test,
        "ok",
        (object) => isStaticMember(
          object,
          "data",
          (candidate) => isIdentifier(candidate, "response"),
        ),
      ),
    ) ||
    !isResponseValueReturn(statements[rawIndex + 5]) ||
    hasRootMutation(invoke.body, "response")
  ) return false;

  const subscribe = namedArrowFunction(createAgentApi.body, "subscribe");
  if (subscribe === undefined) return false;
  const subscribePort = reviewedAssignedPortUse(
    subscribe.body,
    "disposeNative",
    "subscribe",
    "CallExpression",
    (args) => args.length === 2 &&
      isStaticMember(
        args[0],
        "subscribe",
        (object) => isIdentifier(object, "agentIpcChannels"),
      ) &&
      isIdentifier(args[1], "receive"),
  );
  const teardownPort = reviewedAssignedPortUse(
    subscribe.body,
    "disposeTeardown",
    "onTeardown",
    "OptionalCallExpression",
    (args) => args.length === 1 && isIdentifier(args[0], "deactivate"),
  );
  if (subscribePort === undefined || teardownPort === undefined) return false;

  const requestIpcContract = ipcContractParseIdentifier(statements[0]);
  const invokePort = portInvokeIdentifier(statements[rawIndex + 1]);
  const responseIpcContract = ipcContractParseIdentifier(statements[rawIndex + 2]);
  if (
    requestIpcContract === undefined ||
    invokePort === undefined ||
    responseIpcContract === undefined ||
    !hasOnlyIdentifierNodes(ast.program, "ipcContract", new Set([
      ipcContractSpecifier.imported,
      ipcContractSpecifier.local,
      requestIpcContract,
      responseIpcContract,
    ])) ||
    !hasOnlyIdentifierNodes(ast.program, "port", new Set([
      createAgentApi.params[0],
      invokePort,
      subscribePort,
      teardownPort,
    ]))
  ) return false;

  let rawReferences = 0;
  walkAst(invoke.body, (node) => {
    if (isIdentifier(node, "rawResponse")) rawReferences += 1;
  });
  const returns = [];
  walkFunctionScope(invoke.body, (node) => {
    if (node.type === "ReturnStatement") returns.push(node.argument);
  });
  return fileRawResponseMaterial === 3 &&
    rawReferences === 3 &&
    returns.length === 1 &&
    isStaticMember(
      returns[0],
      "value",
      (object) => isStaticMember(
        object,
        "data",
        (candidate) => isIdentifier(candidate, "response"),
      ),
    );
}

function isUnknownRawResponseDeclaration(statement) {
  if (
    statement?.type !== "VariableDeclaration" ||
    statement.kind !== "let" ||
    statement.declarations.length !== 1
  ) return false;
  const declaration = statement.declarations[0];
  return declaration?.init === null &&
    isIdentifier(declaration?.id, "rawResponse") &&
    declaration.id.typeAnnotation?.type === "TSTypeAnnotation" &&
    declaration.id.typeAnnotation.typeAnnotation?.type === "TSUnknownKeyword";
}

function isIpcRequestParse(statement) {
  if (
    statement?.type !== "VariableDeclaration" ||
    statement.kind !== "const" ||
    statement.declarations.length !== 1
  ) return false;
  const declaration = statement.declarations[0];
  const call = declaration?.init;
  return isIdentifier(declaration?.id, "parsedRequest") &&
    call?.type === "CallExpression" &&
    isStaticMember(
      call.callee,
      "safeParse",
      (object) => isStaticMember(
        object,
        "request",
        (candidate) => isIndexedIpcContract(candidate),
      ),
    ) &&
    call.arguments.length === 1 &&
    isIdentifier(call.arguments[0], "request");
}

function isPortInvokeAssignment(statement) {
  if (
    statement?.type !== "TryStatement" ||
    statement.block.body.length !== 1 ||
    statement.handler?.body.body.length !== 1 ||
    statement.handler.body.body[0]?.type !== "ThrowStatement" ||
    statement.finalizer !== null
  ) return false;
  const expression = statement.block.body[0];
  if (
    expression?.type !== "ExpressionStatement" ||
    expression.expression.type !== "AssignmentExpression" ||
    expression.expression.operator !== "=" ||
    !isIdentifier(expression.expression.left, "rawResponse") ||
    expression.expression.right.type !== "AwaitExpression"
  ) return false;
  const call = expression.expression.right.argument;
  return call.type === "CallExpression" &&
    isStaticMember(
      call.callee,
      "invoke",
      (object) => isIdentifier(object, "port"),
    ) &&
    call.arguments.length === 2 &&
    isIdentifier(call.arguments[0], "channel") &&
    isStaticMember(
      call.arguments[1],
      "data",
      (object) => isIdentifier(object, "parsedRequest"),
    );
}

function isIpcResponseParse(statement) {
  if (
    statement?.type !== "VariableDeclaration" ||
    statement.kind !== "const" ||
    statement.declarations.length !== 1
  ) return false;
  const declaration = statement.declarations[0];
  const call = declaration?.init;
  return isIdentifier(declaration?.id, "response") &&
    call?.type === "CallExpression" &&
    isStaticMember(
      call.callee,
      "safeParse",
      (object) => isStaticMember(
        object,
        "response",
        (candidate) => isIndexedIpcContract(candidate),
      ),
    ) &&
    call.arguments.length === 1 &&
    isIdentifier(call.arguments[0], "rawResponse");
}

function isIndexedIpcContract(node) {
  return node?.type === "MemberExpression" &&
    node.computed === true &&
    isIdentifier(node.object, "ipcContract") &&
    isIdentifier(node.property, "channel");
}

function isFailureGuard(statement, testMatches) {
  if (
    statement?.type !== "IfStatement" ||
    statement.alternate !== null ||
    statement.test.type !== "UnaryExpression" ||
    statement.test.operator !== "!" ||
    !testMatches(statement.test.argument)
  ) return false;
  return statement.consequent.type === "ThrowStatement" ||
    (statement.consequent.type === "BlockStatement" &&
      statement.consequent.body.length === 1 &&
      statement.consequent.body[0]?.type === "ThrowStatement");
}

function isResponseValueReturn(statement) {
  return statement?.type === "ReturnStatement" &&
    isStaticMember(
      statement.argument,
      "value",
      (object) => isStaticMember(
        object,
        "data",
        (candidate) => isIdentifier(candidate, "response"),
      ),
    );
}

function ipcContractParseIdentifier(statement) {
  const node = statement?.declarations?.[0]?.init?.callee?.object?.object?.object;
  return isIdentifier(node, "ipcContract") ? node : undefined;
}

function portInvokeIdentifier(statement) {
  const node = statement?.block?.body?.[0]?.expression?.right?.argument?.callee?.object;
  return isIdentifier(node, "port") ? node : undefined;
}

function isIdentifier(node, name) {
  return node?.type === "Identifier" && node.name === name;
}

function isRawResponseMaterial(node) {
  const name = node?.type === "Identifier"
    ? node.name
    : node?.type === "StringLiteral"
      ? node.value
      : undefined;
  return typeof name === "string" && /^raw[_-]?response$/iu.test(name);
}

function importedValueSpecifier(program, source, name) {
  const matches = [];
  for (const statement of program.body) {
    if (
      statement.type !== "ImportDeclaration" ||
      statement.importKind === "type" ||
      statement.source.value !== source
    ) continue;
    for (const specifier of statement.specifiers) {
      if (
        specifier.type === "ImportSpecifier" &&
        specifier.importKind !== "type" &&
        isIdentifier(specifier.imported, name) &&
        isIdentifier(specifier.local, name)
      ) matches.push(specifier);
    }
  }
  return matches.length === 1 ? matches[0] : undefined;
}

function namedArrowFunction(body, name) {
  const matches = body.body
    .filter((statement) =>
      statement.type === "VariableDeclaration" &&
      statement.kind === "const" &&
      statement.declarations.length === 1 &&
      isIdentifier(statement.declarations[0]?.id, name) &&
      statement.declarations[0]?.init?.type === "ArrowFunctionExpression" &&
      statement.declarations[0].init.body.type === "BlockStatement"
    )
    .map((statement) => statement.declarations[0].init);
  return matches.length === 1 ? matches[0] : undefined;
}

function reviewedAssignedPortUse(
  root,
  target,
  method,
  callType,
  argumentsMatch,
) {
  const matches = [];
  walkAst(root, (node) => {
    if (
      node.type !== "AssignmentExpression" ||
      node.operator !== "=" ||
      !isIdentifier(node.left, target) ||
      node.right.type !== callType ||
      !isStaticMember(
        node.right.callee,
        method,
        (object) => isIdentifier(object, "port"),
      ) ||
      !argumentsMatch(node.right.arguments)
    ) return;
    matches.push(node.right.callee.object);
  });
  return matches.length === 1 ? matches[0] : undefined;
}

function hasOnlyIdentifierNodes(root, name, allowed) {
  const found = new Set();
  walkAst(root, (node) => {
    if (isIdentifier(node, name)) found.add(node);
  });
  return found.size === allowed.size &&
    [...found].every((node) => allowed.has(node));
}

function hasOnlyBinding(root, name, expected) {
  const bindings = [];
  walkAst(root, (node) => {
    if (node.type === "VariableDeclarator") {
      collectPatternBindings(node.id, name, bindings);
    } else if (
      [
        "ArrowFunctionExpression",
        "FunctionDeclaration",
        "FunctionExpression",
        "ObjectMethod",
      ].includes(node.type)
    ) {
      if (node.type !== "ArrowFunctionExpression") {
        collectPatternBindings(node.id, name, bindings);
      }
      for (const parameter of node.params) {
        collectPatternBindings(parameter, name, bindings);
      }
    } else if (node.type === "CatchClause") {
      collectPatternBindings(node.param, name, bindings);
    } else if (node.type === "ImportDeclaration") {
      for (const specifier of node.specifiers) {
        collectPatternBindings(specifier.local, name, bindings);
      }
    } else if (node.type === "ClassDeclaration") {
      collectPatternBindings(node.id, name, bindings);
    }
  });
  return bindings.length === 1 && bindings[0] === expected;
}

function collectPatternBindings(pattern, name, bindings) {
  if (pattern === null || pattern === undefined) return;
  if (isIdentifier(pattern, name)) {
    bindings.push(pattern);
    return;
  }
  if (pattern.type === "AssignmentPattern") {
    collectPatternBindings(pattern.left, name, bindings);
  } else if (pattern.type === "RestElement") {
    collectPatternBindings(pattern.argument, name, bindings);
  } else if (pattern.type === "ArrayPattern") {
    for (const element of pattern.elements) {
      collectPatternBindings(element, name, bindings);
    }
  } else if (pattern.type === "ObjectPattern") {
    for (const property of pattern.properties) {
      collectPatternBindings(
        property.type === "RestElement" ? property.argument : property.value,
        name,
        bindings,
      );
    }
  } else if (pattern.type === "TSParameterProperty") {
    collectPatternBindings(pattern.parameter, name, bindings);
  }
}

function hasRootMutation(root, name) {
  let mutated = false;
  walkAst(root, (node) => {
    if (
      (node.type === "AssignmentExpression" && isRootedAt(node.left, name)) ||
      (node.type === "UpdateExpression" && isRootedAt(node.argument, name)) ||
      (node.type === "UnaryExpression" &&
        node.operator === "delete" &&
        isRootedAt(node.argument, name)) ||
      (node.type === "CallExpression" &&
        isKnownMutator(node.callee) &&
        isRootedAt(node.arguments[0], name))
    ) mutated = true;
  });
  return mutated;
}

function isRootedAt(node, name) {
  if (isIdentifier(node, name)) return true;
  if (node?.type === "MemberExpression") return isRootedAt(node.object, name);
  if (
    [
      "ParenthesizedExpression",
      "TSAsExpression",
      "TSNonNullExpression",
      "TSTypeAssertion",
    ].includes(node?.type)
  ) return isRootedAt(node.expression, name);
  return false;
}

function isKnownMutator(callee) {
  return [
    ["Object", "assign"],
    ["Object", "defineProperties"],
    ["Object", "defineProperty"],
    ["Reflect", "defineProperty"],
    ["Reflect", "set"],
  ].some(([object, property]) =>
    isStaticMember(callee, property, (node) => isIdentifier(node, object))
  );
}

function isStaticMember(node, property, objectMatches) {
  return node?.type === "MemberExpression" &&
    node.computed === false &&
    isIdentifier(node.property, property) &&
    objectMatches(node.object);
}

function walkAst(root, visit) {
  const walk = (node) => {
    if (node === null || typeof node !== "object") return;
    visit(node);
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) {
        for (const child of value) walk(child);
      } else {
        walk(value);
      }
    }
  };
  walk(root);
}

function walkFunctionScope(root, visit) {
  const walk = (node) => {
    if (node === null || typeof node !== "object") return;
    if (
      node !== root &&
      [
        "ArrowFunctionExpression",
        "FunctionDeclaration",
        "FunctionExpression",
        "ObjectMethod",
      ].includes(node.type)
    ) return;
    visit(node);
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) {
        for (const child of value) walk(child);
      } else {
        walk(value);
      }
    }
  };
  walk(root);
}

function assertNoProviderVerificationMaterial(path, bytes, baseline) {
  const normalizedPath = String(path).replaceAll("\\", "/").replace(/^\/+/, "");
  const source = Buffer.from(bytes);
  if (source.length > maximumProductionFileBytes) {
    forbiddenProductionMessage(normalizedPath, "oversized");
  }
  baseline(normalizedPath, source);
  const text = source.toString("utf8");
  if (/DASHSCOPE_API_KEY|ONEPIX_RC_DASHSCOPE_API_KEY/iu.test(text)) {
    forbiddenProductionMessage(normalizedPath, "secret key");
  }
  if (/a white square moves slowly/iu.test(text)) {
    forbiddenProductionMessage(normalizedPath, "live prompt");
  }
  const reviewedGrantSource = normalizedPath.startsWith(
    "packages/provider-adapters/src/",
  );
  if (
    /createTestOnlyProviderHttpGrant|test-only-provider-http-grant/iu.test(text) &&
    !reviewedGrantSource
  ) {
    forbiddenProductionMessage(normalizedPath, "test grant");
  }
  const reviewedFixtureEntry =
    (text.match(/ONEPIX_STANDARD_PIPELINE_FIXTURE_CAPABILITIES/gu) ?? []).length === 1 &&
    (
      (normalizedPath === "apps/desktop/src/main/index.ts" &&
        /const\s+fixtureCapabilities\s*=\s*readUtilityFixtureCapabilitySetting\(\s*app\.isPackaged\s*\?\s*["']packaged["']\s*:\s*["']development["']\s*,\s*process\.env\.ONEPIX_STANDARD_PIPELINE_FIXTURE_CAPABILITIES\s*,?\s*\)/u.test(text)) ||
      (normalizedPath === "packages/node-engine/src/internal/utility/assembly.ts" &&
        /const\s+fixtureCapabilities\s*=\s*readUtilityFixtureCapabilitySetting\(\s*executionMode\s*,\s*process\.env\.ONEPIX_STANDARD_PIPELINE_FIXTURE_CAPABILITIES\s*,?\s*\)/u.test(text))
    );
  if (/ONEPIX_STANDARD_PIPELINE_FIXTURE_CAPABILITIES/iu.test(text) && !reviewedFixtureEntry) {
    forbiddenProductionMessage(normalizedPath, "fixture capability");
  }
  const rawResponseMaterial =
    /\b(?:const|let|var)\s+raw[_-]?response\b|\braw[_-]?response\s*[:=]/iu
      .test(text);
  if (
    (normalizedPath === reviewedAgentApiPath &&
      !isReviewedAgentIpcEnvelope(normalizedPath, source)) ||
    (normalizedPath !== reviewedAgentApiPath && rawResponseMaterial)
  ) {
    forbiddenProductionMessage(normalizedPath, "raw response");
  }
  if (/reference\/python|\.py(?:["'`]|$)/iu.test(text)) {
    forbiddenProductionMessage(normalizedPath, "Python reference");
  }
  if (
    /scripts\/(?:run|write)-provider-verification|scripts\/quality\/provider-verification/iu
      .test(text)
  ) {
    forbiddenProductionMessage(normalizedPath, "gate script");
  }
}

export function assertNoProviderVerificationProductionMaterial(path, bytes) {
  assertNoProviderVerificationMaterial(path, bytes, assertNoSpeechProvidersProductionMaterial);
}

export function assertNoProviderVerificationSourceMaterial(path, bytes) {
  assertNoProviderVerificationMaterial(path, bytes, assertNoSpeechProvidersSourceMaterial);
}

export async function scanProviderVerificationProductionSources(repositoryRoot) {
  const root = resolve(repositoryRoot);
  await scanSpeechProvidersProductionSources(root);
  for (const [directory, assertMaterial] of [
    [join(root, "apps", "desktop", "src"), assertNoProviderVerificationSourceMaterial],
    [join(root, "packages", "provider-adapters", "src"), assertNoProviderVerificationSourceMaterial],
    [join(root, "packages", "node-engine", "src"), assertNoProviderVerificationSourceMaterial],
  ]) {
    const store = await createProviderCoreEvidenceStore(directory, { trustedRoot: root });
    const files = await store.listRegularFilesBounded({
      maximumFiles: 16_384,
      maximumTotalBytes: 2 * 1_024 * 1_024 * 1_024,
    });
    for (const file of files) {
      if (!textExtensions.has(extname(file.relativePath).toLowerCase())) continue;
      const bytes = await store.readRegularBounded(
        file.relativePath,
        maximumProductionFileBytes,
      );
      assertMaterial(
        relative(root, join(directory, file.relativePath)).replaceAll("\\", "/"),
        bytes,
      );
    }
  }
  const releaseRoot = join(root, "release");
  let releaseMetadata;
  try {
    releaseMetadata = await lstat(releaseRoot);
  } catch (error) {
    if (error?.code === "ENOENT") return "pass";
    throw error;
  }
  if (releaseMetadata.isSymbolicLink() || !releaseMetadata.isDirectory()) {
    throw new Error("ProviderVerification release root is not an exact directory");
  }
  const entries = await readdir(releaseRoot, {
    recursive: true,
    withFileTypes: true,
  });
  if (entries.length > 16_384) {
    throw new Error("ProviderVerification release scan exceeds its file budget");
  }
  let totalBytes = 0;
  for (const entry of entries) {
    if (!entry.isFile() || !textExtensions.has(extname(entry.name).toLowerCase())) {
      continue;
    }
    const path = join(entry.parentPath, entry.name);
    const metadata = await lstat(path);
    if (!metadata.isFile() || metadata.nlink !== 1) {
      throw new Error("ProviderVerification release text material is not an exact regular file");
    }
    totalBytes += metadata.size;
    if (
      metadata.size > maximumProductionFileBytes ||
      totalBytes > 256 * 1_024 * 1_024
    ) throw new Error("ProviderVerification release scan exceeds its byte budget");
    assertNoProviderVerificationProductionMaterial(
      relative(root, path).replaceAll("\\", "/"),
      await readFile(path),
    );
  }
  return "pass";
}

export function validateProviderVerificationRepeatTests(tests) {
  if (!Array.isArray(tests) || tests.length !== PROVIDER_VERIFICATION_REPEAT_TEST_NAMES.length) {
    throw new Error("ProviderVerification repeat must pass all eleven exact scenarios once");
  }
  for (const [index, expected] of PROVIDER_VERIFICATION_REPEAT_TEST_NAMES.entries()) {
    if (
      tests[index]?.name !== expected ||
      tests[index]?.status !== "passed"
    ) throw new Error("ProviderVerification repeat must pass all eleven exact scenarios once");
  }
  return Object.freeze(tests.map((test) => Object.freeze({ ...test })));
}

export async function runProviderVerificationRepeatAttempt(attempt, context, dependencies = {}) {
  const temporaryRoot = await mkdtemp(join(tmpdir(), "onepix-provider-verification-repeat-"));
  const outputPath = join(temporaryRoot, "result.json");
  try {
    const audit = await runWorkflowProvidersNodeCli(context, "vitest", "vitest", [
      "run",
      ...PROVIDER_VERIFICATION_REPEAT_TEST_FILES,
      "--testNamePattern",
      repeatNamePattern,
      "--reporter=json",
      `--outputFile=${outputPath}`,
    ], {
      ...dependencies,
      mediaRuntimeExecutables: developmentMediaRuntimeExecutables(context),
      phase: `repeat-${String(attempt).padStart(2, "0")}`,
    });
    const report = await readFile(outputPath);
    return Object.freeze({
      externalConnections: audit.externalConnections,
      paidOperations: 0,
      report,
      safeResultSha256: PROVIDER_VERIFICATION_REPEAT_SAFE_RESULT_SHA256,
      tests: parseProviderVerificationRepeatReport(report),
    });
  } finally {
    await rm(temporaryRoot, { force: true, recursive: true });
  }
}

export async function runProviderVerificationCoverage(dependencies = {}) {
  const context = await createWorkflowProvidersRunnerContext(dependencies);
  const initial = requireCleanWorkflowProvidersSnapshot(
    await captureWorkflowProvidersRunnerSnapshot(context, dependencies),
  );
  const run = await runWorkflowProvidersNodeCli(context, "vitest", "vitest", [
    "run", "--config", "vitest.provider-verification.coverage.config.ts",
  ], {
    ...dependencies,
    mediaRuntimeExecutables: developmentMediaRuntimeExecutables(context),
    phase: "coverage",
  });
  requireCleanWorkflowProvidersSnapshot(
    await captureWorkflowProvidersRunnerSnapshot(context, dependencies),
    initial,
  );
  const summary = JSON.parse(await readFile(
    join(context.repositoryRoot, "coverage", "provider-verification", "coverage-summary.json"),
    "utf8",
  ));
  return Object.freeze({
    branches: summary.total?.branches?.pct,
    externalConnections: run.externalConnections,
    functions: summary.total?.functions?.pct,
    lines: summary.total?.lines?.pct,
    paidOperations: 0,
    statements: summary.total?.statements?.pct,
  });
}

export async function runProviderVerificationRepeat(dependencies = {}) {
  const context = await createWorkflowProvidersRunnerContext(dependencies);
  const initial = requireCleanWorkflowProvidersSnapshot(
    await captureWorkflowProvidersRunnerSnapshot(context, dependencies),
  );
  const attempts = [];
  for (let attempt = 1; attempt <= PROVIDER_VERIFICATION_REPEAT_ATTEMPTS; attempt += 1) {
    const outcome = await (dependencies.runAttempt ?? runProviderVerificationRepeatAttempt)(
      attempt,
      context,
      dependencies,
    );
    if (outcome?.externalConnections !== 0) {
      throw new Error("ProviderVerification repeat recorded an external provider connection");
    }
    if (outcome?.paidOperations !== 0) {
      throw new Error("ProviderVerification repeat recorded a paid provider operation");
    }
    if (outcome?.safeResultSha256 !== PROVIDER_VERIFICATION_REPEAT_SAFE_RESULT_SHA256) {
      throw new Error("ProviderVerification repeat safe result digest is invalid");
    }
    if (!Buffer.isBuffer(outcome.report)) {
      throw new Error("ProviderVerification repeat JSON result is invalid");
    }
    const tests = validateProviderVerificationRepeatTests(outcome.tests);
    const reportTests = parseProviderVerificationRepeatReport(outcome.report);
    if (canonicalJson(tests) !== canonicalJson(reportTests)) {
      throw new Error("ProviderVerification repeat machine report and declared tests disagree");
    }
    attempts.push(Object.freeze({ ...outcome, tests }));
    requireCleanWorkflowProvidersSnapshot(
      await captureWorkflowProvidersRunnerSnapshot(context, dependencies),
      initial,
    );
  }
  const frozen = Object.freeze(attempts);
  const summary = Object.freeze({
    assertions: frozen.reduce((total, attempt) => total + attempt.tests.length, 0),
    attempts: frozen.length,
    external_connections: frozen.reduce(
      (total, attempt) => total + attempt.externalConnections,
      0,
    ),
    paid_operations: frozen.reduce(
      (total, attempt) => total + attempt.paidOperations,
      0,
    ),
    status: "PASS",
  });
  if (
    summary.attempts !== PROVIDER_VERIFICATION_REPEAT_ATTEMPTS ||
    summary.assertions !== PROVIDER_VERIFICATION_REPEAT_ATTEMPTS * PROVIDER_VERIFICATION_REPEAT_TEST_NAMES.length ||
    summary.external_connections !== 0 ||
    summary.paid_operations !== 0
  ) throw new Error("ProviderVerification repeat aggregate is invalid");
  (dependencies.log ?? console.log)(canonicalJson(summary));
  return frozen;
}

function phaseDetails(phase, details) {
  if (phase === "fixture-matrix") {
    return {
      report_path: "fixture-matrix-result.json",
      report_sha256: sha256(details.report),
      requirement_count: PROVIDER_VERIFICATION_FIXTURE_REQUIREMENTS.length,
    };
  }
  if (phase === "coverage") {
    return {
      branches: details?.branches,
      functions: details?.functions,
      lines: details?.lines,
      statements: details?.statements,
    };
  }
  if (phase === "repeat") {
    return {
      attempts: details?.attempts?.length,
      paid_operations: details?.attempts?.reduce(
        (total, attempt) => total + attempt.paidOperations,
        0,
      ),
      safe_result_sha256: PROVIDER_VERIFICATION_REPEAT_SAFE_RESULT_SHA256,
      scenarios: PROVIDER_VERIFICATION_REPEAT_SCENARIOS,
    };
  }
  return {};
}

async function runFixtureMatrix(context, dependencies, budget) {
  const temporaryRoot = await mkdtemp(join(tmpdir(), "onepix-provider-verification-fixture-"));
  const outputPath = join(temporaryRoot, "result.json");
  try {
    const run = await runWorkflowProvidersNodeCli(context, "vitest", "vitest", [
      "run",
      ...PROVIDER_VERIFICATION_FIXTURE_TEST_FILES,
      "--reporter=json",
      `--outputFile=${outputPath}`,
    ], {
      ...dependencies,
      mediaRuntimeExecutables: developmentMediaRuntimeExecutables(context),
      phase: "fixture-matrix",
      timeoutMs: budget.remaining(),
    });
    const report = await readFile(outputPath);
    parseProviderVerificationFixtureVitestReport(report);
    return {
      ...combineRuns([run]),
      details: { report },
    };
  } finally {
    await rm(temporaryRoot, { force: true, recursive: true });
  }
}

async function defaultRunProviderVerificationPhase(phase, session, dependencies, budget) {
  const { context } = session;
  if (phase === "check") {
    const preflight = validateProviderVerificationCheckPreflight(dependencies.checkPreflight, {
      candidate: session.identity.candidate,
      safeSnapshotId: session.identity.safe_snapshot_id,
      safeSnapshotSha256: session.identity.safe_snapshot_sha256,
    });
    return {
      details: {},
      externalConnections: 0,
      output: preflight.output,
      paidOperations: 0,
    };
  }
  if (phase === "provider-compatibility") {
    const runNodeCli = dependencies.runNodeCli ?? runWorkflowProvidersNodeCli;
    const run = await runNodeCli(context, "vitest", "vitest", [
      "run", ...PROVIDER_VERIFICATION_PROVIDER_COMPATIBILITY_TESTS,
    ], {
      ...dependencies,
      phase,
      timeoutMs: budget.remaining(),
    });
    return {
      details: {},
      ...combineRuns([run]),
      paidOperations: 0,
    };
  }
  if (phase === "provider-contracts") {
    const preflight = validateProviderVerificationCheckPreflight(dependencies.checkPreflight, {
      candidate: session.identity.candidate,
      safeSnapshotId: session.identity.safe_snapshot_id,
      safeSnapshotSha256: session.identity.safe_snapshot_sha256,
    });
    const validated = validateProviderVerificationProviderContractReport(preflight.report);
    return {
      details: {},
      externalConnections: 0,
      output: Buffer.from(`${canonicalJson(validated)}\n`),
      paidOperations: 0,
    };
  }
  if (phase === "fixture-matrix") {
    return runFixtureMatrix(context, dependencies, budget);
  }
  if (phase === "coverage") {
    const run = await runWorkflowProvidersNodeCli(context, "vitest", "vitest", [
      "run", "--config", "vitest.provider-verification.coverage.config.ts",
    ], {
      ...dependencies,
      mediaRuntimeExecutables: developmentMediaRuntimeExecutables(context),
      phase,
      timeoutMs: budget.remaining(),
    });
    const summary = JSON.parse(await readFile(
      join(context.repositoryRoot, "coverage", "provider-verification", "coverage-summary.json"),
      "utf8",
    ));
    return {
      ...combineRuns([run]),
      details: {
        branches: summary.total?.branches?.pct,
        functions: summary.total?.functions?.pct,
        lines: summary.total?.lines?.pct,
        statements: summary.total?.statements?.pct,
      },
    };
  }
  if (phase === "repeat") {
    const attempts = [];
    for (let attempt = 1; attempt <= PROVIDER_VERIFICATION_REPEAT_ATTEMPTS; attempt += 1) {
      attempts.push(await (dependencies.runRepeatAttempt ?? runProviderVerificationRepeatAttempt)(
        attempt,
        context,
        { ...dependencies, timeoutMs: budget.remaining() },
      ));
    }
    return {
      details: {
        attempts: attempts.map((attempt, index) => ({
          attempt: index + 1,
          ...attempt,
        })),
      },
      externalConnections: attempts.reduce(
        (total, attempt) => total + attempt.externalConnections,
        0,
      ),
      output: Buffer.from(`${canonicalJson(attempts.map((attempt, index) => ({
        attempt: index + 1,
        output_sha256: sha256(attempt.report),
        safe_result_sha256: attempt.safeResultSha256,
      })))}\n`),
      paidOperations: attempts.reduce(
        (total, attempt) => total + attempt.paidOperations,
        0,
      ),
    };
  }
  if (phase === "e2e") {
    const run = await runWorkflowProvidersNodeCli(context, "@playwright/test", "playwright", [
      "test",
      "tests/e2e/provider-settings.electron.spec.ts",
      "tests/e2e/quick-create.electron.spec.ts",
      "--workers=1",
    ], {
      ...dependencies,
      mediaRuntimeExecutables: developmentMediaRuntimeExecutables(context),
      phase,
      timeoutMs: budget.remaining(),
    });
    return { ...combineRuns([run]), details: {} };
  }
  if (phase === "desktop-build") {
    const run = await runWorkflowProvidersNodeCli(
      context,
      "electron-vite",
      "electron-vite",
      ["build"],
      {
        ...dependencies,
        cwd: join(context.repositoryRoot, "apps", "desktop"),
        phase,
        timeoutMs: budget.remaining(),
      },
    );
    return { ...combineRuns([run]), details: {} };
  }
  if (phase === "package-verification") {
    const packaged = await runWorkflowProvidersNodeCli(
      context,
      "electron-builder",
      "electron-builder",
      ["--config", "../../electron-builder.yml", "--publish", "never", "--dir"],
      {
        ...dependencies,
        cwd: join(context.repositoryRoot, "apps", "desktop"),
        phase: "package-build",
        timeoutMs: budget.remaining(),
      },
    );
    const policy = packageBootstrapPolicy(context, ["release"]);
    const verified = await runNodeScript(
      context,
      "scripts/verify-package.mjs",
      ["release"],
      {
        ...dependencies,
        mediaRuntimeExecutables: policy.mediaRuntimeExecutables,
        phase: "package-verify",
        timeoutMs: budget.remaining(),
      },
    );
    return { ...combineRuns([packaged, verified]), details: {} };
  }
  if (phase === "native-smoke") {
    const policy = packageBootstrapPolicy(context, ["--smoke", "release"]);
    const executable = packageSmokeExecutable(context);
    if (policy.packageSmokeExecutable !== executable) {
      throw new Error("ProviderVerification package smoke executable policy is invalid");
    }
    const smoke = await runNodeScript(
      context,
      "scripts/verify-package.mjs",
      ["--smoke", "release"],
      {
        ...dependencies,
        mediaRuntimeExecutables: policy.mediaRuntimeExecutables,
        packageSmokeExecutable: executable,
        phase: "native-smoke",
        timeoutMs: budget.remaining(),
      },
    );
    return { ...combineRuns([smoke]), details: {} };
  }
  if (phase === "production-scan") {
    const status = await (dependencies.scanProduction ?? scanProviderVerificationProductionSources)(
      context.repositoryRoot,
    );
    if (status !== "pass") throw new Error("ProviderVerification production scan failed");
    return {
      details: {},
      externalConnections: 0,
      output: Buffer.from("production-scan:PASS\n"),
      paidOperations: 0,
    };
  }
  throw new TypeError(`Unknown ProviderVerification gate phase: ${phase}`);
}

export async function runProviderVerificationPhase(phase, session, dependencies = {}) {
  const budget = phaseBudget(phase, dependencies);
  const outcome = await defaultRunProviderVerificationPhase(phase, session, dependencies, budget);
  budget.remaining();
  return outcome;
}

function gateIdentity(snapshot, generationId) {
  return Object.freeze({
    candidate: snapshot.candidate,
    generation_id: generationId,
    safe_snapshot_id: snapshot.safeSnapshotId,
    safe_snapshot_sha256: snapshot.safeSnapshotSha256,
  });
}

function constructorIdentity(identity) {
  return {
    candidate: identity.candidate,
    generationId: identity.generation_id,
    safeSnapshotId: identity.safe_snapshot_id,
    safeSnapshotSha256: identity.safe_snapshot_sha256,
  };
}

async function writeGeneration(store, identity, status, updatedAt) {
  await writeProviderCoreEvidenceAtomic(store, "generation.json", createProviderVerificationGenerationRecord({
    ...constructorIdentity(identity),
    status,
    updatedAt,
  }));
}

export async function runProviderVerificationGate(dependencies = {}) {
  const context = await createWorkflowProvidersRunnerContext(dependencies);
  const initial = requireCleanWorkflowProvidersSnapshot(
    await captureWorkflowProvidersRunnerSnapshot(context, dependencies),
  );
  const checkPreflight = validateProviderVerificationCheckPreflight(dependencies.checkPreflight, initial);
  const phaseDependencies = { ...dependencies, checkPreflight };
  const generationId = dependencies.generationId ?? `provider-core-generation-${randomUUID()}`;
  const identity = gateIdentity(initial, generationId);
  const evidenceRoot = resolve(dependencies.evidenceRoot ?? context.repositoryRoot);
  const candidateRoot = join(evidenceRoot, "test-results", "provider-verification", initial.candidate);
  const localRoot = join(candidateRoot, "local");
  const claimRoot = join(candidateRoot, "claim");
  await mkdir(claimRoot, { mode: 0o700, recursive: true });
  const claimStore = await createProviderCoreEvidenceStore(claimRoot, {
    trustedRoot: evidenceRoot,
  });
  const claim = await (dependencies.acquireClaim ?? acquireProviderCoreRepeatClaim)(
    claimRoot,
    { candidate: initial.candidate, generationId },
    { assertPath: claimStore.assertTrustedPath },
  );
  const now = dependencies.now ?? (() => new Date());
  let failure;
  try {
    const store = await resetProviderCoreEvidenceRoot(localRoot, evidenceRoot);
    const startedAt = checkPreflight.startedAt;
    await writeGeneration(store, identity, "gate-running", startedAt);
    const phaseRecords = [];
    let coverageRecord;
    let fixtureRecord;
    let repeatRecord;
    for (const [index, phase] of PROVIDER_VERIFICATION_GATE_PHASES.entries()) {
      requireCleanWorkflowProvidersSnapshot(
        await captureWorkflowProvidersRunnerSnapshot(context, dependencies),
        initial,
      );
      if (phase === "repeat") {
        await writeGeneration(store, identity, "repeat-running", now().toISOString());
      }
      const observedStartedAt = now().toISOString();
      const outcome = await (dependencies.runPhase ?? runProviderVerificationPhase)(phase, {
        context,
        identity,
        localRoot,
        store,
      }, phaseDependencies);
      if (
        outcome?.externalConnections !== 0 ||
        outcome?.paidOperations !== 0 ||
        !Buffer.isBuffer(outcome?.output)
      ) throw new Error(`ProviderVerification gate phase is invalid: ${phase}`);
      let normalizedDetails = outcome.details ?? {};
      const observedCompletedAt = now().toISOString();
      const phaseStartedAt = phase === "check"
        ? checkPreflight.startedAt
        : observedStartedAt;
      const phaseCompletedAt = phase === "check"
        ? checkPreflight.completedAt
        : observedCompletedAt;
      if (phase === "fixture-matrix") {
        if (!Buffer.isBuffer(outcome.details?.report)) {
          throw new Error("ProviderVerification Fixture matrix report is missing");
        }
        const parsed = parseProviderVerificationFixtureVitestReport(outcome.details.report);
        const report = Buffer.from(
          `${canonicalJson(JSON.parse(outcome.details.report.toString("utf8")))}\n`,
        );
        normalizedDetails = { ...outcome.details, report };
        await store.writeAtomic("fixture-matrix-result.json", report);
        fixtureRecord = createProviderVerificationFixtureMatrixRecord({
          ...constructorIdentity(identity),
          completedAt: phaseCompletedAt,
          externalConnections: 0,
          paidOperations: 0,
          reportPath: "fixture-matrix-result.json",
          reportSha256: sha256(report),
        });
        if (parsed.requirements.length !== fixtureRecord.requirements.length) {
          throw new Error("ProviderVerification Fixture matrix requirement count is invalid");
        }
        await writeProviderCoreEvidenceAtomic(store, "fixture-matrix.json", fixtureRecord);
        await writeGeneration(
          store,
          identity,
          "fixture-matrix-passed",
          phaseCompletedAt,
        );
      }
      if (phase === "coverage") {
        coverageRecord = createProviderVerificationCoverageRecord({
          ...constructorIdentity(identity),
          branches: outcome.details?.branches,
          completedAt: phaseCompletedAt,
          externalConnections: 0,
          functions: outcome.details?.functions,
          lines: outcome.details?.lines,
          paidOperations: 0,
          statements: outcome.details?.statements,
        });
        await writeProviderCoreEvidenceAtomic(store, "coverage.json", coverageRecord);
        await writeGeneration(store, identity, "coverage-passed", phaseCompletedAt);
      }
      if (phase === "repeat") {
        if (
          !Array.isArray(outcome.details?.attempts) ||
          outcome.details.attempts.length !== PROVIDER_VERIFICATION_REPEAT_ATTEMPTS
        ) throw new Error("ProviderVerification repeat requires exactly 20 machine results");
        const attempts = [];
        for (const [attemptIndex, rawAttempt] of outcome.details.attempts.entries()) {
          const tests = validateProviderVerificationRepeatTests(rawAttempt.tests);
          const reportTests = parseProviderVerificationRepeatReport(rawAttempt.report);
          const report = Buffer.from(
            `${canonicalJson(JSON.parse(rawAttempt.report.toString("utf8")))}\n`,
          );
          if (canonicalJson(tests) !== canonicalJson(reportTests)) {
            throw new Error("ProviderVerification repeat machine report and declared tests disagree");
          }
          if (
            rawAttempt.attempt !== attemptIndex + 1 ||
            rawAttempt.externalConnections !== 0 ||
            rawAttempt.paidOperations !== 0 ||
            rawAttempt.safeResultSha256 !== PROVIDER_VERIFICATION_REPEAT_SAFE_RESULT_SHA256
          ) throw new Error("ProviderVerification repeat attempt order, cost, or digest is invalid");
          const number = String(rawAttempt.attempt).padStart(2, "0");
          const resultName = `attempt-${number}-result.json`;
          await store.writeAtomic(resultName, report);
          await writeProviderCoreEvidenceAtomic(store, `attempt-${number}.json`,
            createProviderVerificationAttemptRecord({
              ...constructorIdentity(identity),
              attempt: rawAttempt.attempt,
              externalConnections: 0,
              outputSha256: sha256(report),
              paidOperations: 0,
              safeResultSha256: PROVIDER_VERIFICATION_REPEAT_SAFE_RESULT_SHA256,
              scenarios: PROVIDER_VERIFICATION_REPEAT_SCENARIOS,
              tests,
            }));
          attempts.push({
            attempt: rawAttempt.attempt,
            external_connections: 0,
            paid_operations: 0,
            safe_result_sha256: PROVIDER_VERIFICATION_REPEAT_SAFE_RESULT_SHA256,
            scenarios: PROVIDER_VERIFICATION_REPEAT_SCENARIOS,
            status: "PASS",
          });
        }
        repeatRecord = createProviderVerificationRepeatRecord({
          ...constructorIdentity(identity),
          attempts,
          completedAt: phaseCompletedAt,
          externalConnections: 0,
          paidOperations: 0,
        });
        await writeProviderCoreEvidenceAtomic(store, "repeat-summary.json", repeatRecord);
        await writeGeneration(store, identity, "repeat-passed", phaseCompletedAt);
      }
      const number = String(index + 1).padStart(2, "0");
      await store.writeAtomic(`phase-${number}.log`, outcome.output);
      const record = createProviderVerificationPhaseRecord({
        ...constructorIdentity(identity),
        completedAt: phaseCompletedAt,
        details: phaseDetails(phase, normalizedDetails),
        externalConnections: 0,
        index: index + 1,
        outputSha256: sha256(outcome.output),
        paidOperations: 0,
        startedAt: phaseStartedAt,
      });
      await writeProviderCoreEvidenceAtomic(store, `phase-${number}.json`, record);
      phaseRecords.push(record);
      requireCleanWorkflowProvidersSnapshot(
        await captureWorkflowProvidersRunnerSnapshot(context, dependencies),
        initial,
      );
    }
    if (
      coverageRecord === undefined ||
      fixtureRecord === undefined ||
      repeatRecord === undefined
    ) throw new Error("ProviderVerification full gate evidence is incomplete");
    const completedAt = phaseRecords.at(-1).completed_at;
    const gate = createProviderVerificationGateRecord({
      ...constructorIdentity(identity),
      completedAt,
      phases: phaseRecords.map((record, index) => ({
        path: `phase-${String(index + 1).padStart(2, "0")}.json`,
        sha256: sha256(Buffer.from(`${canonicalJson(record)}\n`)),
      })),
      startedAt,
    });
    await writeProviderCoreEvidenceAtomic(store, "gate.json", gate);
    await writeGeneration(store, identity, "gate-passed", completedAt);
    requireCleanWorkflowProvidersSnapshot(
      await captureWorkflowProvidersRunnerSnapshot(context, dependencies),
      initial,
    );
    const gateEvidence = await validateProviderVerificationLocalEvidence({
      candidate: initial.candidate,
      evidenceRoot,
      now: now(),
      stage: "gate",
    });
    const audit = auditProviderVerification({
      candidate: initial.candidate,
      candidateClean: true,
      evidence: gateEvidence,
      evidenceCandidate: initial.candidate,
      trusted: "missing",
    });
    if (audit.local_status !== "LOCAL_PASS") {
      throw new Error("ProviderVerification full local gate audit failed");
    }
    const auditAt = now().toISOString();
    await writeProviderCoreEvidenceAtomic(store, "audit.json", createProviderVerificationAuditRecord({
      ...constructorIdentity(identity),
      completedAt: auditAt,
      gateSha256: sha256(Buffer.from(`${canonicalJson(gate)}\n`)),
    }));
    await writeGeneration(store, identity, "audited", auditAt);
    const finalEvidence = await validateProviderVerificationLocalEvidence({
      candidate: initial.candidate,
      evidenceRoot,
      now: now(),
    });
    if (finalEvidence !== "pass") {
      throw new Error("ProviderVerification final local evidence validation failed");
    }
    requireCleanWorkflowProvidersSnapshot(
      await captureWorkflowProvidersRunnerSnapshot(context, dependencies),
      initial,
    );
    return audit;
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    try {
      await claim.release();
    } catch (cleanupError) {
      if (failure === undefined) throw cleanupError;
      throw new AggregateError(
        [failure, cleanupError],
        "ProviderVerification gate and claim cleanup failed",
      );
    }
  }
}

export async function runProviderVerificationTests(dependencies = {}) {
  const context = await createWorkflowProvidersRunnerContext(dependencies);
  const initial = requireCleanWorkflowProvidersSnapshot(
    await captureWorkflowProvidersRunnerSnapshot(context, dependencies),
  );
  const checkPreflight = validateProviderVerificationCheckPreflight(dependencies.checkPreflight, initial);
  const session = {
    context,
    identity: gateIdentity(initial, `provider-core-generation-${randomUUID()}`),
  };
  for (const phase of [
    "provider-contracts",
    "fixture-matrix",
    "coverage",
    "repeat",
    "e2e",
  ]) {
    const outcome = await runProviderVerificationPhase(phase, session, {
      ...dependencies,
      checkPreflight,
    });
    if (outcome.externalConnections !== 0 || outcome.paidOperations !== 0) {
      throw new Error(`ProviderVerification test phase is not offline: ${phase}`);
    }
  }
  requireCleanWorkflowProvidersSnapshot(
    await captureWorkflowProvidersRunnerSnapshot(context, dependencies),
    initial,
  );
  return 0;
}

export { createProviderVerificationCheckEnvironment, validateProviderVerificationCheckPreflight };
