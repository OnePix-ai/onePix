import { constants } from "node:fs";
import { lstat, open, readdir, rename, writeFile } from "node:fs/promises";
import { isAbsolute, join, normalize, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { skillManifestSchema, SkillRegistry } from "@onepix/skills";
import {
  createConfigurationToolDefinitions,
  createLibraryToolDefinitions,
  createMediaToolDefinitions,
  ToolRegistry,
} from "@onepix/tools";
import { parse as parseWithoutDuplicateKeys } from "json-dup-key-validator";

const mediaExecutionCommands = Object.freeze([
  Object.freeze({ id: "pipeline.execute", version: "1.0.0" }),
  Object.freeze({ id: "workspace.list", version: "1.0.0" }),
  Object.freeze({ id: "workspace.read-text", version: "1.0.0" }),
  Object.freeze({ id: "workspace.write-text", version: "1.0.0" }),
]);

function reviewedExecution(allowedCommands, completionArtifactKinds, workerRole) {
  return Object.freeze({
    allowedCommands: Object.freeze(allowedCommands),
    completionArtifactKinds: Object.freeze(completionArtifactKinds),
    maxRetries: 1,
    maxTurns: 8,
    workerRole,
  });
}

const reviewedSkills = Object.freeze({
  "action-transfer": Object.freeze({
    execution: reviewedExecution(mediaExecutionCommands, ["pipeline-task"], "action-transfer-worker"),
    executionKind: "action-transfer",
    file: "action-transfer.v1.json",
    pipeline: "action-transfer",
    tools: Object.freeze(["media.process", "media.render"]),
  }),
  "asset-based": Object.freeze({
    execution: reviewedExecution(mediaExecutionCommands, ["pipeline-task"], "asset-based-worker"),
    executionKind: "asset-based",
    file: "asset-based.v1.json",
    pipeline: "asset-based",
    tools: Object.freeze(["media.process", "media.render"]),
  }),
  batch: Object.freeze({
    execution: reviewedExecution(mediaExecutionCommands, ["pipeline-task"], "batch-worker"),
    executionKind: "batch",
    file: "batch.v1.json",
    pipeline: "standard",
    tools: Object.freeze(["media.process", "media.render", "speech.synthesize"]),
  }),
  "configuration-management": Object.freeze({
    execution: reviewedExecution([
      { id: "task-template.list", version: "1.0.0" },
      { id: "task-template.create", version: "1.0.0" },
      { id: "task-template.update", version: "1.0.0" },
      { id: "task-template.remove", version: "1.0.0" },
      { id: "render-style.list", version: "1.0.0" },
      { id: "render-style.create", version: "1.0.0" },
      { id: "render-style.update", version: "1.0.0" },
      { id: "render-style.remove", version: "1.0.0" },
      { id: "library.read", version: "1.0.0" },
      { id: "library.draft-upsert", version: "1.0.0" },
      { id: "library.change-request", version: "1.0.0" },
    ], ["configuration-receipt"], "configuration-management-worker"),
    executionKind: "configuration-management",
    file: "configuration-management.v1.json",
    inputSchemaId: "onepix.configuration-management.request.v1",
    pipeline: null,
    retrievalScopes: Object.freeze([]),
    tools: Object.freeze([
      "task-template.list",
      "task-template.create",
      "task-template.update",
      "task-template.remove",
      "render-style.list",
      "render-style.create",
      "render-style.update",
      "render-style.remove",
      "library.read",
      "library.draft-upsert",
      "library.change-request",
    ]),
  }),
  "digital-human": Object.freeze({
    execution: reviewedExecution(mediaExecutionCommands, ["pipeline-task"], "digital-human-worker"),
    executionKind: "digital-human",
    file: "digital-human.v1.json",
    pipeline: "digital-human",
    tools: Object.freeze(["media.process", "media.render", "speech.synthesize"]),
  }),
  "image-to-video": Object.freeze({
    execution: reviewedExecution(mediaExecutionCommands, ["pipeline-task"], "image-to-video-worker"),
    executionKind: "image-to-video",
    file: "image-to-video.v1.json",
    pipeline: "image-to-video",
    tools: Object.freeze(["media.process", "media.render"]),
  }),
  "library-management": Object.freeze({
    execution: reviewedExecution([
      { id: "library.read", version: "1.0.0" },
      { id: "library.draft-upsert", version: "1.0.0" },
      { id: "library.change-request", version: "1.0.0" },
    ], ["configuration-receipt"], "library-management-worker"),
    executionKind: "library-management",
    file: "library-management.v1.json",
    inputSchemaId: "onepix.library-management.request.v1",
    pipeline: null,
    retrievalScopes: Object.freeze([]),
    tools: Object.freeze([
      "library.read",
      "library.draft-upsert",
      "library.change-request",
    ]),
  }),
  "script-to-video": Object.freeze({
    execution: reviewedExecution(mediaExecutionCommands, ["pipeline-task"], "script-to-video-worker"),
    executionKind: "standard",
    file: "script-to-video.v1.json",
    pipeline: "standard",
    tools: Object.freeze(["media.process", "media.render", "speech.synthesize"]),
  }),
});

const expectedFiles = Object.freeze(
  Object.values(reviewedSkills).map(({ file }) => file).sort(compareText),
);
const retrievalScopes = Object.freeze(["run", "project", "user", "episodic"]);
const executableSyntax = /(?:=>|\b(?:eval|function|require)\s*\(|\b(?:import|export)\s+|(?:javascript|node):)/iu;

export async function compileAgentSkills({ acceptReviewedOutput, mode, repositoryRoot }) {
  if (
    (mode !== "check" && mode !== "write") ||
    !validRoot(repositoryRoot) ||
    (mode === "write" && acceptReviewedOutput !== true) ||
    (mode === "check" && acceptReviewedOutput !== undefined)
  ) {
    if (mode === "write" && acceptReviewedOutput !== true) {
      throw new TypeError("Agent Skill writes require --accept-reviewed-output");
    }
    throw new TypeError("Invalid Agent Skill compiler input");
  }
  const skillsRoot = join(repositoryRoot, "resources/skills");
  const rootMetadata = await lstat(skillsRoot);
  if (rootMetadata.isSymbolicLink() || !rootMetadata.isDirectory()) {
    throw new TypeError("Agent Skill root is invalid");
  }
  const entries = await readdir(skillsRoot, { withFileTypes: true });
  const actualFiles = entries.map(({ name }) => name).sort(compareText);
  if (
    actualFiles.length !== expectedFiles.length ||
    actualFiles.some((name, index) => name !== expectedFiles[index]) ||
    entries.some((entry) => !entry.isFile() || entry.isSymbolicLink())
  ) {
    throw new TypeError("Agent Skill file set differs from the reviewed catalog");
  }

  const manifests = [];
  const outputs = new Map();
  for (const fileName of expectedFiles) {
    const path = join(skillsRoot, fileName);
    const source = await readPinnedFile(path);
    let raw;
    try {
      raw = parseWithoutDuplicateKeys(source.toString("utf8"), false);
    } catch {
      throw new TypeError(`Agent Skill JSON is invalid: ${fileName}`);
    }
    let manifest;
    try {
      manifest = skillManifestSchema.parse(raw);
    } catch {
      throw new TypeError(`Agent Skill manifest is invalid: ${fileName}`);
    }
    validateReviewedManifest(fileName, manifest);
    const bytes = Buffer.from(`${canonicalJson(manifest)}\n`, "utf8");
    outputs.set(fileName, bytes);
    if (mode === "check" && !source.equals(bytes)) {
      throw new TypeError(`Agent Skill is not canonical: ${fileName}`);
    }
    manifests.push(manifest);
  }
  manifests.sort((left, right) => compareText(left.id, right.id));
  const findings = scanExecutableSyntax(manifests);
  if (findings.length !== 0) {
    throw new TypeError(`Agent Skill contains executable syntax: ${findings[0]}`);
  }
  const validationOnlyLibraryPort = Object.freeze({
    async list() {
      return Object.freeze([]);
    },
    async mutate(input) {
      return Object.freeze({ record_id: input.record_id, status: "conflict" });
    },
  });
  const validationOnlyConfigurationPort = Object.freeze({
    async createRenderStyle() { throw new Error("validation-only"); },
    async createTaskTemplate() { throw new Error("validation-only"); },
    async listRenderStyles() { return Object.freeze({ builtins: [], managed: [] }); },
    async listTaskTemplates() { return Object.freeze([]); },
    async removeRenderStyle() { return Object.freeze({ removed: true }); },
    async removeTaskTemplate() { return Object.freeze({ removed: true }); },
    async updateRenderStyle() { throw new Error("validation-only"); },
    async updateTaskTemplate() { throw new Error("validation-only"); },
  });
  new SkillRegistry(new ToolRegistry([
    ...createMediaToolDefinitions(),
    ...createConfigurationToolDefinitions(validationOnlyConfigurationPort),
    ...createLibraryToolDefinitions(validationOnlyLibraryPort),
  ]), manifests, [
    ...reviewedSkills["configuration-management"].tools.map((id) => ({ id, version: "1.0.0" })),
    { id: "pipeline.execute", version: "1.0.0" },
    { id: "workspace.list", version: "1.0.0" },
    { id: "workspace.read-text", version: "1.0.0" },
    { id: "workspace.write-text", version: "1.0.0" },
  ]);

  if (mode === "write") {
    for (const [fileName, bytes] of outputs) {
      const target = join(skillsRoot, fileName);
      const temporary = join(skillsRoot, `.${fileName}.${process.pid}.tmp`);
      await writeFile(temporary, bytes, { flag: "wx", mode: 0o644 });
      await rename(temporary, target);
    }
  }
  return Object.freeze({ manifests: Object.freeze(manifests) });
}

export function scanExecutableSyntax(value) {
  const findings = [];
  visitStrings(value, [], findings);
  return Object.freeze(findings.sort(compareText));
}

function validateReviewedManifest(fileName, manifest) {
  const reviewed = reviewedSkills[manifest.id];
  const pipelineMatches = reviewed?.pipeline === null
    ? manifest.pipeline === undefined
    : manifest.pipeline?.id === reviewed?.pipeline && manifest.pipeline?.version === "1.0.0";
  const expectedInputSchemaId = reviewed?.inputSchemaId ?? `onepix.execution.${manifest.id}.v1`;
  const expectedRetrievalScopes = reviewed?.retrievalScopes ?? retrievalScopes;
  const executionMatches = manifest.execution !== undefined &&
    canonicalJson(manifest.execution.allowed_commands) === canonicalJson(reviewed?.execution.allowedCommands) &&
    canonicalJson(manifest.execution.completion_artifact_kinds) ===
      canonicalJson(reviewed?.execution.completionArtifactKinds) &&
    manifest.execution.worker_role === reviewed?.execution.workerRole &&
    manifest.execution.max_turns === reviewed?.execution.maxTurns &&
    manifest.execution.max_retries === reviewed?.execution.maxRetries;
  if (
    reviewed === undefined ||
    reviewed.file !== fileName ||
    manifest.schema_version !== 1 ||
    manifest.version !== "1.0.0" ||
    manifest.approval_policy !== "explicit-before-start" ||
    !pipelineMatches ||
    !executionMatches ||
    manifest.input_schema_id !== expectedInputSchemaId ||
    manifest.output_schema_id !== "onepix.agent.plan-candidate.v2" ||
    canonicalJson(manifest.retrieval_scopes ?? []) !== canonicalJson(expectedRetrievalScopes) ||
    canonicalJson(manifest.allowed_tools.map(({ id }) => id)) !== canonicalJson(reviewed.tools) ||
    manifest.allowed_tools.some(({ version }) => version !== "1.0.0") ||
    manifest.input_schema?.properties?.kind?.const !== reviewed.executionKind ||
    manifest.output_schema?.properties?.kind?.const !== "agent-plan-candidate-v2" ||
    typeof manifest.plan_template !== "string" ||
    !manifest.plan_template.toLowerCase().includes("approval")
  ) {
    throw new TypeError(`Agent Skill does not match the reviewed catalog: ${fileName}`);
  }
}

function visitStrings(value, path, findings) {
  if (typeof value === "string") {
    if (executableSyntax.test(value)) findings.push(path.join("."));
    return;
  }
  if (value === null || typeof value !== "object") return;
  if (Array.isArray(value)) {
    for (const [index, entry] of value.entries()) visitStrings(entry, [...path, String(index)], findings);
    return;
  }
  for (const key of Object.keys(value).sort(compareText)) {
    visitStrings(value[key], [...path, key], findings);
  }
}

function canonicalJson(value) {
  if (value === null || typeof value === "boolean" || typeof value === "string") {
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError("Agent Skill is not canonical JSON");
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (typeof value !== "object") throw new TypeError("Agent Skill is not canonical JSON");
  return `{${Object.keys(value).sort(compareText).map((key) =>
    `${JSON.stringify(key)}:${canonicalJson(value[key])}`
  ).join(",")}}`;
}

async function readPinnedFile(path) {
  const before = await lstat(path);
  if (before.isSymbolicLink() || !before.isFile() || before.nlink !== 1 || before.size > 262_144) {
    throw new TypeError("Agent Skill file is invalid");
  }
  const handle = await open(
    path,
    constants.O_RDONLY |
      (typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0),
  );
  try {
    const bytes = await handle.readFile();
    const [opened, current] = await Promise.all([handle.stat(), lstat(path)]);
    if (
      bytes.byteLength > 262_144 ||
      !opened.isFile() ||
      !current.isFile() ||
      current.isSymbolicLink() ||
      opened.nlink !== 1 ||
      current.nlink !== 1 ||
      opened.dev !== before.dev ||
      opened.ino !== before.ino ||
      current.dev !== before.dev ||
      current.ino !== before.ino
    ) {
      throw new TypeError("Agent Skill file identity changed");
    }
    return bytes;
  } finally {
    await handle.close().catch(() => undefined);
  }
}

function validRoot(value) {
  return typeof value === "string" &&
    isAbsolute(value) &&
    !value.includes("\u0000") &&
    normalize(value) === value &&
    resolve(value) === value;
}

function compareText(left, right) {
  return Buffer.compare(Buffer.from(left, "utf8"), Buffer.from(right, "utf8"));
}

function parseArguments(args) {
  if (args.length === 1 && args[0] === "--check") return "check";
  if (
    args.length === 2 &&
    args[0] === "--write" &&
    args[1] === "--accept-reviewed-output"
  ) return "write";
  throw new TypeError(
    "Usage: compile-agent-skills.mjs --check | --write --accept-reviewed-output",
  );
}

async function main() {
  const mode = parseArguments(process.argv.slice(2));
  const repositoryRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
  const result = await compileAgentSkills({
    ...(mode === "write" ? { acceptReviewedOutput: true } : {}),
    mode,
    repositoryRoot,
  });
  process.stdout.write(`AGENT_SKILLS_${mode.toUpperCase()}_PASS manifests=${result.manifests.length}\n`);
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
