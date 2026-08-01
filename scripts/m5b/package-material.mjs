import { parse as parseJavaScript } from "@babel/parser";

const SIBLING_REFERENCE = /(?:^|[\\/])(?:\.\.[\\/])?Pixelle-Video(?:[\\/]|$)/iu;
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
        (parent?.type === "MemberExpression" && parent.property === node)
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
  if (SIBLING_REFERENCE.test(normalizedPath) || SIBLING_REFERENCE.test(source)) {
    throw new Error(`${normalizedPath}: forbidden sibling repository reference`);
  }
  if (/^out\/renderer\/assets\/.*\.(?:c|m)?js$/iu.test(normalizedPath)) {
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
