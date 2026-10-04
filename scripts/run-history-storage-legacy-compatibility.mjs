import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  chmod,
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
} from "node:fs/promises";
import { register } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repositoryRoot = resolve(fileURLToPath(new URL("../", import.meta.url)));
const fixtureRoot = join(
  repositoryRoot,
  "tests",
  "fixtures",
  "compatibility",
  "history",
  "v1",
);
const taskId = "20250102_030405_abcd";

register("./quality/asset-pipeline/asset-typescript-loader.mjs", import.meta.url);

export async function runHistoryStorageLegacyCompatibility() {
  const [
    { FsHistoryRepository, LegacyHistoryImporter },
    { projectHistoryBundle },
    { storyboardSchema, taskMetadataSchema },
  ] =
    await Promise.all([
      import("../packages/persistence/src/index.ts"),
      import("../apps/desktop/src/utility/history/project-history.ts"),
      import("../packages/domain/src/index.ts"),
    ]);
  const expectedMetadata = taskMetadataSchema.parse(JSON.parse(await readFile(
    join(fixtureRoot, "metadata.json"),
    "utf8",
  )));
  const expectedStoryboard = storyboardSchema.parse(JSON.parse(await readFile(
    join(fixtureRoot, "storyboard.json"),
    "utf8",
  )));
  const sandbox = await realpath(
    await mkdtemp(join(tmpdir(), "onepix-history-storage-legacy-")),
  );
  try {
    const results = [];
    for (const name of ["a", "b"]) {
      const sourceRoot = join(sandbox, `source-${name}`);
      const tasksRoot = join(sandbox, `tasks-${name}`);
      await cp(fixtureRoot, sourceRoot, { recursive: true });
      await mkdir(tasksRoot);
      await makeReadOnly(sourceRoot);
      const sourceBefore = await digestTree(sourceRoot);
      const imported = await new LegacyHistoryImporter(tasksRoot).importRoot(
        sourceRoot,
        new AbortController().signal,
      );
      const sourceAfter = await digestTree(sourceRoot);
      const repository = new FsHistoryRepository(tasksRoot);
      const bundle = await repository.load(taskId);
      if (bundle === undefined) throw new Error("History Storage imported bundle is unavailable");
      results.push({
        detail: projectHistoryBundle(bundle),
        imported,
        metadata: bundle.metadata,
        sourceAfter,
        sourceBefore,
        storyboard: bundle.storyboard,
      });
      await makeWritable(sourceRoot);
    }

    for (const result of results) {
      assertEqual(result.imported, {
        counts: {
          already_imported: 0,
          conflict: 0,
          imported: 1,
          invalid: 0,
          total: 1,
        },
        items: [{ status: "imported", task_id: taskId }],
        schema_version: 1,
        status: "completed",
      }, "import result");
      assertEqual(result.metadata, expectedMetadata, "normalized metadata");
      assertEqual(result.storyboard, expectedStoryboard, "normalized storyboard");
      if (result.sourceBefore !== result.sourceAfter) {
        throw new Error("History Storage legacy compatibility modified its source tree");
      }
      if (
        result.detail.summary.task_id !== taskId ||
        result.detail.summary.pipeline_id !== "legacy-history" ||
        result.detail.summary.title !== "Legacy fixture" ||
        result.detail.frames.length !== 2
      ) {
        throw new Error("History Storage legacy detail projection is incompatible");
      }
    }
    assertEqual(results[0], results[1], "repeated compatibility projection");
    return Object.freeze({ repeats: results.length, task_id: taskId });
  } finally {
    await makeWritable(sandbox);
    await rm(sandbox, { force: true, recursive: true });
  }
}

function assertEqual(actual, expected, label) {
  if (!isDeepStrictEqual(actual, expected)) {
    throw new Error(`History Storage ${label} differs`);
  }
}

async function digestTree(root) {
  const hash = createHash("sha256");
  await digestEntry(root, ".", hash);
  return hash.digest("hex");
}

async function digestEntry(root, relative, hash) {
  const path = relative === "." ? root : join(root, relative);
  const metadata = await lstat(path);
  hash.update(`${relative}:${metadata.mode & 0o7777}:${metadata.size}:`);
  if (metadata.isFile()) {
    hash.update(await readFile(path));
    return;
  }
  const entries = await readdir(path);
  entries.sort();
  for (const entry of entries) {
    await digestEntry(root, relative === "." ? entry : join(relative, entry), hash);
  }
}

async function makeReadOnly(root) {
  const entries = await readdir(root, { withFileTypes: true });
  for (const entry of entries) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) {
      await makeReadOnly(path);
      await chmod(path, 0o555);
    } else {
      await chmod(path, 0o444);
    }
  }
  await chmod(root, 0o555);
}

async function makeWritable(root) {
  await chmod(root, 0o755).catch(() => undefined);
  const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) await makeWritable(path);
    else await chmod(path, 0o644).catch(() => undefined);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const result = await runHistoryStorageLegacyCompatibility();
    console.log(
      `HISTORY_STORAGE_LEGACY_COMPATIBILITY_PASS task=${result.task_id} ` +
      `repeats=${String(result.repeats)}`,
    );
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
