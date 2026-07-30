import { parse } from "@babel/parser";

const MAX_NODES = 512;
const MAX_VALUES = 32;
const MAX_DEPTH = 128;
const MAX_STRING_LENGTH = 4_096;
export const M5A_PROVIDER_SOURCE_ALLOWLIST = Object.freeze([
  "packages/provider-adapters/src/core/canonical-json.ts",
  "packages/provider-adapters/src/core/failure.ts",
  "packages/provider-adapters/src/core/index.ts",
  "packages/provider-adapters/src/core/operation.ts",
  "packages/provider-adapters/src/core/registry.ts",
  "packages/provider-adapters/src/core/semaphore.ts",
  "packages/provider-adapters/src/core/snapshot.ts",
  "packages/provider-adapters/src/http/contracts.ts",
  "packages/provider-adapters/src/http/endpoint-policy.ts",
  "packages/provider-adapters/src/http/index.ts",
  "packages/provider-adapters/src/index.ts",
  "packages/provider-adapters/src/internal/provider-http-redirect.ts",
  "packages/provider-adapters/src/internal/provider-http-transport-test-seam.ts",
  "packages/provider-adapters/src/internal/test-only-provider-http-grant.ts",
  "packages/provider-adapters/src/node/http-transport.ts",
  "packages/provider-adapters/src/node/index.ts",
  "packages/provider-adapters/src/openai-compatible/index.ts",
  "packages/provider-adapters/src/openai-compatible/registration.ts",
  "packages/provider-adapters/src/openai-compatible/schemas.ts",
  "packages/provider-adapters/src/openai-compatible/text-adapter.ts",
]);
const sensitiveProperties = new Set([
  "authorization",
  "rawbody",
  "rawproviderresponse",
  "rawmodelresponse",
  "rawresponse",
]);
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

function propertyResult(member, safeHeaderKeys) {
  if (!member.computed && member.property.type === "Identifier") return finite([member.property.name]);
  if (!member.computed && member.property.type === "PrivateName") return finite([member.property.id.name]);
  if (member.property.type === "Identifier" && safeHeaderKeys.has(member.property.name)) {
    return finite(["safe"]);
  }
  return evaluateFiniteStrings(member.property);
}

function assertSafeProperty(result) {
  if (result.kind === "budget") throw new TypeError("M5A sensitive provider property evaluation exceeded its budget");
  if (result.kind === "unknown") throw new TypeError("M5A sensitive provider property is unknown");
  for (const value of result.values) {
    const normalized = value.replace(/[^A-Za-z0-9]/gu, "").toLowerCase();
    if (sensitiveProperties.has(normalized)) {
      throw new TypeError(`M5A sensitive provider property is forbidden: ${normalized}`);
    }
  }
}

function traverse(node, visit) {
  if (node === null || typeof node !== "object") return;
  if (typeof node.type === "string") visit(node);
  for (const value of Object.values(node)) {
    if (Array.isArray(value)) {
      for (const child of value) traverse(child, visit);
    } else if (value !== null && typeof value === "object" && typeof value.type === "string") {
      traverse(value, visit);
    }
  }
}

export function assertNoSensitiveProviderSource(path, source) {
  if (
    typeof path !== "string" ||
    !/^packages\/provider-adapters\/src\/[A-Za-z0-9_./-]+\.(?:ts|js)$/u.test(path) ||
    typeof source !== "string" || source.length > 2 * 1024 * 1024
  ) {
    throw new TypeError("M5A sensitive provider source is invalid");
  }
  let parsed;
  try {
    parsed = parse(source, { plugins: ["typescript"], sourceType: "module" });
  } catch {
    throw new TypeError("M5A sensitive provider source is invalid");
  }
  const safeHeaderKeys = new Set();
  traverse(parsed.program, (node) => {
    if (
      node.type !== "ForOfStatement" ||
      node.right.type !== "CallExpression" ||
      node.right.callee.type !== "MemberExpression" ||
      node.right.callee.object.type !== "Identifier" ||
      node.right.callee.object.name !== "Object" ||
      node.right.callee.property.type !== "Identifier" ||
      node.right.callee.property.name !== "entries" ||
      node.right.arguments.length !== 1 ||
      node.right.arguments[0]?.type !== "MemberExpression" ||
      node.right.arguments[0].property.type !== "Identifier" ||
      node.right.arguments[0].property.name !== "headers" ||
      node.left.type !== "VariableDeclaration"
    ) return;
    for (const declaration of node.left.declarations) {
      if (declaration.id.type !== "ArrayPattern") continue;
      const key = declaration.id.elements[0];
      if (key?.type === "Identifier") safeHeaderKeys.add(key.name);
    }
  });
  traverse(parsed.program, (node) => {
    if (node.type !== "AssignmentExpression" || node.left.type !== "MemberExpression") return;
    if (!governedRoots.has(rootIdentifier(node.left))) return;
    assertSafeProperty(propertyResult(node.left, safeHeaderKeys));
  });
}
