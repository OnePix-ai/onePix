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
  const pending = [tree.program];
  while (pending.length > 0) {
    const node = pending.pop();
    if (node === null || typeof node !== "object") continue;
    if (
      node.type === "Identifier" &&
      RENDERER_SENSITIVE_NAMES.has(normalizedName(node.name))
    ) return true;
    if (
      node.type === "StringLiteral" &&
      RENDERER_SENSITIVE_NAMES.has(normalizedName(node.value))
    ) return true;
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) pending.push(...value);
      else if (value !== null && typeof value === "object") pending.push(value);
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
  if (
    /^out\/renderer\/(?:assets\/.*\.(?:c|m)?js|.*\.html)$/iu.test(normalizedPath) &&
    rendererContainsWorkflowMaterial(source)
  ) throw new Error(`${normalizedPath}: forbidden Renderer workflow material`);
}
