import { lstat, readFile, readdir, realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";

function assertContained(root, target, label) {
  const descendant = relative(root, target);
  if (descendant === "" || descendant === ".." || descendant.startsWith(`..${sep}`) || isAbsolute(descendant)) {
    throw new TypeError(`${label} escaped its verified root`);
  }
}

async function metadata(path, label) {
  const value = await lstat(path);
  if (value.isSymbolicLink()) throw new TypeError(`${label} rejects symlink`);
  return value;
}

function pathSegments(path, label) {
  if (isAbsolute(path) || path.length === 0) throw new TypeError(`${label} has unsafe relative path`);
  const segments = path.split(/[\\/]/u);
  if (segments.some((segment) => segment.length === 0 || segment === "." || segment === "..")) {
    throw new TypeError(`${label} has unsafe relative path`);
  }
  return segments;
}

export async function requireVerifiedDirectory(path, label) {
  const value = await metadata(path, label);
  if (!value.isDirectory()) throw new TypeError(`${label} must be a real directory`);
  const resolved = await realpath(path);
  const resolvedMetadata = await metadata(resolved, label);
  if (!resolvedMetadata.isDirectory()) throw new TypeError(`${label} must be a real directory`);
  return resolved;
}

export async function resolveVerifiedDirectory(root, path, label) {
  const verifiedRoot = await requireVerifiedDirectory(root, `${label} root`);
  let target = verifiedRoot;
  for (const segment of pathSegments(path, label)) {
    target = resolve(target, segment);
    assertContained(verifiedRoot, target, label);
    const value = await metadata(target, label);
    if (!value.isDirectory()) throw new TypeError(`${label} must be a real directory`);
  }
  const resolved = await realpath(target);
  assertContained(verifiedRoot, resolved, label);
  return requireVerifiedDirectory(resolved, label);
}

export async function readVerifiedFile(root, path, label) {
  const verifiedRoot = await requireVerifiedDirectory(root, `${label} root`);
  const segments = pathSegments(path, label);
  let target = verifiedRoot;
  for (const [index, segment] of segments.entries()) {
    target = resolve(target, segment);
    assertContained(verifiedRoot, target, label);
    const value = await metadata(target, label);
    if (index < segments.length - 1 && !value.isDirectory()) throw new TypeError(`${label} has non-directory ancestor`);
    if (index === segments.length - 1 && !value.isFile()) throw new TypeError(`${label} must be a real file`);
  }
  const resolved = await realpath(target);
  assertContained(verifiedRoot, resolved, label);
  await metadata(resolved, label);
  return readFile(resolved);
}

export async function verifiedFilesBelow(root, prefix = "") {
  const verifiedRoot = await requireVerifiedDirectory(root, "workflow directory");
  const visit = async (directory, nestedPrefix) => {
    const entries = await readdir(directory, { withFileTypes: true });
    const files = [];
    for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name, "en"))) {
      const path = nestedPrefix.length === 0 ? entry.name : `${nestedPrefix}/${entry.name}`;
      const target = resolve(directory, entry.name);
      const value = await metadata(target, `workflow entry ${path}`);
      const resolved = await realpath(target);
      assertContained(verifiedRoot, resolved, `workflow entry ${path}`);
      if (value.isDirectory()) files.push(...await visit(resolved, path));
      else if (value.isFile()) files.push(path);
      else throw new TypeError(`workflow entry ${path} must be a real file or directory`);
    }
    return files;
  };
  return visit(verifiedRoot, prefix);
}
