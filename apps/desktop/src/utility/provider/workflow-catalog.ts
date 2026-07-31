import { constants } from "node:fs";
import { open, realpath } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";

import {
  canonicalProviderJson,
  comfyUiWorkflowBundleSchema,
  compiledRunningHubWorkflowSourceSchema,
  parseJsonWithoutDuplicateKeys,
  runningHubMappingDigest,
  runningHubSourceWorkflowDigest,
  runningHubWorkflowBundleSchema,
  workflowCatalogSchema,
  type ComfyUiWorkflowBundle,
  type CompiledRunningHubWorkflowSource,
  type RunningHubWorkflowBundle,
} from "@onepix/provider-adapters";
import type { WorkflowCatalogEntry } from "@onepix/model-ports";
import { z } from "zod";

const MAX_CATALOG_BYTES = 512 * 1024;
const MAX_BUNDLE_BYTES = 4 * 1024 * 1024;
const MAX_MAPPING_BYTES = 4 * 1024 * 1024;

const storedMappingsSchema = z.object({
  bundles: z.array(runningHubWorkflowBundleSchema).max(256),
  schema_version: z.literal(1),
}).strict();

export interface UtilityWorkflowCatalog {
  readonly comfyUiBundles: readonly ComfyUiWorkflowBundle[];
  readonly entries: readonly WorkflowCatalogEntry[];
  readonly runningHubMappings: readonly RunningHubWorkflowBundle[];
  readonly runningHubSources: readonly CompiledRunningHubWorkflowSource[];
}

export interface UtilityWorkflowCatalogOptions {
  readonly resourcesRoot: string;
  readonly userDataRoot: string;
}

export function workflowMappingPath(userDataRoot: string): string {
  const root = exactAbsoluteRoot(userDataRoot);
  return join(root, "onepix", "workflow-mappings.json");
}

export async function loadUtilityWorkflowCatalog(
  options: UtilityWorkflowCatalogOptions,
): Promise<UtilityWorkflowCatalog> {
  const resourcesRoot = exactAbsoluteRoot(options.resourcesRoot);
  const userDataRoot = exactAbsoluteRoot(options.userDataRoot);
  const packageRoot = await realpath(resourcesRoot);
  const workflowsRoot = join(packageRoot, "workflows");
  const catalog = workflowCatalogSchema.parse(parseStrictJson(
    await readPackagedFile(packageRoot, "workflows/compiled/catalog.json", MAX_CATALOG_BYTES),
    "Workflow catalog",
  ));
  assertUniqueCatalogEntries(catalog.entries);

  const comfyUiBundles: ComfyUiWorkflowBundle[] = [];
  const runningHubSources: CompiledRunningHubWorkflowSource[] = [];
  for (const entry of catalog.entries) {
    if (entry.availability === "ready" && entry.descriptor.adapter.id === "comfyui") {
      const bundle = comfyUiWorkflowBundleSchema.parse(parseStrictJson(
        await readPackagedFile(
          workflowsRoot,
          `compiled/comfyui/${entry.descriptor.workflow_id}.json`,
          MAX_BUNDLE_BYTES,
        ),
        "ComfyUI workflow bundle",
      ));
      if (canonicalProviderJson(bundle.descriptor) !== canonicalProviderJson(entry.descriptor)) {
        throw new TypeError("ComfyUI workflow bundle descriptor does not match its catalog entry");
      }
      comfyUiBundles.push(freezeValue(bundle) as ComfyUiWorkflowBundle);
      continue;
    }
    if (entry.availability === "mapping-required" && entry.descriptor.adapter.id === "runninghub") {
      const source = compiledRunningHubWorkflowSourceSchema.parse(parseStrictJson(
        await readPackagedFile(
          workflowsRoot,
          `compiled/runninghub/${entry.descriptor.workflow_id}.json`,
          MAX_BUNDLE_BYTES,
        ),
        "RunningHub workflow source",
      ));
      if (
        source.workflow_id !== entry.descriptor.workflow_id ||
        runningHubSourceWorkflowDigest(source) !== entry.descriptor.digest
      ) {
        throw new TypeError("RunningHub workflow source does not match its catalog entry");
      }
      runningHubSources.push(freezeValue(source) as CompiledRunningHubWorkflowSource);
    }
  }

  const runningHubMappings = await loadCurrentMappings(
    userDataRoot,
    catalog.entries,
    runningHubSources,
  );
  return Object.freeze({
    comfyUiBundles: Object.freeze(comfyUiBundles),
    entries: Object.freeze(catalog.entries.map((entry) => freezeValue(entry) as WorkflowCatalogEntry)),
    runningHubMappings,
    runningHubSources: Object.freeze(runningHubSources),
  });
}

async function loadCurrentMappings(
  userDataRoot: string,
  entries: readonly WorkflowCatalogEntry[],
  sources: readonly CompiledRunningHubWorkflowSource[],
): Promise<readonly RunningHubWorkflowBundle[]> {
  let text: string;
  try {
    const canonicalUserDataRoot = await realpath(userDataRoot);
    const path = workflowMappingPath(userDataRoot);
    const parent = await realpath(dirname(path));
    if (!containedBy(canonicalUserDataRoot, parent)) {
      throw new TypeError("RunningHub mapping parent escaped user data");
    }
    text = await readOwnedFile(path, MAX_MAPPING_BYTES);
  } catch {
    return Object.freeze([]);
  }
  try {
    const stored = storedMappingsSchema.parse(parseStrictJson(text, "RunningHub mapping overlay"));
    const seen = new Set<string>();
    const mappings: RunningHubWorkflowBundle[] = [];
    for (const mapping of stored.bundles) {
      const workflowId = mapping.descriptor.workflow_id;
      if (seen.has(workflowId)) throw new TypeError("Duplicate RunningHub mapping");
      seen.add(workflowId);
      const source = sources.find((candidate) => candidate.workflow_id === workflowId);
      const entry = entries.find((candidate) =>
        candidate.availability === "mapping-required" &&
        candidate.descriptor.adapter.id === "runninghub" &&
        candidate.descriptor.workflow_id === workflowId
      );
      if (source === undefined || entry === undefined || !mappingMatches(mapping, source, entry)) {
        continue;
      }
      mappings.push(freezeValue(mapping) as RunningHubWorkflowBundle);
    }
    return Object.freeze(mappings);
  } catch {
    return Object.freeze([]);
  }
}

function mappingMatches(
  mapping: RunningHubWorkflowBundle,
  source: CompiledRunningHubWorkflowSource,
  entry: WorkflowCatalogEntry,
): boolean {
  const descriptor = entry.descriptor;
  return mapping.kind === "runninghub" &&
    mapping.source_sha256 === source.source_sha256 &&
    mapping.remote_workflow_ref === source.source.workflow_id &&
    mapping.source_workflow_digest === descriptor.digest &&
    mapping.descriptor.adapter.id === descriptor.adapter.id &&
    mapping.descriptor.adapter.version === descriptor.adapter.version &&
    mapping.descriptor.display_name === descriptor.display_name &&
    mapping.descriptor.model_id === descriptor.model_id &&
    mapping.descriptor.provider_id === descriptor.provider_id &&
    mapping.descriptor.supports_cancel === descriptor.supports_cancel &&
    mapping.descriptor.version === descriptor.version &&
    mapping.descriptor.digest === runningHubMappingDigest(mapping);
}

async function readPackagedFile(
  root: string,
  path: string,
  maxBytes: number,
): Promise<string> {
  const candidate = resolve(root, path);
  if (!containedBy(root, candidate)) throw new TypeError("Packaged workflow path escaped its root");
  const resolved = await realpath(candidate);
  if (!containedBy(root, resolved)) throw new TypeError("Packaged workflow symlink escaped its root");
  return readOwnedFile(resolved, maxBytes);
}

async function readOwnedFile(path: string, maxBytes: number): Promise<string> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.nlink !== 1 || stat.size < 1 || stat.size > maxBytes) {
      throw new TypeError("Workflow resource is not an owned bounded file");
    }
    const bytes = await handle.readFile();
    if (bytes.byteLength !== stat.size) throw new TypeError("Workflow resource changed while reading");
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } finally {
    await handle.close();
  }
}

function parseStrictJson(text: string, label: string): unknown {
  return parseJsonWithoutDuplicateKeys(text, label);
}

function exactAbsoluteRoot(value: string): string {
  if (typeof value !== "string" || !isAbsolute(value) || resolve(value) !== value || value.includes("\0")) {
    throw new TypeError("Workflow root must be an exact absolute path");
  }
  return value;
}

function containedBy(root: string, candidate: string): boolean {
  const path = relative(root, candidate);
  return path === "" || (!path.startsWith("..") && !isAbsolute(path));
}

function assertUniqueCatalogEntries(entries: readonly WorkflowCatalogEntry[]): void {
  const seen = new Set<string>();
  for (const entry of entries) {
    const key = `${entry.descriptor.adapter.id}:${entry.descriptor.provider_id}:${entry.descriptor.workflow_id}`;
    if (seen.has(key)) throw new TypeError("Duplicate workflow catalog entry");
    seen.add(key);
  }
}

function freezeValue(value: unknown): unknown {
  if (value === null || typeof value !== "object" || Object.isFrozen(value)) return value;
  if (Array.isArray(value)) {
    for (const item of value) freezeValue(item);
  } else {
    for (const item of Object.values(value)) freezeValue(item);
  }
  return Object.freeze(value);
}
