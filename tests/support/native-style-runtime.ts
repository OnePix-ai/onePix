import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll } from "vitest";
import { buildDocumentRuntime } from "../../apps/desktop/src/build/document-runtime.js";

let runtime: Promise<string> | undefined;
let testRoot: string | undefined;

/** Build the same verified runtime shipped with the app once per test file. */
export function nativeStyleRuntime(): Promise<string> {
  return runtime ??= (async () => {
    testRoot = await realpath(await mkdtemp(join(tmpdir(), "onepix-native-styles-")));
    await buildDocumentRuntime(testRoot);
    return testRoot;
  })();
}

afterAll(async () => {
  if (runtime) await runtime.catch(() => undefined);
  if (testRoot) await rm(testRoot, {recursive: true, force: true});
});
