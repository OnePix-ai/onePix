import { parse as parseJavaScript } from "@babel/parser";

const PARENT_RUNTIME_REFERENCE = /(?:^|["'\x60\s])[.][.][\\/][^\\/"'\x60\s]+/u;
const PACKAGED_RUNTIME_PATH = /^(?:out|release)\//u;
const RENDERER_SENSITIVE_NAMES = new Set([
  "authorization",
  "credentialref",
  "graph",
  "nodeinfolist",
  "remoteworkflowref",
]);

function normalizedName(value) {
  return typeof value === "string"
    ? value.replaceAll(/[_-]/gu, "").toLowerCase()
    : undefined;
}

function staticPropertyName(node, budget = 8) {
  if (budget < 1 || node === null || typeof node !== "object") return undefined;
  if (node.type === "Identifier" || node.type === "StringLiteral") {
    return node.name ?? node.value;
  }
  if (
    node.type === "TemplateLiteral" &&
    node.expressions.length === 0 &&
    node.quasis.length === 1
  ) return node.quasis[0].value.cooked ?? node.quasis[0].value.raw;
  if (node.type === "BinaryExpression" && node.operator === "+") {
    const left = staticPropertyName(node.left, budget - 1);
    const right = staticPropertyName(node.right, budget - 1);
    return left === undefined || right === undefined ? undefined : `${left}${right}`;
  }
  return undefined;
}

function sensitiveProperty(node) {
  if (
    node?.type !== "MemberExpression" &&
    node?.type !== "OptionalMemberExpression" &&
    node?.type !== "ObjectMethod" &&
    node?.type !== "ObjectProperty" &&
    node?.type !== "ClassMethod" &&
    node?.type !== "ClassProperty" &&
    node?.type !== "ClassAccessorProperty"
  ) return false;
  return RENDERER_SENSITIVE_NAMES.has(normalizedName(staticPropertyName(node.key ?? node.property)));
}

function rendererContainsWorkflowMaterial(source) {
  const tree = parseJavaScript(source, {
    plugins: ["typescript", "jsx"],
    sourceType: "unambiguous",
  });
  const pending = [{ node: tree.program, parent: undefined }];
  while (pending.length > 0) {
    const { node, parent } = pending.pop();
    if (node === null || typeof node !== "object") continue;
    if (
      node.type === "Identifier" &&
      RENDERER_SENSITIVE_NAMES.has(normalizedName(node.name))
    ) return true;
    if (sensitiveProperty(node)) return true;
    if (
      node.type === "StringLiteral" &&
      (
        ([
          "ClassAccessorProperty",
          "ClassMethod",
          "ClassProperty",
          "ObjectMethod",
          "ObjectProperty",
        ].includes(parent?.type) && parent.key === node) ||
        (["MemberExpression", "OptionalMemberExpression"].includes(parent?.type) &&
          parent.property === node)
      ) &&
      RENDERER_SENSITIVE_NAMES.has(normalizedName(node.value))
    ) return true;
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) {
        pending.push(...value.map((child) => ({ node: child, parent: node })));
      } else if (value !== null && typeof value === "object") {
        pending.push({ node: value, parent: node });
      }
    }
  }
  return false;
}

export function assertNoM5BWorkflowPackageMaterial(path, bytes) {
  const normalizedPath = String(path).replaceAll("\\", "/").replace(/^\/+/, "");
  const source = Buffer.from(bytes).toString("utf8");
  if (
    PACKAGED_RUNTIME_PATH.test(normalizedPath) &&
    (PARENT_RUNTIME_REFERENCE.test(normalizedPath) || PARENT_RUNTIME_REFERENCE.test(source))
  ) {
    throw new Error(`${normalizedPath}: forbidden parent-directory runtime reference`);
  }
  if (/^out\/renderer\/.*\.(?:c|m)?js$/iu.test(normalizedPath)) {
    if (rendererContainsWorkflowMaterial(source)) {
      throw new Error(`${normalizedPath}: forbidden Renderer workflow material`);
    }
  } else if (
    /^out\/renderer\/.*\.html$/iu.test(normalizedPath) &&
    /(?:credential[_-]?ref|node[_-]?info[_-]?list|remote[_-]?workflow[_-]?ref|\bgraph\b)/iu.test(source)
  ) {
    throw new Error(`${normalizedPath}: forbidden Renderer workflow material`);
  }
}
