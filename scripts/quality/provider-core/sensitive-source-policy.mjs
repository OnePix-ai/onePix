import { parse } from "@babel/parser";

const MAX_NODES = 512;
const MAX_VALUES = 32;
const MAX_DEPTH = 128;
const MAX_STRING_LENGTH = 4_096;
export const PROVIDER_CORE_PROVIDER_SOURCE_ALLOWLIST = Object.freeze([
  "packages/provider-adapters/src/ark-agent-plan/asr-adapter.ts",
  "packages/provider-adapters/src/ark-agent-plan/asr-codec.ts",
  "packages/provider-adapters/src/ark-agent-plan/asr-contracts.ts",
  "packages/provider-adapters/src/ark-agent-plan/catalog.ts",
  "packages/provider-adapters/src/ark-agent-plan/image-contracts.ts",
  "packages/provider-adapters/src/ark-agent-plan/index.ts",
  "packages/provider-adapters/src/ark-agent-plan/model-catalog.ts",
  "packages/provider-adapters/src/ark-agent-plan/production-capability.ts",
  "packages/provider-adapters/src/ark-agent-plan/registration.ts",
  "packages/provider-adapters/src/ark-agent-plan/speech-adapter.ts",
  "packages/provider-adapters/src/ark-agent-plan/speech-contracts.ts",
  "packages/provider-adapters/src/ark-agent-plan/video-contracts.ts",

  "packages/provider-adapters/src/capabilities/chat-vision.ts",
  "packages/provider-adapters/src/capabilities/evidence.ts",
  "packages/provider-adapters/src/capabilities/index.ts",
  "packages/provider-adapters/src/capabilities/probe.ts",
  "packages/provider-adapters/src/capabilities/probe-contract.ts",
  "packages/provider-adapters/src/capabilities/reasoning.ts",
  "packages/provider-adapters/src/capabilities/vision-probe-image.ts",
  "packages/provider-adapters/src/catalog/index.ts",
  "packages/provider-adapters/src/catalog/profile-template.ts",
  "packages/provider-adapters/src/catalog/provider-templates.ts",
  "packages/provider-adapters/src/catalog/unsupported-models.ts",
  "packages/provider-adapters/src/core/base64.ts",
  "packages/provider-adapters/src/core/canonical-json.ts",
  "packages/provider-adapters/src/core/failure.ts",
  "packages/provider-adapters/src/core/index.ts",
  "packages/provider-adapters/src/core/operation.ts",
  "packages/provider-adapters/src/core/provider-json.ts",
  "packages/provider-adapters/src/core/registry.ts",
  "packages/provider-adapters/src/core/reported-model.ts",
  "packages/provider-adapters/src/core/semaphore.ts",
  "packages/provider-adapters/src/core/snapshot.ts",
  "packages/provider-adapters/src/core/style-execution.ts",
  "packages/provider-adapters/src/core/text-output-diagnostic.ts",
  "packages/provider-adapters/src/core/token-usage.ts",
  "packages/provider-adapters/src/http/contracts.ts",
  "packages/provider-adapters/src/http/endpoint-policy.ts",
  "packages/provider-adapters/src/http/index.ts",
  "packages/provider-adapters/src/http/request-target.ts",
  "packages/provider-adapters/src/http/text-request-body.ts",
  "packages/provider-adapters/src/internal/provider-local-http-authority.ts",
  "packages/provider-adapters/src/index.ts",
  "packages/provider-adapters/src/internal/provider-http-redirect.ts",
  "packages/provider-adapters/src/internal/provider-http-transport-test-seam.ts",
  "packages/provider-adapters/src/internal/test-only-provider-http-grant.ts",
  "packages/provider-adapters/src/llm/adapter.ts",
  "packages/provider-adapters/src/llm/bailian.ts",
  "packages/provider-adapters/src/llm/binding.ts",
  "packages/provider-adapters/src/llm/catalog-modalities.ts",
  "packages/provider-adapters/src/llm/catalog.ts",
  "packages/provider-adapters/src/llm/chat-completion-body.ts",
  "packages/provider-adapters/src/llm/context-window-rejection.ts",
  "packages/provider-adapters/src/llm/index.ts",
  "packages/provider-adapters/src/llm/model-catalog.ts",
  "packages/provider-adapters/src/llm/openai-compatible-binding.ts",
  "packages/provider-adapters/src/llm/operations.ts",
  "packages/provider-adapters/src/llm/provider-codecs/azure-openai-v1.ts",
  "packages/provider-adapters/src/llm/provider-codecs/cloudflare-openai.ts",
  "packages/provider-adapters/src/llm/provider-codecs/common.ts",
  "packages/provider-adapters/src/llm/provider-codecs/contracts.ts",
  "packages/provider-adapters/src/llm/provider-codecs/index.ts",
  "packages/provider-adapters/src/llm/provider-codecs/openai-chat.ts",
  "packages/provider-adapters/src/llm/rate-limit.ts",
  "packages/provider-adapters/src/llm/registration.ts",
  "packages/provider-adapters/src/llm/request.ts",
  "packages/provider-adapters/src/llm/response.ts",
  "packages/provider-adapters/src/llm/runtime-snapshot.ts",
  "packages/provider-adapters/src/llm/sse.ts",
  "packages/provider-adapters/src/llm/vision.ts",
  "packages/provider-adapters/src/node/ark-agent-plan-asr-codec.ts",
  "packages/provider-adapters/src/node/http-transport.ts",
  "packages/provider-adapters/src/node/index.ts",
  "packages/provider-adapters/src/node/volcengine-signature.ts",
  "packages/provider-adapters/src/openai-compatible/binding.ts",
  "packages/provider-adapters/src/openai-compatible/index.ts",
  "packages/provider-adapters/src/openai-compatible/registration.ts",
  "packages/provider-adapters/src/openai-compatible/schemas.ts",
  "packages/provider-adapters/src/openai-compatible/text-adapter.ts",
  "packages/provider-adapters/src/research/index.ts",
  "packages/provider-adapters/src/research/exa-search-adapter.ts",
  "packages/provider-adapters/src/research/external-search-common.ts",
  "packages/provider-adapters/src/research/managed-web-search-adapter.ts",
  "packages/provider-adapters/src/research/search-dispatcher.ts",
  "packages/provider-adapters/src/research/tavily-search-adapter.ts",
  "packages/provider-adapters/src/token-plan/text-settings.ts",
]);
const sensitiveProperties = new Set([
  "authorization",
  "rawbody",
  "rawproviderresponse",
  "rawmodelresponse",
  "rawresponse",
]);
const reservedHeaderNames = new Set(["cookie", "host", ":authority"]);
const governedRoots = new Set([
  "headers",
  "payload",
  "body",
  "requestBody",
  "response",
  "capture",
  "serialized",
  "serialization",
]);

function finite(values) {
  const unique = [...new Set(values)];
  if (unique.length > MAX_VALUES || unique.some((value) => value.length > MAX_STRING_LENGTH)) {
    return Object.freeze({ kind: "budget" });
  }
  return Object.freeze({ kind: "finite", values: Object.freeze(unique) });
}

function combine(left, right) {
  if (left.kind !== "finite") return left;
  if (right.kind !== "finite") return right;
  const values = [];
  for (const prefix of left.values) {
    for (const suffix of right.values) values.push(prefix + suffix);
  }
  return finite(values);
}

function union(...results) {
  if (results.some((result) => result.kind === "budget")) return Object.freeze({ kind: "budget" });
  if (results.some((result) => result.kind === "unknown")) return Object.freeze({ kind: "unknown" });
  return finite(results.flatMap((result) => result.values));
}

export function evaluateFiniteStrings(node) {
  const state = { nodes: 0 };
  const evaluate = (current, depth) => {
    state.nodes += 1;
    if (state.nodes > MAX_NODES || depth > MAX_DEPTH) return Object.freeze({ kind: "budget" });
    if (current === null || typeof current !== "object") return Object.freeze({ kind: "unknown" });
    if (current.type === "StringLiteral") return finite([current.value]);
    if (current.type === "TemplateLiteral") {
      let result = finite([""]);
      for (let index = 0; index < current.quasis.length; index += 1) {
        result = combine(result, finite([current.quasis[index].value.cooked ?? current.quasis[index].value.raw]));
        if (index < current.expressions.length) result = combine(result, evaluate(current.expressions[index], depth + 1));
      }
      return result;
    }
    if (current.type === "ParenthesizedExpression") return evaluate(current.expression, depth + 1);
    if (current.type === "BinaryExpression" && current.operator === "+") {
      return combine(evaluate(current.left, depth + 1), evaluate(current.right, depth + 1));
    }
    if (current.type === "ConditionalExpression") {
      return union(evaluate(current.consequent, depth + 1), evaluate(current.alternate, depth + 1));
    }
    if (current.type === "LogicalExpression") {
      return union(evaluate(current.left, depth + 1), evaluate(current.right, depth + 1));
    }
    if (current.type === "SequenceExpression") {
      return current.expressions.length === 0
        ? Object.freeze({ kind: "unknown" })
        : evaluate(current.expressions.at(-1), depth + 1);
    }
    return Object.freeze({ kind: "unknown" });
  };
  return evaluate(node, 0);
}

function rootIdentifier(node) {
  let current = node;
  while (current?.type === "MemberExpression" || current?.type === "OptionalMemberExpression") current = current.object;
  return current?.type === "Identifier" ? current.name : undefined;
}

function propertyResult(member) {
  if (!member.computed && member.property.type === "Identifier") return finite([member.property.name]);
  if (!member.computed && member.property.type === "PrivateName") return finite([member.property.id.name]);
  return evaluateFiniteStrings(member.property);
}

function assertSafeProperty(result) {
  if (result.kind === "budget") throw new TypeError("PROVIDER_CORE sensitive provider property evaluation exceeded its budget");
  if (result.kind === "unknown") throw new TypeError("PROVIDER_CORE sensitive provider property is unknown");
  for (const value of result.values) {
    const normalized = value.replace(/[^A-Za-z0-9]/gu, "").toLowerCase();
    if (sensitiveProperties.has(normalized)) {
      throw new TypeError(`PROVIDER_CORE sensitive provider property is forbidden: ${normalized}`);
    }
  }
}

function isFunctionBoundary(node) {
  return node?.type === "ArrowFunctionExpression" ||
    node?.type === "FunctionDeclaration" ||
    node?.type === "FunctionExpression" ||
    node?.type === "Program";
}

function enclosingFunction(node, parents) {
  let current = node;
  while (current !== undefined) {
    if (isFunctionBoundary(current)) return current;
    current = parents.get(current);
  }
  return undefined;
}

function isObjectFromEntries(node) {
  return node?.type === "CallExpression" &&
    node.callee.type === "MemberExpression" &&
    !node.callee.computed &&
    node.callee.object.type === "Identifier" &&
    node.callee.object.name === "Object" &&
    node.callee.property.type === "Identifier" &&
    node.callee.property.name === "fromEntries";
}

function isObjectEntries(node) {
  return node?.type === "CallExpression" &&
    node.callee.type === "MemberExpression" &&
    !node.callee.computed &&
    node.callee.object.type === "Identifier" &&
    node.callee.object.name === "Object" &&
    node.callee.property.type === "Identifier" &&
    node.callee.property.name === "entries" &&
    node.arguments.length === 1;
}

function isPushCall(node, accumulatorName) {
  return node?.type === "CallExpression" &&
    node.callee.type === "MemberExpression" &&
    !node.callee.computed &&
    node.callee.object.type === "Identifier" &&
    node.callee.object.name === accumulatorName &&
    node.callee.property.type === "Identifier" &&
    node.callee.property.name === "push" &&
    node.arguments.length === 1;
}

function isNormalizedHeaderName(node, parameterName) {
  return node?.type === "CallExpression" &&
    node.callee.type === "MemberExpression" &&
    !node.callee.computed &&
    node.callee.property.type === "Identifier" &&
    node.callee.property.name === "toLowerCase" &&
    node.arguments.length === 0 &&
    node.callee.object.type === "CallExpression" &&
    node.callee.object.callee.type === "MemberExpression" &&
    !node.callee.object.callee.computed &&
    node.callee.object.callee.object.type === "Identifier" &&
    node.callee.object.callee.object.name === parameterName &&
    node.callee.object.callee.property.type === "Identifier" &&
    node.callee.object.callee.property.name === "replace" &&
    node.callee.object.arguments.length === 2 &&
    node.callee.object.arguments[0]?.type === "RegExpLiteral" &&
    node.callee.object.arguments[0].pattern === "[^A-Za-z0-9]" &&
    node.callee.object.arguments[0].flags === "gu" &&
    node.callee.object.arguments[1]?.type === "StringLiteral" &&
    node.callee.object.arguments[1].value === "";
}

function patternBindsName(pattern, name) {
  if (pattern?.type === "Identifier") return pattern.name === name;
  if (pattern?.type === "ArrayPattern") return pattern.elements.some((element) => patternBindsName(element, name));
  if (pattern?.type === "AssignmentPattern") return patternBindsName(pattern.left, name);
  if (pattern?.type === "RestElement") return patternBindsName(pattern.argument, name);
  if (pattern?.type === "ObjectPattern") {
    return pattern.properties.some((property) =>
      property.type === "RestElement"
        ? patternBindsName(property.argument, name)
        : patternBindsName(property.value, name)
    );
  }
  return false;
}

function bindingsInScope(scope, name) {
  const bindings = [];
  const statements = scope?.type === "FunctionDeclaration" || scope?.type === "FunctionExpression" ||
      scope?.type === "ArrowFunctionExpression"
    ? scope.body.type === "BlockStatement" ? scope.body.body : []
    : scope?.type === "Program" || scope?.type === "BlockStatement"
      ? scope.body
      : [];
  if (scope?.type === "FunctionDeclaration" || scope?.type === "FunctionExpression" ||
      scope?.type === "ArrowFunctionExpression") {
    for (const parameter of scope.params) {
      if (patternBindsName(parameter, name)) bindings.push(parameter);
    }
  }
  if (scope?.type === "ForInStatement" || scope?.type === "ForOfStatement") {
    if (scope.left.type === "VariableDeclaration") {
      for (const declaration of scope.left.declarations) {
        if (patternBindsName(declaration.id, name)) bindings.push(declaration);
      }
    }
  }
  if (scope?.type === "CatchClause" && patternBindsName(scope.param, name)) bindings.push(scope.param);
  for (const statement of statements) {
    if (statement.type === "FunctionDeclaration" && statement.id?.name === name) {
      bindings.push(statement);
    }
    if (statement.type === "VariableDeclaration") {
      for (const declaration of statement.declarations) {
        if (patternBindsName(declaration.id, name)) bindings.push(declaration);
      }
    }
  }
  return bindings;
}

function isVerifiedHeaderSafetyFunction(program, functionName, parents) {
  const verified = [];
  traverse(program, (node) => {
    if (
      node.type !== "FunctionDeclaration" ||
      node.id?.name !== functionName ||
      node.params.length !== 1 ||
      node.params[0]?.type !== "Identifier" ||
      node.body.type !== "BlockStatement" ||
      node.body.body.length !== 1 ||
      node.body.body[0]?.type !== "ReturnStatement" ||
      parents.get(node) !== program
    ) return;
    const parameterName = node.params[0].name;
    const result = node.body.body[0].argument;
    if (
      result?.type !== "UnaryExpression" ||
      result.operator !== "!" ||
      result.argument.type !== "CallExpression" ||
      result.argument.callee.type !== "MemberExpression" ||
      result.argument.callee.computed ||
      result.argument.callee.property.type !== "Identifier" ||
      result.argument.callee.property.name !== "includes" ||
      result.argument.callee.object.type !== "ArrayExpression" ||
      result.argument.arguments.length !== 1 ||
      !isNormalizedHeaderName(result.argument.arguments[0], parameterName)
    ) return;
    const values = result.argument.callee.object.elements;
    if (
      values.some((value) => value?.type !== "StringLiteral") ||
      ![...sensitiveProperties].every((property) => values.some((value) => value.value === property))
    ) return;
    verified.push(node);
  });
  return verified.length === 1 ? verified[0] : undefined;
}

function isResolvedVerifiedHeaderSafetyCall(call, program, parents) {
  const helper = isVerifiedHeaderSafetyFunction(program, call.callee.name, parents);
  if (helper === undefined) return false;
  let current = call;
  while (current !== undefined) {
    if (
      (current.type === "Program" ||
        current.type === "BlockStatement" ||
        current.type === "FunctionDeclaration" ||
        current.type === "FunctionExpression" ||
        current.type === "ArrowFunctionExpression" ||
        current.type === "ForInStatement" ||
        current.type === "ForOfStatement" ||
        current.type === "CatchClause") &&
      bindingsInScope(current, call.callee.name).some((binding) => binding !== helper)
    ) {
      return false;
    }
    if (current === program) return true;
    current = parents.get(current);
  }
  return false;
}

function isDirectVerifiedHeaderSafetyGuard(node, keyName, program, parents) {
  return node?.type === "UnaryExpression" &&
    node.operator === "!" &&
    node.argument.type === "CallExpression" &&
    node.argument.callee.type === "Identifier" &&
    node.argument.arguments.length === 1 &&
    node.argument.arguments[0]?.type === "Identifier" &&
    node.argument.arguments[0].name === keyName &&
    isResolvedVerifiedHeaderSafetyCall(node.argument, program, parents);
}

function isStringTypeRejection(node, valueName) {
  return node?.type === "BinaryExpression" &&
    node.operator === "!==" &&
    node.left.type === "UnaryExpression" &&
    node.left.operator === "typeof" &&
    node.left.argument.type === "Identifier" &&
    node.left.argument.name === valueName &&
    node.right.type === "StringLiteral" &&
    node.right.value === "string";
}

function lineBreakRejectionTarget(node, keyName, valueName) {
  if (
    node?.type !== "CallExpression" ||
    node.callee.type !== "MemberExpression" ||
    node.callee.computed ||
    node.callee.object.type !== "RegExpLiteral" ||
    node.callee.object.pattern !== "[\\r\\n]" ||
    node.callee.object.flags !== "u" ||
    node.callee.property.type !== "Identifier" ||
    node.callee.property.name !== "test" ||
    node.arguments.length !== 1 ||
    node.arguments[0]?.type !== "Identifier"
  ) return undefined;
  if (node.arguments[0].name === keyName) return "key";
  if (node.arguments[0].name === valueName) return "value";
  return undefined;
}

function isReservedHeaderNameRejection(node, keyName) {
  return node?.type === "BinaryExpression" &&
    node.operator === "===" &&
    node.left.type === "CallExpression" &&
    node.left.callee.type === "MemberExpression" &&
    !node.left.callee.computed &&
    node.left.callee.object.type === "Identifier" &&
    node.left.callee.object.name === keyName &&
    node.left.callee.property.type === "Identifier" &&
    node.left.callee.property.name === "toLowerCase" &&
    node.left.arguments.length === 0 &&
    node.right.type === "StringLiteral" &&
    reservedHeaderNames.has(node.right.value);
}

function validateHeaderGuardCondition(node, keyName, valueName, program, parents, state) {
  if (node?.type === "LogicalExpression" && node.operator === "||") {
    return validateHeaderGuardCondition(node.left, keyName, valueName, program, parents, state) &&
      validateHeaderGuardCondition(node.right, keyName, valueName, program, parents, state);
  }
  if (isDirectVerifiedHeaderSafetyGuard(node, keyName, program, parents)) {
    state.guardCount += 1;
    return true;
  }
  if (isStringTypeRejection(node, valueName)) {
    state.valueIsStringOnFallthrough = true;
    return true;
  }
  const lineBreakTarget = lineBreakRejectionTarget(node, keyName, valueName);
  if (lineBreakTarget !== undefined) {
    return lineBreakTarget === "key" || state.valueIsStringOnFallthrough;
  }
  return isReservedHeaderNameRejection(node, keyName);
}

function isRejectingHeaderGuardCondition(node, keyName, valueName, program, parents) {
  const state = { guardCount: 0, valueIsStringOnFallthrough: false };
  return validateHeaderGuardCondition(node, keyName, valueName, program, parents, state) &&
    state.guardCount === 1;
}

function isDirectThrowingConsequent(node) {
  return node?.type === "ThrowStatement" ||
    node?.type === "BlockStatement" &&
    node.body.length === 1 &&
    node.body[0]?.type === "ThrowStatement";
}

function assertVerifiedHeaderLoopKey(key, push, parents, program) {
  const statement = parents.get(push);
  const block = parents.get(statement);
  const loop = parents.get(block);
  if (
    statement?.type !== "ExpressionStatement" ||
    block?.type !== "BlockStatement" ||
    loop?.type !== "ForOfStatement" ||
    loop.body !== block ||
    !isObjectEntries(loop.right) ||
    loop.left.type !== "VariableDeclaration" ||
    loop.left.declarations.length !== 1 ||
    loop.left.declarations[0]?.id.type !== "ArrayPattern" ||
    loop.left.declarations[0].id.elements[0]?.type !== "Identifier" ||
    loop.left.declarations[0].id.elements[0].name !== key.name ||
    loop.left.declarations[0].id.elements[1]?.type !== "Identifier"
  ) {
    assertSafeProperty(Object.freeze({ kind: "unknown" }));
  }
  const valueName = loop.left.declarations[0].id.elements[1].name;
  const statementIndex = block.body.indexOf(statement);
  const guarded = block.body.slice(0, statementIndex).some((candidate) =>
    candidate.type === "IfStatement" &&
    candidate.alternate === null &&
    isDirectThrowingConsequent(candidate.consequent) &&
    isRejectingHeaderGuardCondition(candidate.test, key.name, valueName, program, parents)
  );
  if (!guarded) assertSafeProperty(Object.freeze({ kind: "unknown" }));
}

function assertOnlyAccumulatorUses(accumulator, boundary, parents) {
  traverse(boundary, (node) => {
    if (
      node !== boundary &&
      enclosingFunction(node, parents) !== boundary ||
      node.type !== "Identifier" ||
      node.name !== accumulator.name
    ) return;
    const parent = parents.get(node);
    const grandparent = parents.get(parent);
    const allowed =
      parent?.type === "VariableDeclarator" && parent.id === node ||
      parent?.type === "MemberExpression" && parent.object === node &&
        isPushCall(grandparent, accumulator.name) ||
      parent?.type === "CallExpression" && isObjectFromEntries(parent) && parent.arguments.includes(node);
    if (!allowed) assertSafeProperty(Object.freeze({ kind: "unknown" }));
  });
}

function assertSafeAccumulatorEntries(accumulator, fromEntries, parents, program) {
  const boundary = enclosingFunction(fromEntries, parents);
  const declarations = [];
  const pushes = [];
  traverse(boundary, (node) => {
    if (node !== boundary && enclosingFunction(node, parents) !== boundary) return;
    if (node.type === "VariableDeclarator" && node.id.type === "Identifier" && node.id.name === accumulator.name) {
      declarations.push(node);
    }
    if (isPushCall(node, accumulator.name)) pushes.push(node);
  });
  if (
    declarations.length !== 1 ||
    declarations[0].init?.type !== "ArrayExpression" ||
    declarations[0].init.elements.length !== 0 ||
    pushes.length === 0
  ) {
    assertSafeProperty(Object.freeze({ kind: "unknown" }));
  }
  assertOnlyAccumulatorUses(accumulator, boundary, parents);
  for (const push of pushes) {
    const entry = push.arguments[0];
    if (entry?.type !== "ArrayExpression" || entry.elements.length !== 2) {
      assertSafeProperty(Object.freeze({ kind: "unknown" }));
    }
    const key = entry.elements[0];
    const result = evaluateFiniteStrings(key);
    if (result.kind === "finite") {
      assertSafeProperty(result);
    } else if (key?.type === "Identifier") {
      assertVerifiedHeaderLoopKey(key, push, parents, program);
    } else {
      assertSafeProperty(result);
    }
  }
}

function assertSafeFromEntries(call, parents, program) {
  if (call.arguments.length !== 1) assertSafeProperty(Object.freeze({ kind: "unknown" }));
  const entries = call.arguments[0];
  if (entries?.type === "ArrayExpression") {
    for (const entry of entries.elements) {
      if (entry?.type !== "ArrayExpression" || entry.elements.length !== 2) {
        assertSafeProperty(Object.freeze({ kind: "unknown" }));
      }
      assertSafeProperty(evaluateFiniteStrings(entry.elements[0]));
    }
    return;
  }
  if (entries?.type === "Identifier") {
    assertSafeAccumulatorEntries(entries, call, parents, program);
    return;
  }
  assertSafeProperty(Object.freeze({ kind: "unknown" }));
}

function isGovernedFromEntries(call, parent) {
  return isObjectFromEntries(call) &&
    parent?.type === "VariableDeclarator" &&
    parent.init === call &&
    parent.id.type === "Identifier" &&
    governedRoots.has(parent.id.name);
}

function traverse(node, visit, parent = undefined) {
  if (node === null || typeof node !== "object") return;
  if (typeof node.type === "string") visit(node, parent);
  for (const value of Object.values(node)) {
    if (Array.isArray(value)) {
      for (const child of value) traverse(child, visit, node);
    } else if (value !== null && typeof value === "object" && typeof value.type === "string") {
      traverse(value, visit, node);
    }
  }
}

export function assertNoSensitiveProviderSource(path, source) {
  if (
    typeof path !== "string" ||
    !/^packages\/provider-adapters\/src\/[A-Za-z0-9_./-]+\.(?:ts|js)$/u.test(path) ||
    typeof source !== "string" || source.length > 2 * 1024 * 1024
  ) {
    throw new TypeError("PROVIDER_CORE sensitive provider source is invalid");
  }
  let parsed;
  try {
    parsed = parse(source, { plugins: ["typescript"], sourceType: "module" });
  } catch {
    throw new TypeError("PROVIDER_CORE sensitive provider source is invalid");
  }
  const parents = new WeakMap();
  traverse(parsed.program, (node, parent) => {
    if (parent !== undefined) parents.set(node, parent);
  });
  traverse(parsed.program, (node, parent) => {
    if (node.type !== "AssignmentExpression" || node.left.type !== "MemberExpression") return;
    if (!governedRoots.has(rootIdentifier(node.left))) return;
    assertSafeProperty(propertyResult(node.left));
  });
  traverse(parsed.program, (node, parent) => {
    if (isGovernedFromEntries(node, parent)) assertSafeFromEntries(node, parents, parsed.program);
  });
}
