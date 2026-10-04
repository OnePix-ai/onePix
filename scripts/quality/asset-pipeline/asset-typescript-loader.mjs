import { readFile } from "node:fs/promises";
import { extname, relative, resolve as resolvePath, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { transform } from "esbuild";

import { resolve as resolveRelativeTypeScript } from "../../typescript-relative-loader.mjs";

const repositoryRoot = resolvePath(fileURLToPath(new URL("../../../", import.meta.url)));

function isContained(path) {
  const descendant = relative(repositoryRoot, path);
  return descendant.length > 0 && descendant !== ".." && !descendant.startsWith(`..${sep}`);
}

export const resolve = resolveRelativeTypeScript;

export async function load(url, context, nextLoad) {
  if (!url.startsWith("file:")) return nextLoad(url, context);
  const path = fileURLToPath(url);
  const extension = extname(path);
  if (!isContained(path) || (extension !== ".ts" && extension !== ".tsx")) {
    return nextLoad(url, context);
  }
  const transformed = await transform(await readFile(path, "utf8"), {
    format: "esm",
    loader: extension === ".tsx" ? "tsx" : "ts",
    sourcefile: path,
    sourcemap: "inline",
    target: "node24",
  });
  return { format: "module", shortCircuit: true, source: transformed.code };
}
