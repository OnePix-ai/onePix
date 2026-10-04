import { createHash } from "node:crypto";
import { lstat, readFile, realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { parseJsonWithoutDuplicateMembers } from "./frozen-run.mjs";
const REQUIRED_ENTRY_DIGEST = "fae6bc0fd2ad36bc14482b3a2deb4ede5f8a520c231493c7c980ccf867014d9a";

export const requiredCharacterizationMappings = Object.freeze([
  [
    "reference/python/scripts/__init__.py",
    [
      "tests/contract/compatibility-baseline-coverage.test.ts"
    ]
  ],
  [
    "reference/python/scripts/characterization/__init__.py",
    [
      "tests/contract/compatibility-baseline-coverage.test.ts"
    ]
  ],
  [
    "reference/python/scripts/characterization/compare_reference.py",
    [
      "tests/unit/semantic-comparator.test.ts"
    ]
  ],
  [
    "reference/python/scripts/characterization/generate_media_fixtures.py",
    [
      "tests/unit/media-fixture-generator.test.ts",
      "tests/contract/media-resources-golden.contract.test.ts"
    ]
  ],
  [
    "reference/python/scripts/characterization/probe_media.py",
    [
      "tests/unit/media-fixture-generator.test.ts",
      "tests/contract/media-resources-golden.contract.test.ts"
    ]
  ],
  [
    "reference/python/scripts/characterization/run_asset_reference.py",
    [
      "tests/contract/deterministic-core-golden.contract.test.ts",
      "tests/contract/standard-pipeline-golden.contract.test.ts",
      "tests/contract/asset-pipeline-characterization.test.ts"
    ]
  ],
  [
    "reference/python/scripts/characterization/run_reference.py",
    [
      "tests/contract/deterministic-core-golden.contract.test.ts",
      "tests/contract/standard-pipeline-golden.contract.test.ts",
      "tests/contract/asset-pipeline-characterization.test.ts"
    ]
  ],
  [
    "reference/python/tests/__init__.py",
    [
      "tests/contract/compatibility-baseline-coverage.test.ts"
    ]
  ],
  [
    "reference/python/tests/characterization/__init__.py",
    [
      "tests/contract/compatibility-baseline-coverage.test.ts"
    ]
  ],
  [
    "reference/python/tests/characterization/providers/__init__.py",
    [
      "tests/contract/compatibility-baseline-coverage.test.ts"
    ]
  ],
  [
    "reference/python/tests/characterization/providers/conftest.py",
    [
      "packages/provider-adapters/test/dashscope-image.test.ts",
      "packages/provider-adapters/test/dashscope-video.test.ts",
      "packages/provider-adapters/test/dashscope-vision.test.ts",
      "packages/provider-adapters/test/kling-video.test.ts",
      "packages/provider-adapters/test/openai-compatible-text.test.ts",
      "packages/provider-adapters/test/openai-image.test.ts",
      "packages/provider-adapters/test/seedance-video.test.ts",
      "packages/provider-adapters/test/seedream-image.test.ts"
    ]
  ],
  [
    "reference/python/tests/characterization/providers/test_image_provider_contract.py",
    [
      "packages/provider-adapters/test/dashscope-image.test.ts",
      "packages/provider-adapters/test/openai-image.test.ts",
      "packages/provider-adapters/test/seedream-image.test.ts"
    ]
  ],
  [
    "reference/python/tests/characterization/providers/test_llm_contract.py",
    [
      "packages/provider-adapters/test/openai-compatible-text.test.ts"
    ]
  ],
  [
    "reference/python/tests/characterization/providers/test_video_provider_contract.py",
    [
      "packages/provider-adapters/test/dashscope-video.test.ts",
      "packages/provider-adapters/test/kling-video.test.ts",
      "packages/provider-adapters/test/seedance-video.test.ts"
    ]
  ],
  [
    "reference/python/tests/characterization/providers/test_vision_provider_contract.py",
    [
      "packages/provider-adapters/test/dashscope-vision.test.ts"
    ]
  ],
  [
    "reference/python/tests/characterization/support/__init__.py",
    [
      "tests/contract/compatibility-baseline-coverage.test.ts"
    ]
  ],
  [
    "reference/python/tests/characterization/support/fakes.py",
    [
      "tests/contract/deterministic-core-golden.contract.test.ts",
      "tests/contract/standard-pipeline-golden.contract.test.ts",
      "tests/contract/asset-pipeline-characterization.test.ts"
    ]
  ],
  [
    "reference/python/tests/characterization/support/normalize.py",
    [
      "tests/unit/semantic-comparator.test.ts"
    ]
  ],
  [
    "reference/python/tests/characterization/support/provider_trace.py",
    [
      "packages/provider-adapters/test/dashscope-image.test.ts",
      "packages/provider-adapters/test/dashscope-video.test.ts",
      "packages/provider-adapters/test/dashscope-vision.test.ts",
      "packages/provider-adapters/test/kling-video.test.ts",
      "packages/provider-adapters/test/openai-compatible-text.test.ts",
      "packages/provider-adapters/test/openai-image.test.ts",
      "packages/provider-adapters/test/seedance-video.test.ts",
      "packages/provider-adapters/test/seedream-image.test.ts"
    ]
  ],
  [
    "reference/python/tests/characterization/support/trace.py",
    [
      "tests/unit/semantic-comparator.test.ts"
    ]
  ],
  [
    "reference/python/tests/characterization/test_asset_based_reference.py",
    [
      "tests/contract/asset-pipeline-characterization.test.ts"
    ]
  ],
  [
    "reference/python/tests/characterization/test_batch_contract.py",
    [
      "packages/application/test/batch-create.test.ts",
      "tests/contract/batch-creation-contracts.contract.test.ts"
    ]
  ],
  [
    "reference/python/tests/characterization/test_linear_pipeline_trace.py",
    [
      "packages/pipelines/test/pipeline-runner.test.ts",
      "packages/pipelines/test/pipeline-recovery.test.ts"
    ]
  ],
  [
    "reference/python/tests/characterization/test_no_external_io.py",
    [
      "tests/contract/standard-pipeline-network-denial.contract.test.ts",
      "tests/contract/provider-verification-production-boundaries.test.ts"
    ]
  ],
  [
    "reference/python/tests/characterization/test_normalize.py",
    [
      "tests/unit/semantic-comparator.test.ts"
    ]
  ],
  [
    "reference/python/tests/characterization/test_persistence_contract.py",
    [
      "packages/persistence/test/history-repository.test.ts",
      "tests/contract/persistence-v1.contract.test.ts"
    ]
  ],
  [
    "reference/python/tests/characterization/test_progress_and_media_models.py",
    [
      "packages/contracts/test/progress-event.test.ts",
      "packages/media/test/contracts.test.ts"
    ]
  ],
  [
    "reference/python/tests/characterization/test_reference_manifest.py",
    [
      "tests/contract/deterministic-core-golden.contract.test.ts"
    ]
  ],
  [
    "reference/python/tests/characterization/test_resource_inventory.py",
    [
      "packages/resources/test/bundle-loader.test.ts",
      "packages/resources/test/template-bundle.test.ts",
      "tests/contract/workflow-assets.contract.test.ts"
    ]
  ],
  [
    "reference/python/tests/characterization/test_scenario_catalog.py",
    [
      "tests/contract/compatibility-baseline-coverage.test.ts"
    ]
  ],
  [
    "reference/python/tests/characterization/test_semantic_comparator.py",
    [
      "tests/unit/semantic-comparator.test.ts"
    ]
  ],
  [
    "reference/python/tests/characterization/test_standard_pipeline_trace.py",
    [
      "apps/desktop/test/standard-services.test.ts",
      "tests/contract/standard-pipeline-golden.contract.test.ts"
    ]
  ],
  [
    "reference/python/tests/characterization/test_storyboard_models.py",
    [
      "packages/domain/test/domain-schemas.test.ts",
      "packages/persistence/test/legacy-history-importer.test.ts"
    ]
  ],
  [
    "reference/python/tests/characterization/test_template_contract.py",
    [
      "packages/resources/test/legacy-template-import.test.ts",
      "tests/contract/production-templates.test.ts"
    ]
  ],
  [
    "reference/python/tests/characterization/test_video_service_contract.py",
    [
      "packages/media/test/media-executor.test.ts",
      "packages/media/test/audio-concat.test.ts",
      "tests/integration/standard-media.test.ts"
    ]
  ]
].map(([legacy, replacements]) => Object.freeze([legacy, Object.freeze(replacements)])));

function exactRecord(value, keys, label) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw new TypeError(`${label} must be an object`);
  if (JSON.stringify(Object.keys(value).sort()) !== JSON.stringify([...keys].sort())) throw new TypeError(`${label} fields differ`);
  return value;
}

async function repositoryFile(root, path, label) {
  if (typeof path !== "string" || path.includes("\\") || path.startsWith("/") || path.split("/").includes("..")) throw new TypeError(`${label} path is invalid`);
  const absolute = resolve(root, path);
  const location = relative(root, absolute);
  if (location === "" || location === ".." || location.startsWith(`..${sep}`)) throw new TypeError(`${label} escaped repository`);
  const metadata = await lstat(absolute);
  if (!metadata.isFile() || metadata.isSymbolicLink()) throw new TypeError(`${label} is not a regular file`);
  const canonical = await realpath(absolute);
  if (relative(root, canonical).startsWith(`..${sep}`) || relative(root, canonical) === "..") throw new TypeError(`${label} escaped repository`);
  return canonical;
}

function sameIdentity(left, right) {
  return left.dev === right.dev && left.ino === right.ino && left.mode === right.mode;
}

function filesystemPath(value) {
  return typeof value === "string" ? value : fileURLToPath(value);
}

async function canonicalRepositoryRoot(repositoryRoot) {
  const root = resolve(filesystemPath(repositoryRoot));
  const canonical = await realpath(root);
  if (canonical !== root) {
    throw new TypeError("coverage repository root must be canonical");
  }
  const initialMetadata = await lstat(canonical);
  if (initialMetadata.isSymbolicLink() || !initialMetadata.isDirectory()) {
    throw new TypeError("coverage repository root must be a non-symbolic directory");
  }
  const finalMetadata = await lstat(canonical);
  if (!sameIdentity(initialMetadata, finalMetadata)) {
    throw new TypeError("coverage repository root identity changed");
  }
  return Object.freeze({ identity: finalMetadata, path: canonical });
}

async function assertRepositoryHierarchy(chain, label) {
  for (const item of chain) {
    const metadata = await lstat(item.path);
    if (
      metadata.isSymbolicLink() ||
      !metadata.isDirectory() ||
      !sameIdentity(item.identity, metadata) ||
      await realpath(item.path) !== item.path
    ) {
      throw new TypeError(`${label} ancestor identity changed`);
    }
  }
}

async function repositoryPathAbsent(root, path, label) {
  if (
    typeof path !== "string" ||
    path.includes("\\") ||
    path.startsWith("/") ||
    path.split("/").some((component) => component === "" || component === "." || component === "..")
  ) {
    throw new TypeError(`${label} path is invalid`);
  }
  const absolute = resolve(root.path, path);
  const location = relative(root.path, absolute);
  if (location === "" || location === ".." || location.startsWith(`..${sep}`) || isAbsolute(location)) {
    throw new TypeError(`${label} escaped repository`);
  }

  const components = path.split("/");
  const chain = [{ identity: root.identity, path: root.path }];
  let current = root.path;
  for (const [index, component] of components.entries()) {
    current = resolve(current, component);
    let metadata;
    try {
      metadata = await lstat(current);
    } catch (error) {
      if (error?.code === "ENOENT") {
        await assertRepositoryHierarchy(chain, label);
        return;
      }
      throw error;
    }
    if (metadata.isSymbolicLink()) {
      throw new TypeError(`${label} path contains a symbolic link`);
    }
    if (index < components.length - 1 && !metadata.isDirectory()) {
      throw new TypeError(`${label} ancestor is not a directory`);
    }
    if (index < components.length - 1) {
      chain.push({ identity: metadata, path: current });
    }
    if (index === components.length - 1) {
      throw new TypeError(`${label} must be absent`);
    }
  }
}

function parseCoverageMap(value) {
  const map = exactRecord(value, ["entries", "schema_version"], "coverage map");
  if (map.schema_version !== 1 || !Array.isArray(map.entries)) throw new TypeError("coverage map schema_version or entries is invalid");
  const seen = new Set();
  const entries = map.entries.map((value, index) => {
    const entry = exactRecord(value, ["fixtures", "legacy_artifact", "replacement_tests"], `coverage entry ${index}`);
    if (typeof entry.legacy_artifact !== "string" || !entry.legacy_artifact.startsWith("reference/python/") || !entry.legacy_artifact.endsWith(".py")) throw new TypeError(`coverage entry ${index} legacy artifact is invalid`);
    if (seen.has(entry.legacy_artifact)) throw new TypeError("coverage map has duplicate legacy artifacts");
    seen.add(entry.legacy_artifact);
    for (const field of ["fixtures", "replacement_tests"]) {
      if (!Array.isArray(entry[field]) || entry[field].length === 0 || entry[field].some((path) => typeof path !== "string")) throw new TypeError(`coverage entry ${index} ${field} is invalid`);
    }
    if (new Set(entry.fixtures).size !== entry.fixtures.length || new Set(entry.replacement_tests).size !== entry.replacement_tests.length) throw new TypeError(`coverage entry ${index} has duplicate paths`);
    return Object.freeze({ fixtures: Object.freeze([...entry.fixtures]), legacy_artifact: entry.legacy_artifact, replacement_tests: Object.freeze([...entry.replacement_tests]) });
  });
  return Object.freeze({ entries: Object.freeze(entries), schema_version: 1 });
}

function assertRequiredMappings(entries) {
  if (createHash("sha256").update(JSON.stringify(entries)).digest("hex") !== REQUIRED_ENTRY_DIGEST) throw new TypeError("coverage map exact tests/fixtures mapping differs");
  const actual = new Map(entries.map((entry) => [entry.legacy_artifact, entry.replacement_tests]));
  if (actual.size !== requiredCharacterizationMappings.length) throw new TypeError("coverage map required mapping count differs");
  for (const [legacy, replacements] of requiredCharacterizationMappings) {
    if (JSON.stringify(actual.get(legacy)) !== JSON.stringify(replacements)) throw new TypeError(`coverage map required mapping differs: ${legacy}`);
  }
}

export async function verifyCharacterizationCoverageMap(repositoryRoot, value) {
  const root = await canonicalRepositoryRoot(repositoryRoot);
  const parsed = parseCoverageMap(value);
  assertRequiredMappings(parsed.entries);
  for (const entry of parsed.entries) {
    await repositoryPathAbsent(root, entry.legacy_artifact, "coverage legacy artifact");
    for (const replacement of entry.replacement_tests) {
      if (!/^(?:apps|packages|tests)\/.+\.test\.ts$/u.test(replacement)) throw new TypeError("coverage replacement is not a TypeScript test");
      await repositoryFile(root.path, replacement, "coverage replacement");
    }
    for (const fixture of entry.fixtures) {
      if (!/^tests\/fixtures\/(?:compatibility|media)\/.+/u.test(fixture)) throw new TypeError("coverage fixture namespace is not approved");
      await repositoryFile(root.path, fixture, "coverage fixture");
    }
  }
  await assertRepositoryHierarchy([{ identity: root.identity, path: root.path }], "coverage repository root");
  return parsed;
}

export async function readCharacterizationCoverageMap(repositoryRoot, mapPath) {
  const root = await canonicalRepositoryRoot(repositoryRoot);
  const path = await repositoryFile(root.path, relative(root.path, resolve(mapPath)).split(sep).join("/"), "coverage map");
  return verifyCharacterizationCoverageMap(root.path, parseJsonWithoutDuplicateMembers(await readFile(path), "coverage map"));
}
