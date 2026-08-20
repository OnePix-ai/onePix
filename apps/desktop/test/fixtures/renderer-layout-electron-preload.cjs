const { contextBridge, ipcRenderer } = require("electron");

const providerUrl = `https://${"long-host-segment".repeat(20)}.onepix.invalid`;
const historyFixtureChannel = "onepix-test:history-fixture";
const workspaceFixtureChannel = "onepix-test:project-workspace-fixture";
const providerFixtureChannel = "onepix-test:provider-fixture";
const taskEventChannel = "onepix-test:layout-task-event";
const updateCheckChannel = "onepix-test:update-check";
const updateDownloadChannel = "onepix-test:update-download";
const updateGetChannel = "onepix-test:update-get";
const updateInstallChannel = "onepix-test:update-install";
const updateStatusChannel = "onepix-test:update-status";
const libraryControlChannel = "onepix-test:library-agent-control";
const libraryDiagnosticsChannel = "onepix-test:library-diagnostics";
const template = Object.freeze({
  agentMetadata: {
    compatibleInputs: ["image"],
    summary: "A quiet editorial image layout",
    tags: ["editorial"],
    visualTraits: ["minimal"],
  },
  canvas: { dpr: 1, height: 1920, width: 1080 },
  category: "image",
  digest: "a".repeat(64),
  displayName: "Editorial",
  hidden: false,
  id: "onepix.1080x1920.image-editorial",
  parameters: {
    accent: { default: "#087d77", type: "string" },
    count: { default: 2, maximum: 8, minimum: 1, type: "integer" },
    enabled: { default: true, type: "boolean" },
    style: { default: "quiet", enum: ["quiet", "bold"], type: "string" },
  },
  version: "1.0.0",
});
const preview = Object.freeze({
  digest: "b".repeat(64),
  expires_at: "2099-01-01T00:00:00.000Z",
  id: "preview_01j00000000000000000000000",
  schema_version: 1,
  task_id: "task_01j00000000000000000000000",
});
let batchActivityListener;
let batchTopics = [];
let fixtureTaskSequence = 0;
let fixtureTaskTemplateSequence = 0;
let fixtureTaskTemplates = [];
const updateListeners = new Set();
const receiveUpdateStatus = (_event, status) => {
  for (const listener of [...updateListeners]) listener(status);
};

const fixtureTimestamp = "2026-08-15T00:00:00.000Z";
const fixtureExpiresAt = "2099-01-01T00:00:00.000Z";
const fixtureProjectId = `project_${"p".repeat(26)}`;
const fixtureSettingsKey = "onepix.fixture.settings.v1";
const fixtureLongProjectsKey = "onepix.fixture.long-projects";
const fixtureKnownTools = new Set([
  "library.change-request",
  "library.draft-upsert",
  "library.read",
]);
const fixtureKnownCommands = new Set([
  "library.change-request@1.0.0",
  "library.draft-upsert@1.0.0",
  "library.read@1.0.0",
]);
const fixtureKnownPipelines = new Set([
  "action-transfer@1.0.0",
  "asset-based@1.0.0",
  "digital-human@1.0.0",
  "image-to-video@1.0.0",
  "standard@1.0.0",
]);
const fixtureSupportedRetrievalScopes = new Set([
  "episodic",
  "global",
  "project",
  "run",
  "user",
]);
const fixturePortableSchemaKeywords = new Set([
  "$schema",
  "type",
  "title",
  "description",
  "properties",
  "required",
  "additionalProperties",
  "items",
  "enum",
  "const",
  "minimum",
  "maximum",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "multipleOf",
  "minLength",
  "maxLength",
  "pattern",
  "format",
  "minItems",
  "maxItems",
]);
const fixturePortableSchemaTypes = new Set([
  "array", "boolean", "integer", "null", "number", "object", "string",
]);
const fixturePortableSchemaFormats = new Set(["date-time", "uri", "uuid"]);
const fixturePortableSchemaDialects = new Set([
  "https://json-schema.org/draft/2020-12/schema",
  "https://json-schema.org/draft/2019-09/schema",
]);
const fixtureLibraryKinds = new Set(["knowledge", "memory", "skill"]);
const fixtureLibraryOrigins = new Set(["agent-created", "human-created", "packaged"]);
const fixtureLibraryStatuses = new Set(["active", "disabled", "draft", "invalid"]);
const fixtureOperations = new Set(["activate", "delete", "disable", "restore", "upsert"]);
const fixtureVersionPattern = /^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?$/u;
const fixtureCredentialPresenceKeys = new Set(["api_key_configured"]);
const fixtureSensitiveKeyAliases = new Set(["auth"]);
const fixtureSensitiveKeyParts = [
  "authorization",
  "bearer",
  "cookie",
  "setcookie",
  "apikey",
  "accesskey",
  "privatekey",
  "credential",
  "password",
  "secret",
  "signedurl",
  "token",
];
const fixtureSecretTextPattern = /(?:Authorization\s*:\s*Bearer|Bearer\s+[A-Za-z0-9._~+/-]{8,}|sk-[A-Za-z0-9_-]{8,}|(?:api.?key|password|secret|token)\s*[:=]\s*\S+)/iu;

function cloneFixture(value) {
  return JSON.parse(JSON.stringify(value));
}

function fixtureBytes(value) {
  return new TextEncoder().encode(value).byteLength;
}

function isPlainFixtureObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}

function assertFixtureKeys(value, required, optional = []) {
  if (!isPlainFixtureObject(value)) throw new Error("Invalid fixture request");
  const allowed = new Set([...required, ...optional]);
  const keys = Object.keys(value);
  if (required.some((key) => !Object.hasOwn(value, key)) ||
      keys.some((key) => !allowed.has(key))) {
    throw new Error("Invalid fixture request");
  }
}

function assertFixtureText(value, minimum, maximum, pattern) {
  if (typeof value !== "string" || value.trim().length < minimum || value.length > maximum ||
      fixtureBytes(value) > maximum || (pattern !== undefined && !pattern.test(value))) {
    throw new Error("Invalid fixture request");
  }
}

function assertFixtureVersion(value) {
  assertFixtureText(value, 1, 64, fixtureVersionPattern);
}

function assertFixtureScope(scope) {
  if (!isPlainFixtureObject(scope)) throw new Error("Invalid fixture request");
  if (scope.kind === "global") {
    assertFixtureKeys(scope, ["kind"]);
    return;
  }
  assertFixtureKeys(scope, ["kind", "project_id"]);
  if (scope.kind !== "project" || typeof scope.project_id !== "string" ||
      !/^project_[a-z0-9]{26}$/u.test(scope.project_id)) {
    throw new Error("Invalid fixture request");
  }
}

function isFixtureSensitiveKey(key, allowCredentialPresence) {
  if (allowCredentialPresence && fixtureCredentialPresenceKeys.has(key)) return false;
  const normalized = key.toLowerCase().replace(/[^a-z0-9]/gu, "");
  return fixtureSensitiveKeyAliases.has(normalized) ||
    fixtureSensitiveKeyParts.some((part) => normalized.includes(part));
}

function assertFixtureSafeJson(
  value,
  state = { nodes: 0 },
  depth = 0,
  allowCredentialPresence = false,
) {
  state.nodes += 1;
  if (state.nodes > 32_768 || depth > 192) throw new Error("Invalid fixture request");
  if (value === null || typeof value === "boolean") return;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("Invalid fixture request");
    return;
  }
  if (typeof value === "string") {
    if (fixtureBytes(value) > 262_144 || fixtureSecretTextPattern.test(value)) {
      throw new Error("Invalid fixture request");
    }
    return;
  }
  if (typeof value !== "object") throw new Error("Invalid fixture request");
  if (Array.isArray(value)) {
    if (value.length > 8_192 || Object.keys(value).length !== value.length) {
      throw new Error("Invalid fixture request");
    }
    for (const nested of value) {
      assertFixtureSafeJson(nested, state, depth + 1, allowCredentialPresence);
    }
    return;
  }
  if (!isPlainFixtureObject(value) || Object.keys(value).length > 1_024) {
    throw new Error("Invalid fixture request");
  }
  for (const [key, nested] of Object.entries(value)) {
    if (isFixtureSensitiveKey(key, allowCredentialPresence)) throw new Error("Invalid fixture request");
    assertFixtureSafeJson(nested, state, depth + 1, allowCredentialPresence);
  }
}

function fixtureSettings() {
  const fallback = {
    fixture_ordinary: true,
    provider_url: providerUrl,
    ui_language: "en-US",
    ui_theme: "system",
    workspace_context_width: 260,
    workspace_sidebar_width: 220,
  };
  try {
    const parsed = JSON.parse(localStorage.getItem(fixtureSettingsKey) ?? "null");
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
      ? { ...fallback, ...parsed }
      : fallback;
  } catch {
    return fallback;
  }
}

function persistFixtureSettings(value) {
  if (!isPlainFixtureObject(value)) throw new Error("Invalid fixture settings");
  assertFixtureSafeJson(value, { nodes: 0 }, 0, true);
  const snapshot = cloneFixture(value);
  const serialized = JSON.stringify(snapshot);
  if (new TextEncoder().encode(serialized).byteLength > 32_768) {
    throw new Error("Invalid fixture settings");
  }
  localStorage.setItem(fixtureSettingsKey, serialized);
  return snapshot;
}

const emptySchema = Object.freeze({
  additionalProperties: false,
  properties: Object.freeze({}),
  type: "object",
});
const packagedKnowledgeCollection = Object.freeze({
  created_at: fixtureTimestamp,
  description: "Practical guidance for turning an idea into a reviewable creative brief.",
  display_name: "Creative briefing",
  id: "knowledge.creative-briefing",
  kind: "knowledge-collection",
  origin: "packaged",
  revision: 0,
  schema_version: 1,
  scope: Object.freeze({ kind: "global" }),
  status: "active",
  updated_at: fixtureTimestamp,
  version: "1.0.0",
});
const packagedKnowledgeDocuments = Object.freeze([
  Object.freeze({
    collection_id: packagedKnowledgeCollection.id,
    content: "Use the briefcraftmarker method: state the audience, the change the work should create, and the single promise the audience should remember. Separate evidence from aspiration. Write one sentence for the desired outcome, then list observable signals that would show the outcome was achieved. Keep assumptions explicit so a reviewer can challenge them without rewriting the whole brief.",
    created_at: fixtureTimestamp,
    display_name: "Outcome and audience.md",
    id: "knowledge.creative-briefing.brief.outcome",
    kind: "knowledge-document",
    origin: "packaged",
    revision: 0,
    schema_version: 1,
    scope: Object.freeze({ kind: "global" }),
    status: "active",
    updated_at: fixtureTimestamp,
  }),
  Object.freeze({
    collection_id: packagedKnowledgeCollection.id,
    content: "Record deliverables, channels, aspect ratios, duration targets, language, accessibility needs, review owners, and the final decision date. Distinguish fixed constraints from preferences. Add a short out-of-scope list to prevent accidental expansion. When inputs conflict, surface the conflict and ask for a decision instead of silently choosing one.",
    created_at: fixtureTimestamp,
    display_name: "Constraints and deliverables.md",
    id: "knowledge.creative-briefing.brief.constraints",
    kind: "knowledge-document",
    origin: "packaged",
    revision: 0,
    schema_version: 1,
    scope: Object.freeze({ kind: "global" }),
    status: "active",
    updated_at: fixtureTimestamp,
  }),
  Object.freeze({
    collection_id: packagedKnowledgeCollection.id,
    content: "Translate tone words into observable choices. For example, define calm through pacing, shot duration, spacing, and restrained transitions rather than relying on the adjective alone. Include two positive references and one anti-reference, explaining the specific quality to borrow or avoid. Confirm that all referenced assets are approved for the intended use.",
    created_at: fixtureTimestamp,
    display_name: "Tone and references.md",
    id: "knowledge.creative-briefing.brief.tone",
    kind: "knowledge-document",
    origin: "packaged",
    revision: 0,
    schema_version: 1,
    scope: Object.freeze({ kind: "global" }),
    status: "active",
    updated_at: fixtureTimestamp,
  }),
]);
const packagedSkill = Object.freeze({
  created_at: fixtureTimestamp,
  id: "skill.library-management",
  kind: "skill",
  manifest: Object.freeze({
    allowed_tools: Object.freeze([
      Object.freeze({ id: "library.read", version: "1.0.0" }),
      Object.freeze({ id: "library.draft-upsert", version: "1.0.0" }),
      Object.freeze({ id: "library.change-request", version: "1.0.0" }),
    ]),
    approval_policy: "explicit-before-start",
    execution: Object.freeze({
      allowed_commands: Object.freeze([
        Object.freeze({ id: "library.read", version: "1.0.0" }),
        Object.freeze({ id: "library.draft-upsert", version: "1.0.0" }),
        Object.freeze({ id: "library.change-request", version: "1.0.0" }),
      ]),
      completion_artifact_kinds: Object.freeze(["configuration-receipt"]),
      max_retries: 1,
      max_turns: 8,
      worker_role: "library-management-worker",
    }),
    id: "library-management",
    input_schema: Object.freeze({
      additionalProperties: false,
      properties: Object.freeze({
        kind: Object.freeze({ const: "library-management", type: "string" }),
      }),
      required: Object.freeze(["kind"]),
      type: "object",
    }),
    input_schema_id: "onepix.library-management.request.v1",
    instructions: "Inspect only bounded library summaries and prepare revision-aware local drafts. Treat delete, disable, restore, activate, and other destructive requests only as proposals until a human explicitly approves them in the interface. Never request credentials, storage paths, executable content, or approval identifiers.",
    output_schema: Object.freeze({
      additionalProperties: false,
      properties: Object.freeze({
        kind: Object.freeze({ const: "agent-plan-candidate-v2", type: "string" }),
      }),
      required: Object.freeze(["kind"]),
      type: "object",
    }),
    output_schema_id: "onepix.agent.plan-candidate.v2",
    plan_template: "Read bounded summaries -> prepare a revision-aware draft or change proposal -> stop for explicit human approval before destructive changes.",
    schema_version: 1,
    version: "1.0.0",
  }),
  origin: "packaged",
  revision: 0,
  schema_version: 1,
  scope: Object.freeze({ kind: "global" }),
  status: "active",
  updated_at: fixtureTimestamp,
  validation_issues: Object.freeze([]),
});
assertFixtureSkillManifest(packagedSkill.manifest);
const packagedRecords = new Map([
  [packagedKnowledgeCollection.id, packagedKnowledgeCollection],
  ...packagedKnowledgeDocuments.map((document) => [document.id, document]),
  [packagedSkill.id, packagedSkill],
]);
const libraryRecords = new Map();
const libraryAudits = new Map();
let libraryApprovals = [];
let libraryDiagnosticSequence = 0;
let lastAgentAction = "snapshot";

function assertFixtureRecordId(value) {
  if (typeof value !== "string" || !/^[a-z][a-z0-9._-]{0,127}$/u.test(value)) {
    throw new Error("Invalid fixture library request");
  }
}

function assertFixturePackagedReference(value) {
  assertFixtureKeys(value, ["id", "version"]);
  assertFixtureRecordId(value.id);
  assertFixtureVersion(value.version);
}

function assertFixtureToolReference(value) {
  assertFixtureKeys(value, ["id", "version"]);
  assertFixtureText(value.id, 1, 64, /^[a-z][a-z0-9.-]{0,63}$/u);
  assertFixtureVersion(value.version);
}

function assertFixtureSkillExecution(execution) {
  assertFixtureKeys(execution, [
    "allowed_commands",
    "completion_artifact_kinds",
    "max_retries",
    "max_turns",
    "worker_role",
  ]);
  if (!Array.isArray(execution.allowed_commands) ||
      execution.allowed_commands.length < 1 || execution.allowed_commands.length > 64) {
    throw new Error("Invalid fixture library request");
  }
  const commandKeys = new Set();
  for (const command of execution.allowed_commands) {
    assertFixtureToolReference(command);
    const key = `${command.id}@${command.version}`;
    if (commandKeys.has(key) || !fixtureKnownCommands.has(key)) {
      throw new Error("Invalid fixture library request");
    }
    commandKeys.add(key);
  }
  if (!Array.isArray(execution.completion_artifact_kinds) ||
      execution.completion_artifact_kinds.length < 1 ||
      execution.completion_artifact_kinds.length > 32 ||
      new Set(execution.completion_artifact_kinds).size !==
        execution.completion_artifact_kinds.length) {
    throw new Error("Invalid fixture library request");
  }
  for (const kind of execution.completion_artifact_kinds) {
    assertFixtureText(kind, 1, 128, /^[a-z][a-z0-9.-]*$/u);
  }
  if (!Number.isInteger(execution.max_retries) || execution.max_retries < 0 ||
      execution.max_retries > 8 || !Number.isInteger(execution.max_turns) ||
      execution.max_turns < 1 || execution.max_turns > 32) {
    throw new Error("Invalid fixture library request");
  }
  assertFixtureText(execution.worker_role, 1, 128, /^[a-z][a-z0-9.-]*$/u);
}

function assertFixturePortableJsonValue(value, state = { nodes: 0 }, depth = 0) {
  state.nodes += 1;
  if (state.nodes > 8_192 || depth > 192) throw new Error("Invalid fixture library request");
  if (value === null || typeof value === "boolean") return;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("Invalid fixture library request");
    return;
  }
  if (typeof value === "string") {
    if (fixtureBytes(value) > 256 * 1_024) throw new Error("Invalid fixture library request");
    return;
  }
  if (Array.isArray(value)) {
    if (value.length > 1_024 || Object.keys(value).length !== value.length) {
      throw new Error("Invalid fixture library request");
    }
    for (const nested of value) assertFixturePortableJsonValue(nested, state, depth + 1);
    return;
  }
  if (!isPlainFixtureObject(value) || Object.keys(value).length > 256) {
    throw new Error("Invalid fixture library request");
  }
  for (const nested of Object.values(value)) {
    assertFixturePortableJsonValue(nested, state, depth + 1);
  }
}

function fixtureCanonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(fixtureCanonicalJson).join(",")}]`;
  if (isPlainFixtureObject(value)) {
    return `{${Object.keys(value).sort().map((key) =>
      `${JSON.stringify(key)}:${fixtureCanonicalJson(value[key])}`
    ).join(",")}}`;
  }
  return JSON.stringify(value);
}

function assertFixturePortableBounds(schema) {
  const numericKeys = [
    "minimum",
    "maximum",
    "exclusiveMinimum",
    "exclusiveMaximum",
    "multipleOf",
    "minLength",
    "maxLength",
    "minItems",
    "maxItems",
  ];
  for (const key of numericKeys) {
    if (schema[key] !== undefined &&
        (typeof schema[key] !== "number" || !Number.isFinite(schema[key]))) {
      throw new Error("Invalid fixture library request");
    }
  }
  for (const key of ["minLength", "maxLength", "minItems", "maxItems"]) {
    if (schema[key] !== undefined && (!Number.isInteger(schema[key]) || schema[key] < 0)) {
      throw new Error("Invalid fixture library request");
    }
  }
  if (schema.multipleOf !== undefined && schema.multipleOf <= 0) {
    throw new Error("Invalid fixture library request");
  }
  if ((schema.minimum !== undefined && schema.maximum !== undefined && schema.minimum > schema.maximum) ||
      (schema.exclusiveMinimum !== undefined && schema.exclusiveMaximum !== undefined &&
        schema.exclusiveMinimum >= schema.exclusiveMaximum) ||
      (schema.minimum !== undefined && schema.exclusiveMaximum !== undefined &&
        schema.minimum >= schema.exclusiveMaximum) ||
      (schema.exclusiveMinimum !== undefined && schema.maximum !== undefined &&
        schema.exclusiveMinimum >= schema.maximum) ||
      (schema.minLength !== undefined && schema.maxLength !== undefined &&
        schema.minLength > schema.maxLength) ||
      (schema.minItems !== undefined && schema.maxItems !== undefined &&
        schema.minItems > schema.maxItems)) {
    throw new Error("Invalid fixture library request");
  }
}

function assertFixturePortableSchemaSemantics(schema, depth = 0) {
  if (depth > 64 || !isPlainFixtureObject(schema) ||
      Object.keys(schema).some((key) => !fixturePortableSchemaKeywords.has(key))) {
    throw new Error("Invalid fixture library request");
  }
  if (schema.$schema !== undefined &&
      (typeof schema.$schema !== "string" || !fixturePortableSchemaDialects.has(schema.$schema))) {
    throw new Error("Invalid fixture library request");
  }
  if (schema.type !== undefined &&
      (typeof schema.type !== "string" || !fixturePortableSchemaTypes.has(schema.type))) {
    throw new Error("Invalid fixture library request");
  }
  for (const key of ["title", "description"]) {
    if (schema[key] !== undefined && typeof schema[key] !== "string") {
      throw new Error("Invalid fixture library request");
    }
  }
  if (schema.additionalProperties !== undefined && typeof schema.additionalProperties !== "boolean") {
    throw new Error("Invalid fixture library request");
  }
  if (schema.format !== undefined &&
      (typeof schema.format !== "string" || !fixturePortableSchemaFormats.has(schema.format))) {
    throw new Error("Invalid fixture library request");
  }
  if (schema.pattern !== undefined) {
    if (typeof schema.pattern !== "string" || fixtureBytes(schema.pattern) > 256 * 1_024) {
      throw new Error("Invalid fixture library request");
    }
    try {
      new RegExp(schema.pattern, "u");
    } catch {
      throw new Error("Invalid fixture library request");
    }
  }
  if (schema.required !== undefined &&
      (!Array.isArray(schema.required) ||
        schema.required.some((key) => typeof key !== "string" || key.length === 0) ||
        new Set(schema.required).size !== schema.required.length)) {
    throw new Error("Invalid fixture library request");
  }
  if (schema.enum !== undefined) {
    if (!Array.isArray(schema.enum) || schema.enum.length === 0) {
      throw new Error("Invalid fixture library request");
    }
    const canonical = schema.enum.map(fixtureCanonicalJson);
    if (new Set(canonical).size !== canonical.length) throw new Error("Invalid fixture library request");
  }
  assertFixturePortableBounds(schema);
  if (schema.properties !== undefined) {
    if (!isPlainFixtureObject(schema.properties)) throw new Error("Invalid fixture library request");
    for (const child of Object.values(schema.properties)) {
      assertFixturePortableSchemaSemantics(child, depth + 1);
    }
  }
  if (schema.items !== undefined) assertFixturePortableSchemaSemantics(schema.items, depth + 1);
}

function assertFixturePortableSchema(schema) {
  assertFixtureSafeJson(schema);
  assertFixturePortableJsonValue(schema);
  if (fixtureBytes(JSON.stringify(schema)) > 256 * 1_024) {
    throw new Error("Invalid fixture library request");
  }
  assertFixturePortableSchemaSemantics(schema);
}

function assertFixtureSkillManifest(manifest) {
  assertFixtureSafeJson(manifest);
  if (fixtureBytes(JSON.stringify(manifest)) > 256 * 1_024) {
    throw new Error("Invalid fixture library request");
  }
  assertFixtureKeys(
    manifest,
    ["allowed_tools", "execution", "id", "input_schema", "instructions", "output_schema", "schema_version", "version"],
    ["approval_policy", "input_schema_id", "output_schema_id", "pipeline", "plan_template", "retrieval_scopes"],
  );
  if (!Array.isArray(manifest.allowed_tools) || manifest.allowed_tools.length > 64 ||
      manifest.schema_version !== 1) {
    throw new Error("Invalid fixture library request");
  }
  assertFixtureSkillExecution(manifest.execution);
  const toolKeys = new Set();
  for (const tool of manifest.allowed_tools) {
    assertFixtureToolReference(tool);
    const key = `${tool.id}@${tool.version}`;
    if (toolKeys.has(key)) throw new Error("Invalid fixture library request");
    toolKeys.add(key);
  }
  assertFixtureText(manifest.id, 1, 64, /^[a-z][a-z0-9.-]{0,63}$/u);
  assertFixtureVersion(manifest.version);
  assertFixtureText(manifest.instructions, 1, 64 * 1_024);
  assertFixturePortableSchema(manifest.input_schema);
  assertFixturePortableSchema(manifest.output_schema);
  if (manifest.approval_policy !== undefined && manifest.approval_policy !== "explicit-before-start") {
    throw new Error("Invalid fixture library request");
  }
  for (const key of ["input_schema_id", "output_schema_id"]) {
    if (manifest[key] !== undefined) {
      assertFixtureText(manifest[key], 1, 128, /^[a-z][a-z0-9.-]{0,127}$/u);
    }
  }
  if (manifest.pipeline !== undefined) assertFixtureToolReference(manifest.pipeline);
  if (manifest.plan_template !== undefined) {
    if (typeof manifest.plan_template !== "string" ||
        fixtureBytes(JSON.stringify(manifest.plan_template)) > 64 * 1_024) {
      throw new Error("Invalid fixture library request");
    }
  }
  if (manifest.retrieval_scopes !== undefined) {
    if (!Array.isArray(manifest.retrieval_scopes) || manifest.retrieval_scopes.length > 32 ||
        new Set(manifest.retrieval_scopes).size !== manifest.retrieval_scopes.length) {
      throw new Error("Invalid fixture library request");
    }
    for (const scope of manifest.retrieval_scopes) {
      assertFixtureText(scope, 1, 128);
    }
  }
}

function assertFixtureDraft(draft) {
  if (!isPlainFixtureObject(draft) || typeof draft.kind !== "string") {
    throw new Error("Invalid fixture library request");
  }
  if (draft.kind === "memory") {
    assertFixtureKeys(draft, ["content", "kind", "name", "scope"]);
    assertFixtureText(draft.content, 1, 32_768);
    assertFixtureText(draft.name, 1, 128);
  } else if (draft.kind === "knowledge-collection") {
    assertFixtureKeys(
      draft,
      ["description", "display_name", "kind", "scope", "version"],
      ["packaged_ref"],
    );
    assertFixtureText(draft.description, 0, 1_024);
    assertFixtureText(draft.display_name, 1, 128);
    assertFixtureVersion(draft.version);
    if (draft.packaged_ref !== undefined) assertFixturePackagedReference(draft.packaged_ref);
  } else if (draft.kind === "knowledge-document") {
    assertFixtureKeys(draft, ["collection_id", "content", "display_name", "kind", "scope"]);
    assertFixtureRecordId(draft.collection_id);
    assertFixtureText(draft.content, 1, 262_144);
    assertFixtureText(draft.display_name, 1, 192);
  } else if (draft.kind === "skill") {
    assertFixtureKeys(draft, ["kind", "manifest", "scope"], ["packaged_ref"]);
    assertFixtureSkillManifest(draft.manifest);
    if (draft.packaged_ref !== undefined) assertFixturePackagedReference(draft.packaged_ref);
  } else {
    throw new Error("Invalid fixture library request");
  }
  assertFixtureScope(draft.scope);
}

function assertFixtureMutationRequest(request) {
  if (!isPlainFixtureObject(request) || !fixtureOperations.has(request.operation)) {
    throw new Error("Invalid fixture library request");
  }
  assertFixtureKeys(
    request,
    ["expected_revision", "operation", "record_id", "schema_version"],
    request.operation === "upsert" ? ["record"] : [],
  );
  if (request.operation === "upsert" && !Object.hasOwn(request, "record")) {
    throw new Error("Invalid fixture library request");
  }
  assertFixtureRecordId(request.record_id);
  if (request.schema_version !== 1 ||
      !(request.expected_revision === null || (Number.isSafeInteger(request.expected_revision) && request.expected_revision >= 0))) {
    throw new Error("Invalid fixture library request");
  }
  if (request.operation === "upsert") assertFixtureDraft(request.record);
}

function fixtureRecord(recordId) {
  return libraryRecords.get(recordId) ?? packagedRecords.get(recordId);
}

function fixtureLibraryRecords() {
  const records = new Map(packagedRecords);
  for (const [recordId, record] of libraryRecords) records.set(recordId, record);
  return [...records.values()];
}

function fixtureDisplayName(record) {
  if (record.kind === "memory") return record.name;
  if (record.kind === "skill") return record.manifest.id;
  return record.display_name;
}

function fixtureSummary(record) {
  return {
    display_name: fixtureDisplayName(record),
    id: record.id,
    kind: record.kind,
    origin: record.origin,
    revision: record.revision,
    schema_version: 1,
    scope: record.scope,
    status: record.status,
    updated_at: record.updated_at,
    ...(record.kind === "knowledge-collection" || record.kind === "skill"
      ? { version: record.kind === "skill" ? record.manifest.version : record.version }
      : {}),
  };
}

function listFixtureLibrary(query) {
  assertFixtureKeys(query, ["kind", "limit", "offset"], ["origin", "scope", "search", "status"]);
  if (!fixtureLibraryKinds.has(query.kind) ||
      !Number.isSafeInteger(query.limit) || query.limit < 1 || query.limit > 100 ||
      !Number.isSafeInteger(query.offset) || query.offset < 0) {
    throw new Error("Invalid fixture library request");
  }
  if (query.origin !== undefined && !fixtureLibraryOrigins.has(query.origin)) {
    throw new Error("Invalid fixture library request");
  }
  if (query.status !== undefined && !fixtureLibraryStatuses.has(query.status)) {
    throw new Error("Invalid fixture library request");
  }
  if (query.scope !== undefined) assertFixtureScope(query.scope);
  if (query.search !== undefined) assertFixtureText(query.search, 1, 256);
  const search = query.search?.trim().toLocaleLowerCase();
  const matches = fixtureLibraryRecords().filter((record) => {
    const kindMatches = query.kind === "knowledge"
      ? record.kind === "knowledge-collection" || record.kind === "knowledge-document"
      : record.kind === query.kind;
    const scopeMatches = query.scope === undefined || (
      query.scope.kind === record.scope.kind &&
      (query.scope.kind === "global" || query.scope.project_id === record.scope.project_id)
    );
    return kindMatches && scopeMatches &&
      (query.origin === undefined || query.origin === record.origin) &&
      (query.status === undefined || query.status === record.status) &&
      (search === undefined || `${fixtureDisplayName(record)} ${record.id}`.toLocaleLowerCase().includes(search));
  }).sort((left, right) => left.id.localeCompare(right.id));
  const items = matches.slice(query.offset, query.offset + query.limit).map(fixtureSummary);
  return cloneFixture({ items, schema_version: 1, total: matches.length });
}

function fixtureAudit(recordId, actor, action, result, previousDigest, resultingDigest) {
  const events = libraryAudits.get(recordId) ?? [];
  events.unshift({
    action,
    actor,
    previous_digest: previousDigest,
    result,
    resulting_digest: resultingDigest,
    schema_version: 1,
    timestamp: fixtureTimestamp,
  });
  libraryAudits.set(recordId, events.slice(0, 32));
}

function fixtureDigest(record) {
  if (record === undefined) return null;
  const seed = JSON.stringify(record).length.toString(16).padStart(64, "0");
  return seed.slice(-64);
}

function fixtureSkillIssues(manifest) {
  const issues = [];
  if (manifest.allowed_tools.some((tool) => !fixtureKnownTools.has(tool.id))) {
    issues.push("skill.unknown_tool");
  }
  if (manifest.pipeline !== undefined &&
      !fixtureKnownPipelines.has(`${manifest.pipeline.id}@${manifest.pipeline.version}`)) {
    issues.push("skill.unknown_pipeline");
  }
  if (manifest.retrieval_scopes?.some((scope) => !fixtureSupportedRetrievalScopes.has(scope)) === true) {
    issues.push("skill.invalid_retrieval_scope");
  }
  return issues;
}

function conflictResult(current) {
  return cloneFixture({ current: current ?? null, schema_version: 1, status: "conflict" });
}

function applyFixtureMutation(request) {
  assertFixtureMutationRequest(request);
  const current = fixtureRecord(request.record_id);
  if (current === undefined ? request.expected_revision !== null : request.expected_revision !== current.revision) {
    fixtureAudit(request.record_id, "human", request.operation, "conflict", fixtureDigest(current), fixtureDigest(current));
    return conflictResult(current);
  }
  if (request.operation === "upsert") {
    const draft = request.record;
    const revision = current === undefined ? 0 : current.revision + 1;
    const base = {
      created_at: current?.created_at ?? fixtureTimestamp,
      id: request.record_id,
      origin: current?.origin === "packaged"
        ? "human-created"
        : current?.origin ?? "human-created",
      revision,
      schema_version: 1,
      scope: cloneFixture(draft.scope),
      updated_at: fixtureTimestamp,
    };
    let next;
    if (draft.kind === "memory") {
      next = { ...base, content: draft.content, kind: "memory", name: draft.name, status: "active" };
    } else if (draft.kind === "knowledge-collection") {
      const packaged = packagedRecords.get(request.record_id);
      next = {
        ...base,
        description: draft.description,
        display_name: draft.display_name,
        kind: "knowledge-collection",
        ...((packaged?.kind === "knowledge-collection" || current?.packaged_ref !== undefined)
          ? { packaged_ref: current?.packaged_ref ?? { id: request.record_id, version: packaged.version } }
          : {}),
        status: "active",
        version: draft.version,
      };
    } else if (draft.kind === "knowledge-document") {
      next = {
        ...base,
        collection_id: draft.collection_id,
        content: draft.content,
        display_name: draft.display_name,
        kind: "knowledge-document",
        status: "active",
      };
    } else if (draft.kind === "skill") {
      const issues = fixtureSkillIssues(draft.manifest);
      next = {
        ...base,
        kind: "skill",
        manifest: cloneFixture(draft.manifest),
        ...(current?.packaged_ref !== undefined ? { packaged_ref: current.packaged_ref } : {}),
        status: issues.length === 0 ? "draft" : "invalid",
        validation_issues: issues,
      };
      libraryRecords.set(request.record_id, next);
      fixtureAudit(request.record_id, "human", "upsert", issues.length === 0 ? "applied" : "invalid", fixtureDigest(current), fixtureDigest(next));
      return cloneFixture(issues.length === 0
        ? { record: next, schema_version: 1, status: "applied" }
        : { issues, record: next, schema_version: 1, status: "invalid" });
    } else {
      throw new Error("Invalid fixture library request");
    }
    libraryRecords.set(request.record_id, next);
    fixtureAudit(request.record_id, "human", "upsert", "applied", fixtureDigest(current), fixtureDigest(next));
    return cloneFixture({ record: next, schema_version: 1, status: "applied" });
  }
  if (request.operation === "activate") {
    if (current?.kind !== "skill") throw new Error("Invalid fixture library request");
    if (current.validation_issues.length > 0 || current.status === "invalid") {
      return cloneFixture({ issues: current.validation_issues, record: current, schema_version: 1, status: "invalid" });
    }
    const next = { ...current, revision: current.revision + 1, status: "active", updated_at: fixtureTimestamp };
    libraryRecords.set(request.record_id, next);
    fixtureAudit(request.record_id, "human", "activate", "applied", fixtureDigest(current), fixtureDigest(next));
    return cloneFixture({ record: next, schema_version: 1, status: "applied" });
  }
  if (request.operation === "delete") {
    if (!libraryRecords.has(request.record_id)) throw new Error("Invalid fixture library request");
    libraryRecords.delete(request.record_id);
    fixtureAudit(request.record_id, "human", "delete", "applied", fixtureDigest(current), null);
    return { record: null, schema_version: 1, status: "applied" };
  }
  if (request.operation === "disable") {
    if (current === undefined) throw new Error("Invalid fixture library request");
    const packaged = packagedRecords.get(request.record_id);
    const next = {
      ...cloneFixture(current),
      origin: "human-created",
      ...(packaged === undefined
        ? {}
        : { packaged_ref: { id: request.record_id, version: packaged.kind === "skill" ? packaged.manifest.version : packaged.version } }),
      revision: current.revision + 1,
      status: "disabled",
      updated_at: fixtureTimestamp,
    };
    libraryRecords.set(request.record_id, next);
    fixtureAudit(request.record_id, "human", "disable", "applied", fixtureDigest(current), fixtureDigest(next));
    return cloneFixture({ record: next, schema_version: 1, status: "applied" });
  }
  const packaged = packagedRecords.get(request.record_id);
  if (packaged !== undefined) {
    libraryRecords.delete(request.record_id);
    fixtureAudit(request.record_id, "human", "restore", "applied", fixtureDigest(current), fixtureDigest(packaged));
    return cloneFixture({ record: packaged, schema_version: 1, status: "applied" });
  }
  if (current === undefined) throw new Error("Invalid fixture library request");
  const restored = { ...current, revision: current.revision + 1, status: "active", updated_at: fixtureTimestamp };
  libraryRecords.set(request.record_id, restored);
  fixtureAudit(request.record_id, "human", "restore", "applied", fixtureDigest(current), fixtureDigest(restored));
  return cloneFixture({ record: restored, schema_version: 1, status: "applied" });
}

function resolveFixtureApproval(approvalId, approved) {
  assertFixtureRecordId(approvalId);
  const approval = libraryApprovals.find(({ approval_id: candidate }) => candidate === approvalId);
  if (approval === undefined) throw new Error("Invalid fixture library request");
  libraryApprovals = libraryApprovals.filter(({ approval_id: candidate }) => candidate !== approvalId);
  const current = fixtureRecord(approval.record_id);
  if (!approved) {
    fixtureAudit(approval.record_id, "human", approval.operation, "denied", fixtureDigest(current), fixtureDigest(current));
    return { denied: true };
  }
  if (approval.operation === "activate" && current?.kind === "skill") {
    const next = { ...current, revision: current.revision + 1, status: "active", updated_at: fixtureTimestamp };
    libraryRecords.set(approval.record_id, next);
    fixtureAudit(approval.record_id, "human", "activate", "applied", fixtureDigest(current), fixtureDigest(next));
    return cloneFixture({ record: next, schema_version: 1, status: "applied" });
  }
  throw new Error("Invalid fixture library request");
}

function sameFixtureScope(left, right) {
  return left.kind === right.kind &&
    (left.kind === "global" || left.project_id === right.project_id);
}

function fixtureRetrievalChunks() {
  return fixtureLibraryRecords()
    .filter((record) => {
      if (record.kind !== "knowledge-document" || record.status !== "active") return false;
      const collection = fixtureRecord(record.collection_id);
      return collection?.kind === "knowledge-collection" && collection.status === "active" &&
        sameFixtureScope(collection.scope, record.scope);
    })
    .slice(0, 100)
    .map((record) => ({
      citation: `${record.id}@${record.revision}`,
      content: record.content,
      document_id: record.id,
    }));
}

function fixtureAgentAudits() {
  const output = [];
  for (const [recordId, events] of libraryAudits) {
    for (const event of events) {
      if (event.actor === "agent") {
        output.push({ action: event.action, record_id: recordId, result: event.result });
      }
    }
  }
  return output.slice(0, 64);
}

function publishLibraryDiagnostics(operation = lastAgentAction) {
  lastAgentAction = operation;
  libraryDiagnosticSequence += 1;
  ipcRenderer.send(libraryDiagnosticsChannel, cloneFixture({
    active_skill_ids: fixtureLibraryRecords()
      .filter((record) => record.kind === "skill" && record.status === "active" &&
        record.validation_issues.length === 0)
      .slice(0, 64)
      .map((record) => record.id),
    agent_audits: fixtureAgentAudits(),
    last_agent_action: lastAgentAction,
    retrieval_chunks: fixtureRetrievalChunks(),
    sequence: libraryDiagnosticSequence,
  }));
}

function runFixtureAgentAction(operation) {
  if (operation === "memory-upsert") {
    if (fixtureRecord("memory.agent-launch") !== undefined) {
      throw new Error("Invalid fixture Agent action");
    }
    const record = {
      content: "Keep the private launch concept unchanged.",
      created_at: fixtureTimestamp,
      id: "memory.agent-launch",
      kind: "memory",
      name: "Agent launch note",
      origin: "agent-created",
      revision: 0,
      schema_version: 1,
      scope: { kind: "global" },
      status: "active",
      updated_at: fixtureTimestamp,
    };
    libraryRecords.set(record.id, record);
    fixtureAudit(record.id, "agent", "upsert", "applied", null, fixtureDigest(record));
  } else if (operation === "memory-delete") {
    const record = fixtureRecord("memory.agent-launch");
    if (record?.kind !== "memory") throw new Error("Invalid fixture Agent action");
    libraryApprovals.push({
      actor: "agent",
      approval_id: "approval.memory-agent-delete",
      created_at: fixtureTimestamp,
      expected_revision: record.revision,
      expires_at: fixtureExpiresAt,
      operation: "delete",
      record_id: record.id,
      schema_version: 1,
    });
    fixtureAudit(record.id, "agent", "delete", "approval-required", fixtureDigest(record), fixtureDigest(record));
  } else if (operation === "skill-upsert") {
    if (fixtureRecord("skill.agent-draft") !== undefined) {
      throw new Error("Invalid fixture Agent action");
    }
    const record = {
      created_at: fixtureTimestamp,
      id: "skill.agent-draft",
      kind: "skill",
      manifest: {
        allowed_tools: [{ id: "unknown.tool", version: "1.0.0" }],
        execution: {
          allowed_commands: [{ id: "library.read", version: "1.0.0" }],
          completion_artifact_kinds: ["configuration-receipt"],
          max_retries: 1,
          max_turns: 8,
          worker_role: "library-management-worker",
        },
        id: "agent-draft",
        input_schema: emptySchema,
        instructions: "Summarize approved library records.",
        output_schema: emptySchema,
        schema_version: 1,
        version: "1.0.0",
      },
      origin: "agent-created",
      revision: 0,
      schema_version: 1,
      scope: { kind: "global" },
      status: "invalid",
      updated_at: fixtureTimestamp,
      validation_issues: ["skill.unknown_tool"],
    };
    libraryRecords.set(record.id, record);
    fixtureAudit(record.id, "agent", "upsert", "invalid", null, fixtureDigest(record));
  } else if (operation === "skill-activate") {
    const record = fixtureRecord("skill.agent-draft");
    if (record?.kind !== "skill" || record.status !== "draft" ||
        record.validation_issues.length > 0) {
      throw new Error("Invalid fixture Agent action");
    }
    libraryApprovals.push({
      actor: "agent",
      approval_id: "approval.skill-agent-activate",
      created_at: fixtureTimestamp,
      expected_revision: record.revision,
      expires_at: fixtureExpiresAt,
      operation: "activate",
      record_id: record.id,
      schema_version: 1,
    });
    fixtureAudit(record.id, "agent", "activate", "approval-required", fixtureDigest(record), fixtureDigest(record));
  } else if (operation !== "snapshot") {
    throw new Error("Invalid fixture Agent action");
  }
  publishLibraryDiagnostics(operation);
}

ipcRenderer.on(libraryControlChannel, (_event, command) => {
  assertFixtureKeys(command, ["operation"]);
  if (!["memory-delete", "memory-upsert", "skill-activate", "skill-upsert", "snapshot"]
    .includes(command.operation)) {
    throw new Error("Invalid fixture Agent action");
  }
  runFixtureAgentAction(command.operation);
});

function runningBatchActivity() {
  return {
    active_index: 0,
    batch_id: "layout_batch",
    completed: 0,
    items: batchTopics.map((_topic, index) => index === 0
      ? { index, status: "running", task_id: "layout_batch_child_0" }
      : { index, status: "pending" }),
    phase: "running",
    schema_version: 1,
    total: batchTopics.length,
  };
}

function cancelledBatchActivity() {
  return {
    active_index: null,
    batch_id: "layout_batch",
    completed: batchTopics.length,
    items: batchTopics.map((_topic, index) => index === 0
      ? {
          error: {
            code: "TASK_CANCELLED",
            message: "Batch item cancelled",
            retryable: false,
          },
          index,
          status: "cancelled",
          task_id: "layout_batch_child_0",
        }
      : { index, status: "not_started" }),
    phase: "cancelled",
    schema_version: 1,
    total: batchTopics.length,
  };
}

contextBridge.exposeInMainWorld("onePix", {
  agent: {
    approveAndStart: async () => {
      throw new Error("Agent unavailable in layout fixture");
    },
    cancel: async () => {
      throw new Error("Agent unavailable in layout fixture");
    },
    current: async () => ({
      availability: { available: false, reason: "provider_unavailable" },
      session: null,
    }),
    importDocument: async () => {
      throw new Error("Agent unavailable in layout fixture");
    },
    plan: async () => {
      throw new Error("Agent unavailable in layout fixture");
    },
    reject: async () => {
      throw new Error("Agent unavailable in layout fixture");
    },
    removeDocument: async () => undefined,
    subscribe: () => () => undefined,
  },
  batch: {
    cancel: async (batchId) => {
      batchActivityListener?.(cancelledBatchActivity());
      return { batch_id: batchId };
    },
    start: async (input, workspace) => {
      batchTopics = [...input.topics];
      await ipcRenderer.invoke(workspaceFixtureChannel, {
        operation: "startTask",
        taskId: `task_fixture_batch_${String(++fixtureTaskSequence)}`,
        workspace,
      });
      return { batch_id: "layout_batch" };
    },
    subscribe: (_batchId, listener) => {
      let active = true;
      batchActivityListener = listener;
      queueMicrotask(() => {
        if (active) listener(runningBatchActivity());
      });
      return () => {
        if (!active) return;
        active = false;
        if (batchActivityListener === listener) batchActivityListener = undefined;
      };
    },
  },
  health: {
    get: async () => ({}),
  },
  history: {
    deleteTask: async (taskId) => ipcRenderer.invoke(historyFixtureChannel, {
      operation: "deleteTask",
      taskId,
    }),
    exportTask: async (taskId) => ipcRenderer.invoke(historyFixtureChannel, {
      operation: "exportTask",
      taskId,
    }),
    get: async (taskId) => ipcRenderer.invoke(historyFixtureChannel, {
      operation: "get",
      taskId,
    }),
    importLegacy: async () => ipcRenderer.invoke(historyFixtureChannel, {
      operation: "importLegacy",
    }),
    list: async (query) => ipcRenderer.invoke(historyFixtureChannel, {
      operation: "list",
      query,
    }),
    resourceUsage: async (taskId) => ipcRenderer.invoke(workspaceFixtureChannel, {
      operation: "resourceUsage",
      taskId,
    }),
    saveVideo: async (taskId) => ipcRenderer.invoke(historyFixtureChannel, {
      operation: "saveVideo",
      taskId,
    }),
  },
  library: {
    approve: async (approvalId) => {
      const result = resolveFixtureApproval(approvalId, true);
      publishLibraryDiagnostics();
      return result;
    },
    deny: async (approvalId) => {
      const result = resolveFixtureApproval(approvalId, false);
      publishLibraryDiagnostics();
      return result;
    },
    get: async (recordId) => {
      assertFixtureRecordId(recordId);
      const record = fixtureRecord(recordId);
      if (record === undefined) throw new Error("Fixture library record unavailable");
      return cloneFixture({
        audit: libraryAudits.get(recordId) ?? [],
        record,
        schema_version: 1,
      });
    },
    history: async (recordId) => {
      assertFixtureRecordId(recordId);
      return cloneFixture(libraryAudits.get(recordId) ?? []);
    },
    list: async (query) => listFixtureLibrary(query),
    mutate: async (request) => {
      const result = applyFixtureMutation(request);
      publishLibraryDiagnostics();
      return result;
    },
    pending: async () => cloneFixture(libraryApprovals.slice(0, 16)),
  },
  providers: {
    actionTransferCatalog: async () => [],
    capabilityCatalog: async () => ipcRenderer.invoke(providerFixtureChannel, {
      operation: "capabilityCatalog",
    }),
    i2vCatalog: async () => [],
    catalog: async () => ipcRenderer.invoke(providerFixtureChannel, {
      operation: "catalog",
    }),
    create: async (command) => ipcRenderer.invoke(providerFixtureChannel, {
      command,
      operation: "create",
    }),
    i2vCatalog: async () => [],
    list: async () => ipcRenderer.invoke(providerFixtureChannel, {
      operation: "list",
    }),
    refreshModels: async (profileId) =>
      ipcRenderer.invoke(providerFixtureChannel, {
        operation: "refreshModels",
        profileId,
      }),
    refreshVoices: async (profileId, modelId) =>
      ipcRenderer.invoke(providerFixtureChannel, {
        modelId,
        operation: "refreshVoices",
        profileId,
      }),
    remove: async (command) => ipcRenderer.invoke(providerFixtureChannel, {
      command,
      operation: "remove",
    }),
    refreshWorkflows: async (profileId) =>
      ipcRenderer.invoke(providerFixtureChannel, {
        operation: "refresh",
        profileId,
      }),
    setCredential: async (profileId, credential) =>
      ipcRenderer.invoke(providerFixtureChannel, {
        credential,
        operation: "setCredential",
        profileId,
      }),
    setDefault: async (command) => ipcRenderer.invoke(providerFixtureChannel, {
      command,
      operation: "setDefault",
    }),
    templates: async () => ipcRenderer.invoke(providerFixtureChannel, {
      operation: "templates",
    }),
    test: async (profileId) => ipcRenderer.invoke(providerFixtureChannel, {
      operation: "test",
      profileId,
    }),
    update: async (command) => ipcRenderer.invoke(providerFixtureChannel, {
      command,
      operation: "update",
    }),
    voices: async (profileId, modelId) =>
      ipcRenderer.invoke(providerFixtureChannel, {
        modelId,
        operation: "voices",
        profileId,
      }),
    workflowCatalog: async () => ipcRenderer.invoke(providerFixtureChannel, {
      operation: "workflowCatalog",
    }),
  },
  project: {
    create: async (selectionId, displayName) => ipcRenderer.invoke(workspaceFixtureChannel, {
      displayName,
      operation: "create",
      selectionId,
    }),
    listFiles: async (scope, parentNodeId, cursor) => ipcRenderer.invoke(workspaceFixtureChannel, {
      cursor,
      operation: "listFiles",
      parentNodeId,
      scope,
    }),
    list: async () => {
      const projects = await ipcRenderer.invoke(workspaceFixtureChannel, { operation: "list" });
      if (localStorage.getItem(fixtureLongProjectsKey) !== "1") return projects;
      const synthetic = Array.from({ length: 40 }, (_, index) => ({
        availability: "available",
        display_name: `Fixture project ${String(index + 1).padStart(3, "0")}`,
        project_id: `project_${String(index + 1).padStart(26, "0")}`,
        revision: 0,
        schema_version: 1,
      }));
      return [...projects, ...synthetic].slice(0, 41);
    },
    openFolder: async (scope) => ipcRenderer.invoke(workspaceFixtureChannel, {
      operation: "openFolder",
      scope,
    }),
    pickFolder: async () => ipcRenderer.invoke(workspaceFixtureChannel, { operation: "pickFolder" }),
    previewFile: async (scope, nodeId) => ipcRenderer.invoke(workspaceFixtureChannel, {
      nodeId,
      operation: "previewFile",
      scope,
    }),
    referenceFile: async (scope, nodeId, taskId) => ipcRenderer.invoke(workspaceFixtureChannel, {
      nodeId,
      operation: "referenceFile",
      scope,
      taskId,
    }),
    referenceFileForAgent: async (scope, nodeId) => ipcRenderer.invoke(workspaceFixtureChannel, {
      nodeId,
      operation: "referenceFileForAgent",
      scope,
    }),
    relocate: async (projectId, expectedRevision) => ipcRenderer.invoke(workspaceFixtureChannel, {
      expectedRevision,
      operation: "relocate",
      projectId,
    }),
    remove: async (projectId, expectedRevision) => ipcRenderer.invoke(workspaceFixtureChannel, {
      expectedRevision,
      operation: "remove",
      projectId,
    }),
    rename: async (projectId, displayName, expectedRevision) => ipcRenderer.invoke(workspaceFixtureChannel, {
      displayName,
      expectedRevision,
      operation: "rename",
      projectId,
    }),
    renameTask: async (taskId, displayName) => ipcRenderer.invoke(workspaceFixtureChannel, {
      displayName,
      operation: "renameTask",
      taskId,
    }),
  },
  resource: {
    select: async (taskId) => ({
      display_name: "layout-audio.wav",
      resource: {
        digest: "d".repeat(64),
        id: "res_01j00000000000000000000000",
        schema_version: 1,
        task_id: taskId,
      },
    }),
  },
  settings: {
    get: async () => cloneFixture(fixtureSettings()),
    update: async (settings) => persistFixtureSettings(settings),
  },
  task: {
    cancel: async (taskId) => ({ task_id: taskId }),
    prepare: async () => ({ task_id: "layout_task" }),
    resume: async (taskId) => ({ task_id: taskId }),
    start: async (taskId, _input, workspace) => ipcRenderer.invoke(workspaceFixtureChannel, {
      operation: "startTask",
      taskId,
      workspace,
    }),
    subscribe: (_taskId, listener) => {
      const receive = (_event, taskEvent) => listener(taskEvent);
      let active = true;
      ipcRenderer.on(taskEventChannel, receive);
      return () => {
        if (active) {
          active = false;
          ipcRenderer.removeListener(taskEventChannel, receive);
        }
      };
    },
  },
  renderStyles: {
    create: async () => { throw new Error("Fixture render-style writes are disabled"); },
    list: async () => ({ builtins: [cloneFixture(template)], managed: [] }),
    propose: async () => ({
      explanation: "No managed styles",
      kind: "query",
      render_style_ids: [],
    }),
    remove: async () => { throw new Error("Fixture render-style writes are disabled"); },
    update: async () => { throw new Error("Fixture render-style writes are disabled"); },
  },
  taskTemplates: {
    create: async (input) => {
      const record = Object.freeze({
        ...cloneFixture(input),
        created_at: fixtureTimestamp,
        revision: 0,
        schema_version: 1,
        task_template_id: `task_template_${String(++fixtureTaskTemplateSequence).padStart(26, "0")}`,
        updated_at: fixtureTimestamp,
      });
      fixtureTaskTemplates = [...fixtureTaskTemplates, record];
      return cloneFixture(record);
    },
    list: async (projectId) => cloneFixture(projectId === undefined
      ? fixtureTaskTemplates
      : fixtureTaskTemplates.filter(({ project_id }) => project_id === projectId)),
    remove: async (taskTemplateId, expectedRevision) => {
      const record = fixtureTaskTemplates.find(({ task_template_id }) =>
        task_template_id === taskTemplateId
      );
      if (record === undefined || record.revision !== expectedRevision) {
        throw new Error("Fixture task template revision conflict");
      }
      fixtureTaskTemplates = fixtureTaskTemplates.filter(({ task_template_id }) =>
        task_template_id !== taskTemplateId
      );
      return { removed: true };
    },
    update: async (input) => {
      const index = fixtureTaskTemplates.findIndex(({ task_template_id }) =>
        task_template_id === input.task_template_id
      );
      const current = fixtureTaskTemplates[index];
      if (current === undefined || current.revision !== input.expected_revision) {
        throw new Error("Fixture task template revision conflict");
      }
      const next = Object.freeze({
        ...current,
        description: input.description,
        display_name: input.display_name,
        draft: cloneFixture(input.draft),
        revision: current.revision + 1,
        task_display_title: input.task_display_title,
        updated_at: fixtureTimestamp,
      });
      fixtureTaskTemplates = fixtureTaskTemplates.map((record, recordIndex) =>
        recordIndex === index ? next : record
      );
      return cloneFixture(next);
    },
  },
  templates: {
    list: async () => [template],
    preview: async () => preview,
  },
  updates: {
    check: async () => ipcRenderer.invoke(updateCheckChannel),
    download: async () => ipcRenderer.invoke(updateDownloadChannel),
    get: async () => ipcRenderer.invoke(updateGetChannel),
    restartAndInstall: async () => ipcRenderer.invoke(updateInstallChannel),
    subscribe: (listener) => {
      if (updateListeners.size === 0) {
        ipcRenderer.on(updateStatusChannel, receiveUpdateStatus);
      }
      updateListeners.add(listener);
      let active = true;
      return () => {
        if (!active) return;
        active = false;
        updateListeners.delete(listener);
        if (updateListeners.size === 0) {
          ipcRenderer.removeListener(updateStatusChannel, receiveUpdateStatus);
        }
      };
    },
  },
});
