import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  _electron,
  expect,
  test,
  type ElectronApplication,
  type Page,
} from "@playwright/test";
import react from "@vitejs/plugin-react";
import { createServer, type ViteDevServer } from "vite";

const require = createRequire(import.meta.url);
const repositoryRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const desktopRoot = join(repositoryRoot, "apps", "desktop");
const fixtureMain = join(
  desktopRoot,
  "test",
  "fixtures",
  "renderer-layout-electron-main.cjs",
);
const electronExecutable = require("electron") as string;
const libraryControlChannel = "onepix-test:library-agent-control";
const libraryDiagnosticsChannel = "onepix-test:library-diagnostics";
const knowledgeResourcePath = join(
  repositoryRoot,
  "resources",
  "knowledge",
  "creative-briefing.v1.json",
);
const skillResourcePath = join(
  repositoryRoot,
  "resources",
  "skills",
  "library-management.v1.json",
);

interface LibraryFixtureDiagnostics {
  readonly active_skill_ids: readonly string[];
  readonly agent_audits: readonly {
    readonly action: string;
    readonly record_id: string;
    readonly result: string;
  }[];
  readonly last_agent_action: string;
  readonly retrieval_chunks: readonly {
    readonly citation: string;
    readonly content: string;
    readonly document_id: string;
  }[];
  readonly sequence: number;
}

let server: ViteDevServer | undefined;
let origin = "";

test.beforeAll(async () => {
  server = await createServer({
    configFile: false,
    logLevel: "silent",
    plugins: [react()],
    root: desktopRoot,
    server: { host: "127.0.0.1", port: 0, strictPort: false },
  });
  await server.listen();
  const address = server.httpServer?.address();
  if (address === null || address === undefined || typeof address === "string") {
    throw new Error("Configuration fixture server has no TCP address");
  }
  origin = `http://127.0.0.1:${address.port}`;
});

test.afterAll(async () => {
  await server?.close();
});

async function launchFixture(profile: string): Promise<ElectronApplication> {
  return _electron.launch({
    args: [fixtureMain, origin, profile, "1280", "800"],
    chromiumSandbox: true,
    cwd: desktopRoot,
    executablePath: electronExecutable,
    timeout: 20_000,
  });
}

async function installLibraryDiagnostics(application: ElectronApplication): Promise<void> {
  await application.evaluate(({ app, BrowserWindow, ipcMain }, channels) => {
    const symbol = Symbol.for("onepix.test.library-diagnostics.v1");
    const hook: { snapshot?: LibraryFixtureDiagnostics } = {};
    (app as typeof app & Record<symbol, unknown>)[symbol] = hook;
    ipcMain.on(channels.diagnostics, (_event, snapshot) => { hook.snapshot = snapshot; });
    BrowserWindow.getAllWindows()[0]?.webContents.send(channels.control, {
      operation: "snapshot",
    });
  }, { control: libraryControlChannel, diagnostics: libraryDiagnosticsChannel });
  await expect.poll(() => libraryDiagnostics(application)).not.toBeUndefined();
}

async function libraryDiagnostics(
  application: ElectronApplication,
): Promise<LibraryFixtureDiagnostics | undefined> {
  return application.evaluate(({ app }) => {
    const hook = (app as typeof app & Record<symbol, unknown>)[
      Symbol.for("onepix.test.library-diagnostics.v1")
    ];
    return hook !== null && typeof hook === "object" && "snapshot" in hook
      ? hook.snapshot as LibraryFixtureDiagnostics | undefined
      : undefined;
  });
}

async function runAgentAction(
  application: ElectronApplication,
  operation: "memory-delete" | "memory-upsert" | "skill-activate" | "skill-upsert",
): Promise<void> {
  const previousSequence = (await libraryDiagnostics(application))?.sequence ?? -1;
  await application.evaluate(({ BrowserWindow }, input) => {
    BrowserWindow.getAllWindows()[0]?.webContents.send(input.channel, {
      operation: input.operation,
    });
  }, { channel: libraryControlChannel, operation });
  await expect.poll(async () => (await libraryDiagnostics(application))?.sequence)
    .toBeGreaterThan(previousSequence);
  await expect.poll(async () => (await libraryDiagnostics(application))?.last_agent_action)
    .toBe(operation);
}

async function createProject(page: Page, name: string): Promise<void> {
  await page.getByRole("button", { exact: true, name: "Create folder project" }).click();
  await page.getByLabel("Project name").fill(name);
  await page.getByRole("button", { exact: true, name: "Create and open" }).click();
  await expect(page.getByTestId("project-scroll-region").getByText(name, { exact: true }))
    .toBeVisible();
}

async function openConfiguration(page: Page, name: string): Promise<void> {
  await page.getByTestId("configuration-nav").getByRole("button", {
    exact: true,
    name,
  }).click();
}

async function createMemory(
  page: Page,
  values: {
    readonly content: string;
    readonly id: string;
    readonly name: string;
    readonly scope?: string;
  },
): Promise<void> {
  await page.getByRole("button", { exact: true, name: "New memory" }).click();
  const form = page.getByRole("form", { name: "Memory details" });
  await form.getByLabel("Memory ID").fill(values.id);
  await form.getByLabel("Name").fill(values.name);
  await form.getByLabel("Content").fill(values.content);
  if (values.scope !== undefined) {
    await form.getByLabel("Scope").selectOption({ label: values.scope });
  }
  await form.getByRole("button", { exact: true, name: "Save memory" }).click();
  await expect(page.getByRole("button", { exact: true, name: `Select ${values.name}` }))
    .toBeVisible();
}

test("runs human and Agent Memory flows without leaking record bodies into approval summaries", async () => {
  const profile = await mkdtemp(join(tmpdir(), "onepix-configuration-memory-"));
  let application: ElectronApplication | undefined;
  try {
    application = await launchFixture(profile);
    const page = await application.firstWindow({ timeout: 20_000 });
    await installLibraryDiagnostics(application);
    await createProject(page, "Launch project");
    await openConfiguration(page, "Memory");

    const rejectedBoundaries = await page.evaluate(async () => {
      const rejects = async (action: () => Promise<unknown>): Promise<boolean> => {
        try {
          await action();
          return false;
        } catch {
          return true;
        }
      };
      const scope = { kind: "global" as const };
      const settings = await window.onePix.settings.get();
      return Promise.all([
        rejects(() => window.onePix.library.list({
          kind: "memory",
          limit: 20,
          offset: 0,
          search: 7,
        } as never)),
        rejects(() => window.onePix.library.list({
          kind: "memory",
          limit: 20,
          offset: 0,
          root_path: "/private/fixture",
        } as never)),
        rejects(() => window.onePix.library.mutate({
          expected_revision: -1,
          operation: "delete",
          record_id: "memory.invalid",
          schema_version: 1,
        })),
        rejects(() => window.onePix.library.mutate({
          authorization: "Bearer fixture-boundary-secret",
          expected_revision: null,
          operation: "delete",
          record_id: "memory.invalid",
          schema_version: 1,
        } as never)),
        rejects(() => window.onePix.library.mutate({
          expected_revision: null,
          operation: "upsert",
          record: {
            content: "界".repeat(10_923),
            kind: "memory",
            name: "Bounded memory",
            scope,
          },
          record_id: "memory.too-large",
          schema_version: 1,
        })),
        rejects(() => window.onePix.library.mutate({
          expected_revision: null,
          operation: "upsert",
          record: {
            kind: "skill",
            manifest: { allowed_tools: [], id: "invalid" },
            scope,
          },
          record_id: "skill.invalid-shape",
          schema_version: 1,
        } as never)),
        rejects(() => window.onePix.library.mutate({
          expected_revision: null,
          operation: "upsert",
          record: {
            kind: "skill",
            manifest: {
              allowed_tools: [{ id: "library.read", version: "1.0.0" }],
              id: "invalid-schema",
              input_schema: { root_path: "/private/fixture" },
              instructions: "Invalid portable schema fixture.",
              output_schema: { additionalProperties: false, properties: {}, type: "object" },
              schema_version: 1,
              version: "1.0.0",
            },
            scope,
          },
          record_id: "skill.invalid-schema",
          schema_version: 1,
        } as never)),
        rejects(() => window.onePix.settings.update({
          ...settings,
          authorization: "Bearer fixture-settings-secret",
        } as never)),
        rejects(() => window.onePix.settings.update({
          ...settings,
          nested: { auth: "opaque" },
        } as never)),
        rejects(() => window.onePix.settings.update({
          ...settings,
          nested: { private_key: "opaque" },
        } as never)),
        rejects(() => window.onePix.settings.update({
          ...settings,
          nested: { access_key: "opaque" },
        } as never)),
      ]);
    });
    expect(rejectedBoundaries).toEqual([
      true, true, true, true, true, true, true, true, true, true, true,
    ]);
    expect(await page.evaluate(async () => window.onePix.library.mutate({
      expected_revision: null,
      operation: "upsert",
      record: {
        content: `${"界".repeat(10_922)}ab`,
        kind: "memory",
        name: "Exact UTF-8 boundary",
        scope: { kind: "global" },
      },
      record_id: "memory.exact-boundary",
      schema_version: 1,
    }))).toMatchObject({ status: "applied" });
    expect(await page.evaluate(async () => window.onePix.library.mutate({
      expected_revision: 0,
      operation: "delete",
      record_id: "memory.exact-boundary",
      schema_version: 1,
    }))).toMatchObject({ status: "applied" });

    await createMemory(page, {
      content: "Use short editorial captions.",
      id: "memory.human-global",
      name: "Editorial tone",
    });
    await createMemory(page, {
      content: "Prefer the teal launch palette.",
      id: "memory.human-project",
      name: "Launch palette",
      scope: "Launch project",
    });

    const search = page.getByLabel("Search Memory");
    await search.fill("Launch palette");
    await expect(page.getByRole("button", { name: "Select Launch palette" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Select Editorial tone" })).toHaveCount(0);
    await search.fill("");
    await page.getByLabel("Scope").first().selectOption({ label: "Launch project" });
    await expect(page.getByRole("button", { name: "Select Launch palette" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Select Editorial tone" })).toHaveCount(0);
    await page.getByLabel("Scope").first().selectOption({ label: "All scopes" });

    await page.getByRole("button", { name: "Edit Editorial tone" }).click();
    const editor = page.getByRole("form", { name: "Memory details" });
    await editor.getByLabel("Content").fill("Use concise editorial captions.");
    await editor.getByRole("button", { exact: true, name: "Save memory" }).click();
    await page.getByRole("button", { name: "Select Editorial tone" }).click();
    await expect(page.getByRole("form", { name: "Memory details" }).getByLabel("Content"))
      .toHaveValue("Use concise editorial captions.");

    await page.getByRole("button", { name: "Delete Editorial tone" }).click();
    await page.getByRole("dialog", { name: "Delete Editorial tone" })
      .getByRole("button", { exact: true, name: "Confirm deletion" }).click();
    await expect(page.getByRole("button", { name: "Select Editorial tone" })).toHaveCount(0);

    await runAgentAction(application, "memory-upsert");
    await openConfiguration(page, "Knowledge");
    await openConfiguration(page, "Memory");
    await expect(page.getByRole("button", { name: "Select Agent launch note" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Select Agent launch note" }))
      .toContainText("Agent added");
    await expect.poll(async () => (await libraryDiagnostics(application!))?.agent_audits)
      .toContainEqual({ action: "upsert", record_id: "memory.agent-launch", result: "applied" });
    const beforeDeniedDelete = await page.evaluate(async () =>
      window.onePix.library.get("memory.agent-launch")
    );
    await runAgentAction(application, "memory-delete");
    await openConfiguration(page, "Skill library");
    const pending = page.getByRole("region", { name: "Pending operations" });
    await expect(pending).toContainText("Agent request · delete · memory.agent-launch");
    await expect(pending).not.toContainText("Keep the private launch concept unchanged");
    await expect.poll(async () => (await libraryDiagnostics(application!))?.agent_audits)
      .toContainEqual({
        action: "delete",
        record_id: "memory.agent-launch",
        result: "approval-required",
      });
    await pending.getByRole("button", {
      name: "Deny Agent delete memory.agent-launch",
    }).click();
    await expect(pending).not.toContainText("memory.agent-launch");

    await openConfiguration(page, "Memory");
    await expect(page.getByRole("button", { name: "Select Agent launch note" })).toBeVisible();
    const afterDeniedDelete = await page.evaluate(async () =>
      window.onePix.library.get("memory.agent-launch")
    );
    expect(afterDeniedDelete.record).toEqual(beforeDeniedDelete.record);
    await expect(page.locator("body")).not.toContainText(profile);
  } finally {
    await application?.close().catch(() => undefined);
    await rm(profile, { force: true, recursive: true });
  }
});

test("runs cited packaged Knowledge lifecycle and preserves a local document draft on conflict", async () => {
  const profile = await mkdtemp(join(tmpdir(), "onepix-configuration-knowledge-"));
  let application: ElectronApplication | undefined;
  try {
    const knowledgeBytesBefore = await readFile(knowledgeResourcePath);
    const knowledgeResource = JSON.parse(knowledgeBytesBefore.toString("utf8")) as {
      readonly collection_id: string;
      readonly description: string;
      readonly display_name: string;
      readonly documents: readonly {
        readonly content: string;
        readonly display_name: string;
        readonly document_id: string;
      }[];
      readonly version: string;
    };
    application = await launchFixture(profile);
    const page = await application.firstWindow({ timeout: 20_000 });
    await installLibraryDiagnostics(application);
    await openConfiguration(page, "Knowledge");

    const packagedProjection = await page.evaluate(async () => {
      const collection = await window.onePix.library.get("knowledge.creative-briefing");
      const documents = await Promise.all([
        "knowledge.creative-briefing.brief.outcome",
        "knowledge.creative-briefing.brief.constraints",
        "knowledge.creative-briefing.brief.tone",
      ].map((id) => window.onePix.library.get(id)));
      return { collection: collection.record, documents: documents.map(({ record }) => record) };
    });
    expect(packagedProjection.collection).toMatchObject({
      description: knowledgeResource.description,
      display_name: knowledgeResource.display_name,
      version: knowledgeResource.version,
    });
    expect(packagedProjection.documents).toEqual(knowledgeResource.documents.map((document) =>
      expect.objectContaining({
        collection_id: "knowledge.creative-briefing",
        content: document.content,
        display_name: document.display_name,
        id: `knowledge.creative-briefing.${document.document_id}`,
      })
    ));
    const initialRetrieval = (await libraryDiagnostics(application))?.retrieval_chunks;
    expect(initialRetrieval).toEqual(knowledgeResource.documents.map((document) => ({
      citation: `knowledge.creative-briefing.${document.document_id}@0`,
      content: document.content,
      document_id: `knowledge.creative-briefing.${document.document_id}`,
    })));

    const firstDocument = knowledgeResource.documents[0]!;
    await page.getByRole("button", { name: `Select ${firstDocument.display_name}` }).click();
    await expect(page.getByText("Managed citation available")).toBeVisible();
    await expect(page.getByText(firstDocument.content)).toBeVisible();

    await page.getByRole("button", { name: "Edit Creative briefing" }).click();
    const collectionEditor = page.getByRole("form", { name: "Knowledge" });
    await expect(collectionEditor).toContainText("Editing built-in content creates a local override");
    await collectionEditor.getByLabel("Description").fill("Local launch briefing rules");
    await collectionEditor.getByRole("button", { name: "Create local override" }).click();
    await expect(page.getByRole("button", { exact: true, name: "Select Creative briefing" }))
      .toContainText("Local override");
    await page.getByRole("button", { name: "Restore Creative briefing" }).click();
    await expect(page.getByRole("button", { exact: true, name: "Select Creative briefing" }))
      .toContainText("Built-in default");

    await page.getByRole("button", { name: "Disable local projection: Creative briefing" }).click();
    await page.getByRole("dialog", { name: "Disable local projection: Creative briefing" })
      .getByRole("button", { name: "Confirm disable" }).click();
    await expect(page.getByRole("button", { exact: true, name: "Select Creative briefing" }))
      .toContainText("Disabled default");
    await page.getByRole("button", { name: `Select ${firstDocument.display_name}` }).click();
    await expect(page.getByText("Unavailable for retrieval")).toBeVisible();
    await expect.poll(async () => (await libraryDiagnostics(application!))?.retrieval_chunks)
      .toEqual([]);

    await page.getByRole("button", { name: "Restore Creative briefing" }).click();
    await page.getByRole("button", { name: `Select ${firstDocument.display_name}` }).click();
    await expect(page.getByText("Retrievable", { exact: true })).toBeVisible();
    await expect(page.getByText(firstDocument.content, { exact: true })).toBeVisible();
    await expect.poll(async () => (await libraryDiagnostics(application!))?.retrieval_chunks)
      .toEqual(initialRetrieval);

    await page.getByRole("button", { exact: true, name: "New knowledge" }).click();
    const newCollection = page.getByRole("form", { name: "Knowledge" });
    await newCollection.getByLabel("Knowledge ID").fill("knowledge.local-notes");
    await newCollection.getByLabel("Name").fill("Local notes");
    await newCollection.getByLabel("Description").fill("Local collection");
    await newCollection.getByRole("button", { exact: true, name: "Save" }).click();
    await expect(page.getByRole("button", { name: "Select Local notes" })).toBeVisible();
    await page.getByRole("button", { name: "Select Local notes" }).click();

    await page.getByRole("button", { exact: true, name: "New document" }).click();
    const newDocument = page.getByRole("form", { name: "Knowledge document details" });
    await newDocument.getByLabel("Knowledge document ID").fill("knowledge.local-notes.launch");
    await newDocument.getByLabel("Document name").fill("Launch notes");
    await newDocument.getByLabel("Document content").fill("Initial launch notes");
    await newDocument.getByRole("button", { exact: true, name: "Save document" }).click();
    await expect(page.getByRole("button", { name: "Select Launch notes" })).toBeVisible();

    await page.getByRole("button", { name: "Edit Launch notes" }).click();
    const documentEditor = page.getByRole("form", { name: "Knowledge document details" });
    await documentEditor.getByLabel("Document content").fill("Keep this conflict draft");
    await page.evaluate(async () => {
      const detail = await window.onePix.library.get("knowledge.local-notes.launch");
      if (detail.record.kind !== "knowledge-document") throw new Error("Fixture document missing");
      await window.onePix.library.mutate({
        expected_revision: detail.record.revision,
        operation: "upsert",
        record: {
          collection_id: detail.record.collection_id,
          content: "Concurrent current content",
          display_name: detail.record.display_name,
          kind: "knowledge-document",
          scope: detail.record.scope,
        },
        record_id: detail.record.id,
        schema_version: 1,
      });
    });
    await documentEditor.getByRole("button", { exact: true, name: "Save document" }).click();
    await expect(documentEditor.getByRole("alert")).toContainText("Current revision");
    await expect(documentEditor.getByLabel("Document content"))
      .toHaveValue("Keep this conflict draft");
    await documentEditor.getByRole("button", { name: "Keep draft values" }).click();
    await documentEditor.getByRole("button", { name: "Retry save" }).click();
    await page.getByRole("button", { name: "Select Launch notes" }).click();
    await expect(page.getByText("Keep this conflict draft")).toBeVisible();

    await page.getByRole("button", { name: "Delete Launch notes" }).click();
    await page.getByRole("dialog", { name: "Delete Launch notes" })
      .getByRole("button", { exact: true, name: "Confirm deletion" }).click();
    await expect(page.getByRole("button", { name: "Select Launch notes" })).toHaveCount(0);
    expect(await readFile(knowledgeResourcePath)).toEqual(knowledgeBytesBefore);
    await expect(page.locator("body")).not.toContainText(profile);
  } finally {
    await application?.close().catch(() => undefined);
    await rm(profile, { force: true, recursive: true });
  }
});

test("validates an Agent Skill, approves activation, and restores exact built-in bytes", async () => {
  const profile = await mkdtemp(join(tmpdir(), "onepix-configuration-skill-"));
  let application: ElectronApplication | undefined;
  try {
    const skillBytesBefore = await readFile(skillResourcePath);
    const skillResource = JSON.parse(skillBytesBefore.toString("utf8")) as Record<string, unknown>;
    application = await launchFixture(profile);
    const page = await application.firstWindow({ timeout: 20_000 });
    await installLibraryDiagnostics(application);
    const semanticValidation = await page.evaluate(async () => {
      const manifest = (id: string) => ({
        allowed_tools: [{ id: "library.read", version: "1.0.0" }],
        execution: {
          allowed_commands: [{ id: "library.read", version: "1.0.0" }],
          completion_artifact_kinds: ["configuration-receipt"],
          max_retries: 1,
          max_turns: 8,
          worker_role: "library-management-worker",
        },
        id,
        input_schema: { additionalProperties: false, properties: {}, type: "object" },
        instructions: "Exercise deterministic semantic validation.",
        output_schema: { additionalProperties: false, properties: {}, type: "object" },
        schema_version: 1 as const,
        version: "1.0.0",
      });
      const unknownPipeline = await window.onePix.library.mutate({
        expected_revision: null,
        operation: "upsert",
        record: {
          kind: "skill",
          manifest: {
            ...manifest("unknown-pipeline"),
            pipeline: { id: "missing-pipeline", version: "1.0.0" },
          },
          scope: { kind: "global" },
        },
        record_id: "skill.unknown-pipeline",
        schema_version: 1,
      });
      const invalidScope = await window.onePix.library.mutate({
        expected_revision: null,
        operation: "upsert",
        record: {
          kind: "skill",
          manifest: { ...manifest("invalid-scope"), retrieval_scopes: ["artifact"] },
          scope: { kind: "global" },
        },
        record_id: "skill.invalid-scope",
        schema_version: 1,
      });
      const pipelineActivation = await window.onePix.library.mutate({
        expected_revision: 0,
        operation: "activate",
        record_id: "skill.unknown-pipeline",
        schema_version: 1,
      });
      const scopeActivation = await window.onePix.library.mutate({
        expected_revision: 0,
        operation: "activate",
        record_id: "skill.invalid-scope",
        schema_version: 1,
      });
      return { invalidScope, pipelineActivation, scopeActivation, unknownPipeline };
    });
    expect(semanticValidation.unknownPipeline).toMatchObject({
      issues: ["skill.unknown_pipeline"],
      status: "invalid",
    });
    expect(semanticValidation.invalidScope).toMatchObject({
      issues: ["skill.invalid_retrieval_scope"],
      status: "invalid",
    });
    expect(semanticValidation.pipelineActivation).toMatchObject({ status: "invalid" });
    expect(semanticValidation.scopeActivation).toMatchObject({ status: "invalid" });
    await expect.poll(async () => (await libraryDiagnostics(application!))?.active_skill_ids)
      .not.toContain("skill.unknown-pipeline");
    await expect.poll(async () => (await libraryDiagnostics(application!))?.active_skill_ids)
      .not.toContain("skill.invalid-scope");
    await runAgentAction(application, "skill-upsert");
    await openConfiguration(page, "Skill library");

    const invalidRow = page.getByRole("button", { name: "Select agent-draft" });
    await expect(invalidRow).toContainText("Invalid draft");
    await expect(invalidRow).toContainText("Unknown tool");
    await invalidRow.click();
    const skillEditor = page.getByRole("form", { name: "Skill details" });
    await expect(skillEditor.getByRole("button", { name: "Enable skill" })).toBeDisabled();
    await skillEditor.getByLabel("Tools (JSON)").fill(JSON.stringify([
      { id: "library.read", version: "1.0.0" },
    ]));
    await skillEditor.getByRole("button", { name: "Save skill draft" }).click();
    await expect(page.getByRole("button", { name: "Select agent-draft" }))
      .toContainText("Draft");
    await expect.poll(async () => (await libraryDiagnostics(application!))?.active_skill_ids)
      .not.toContain("skill.agent-draft");
    await runAgentAction(application, "skill-activate");

    await openConfiguration(page, "Memory");
    await openConfiguration(page, "Skill library");
    const pending = page.getByRole("region", { name: "Pending operations" });
    await expect(pending).toContainText("Agent request · enable · skill.agent-draft");
    await pending.getByRole("button", {
      name: "Approve Agent enable skill.agent-draft",
    }).click();
    await expect(page.getByRole("button", { name: "Select agent-draft" }))
      .toContainText("Enabled");
    await expect.poll(async () => (await libraryDiagnostics(application!))?.active_skill_ids)
      .toContain("skill.agent-draft");

    const packagedManifest = await page.evaluate(async () => {
      const detail = await window.onePix.library.get("skill.library-management");
      if (detail.record.kind !== "skill") throw new Error("Fixture Skill missing");
      return detail.record.definition.kind === "manifest-v1"
        ? detail.record.definition.manifest
        : undefined;
    });
    expect(packagedManifest).toEqual(skillResource);
    await page.getByRole("button", { name: "Disable library-management" }).click();
    await expect(page.getByRole("button", { name: "Select library-management" }))
      .toContainText("Disabled");
    await page.getByRole("button", { name: "Restore library-management" }).click();
    await expect(page.getByRole("button", { name: "Select library-management" }))
      .toContainText("Enabled");
    expect(await page.evaluate(async () => {
      const detail = await window.onePix.library.get("skill.library-management");
      if (detail.record.kind !== "skill") throw new Error("Fixture Skill missing");
      return detail.record.definition.kind === "manifest-v1"
        ? detail.record.definition.manifest
        : undefined;
    })).toEqual(skillResource);
    expect(await readFile(skillResourcePath)).toEqual(skillBytesBefore);
    await expect(page.locator("body")).not.toContainText(profile);
  } finally {
    await application?.close().catch(() => undefined);
    await rm(profile, { force: true, recursive: true });
  }
});
