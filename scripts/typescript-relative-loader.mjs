import { fileURLToPath } from "node:url";
import { relative, resolve as resolvePath, sep } from "node:path";

const repositoryRoot = resolvePath(fileURLToPath(new URL("../", import.meta.url)));

function isContained(path) {
  const descendant = relative(repositoryRoot, path);
  return descendant.length > 0 && descendant !== ".." && !descendant.startsWith(`..${sep}`);
}

function fallbackCandidate(specifier, parentURL) {
  if (!specifier.endsWith(".js") || (!specifier.startsWith("./") && !specifier.startsWith("../"))) {
    return undefined;
  }
  if (typeof parentURL !== "string" || !parentURL.startsWith("file:")) return undefined;
  try {
    const parentPath = fileURLToPath(parentURL);
    if (!isContained(parentPath)) return undefined;
    const candidate = new URL(`${specifier.slice(0, -3)}.ts`, parentURL);
    if (candidate.protocol !== "file:" || !isContained(fileURLToPath(candidate))) return undefined;
    return candidate.href;
  } catch {
    return undefined;
  }
}

export async function resolve(specifier, context, nextResolve) {
  try {
    return await nextResolve(specifier, context);
  } catch (originalError) {
    const candidate = fallbackCandidate(specifier, context.parentURL);
    if (candidate === undefined) throw originalError;
    try {
      return await nextResolve(candidate, context);
    } catch {
      throw originalError;
    }
  }
}
