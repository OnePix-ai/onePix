import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { _electron, expect, test, type ElectronApplication } from "@playwright/test";
import { taskSessionPageViewSchema,taskSessionDetailViewSchema,type TaskSessionDetailViewV1 } from "@onepix/contracts";
import {projectIdSchema,taskAgentFileReferenceSchema,type TaskAgentFileReference} from "@onepix/domain";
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
const fixtureProjectId = `project_${"p".repeat(26)}`;
const fixtureCapabilitySelectionKey = JSON.stringify([
  "provider_profile_00000000000000000000000000",
  "deterministic",
  "fixture",
  null,
]);

let server: ViteDevServer | undefined;
let origin = "";

async function workspaceFixtureCalls(application: ElectronApplication): Promise<readonly {
  readonly operation: string;
  readonly scope?: { readonly kind: string; readonly project_id?: string };
  readonly workspace?: { readonly output_policy: string; readonly project_id?: string };
  readonly receipt?: TaskAgentFileReference;
}[]> {
  return application.evaluate(({ app }) => {
    const hook = (app as typeof app & Record<symbol, unknown>)[
      Symbol.for("onepix.test.project-workspace-fixture.v1")
    ];
    if (hook === null || typeof hook !== "object" ||
      !("snapshot" in hook) || typeof hook.snapshot !== "function") {
      throw new Error("Project workspace fixture diagnostics are unavailable");
    }
    return hook.snapshot().calls;
  });
}

async function workspaceFixtureOpenedRoots(
  application: ElectronApplication,
): Promise<readonly string[]> {
  return application.evaluate(({ app }) => {
    const hook = (app as typeof app & Record<symbol, unknown>)[
      Symbol.for("onepix.test.project-workspace-fixture.v1")
    ];
    if (hook === null || typeof hook !== "object" ||
      !("snapshot" in hook) || typeof hook.snapshot !== "function") {
      throw new Error("Project workspace fixture diagnostics are unavailable");
    }
    const snapshot: unknown = hook.snapshot();
    if (snapshot === null || typeof snapshot !== "object" ||
      !("openedRoots" in snapshot) || !Array.isArray(snapshot.openedRoots)) {
      throw new Error("Project workspace fixture opened-root evidence is unavailable");
    }
    return snapshot.openedRoots as readonly string[];
  });
}

async function transitionWorkspaceFixtureTask(
  application: ElectronApplication,
  title: string,
  transition: "pause" | "resume",
): Promise<void> {
  await application.evaluate(({ app }, request) => {
    const hook = (app as typeof app & Record<symbol, unknown>)[
      Symbol.for("onepix.test.project-workspace-fixture.v1")
    ];
    if (hook === null || typeof hook !== "object" ||
      !("transitionTask" in hook) || typeof hook.transitionTask !== "function") {
      throw new Error("Project workspace fixture task controls are unavailable");
    }
    hook.transitionTask(request.title, request.transition);
  }, { title, transition });
}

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
    throw new Error("Project workspace fixture server has no TCP address");
  }
  origin = `http://127.0.0.1:${address.port}`;
});

test.afterAll(async () => {
  await server?.close();
});

async function launchWorkspaceFixture(
  profile: string,
  width = 1280,
  height = 800,
  durableTasks = false,
  conversationDetail?:TaskSessionDetailViewV1,
): Promise<ElectronApplication> {
  return _electron.launch({
    args: [fixtureMain, origin, profile, String(width), String(height)],
    chromiumSandbox: true,
    cwd: desktopRoot,
    executablePath: electronExecutable,
    env: { ...process.env, ONEPIX_LAYOUT_DURABLE_TASKS: durableTasks ? "true" : "false",...(conversationDetail?{ONEPIX_LAYOUT_CONVERSATION_DETAIL:JSON.stringify(taskSessionDetailViewSchema.parse(conversationDetail))}:{}) },
    timeout: 20_000,
  });
}

async function createNamedProject(page: import("@playwright/test").Page, name: string): Promise<void> {
  await page.getByRole("button", { exact: true, name: "Create folder project" }).click();
  await page.getByLabel("Project name").fill(name);
  await page.getByRole("button", { exact: true, name: "Create and open" }).click();
  await expect(page.getByTestId("project-scroll-region").getByText(name, { exact: true }))
    .toBeVisible();
}

async function ensureManualCreation(page: import("@playwright/test").Page): Promise<void> {
  const toggle = page.getByRole("switch", {
    exact: true,
    name: "Manual parameters",
  });
  if (await toggle.getAttribute("aria-checked") !== "true") await toggle.click();
}

async function openTaskSettings(page: import("@playwright/test").Page): Promise<void> {
  await expect(page.getByRole("group", { exact: true, name: "Task settings" })).toBeVisible();
}

async function startBatchTask(
  page: import("@playwright/test").Page,
  title: string,
  projectName?: string,
): Promise<void> {
  await page.getByRole("button", { exact: true, name: "New task" }).click();
  await ensureManualCreation(page);
  await openTaskSettings(page);
  await page.getByRole("textbox", { exact: true, name: "Name" }).fill(title);
  if (projectName !== undefined) {
    await page.getByRole("combobox", { exact: true, name: "Project" }).selectOption({ label: projectName });
  }
  await page.getByRole("button", { exact: true, name: "Batch" }).click();
  await page.getByRole("textbox", { name: "Topics" }).fill(`${title} topic`);
  await selectBatchCapabilities(page);
  await page.getByRole("button", { exact: true, name: "Create" }).click();
  await page.getByRole("button", { name: "Cancel batch" }).click();
}

async function selectBatchCapabilities(
  page: import("@playwright/test").Page,
): Promise<void> {
  for (const name of ["Topics provider", "Speech", "Visual"]) {
    await page.getByRole("combobox", { name }).selectOption(
      fixtureCapabilitySelectionKey,
    );
  }
}

async function expectCompleteMetrics(
  page: import("@playwright/test").Page,
  activeDuration: string,
): Promise<void> {
  await expect(page.getByLabel("Requests")).toHaveText("12");
  await expect(page.getByLabel("Input tokens")).toHaveText("12,345");
  await expect(page.getByLabel("Output tokens")).toHaveText("6,789");
  await expect(page.getByLabel("First-response latency")).toHaveText("842 ms");
  await expect(page.getByLabel("Active execution duration")).toHaveText(activeDuration);
  await expect(page.getByLabel("Cache hit rate")).toHaveText("75%");
  await expect(page.getByLabel("Cache hit rate")).toHaveAttribute("title", /6\/8/u);
}

type FixtureRootState = "empty" | "large" | "normal" | "symlink" | "unreadable";

async function prepareFixtureRoot(
  profile: string,
  state: FixtureRootState = "normal",
): Promise<string> {
  const root = join(profile, "selected-project-root");
  await mkdir(root, { recursive: true });
  if (state === "normal") {
    await mkdir(join(root, "Source"), { recursive: true });
    await writeFile(join(root, "brief.txt"), "Safe fixture preview", "utf8");
    await writeFile(join(root, "reference.png"), "opaque fixture image", "utf8");
    await writeFile(join(root, "Source", "reference.png"), "nested fixture image", "utf8");
  } else if (state === "large") {
    await Promise.all(Array.from({ length: 200 }, (_, index) => writeFile(
      join(root, `asset-${String(index + 1).padStart(3, "0")}.txt`),
      "x",
      "utf8",
    )));
  } else if (state === "symlink") {
    await writeFile(join(root, "safe-note.txt"), "safe", "utf8");
    await symlink("safe-note.txt", join(root, "ignored-link.txt"));
  } else if (state === "unreadable") {
    await writeFile(join(root, "private.txt"), "private", "utf8");
    await chmod(root, 0o000);
  }
  return root;
}

test("creates, restores, and browses an opaque folder-backed project through real Electron", async () => {
  const profile = await mkdtemp(join(tmpdir(), "onepix-project-workspace-"));
  let application: ElectronApplication | undefined;
  try {
    application = await launchWorkspaceFixture(profile);
    const page = await application.firstWindow({ timeout: 20_000 });
    await page.waitForLoadState("domcontentloaded");

    await page.getByRole("button", { exact: true, name: "Create folder project" }).click();
    await expect(page.getByRole("dialog", { name: "Create folder project" })).toBeVisible();
    await page.getByRole("button", { exact: true, name: "Create and open" }).click();
    await expect(page.getByTestId("project-scroll-region").getByText("Spring launch", {
      exact: true,
    })).toBeVisible();
    await expect(page.getByRole("heading", { exact: true, name: "Project files" })).toBeVisible();
    await page.getByRole("button", { exact: true, name: "Source" }).click();
    await expect(page.getByTitle("Source/reference.png", { exact: true })).toBeVisible();
    await page.getByRole("button", { exact: true, name: "brief.txt" }).click();
    await page.getByRole("button", { exact: true, name: "File preview" }).click();
    const preview = page.getByRole("dialog", { exact: true, name: "brief.txt" });
    await expect(preview.locator(".project-file-text-preview")).toHaveText("Safe fixture preview");
    await preview.getByRole("button", { exact: true, name: "Close" }).click();
    await page.getByRole("button", { exact: true, name: "Open project folder" }).click();
    expect((await workspaceFixtureCalls(application)).findLast((call) =>
      call.operation === "openFolder"
    )).toMatchObject({ scope: { kind: "project" } });
    expect(await workspaceFixtureOpenedRoots(application)).toEqual([
      join(profile, "selected-project-root"),
    ]);
    await expect(page.locator("body")).not.toContainText(profile);

    await application.close();
    application = await launchWorkspaceFixture(profile);
    const restarted = await application.firstWindow({ timeout: 20_000 });
    await restarted.waitForLoadState("domcontentloaded");
    await expect(restarted.getByTestId("project-scroll-region").getByText("Spring launch", {
      exact: true,
    }))
      .toBeVisible();
    await expect(restarted.locator("body")).not.toContainText(profile);
  } finally {
    await application?.close().catch(() => undefined);
    await rm(profile, { force: true, recursive: true });
  }
});

test("persists clamped wide separator widths after a real Electron restart", async () => {
  const profile = await mkdtemp(join(tmpdir(), "onepix-project-layout-"));
  let application: ElectronApplication | undefined;
  try {
    application = await launchWorkspaceFixture(profile);
    const page = await application.firstWindow({ timeout: 20_000 });
    const sidebar = page.getByRole("separator", { name: "Resize project sidebar" });
    const context = page.getByRole("separator", { name: "Resize context panel" });
    await expect(sidebar).toHaveAttribute("aria-valuenow", "220");
    await expect(context).toHaveAttribute("aria-valuenow", "260");
    const sidebarBox = await sidebar.boundingBox();
    if (sidebarBox === null) throw new Error("Sidebar separator has no pointer hit target");
    await page.mouse.move(sidebarBox.x + 2, sidebarBox.y + 10);
    await page.mouse.down();
    await page.mouse.move(sidebarBox.x + 34, sidebarBox.y + 10);
    await page.mouse.up();
    await expect(sidebar).toHaveAttribute("aria-valuenow", "252");
    await sidebar.dblclick();
    await expect(sidebar).toHaveAttribute("aria-valuenow", "220");
    await sidebar.focus();
    await sidebar.press("Shift+ArrowRight");
    await context.focus();
    await context.press("Shift+ArrowLeft");
    await expect(sidebar).toHaveAttribute("aria-valuenow", "252");
    await expect(context).toHaveAttribute("aria-valuenow", "292");
    await expect.poll(() => page.evaluate(() => ({
      center: document.querySelector("main")?.getBoundingClientRect().width,
      overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
    }))).toEqual({ center: 736, overflow: false });

    await context.focus();
    await context.press("End");
    await sidebar.focus();
    await sidebar.press("End");
    await context.focus();
    await context.press("Home");
    await expect(sidebar).toHaveAttribute("aria-valuenow", "360");
    await expect(context).toHaveAttribute("aria-valuenow", "278");
    await expect.poll(() => page.evaluate(() => {
      const sidebarWidth = Number(document.querySelector(
        "[aria-label='Resize project sidebar']",
      )?.getAttribute("aria-valuenow"));
      const contextWidth = Number(document.querySelector(
        "[aria-label='Resize context panel']",
      )?.getAttribute("aria-valuenow"));
      return {
        centralBudget: innerWidth - sidebarWidth - contextWidth - 2,
        centerAtLeastMinimum: (document.querySelector("main")?.getBoundingClientRect().width ?? 0) >= 640,
        overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      };
    })).toEqual({ centralBudget: 640, centerAtLeastMinimum: true, overflow: false });

    await application.close();
    application = await launchWorkspaceFixture(profile);
    const restarted = await application.firstWindow({ timeout: 20_000 });
    await expect(restarted.getByRole("separator", { name: "Resize project sidebar" }))
      .toHaveAttribute("aria-valuenow", "360");
    await expect(restarted.getByRole("separator", { name: "Resize context panel" }))
      .toHaveAttribute("aria-valuenow", "278");

    await application.close();
    application = await launchWorkspaceFixture(profile, 1_100, 800);
    const reclamped = await application.firstWindow({ timeout: 20_000 });
    await expect(reclamped.getByRole("separator", { name: "Resize project sidebar" }))
      .toHaveAttribute("aria-valuenow", "238");
    await expect(reclamped.getByRole("separator", { name: "Resize context panel" }))
      .toHaveAttribute("aria-valuenow", "220");
    expect(await reclamped.evaluate(() => ({
      centralBudget: innerWidth - 238 - 220 - 2,
      centerAtLeastMinimum: (document.querySelector("main")?.getBoundingClientRect().width ?? 0) >= 640,
      overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
    }))).toEqual({ centralBudget: 640, centerAtLeastMinimum: true, overflow: false });

  } finally {
    await application?.close().catch(() => undefined);
    await rm(profile, { force: true, recursive: true });
  }
});

test("fails closed after its real root moves, relocates it, and preserves root bytes", async () => {
  const profile = await mkdtemp(join(tmpdir(), "onepix-project-unavailable-"));
  const selectedRoot = await prepareFixtureRoot(profile);
  const sentinel = join(selectedRoot, "user-sentinel.txt");
  const movedRoot = join(profile, "relocated-project-root");
  let application: ElectronApplication | undefined;
  try {
    await writeFile(sentinel, "preserve-me", "utf8");
    application = await launchWorkspaceFixture(profile);
    const page = await application.firstWindow({ timeout: 20_000 });
    await createNamedProject(page, "Moved root");
    await application.close();
    await rename(selectedRoot, movedRoot);
    application = await launchWorkspaceFixture(profile);
    const moved = await application.firstWindow({ timeout: 20_000 });
    await expect(moved.getByTestId("project-scroll-region").getByText("Moved root", {
      exact: true,
    })).toBeVisible();
    await expect(moved.getByText("Folder unavailable")).toHaveCount(2);
    await moved.getByRole("button", { exact: true, name: "Relocate Moved root" }).click();
    await expect(moved.getByText("Folder unavailable")).toHaveCount(0);
    await moved.getByRole("button", { exact: true, name: "Create a task in Moved root" }).click();
    await expect(moved.getByRole("button", { exact: true, name: "brief.txt" })).toBeVisible();
    expect(await readFile(join(movedRoot, "user-sentinel.txt"), "utf8")).toBe("preserve-me");
    expect((await workspaceFixtureCalls(application)).some((call) =>
      call.operation === "relocate"
    )).toBe(true);
  } finally {
    await application?.close().catch(() => undefined);
    await rm(profile, { force: true, recursive: true });
  }
});

for (const [state, name, expected] of [
  ["empty", "Empty actual root", "This folder is empty"],
  ["unreadable", "Unreadable actual root", "Folder unavailable"],
  ["symlink", "Symlink-containing actual root", "safe-note.txt"],
] as const) test(`handles ${name} root without exposing a filesystem path`, async () => {
  const profile = await mkdtemp(join(tmpdir(), "onepix-project-root-state-"));
  const root = await prepareFixtureRoot(profile, state);
  let application: ElectronApplication | undefined;
  try {
    application = await launchWorkspaceFixture(profile);
    const page = await application.firstWindow({ timeout: 20_000 });
    await createNamedProject(page, name);
    await expect(page.getByText(expected).first()).toBeVisible();
    if (state === "symlink") {
      await expect(page.getByText("ignored-link.txt", { exact: true })).toHaveCount(0);
    }
    const body = await page.locator("body").innerText();
    expect(body).not.toContain(profile);
    expect(body).not.toMatch(/\/(?:Users|private|tmp)\//u);
  } finally {
    await application?.close().catch(() => undefined);
    await chmod(root, 0o700).catch(() => undefined);
    await rm(profile, { force: true, recursive: true });
  }
});

test("keeps a 200-entry fixture root bounded to its own file panel", async () => {
  const profile = await mkdtemp(join(tmpdir(), "onepix-project-large-root-"));
  await prepareFixtureRoot(profile, "large");
  let application: ElectronApplication | undefined;
  try {
    application = await launchWorkspaceFixture(profile);
    const page = await application.firstWindow({ timeout: 20_000 });
    await createNamedProject(page, "Large root");
    await expect(page.getByRole("button", { exact: true, name: "asset-200.txt" })).toBeVisible();
    expect(await page.evaluate(() => ({
      overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      treeScrolls: (() => {
        const tree = document.querySelector<HTMLElement>(".project-file-tree");
        return tree !== null && tree.scrollHeight >= tree.clientHeight;
      })(),
    }))).toEqual({ overflow: false, treeScrolls: true });
  } finally {
    await application?.close().catch(() => undefined);
    await rm(profile, { force: true, recursive: true });
  }
});

test("starts one project task and one global task then groups them under the project and Other", async () => {
  const profile = await mkdtemp(join(tmpdir(), "onepix-project-task-groups-"));
  let application: ElectronApplication | undefined;
  try {
    application = await launchWorkspaceFixture(profile);
    const page = await application.firstWindow({ timeout: 20_000 });
    await createNamedProject(page, "Spring launch");
    await page.getByRole("button", { exact: true, name: "New task" }).click();
    await ensureManualCreation(page);
    await openTaskSettings(page);
    await page.getByRole("textbox", { exact: true, name: "Name" }).fill("Project batch");
    await page.getByRole("combobox", { exact: true, name: "Project" }).selectOption({ label: "Spring launch" });
    await page.getByRole("button", { exact: true, name: "Batch" }).click();
    await page.getByRole("textbox", { name: "Topics" }).fill("Project topic");
    await selectBatchCapabilities(page);
    await page.getByRole("button", { exact: true, name: "Create" }).click();
    await page.getByRole("button", { name: "Cancel batch" }).click();
    await page.getByRole("button", { exact: true, name: "New task" }).click();
    await ensureManualCreation(page);
    await openTaskSettings(page);
    await page.getByRole("textbox", { exact: true, name: "Name" }).fill("Global batch");
    await page.getByRole("button", { exact: true, name: "Batch" }).click();
    await page.getByRole("textbox", { name: "Topics" }).fill("Global topic");
    await selectBatchCapabilities(page);
    await page.getByRole("button", { exact: true, name: "Create" }).click();
    await page.getByRole("button", { name: "Cancel batch" }).click();
    await page.getByRole("button", { exact: true, name: "Expand Spring launch" }).click();
    await expect(page.getByRole("button", { exact: true, name: "Project batch" })).toBeVisible();
    await expect(page.getByRole("button", { exact: true, name: "Global batch" })).toBeVisible();
    const currentTasks = taskSessionPageViewSchema.parse(await page.evaluate(() =>
      window.onePix.taskSession.list({ schema_version: 1, page_size: 100 })));
    expect(currentTasks.items.filter(task => ["Project batch", "Global batch"].includes(task.display_title)))
      .toHaveLength(2);
    const starts = (await workspaceFixtureCalls(application)).filter((call) =>
      call.operation === "startTask"
    );
    expect(starts).toHaveLength(2);
    expect(starts.map((call) => call.workspace)).toEqual([
      { display_title: "Project batch", output_policy: "project", project_id: fixtureProjectId },
      { display_title: "Global batch", output_policy: "global" },
    ]);
  } finally {
    await application?.close().catch(() => undefined);
    await rm(profile, { force: true, recursive: true });
  }
});

test("explicitly references a project image into the prepared Motion task", async () => {
  const profile = await mkdtemp(join(tmpdir(), "onepix-project-direct-reference-"));
  let application: ElectronApplication | undefined;
  try {
    application = await launchWorkspaceFixture(profile);
    const page = await application.firstWindow({ timeout: 20_000 });
    await createNamedProject(page, "Spring launch");
    await page.getByRole("button", { exact: true, name: "New task" }).click();
    await ensureManualCreation(page);
    await openTaskSettings(page);
    await page.getByRole("combobox", { exact: true, name: "Project" }).selectOption({ label: "Spring launch" });
    await page.getByRole("button", { exact: true, name: "Motion" }).click({ timeout: 3_000 });
    await expect.poll(async () => (await workspaceFixtureCalls(application!)).some((call) =>
      call.operation === "listFiles" && call.scope?.kind === "project" &&
        call.scope.project_id === fixtureProjectId,
    ), { timeout: 3_000 }).toBe(true);
    await page.getByRole("button", { exact: true, name: "reference.png" }).click({ timeout: 3_000 });
    const reference = page.getByRole("button", { exact: true, name: "Reference in current task" });
    await expect(reference).toBeEnabled({ timeout: 3_000 });
    await reference.click();
    expect((await workspaceFixtureCalls(application)).findLast((call) =>
      call.operation === "referenceFile"
    )).toMatchObject({
      scope: { kind: "project", project_id: fixtureProjectId },
    });
  } finally {
    await application?.close().catch(() => undefined);
    await rm(profile, { force: true, recursive: true });
  }
});

test("explicitly captures a project document into the current Agent task", async () => {
  const profile = await mkdtemp(join(tmpdir(), "onepix-project-agent-reference-"));
  let application: ElectronApplication | undefined;
  try {
    application = await launchWorkspaceFixture(profile, 1280, 800, true);
    const page = await application.firstWindow({ timeout: 20_000 });
    await createNamedProject(page, "Spring launch");
    await page.getByRole("button", { exact: true, name: "New task" }).click();
    await openTaskSettings(page);
    await page.getByRole("combobox", { exact: true, name: "Project" }).selectOption({ label: "Spring launch" });
    await page.getByRole("button", { exact: true, name: "brief.txt" }).click();
    const original = await readFile(join(profile, "selected-project-root", "brief.txt"));
    await page.getByRole("button", { exact: true, name: "Reference in current task" }).click();
    const references = page.getByRole("group", { exact: true, name: "Added context" });
    await expect(references.getByText("brief.txt", { exact: true })).toBeVisible();
    const capture = (await workspaceFixtureCalls(application)).findLast(call => call.operation === "captureFileForCreation");
    expect(capture).toMatchObject({ scope: { kind: "project", project_id: fixtureProjectId } });
    expect(taskAgentFileReferenceSchema.parse(capture?.receipt)).toMatchObject({ display_name: "brief.txt", kind: "text", digest: createHash("sha256").update(original).digest("hex"), scope: { kind: "project", project_id: fixtureProjectId } });
    expect(await readFile(join(profile, "selected-project-root", "brief.txt"))).toEqual(original);
    expect(await page.evaluate(async scope => {
      try { await window.onePix.project.captureFileForCreation!(scope,`project_node_${"t".repeat(26)}`); return false; } catch { return true; }
    }, {kind:"project" as const,project_id:projectIdSchema.parse(`project_${"x".repeat(26)}`)})).toBe(true);
  } finally {
    await application?.close().catch(() => undefined);
    await rm(profile, { force: true, recursive: true });
  }
});

for(const existing of [false,true])test(`selects directory context in ${existing?"an existing":"a new"} Agent task`,async()=>{
 const profile=await mkdtemp(join(tmpdir(),"onepix-project-directory-reference-"));let application:ElectronApplication|undefined;
 try{
  await prepareFixtureRoot(profile);
  const detail=taskSessionDetailViewSchema.parse({schema_version:1,task_session_id:`task_session_${"d".repeat(26)}`,created_at:"2026-11-02T00:00:00Z",updated_at:"2026-11-02T00:00:00Z",display_title:"Directory task",kind:"agent",phase:"draft",revision:0,output_policy:"project",project_id:fixtureProjectId,agent_attempt_ids:[],agent_composition:{schema_version:3,source_selections:{knowledge:[],skills:[]}},conversation:[],runs:[]});
  application=await launchWorkspaceFixture(profile,1280,800,true,existing?detail:undefined);
  const page=await application.firstWindow({timeout:20_000});await createNamedProject(page,"Spring launch");
  if(existing){await page.getByRole("button",{exact:true,name:"Expand Spring launch"}).click();await page.getByRole("button",{exact:true,name:"Directory task"}).click();}
  else{await page.getByRole("button",{exact:true,name:"New task"}).click();await openTaskSettings(page);await page.getByRole("combobox",{exact:true,name:"Project"}).selectOption({label:"Spring launch"});}
  await page.getByRole("button",{exact:true,name:"Add context"}).click();
  const picker=page.getByRole("dialog",{exact:true,name:"Files and directories"});
  await picker.getByRole("button",{exact:true,name:"Source"}).click();
  await picker.getByRole("button",{exact:true,name:"Reference in current task"}).click();
  const composer = page.getByRole("group", { exact: true, name: "Agent composer" });
  const addedContext = composer.getByRole("group", { exact: true, name: "Added context" });
  await expect(addedContext.getByText("Source", { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  const capture=(await workspaceFixtureCalls(application)).findLast(call=>call.operation==="captureFileForCreation");
  expect(taskAgentFileReferenceSchema.parse(capture?.receipt)).toMatchObject({kind:"directory",display_name:"Source",scope:{kind:"project",project_id:fixtureProjectId}});
  const trayPrecedesToolbar = await addedContext.evaluate(tray => {
    const toolbar = tray.closest(".agent-composer")?.querySelector(".agent-composer-toolbar");
    return toolbar != null && (tray.compareDocumentPosition(toolbar) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
  });
  expect(trayPrecedesToolbar).toBe(true);
  if(existing){
   const readSaved=async()=>taskSessionDetailViewSchema.parse(await page.evaluate(task_session_id=>window.onePix.taskSession.get({schema_version:1,task_session_id}),detail.task_session_id));
   const saved=await readSaved();expect(saved.agent_composition).toMatchObject({schema_version:3,file_references:[capture?.receipt]});
   await page.reload();expect((await readSaved()).agent_composition).toEqual(saved.agent_composition);
   await page.getByRole("button",{exact:true,name:"Expand Spring launch"}).click();await page.getByRole("button",{exact:true,name:"Directory task"}).click();
   await expect(addedContext.getByText("Source", { exact: true })).toBeVisible();
  }
 }finally{await application?.close().catch(()=>undefined);await rm(profile,{force:true,recursive:true});}
});

test("renames then removes a project without changing an unrelated disk sentinel", async () => {
  test.setTimeout(20_000);
  const profile = await mkdtemp(join(tmpdir(), "onepix-project-remove-"));
  const root = await prepareFixtureRoot(profile);
  const sentinel = join(root, "sentinel.txt");
  let application: ElectronApplication | undefined;
  try {
    await writeFile(sentinel, "keep", "utf8");
    application = await launchWorkspaceFixture(profile);
    const page = await application.firstWindow({ timeout: 20_000 });
    await createNamedProject(page, "Spring launch");
    await page.getByRole("button", { name: "More actions for Spring launch" }).click({ timeout: 3_000 });
    await page.getByRole("menuitem", { exact: true, name: "Rename project" }).click({ timeout: 3_000 });
    await page.getByRole("textbox", { name: "Rename Spring launch" }).fill("Renamed launch");
    await page.getByRole("button", { exact: true, name: "Save project name" }).click({ timeout: 3_000 });
    await expect(page.getByTestId("project-scroll-region").getByText("Renamed launch", {
      exact: true,
    })).toBeVisible();
    await page.getByRole("button", { name: "More actions for Renamed launch" }).click({ timeout: 3_000 });
    await page.getByRole("menuitem", { exact: true, name: "Remove project from onePix" }).click({ timeout: 3_000 });
    await page.getByRole("button", { exact: true, name: "Remove" }).click({ timeout: 3_000 });
    await expect(page.getByTestId("project-scroll-region").getByText("Renamed launch", {
      exact: true,
    })).toHaveCount(0);
    expect(await readFile(sentinel, "utf8")).toBe("keep");
  } finally {
    await application?.close().catch(() => undefined);
    await rm(profile, { force: true, recursive: true });
  }
});

test("renames and deletes a completed task through icon-only task actions", async () => {
  const profile = await mkdtemp(join(tmpdir(), "onepix-project-task-menu-"));
  let application: ElectronApplication | undefined;
  try {
    application = await launchWorkspaceFixture(profile);
    const page = await application.firstWindow({ timeout: 20_000 });
    await createNamedProject(page, "Spring launch");
    await page.getByRole("button", { exact: true, name: "New task" }).click();
    await ensureManualCreation(page);
    await openTaskSettings(page);
    await page.getByRole("textbox", { exact: true, name: "Name" }).fill("Completed task");
    await page.getByRole("combobox", { exact: true, name: "Project" }).selectOption({ label: "Spring launch" });
    await page.getByRole("button", { exact: true, name: "Batch" }).click();
    await page.getByRole("textbox", { name: "Topics" }).fill("topic");
    await selectBatchCapabilities(page);
    await page.getByRole("button", { exact: true, name: "Create" }).click();
    await page.getByRole("button", { name: "Cancel batch" }).click();
    await page.getByRole("button", { exact: true, name: "Expand Spring launch" }).click();
    await page.getByRole("button", { name: "More actions for Completed task" }).click();
    await page.getByRole("menuitem", { exact: true, name: "Rename task" }).click();
    await page.getByRole("textbox", { name: "Rename Completed task" }).fill("Final task");
    await page.getByRole("button", { exact: true, name: "Save task name" }).click();
    await page.getByRole("button", { name: "More actions for Final task" }).click();
    await page.getByRole("menuitem", { exact: true, name: "Delete task" }).click();
    await page.getByRole("button", { exact: true, name: "Delete task" }).click();
    await expect(page.getByRole("button", { exact: true, name: "Final task" })).toHaveCount(0);
  } finally {
    await application?.close().catch(() => undefined);
    await rm(profile, { force: true, recursive: true });
  }
});

async function openCurrentResult(page: import("@playwright/test").Page, title: string): Promise<void> {
  await page.getByRole("button", { name: `More actions for ${title}`, exact: true }).click();
  await page.getByRole("menuitem", { name: "View result", exact: true }).click();
}

async function openHistoryTaskFromResult(page: import("@playwright/test").Page, title: string): Promise<void> {
  await page.getByRole("button", { name: "Back to history", exact: true }).click();
  await page.getByRole("button", { name: `Open ${title}`, exact: true }).click();
}

test("projects live and restored project/global usage without counting paused wait time", async () => {
  test.setTimeout(60_000);
  const profile = await mkdtemp(join(tmpdir(), "onepix-project-metrics-"));
  const historyViewport = { width: 820, height: 800 };
  let application: ElectronApplication | undefined;
  try {
    application = await launchWorkspaceFixture(profile);
    const page = await application.firstWindow({ timeout: 20_000 });
    await createNamedProject(page, "Spring launch");
    await startBatchTask(page, "Completed project metrics", "Spring launch");
    await startBatchTask(page, "Running project metrics", "Spring launch");
    await startBatchTask(page, "Completed global metrics");
    await startBatchTask(page, "Running global metrics");
    await startBatchTask(page, "Partial metrics");
    await startBatchTask(page, "Unavailable metrics");

    // The narrow result view links back to the group's history, including running tasks.
    await page.setViewportSize(historyViewport);
    await page.getByRole("button", { exact: true, name: "Expand Spring launch" }).click();
    await openCurrentResult(page, "Completed project metrics");
    await expect(page.locator(".history-detail .history-status")).toHaveText("Completed");
    await expect(page.getByText("Completed project metrics", { exact: true }).first()).toBeVisible();
    await expect(page.getByText("Spring launch", { exact: true }).last()).toBeVisible();
    await expectCompleteMetrics(page, "1m 5s");

    await openHistoryTaskFromResult(page, "Running project metrics");
    await expect(page.locator(".history-detail .history-status")).toHaveText("Running");
    await expect(page.getByText("Running project metrics", { exact: true }).first()).toBeVisible();
    await expect(page.getByText("Spring launch", { exact: true }).last()).toBeVisible();
    await expectCompleteMetrics(page, "3s");

    await openCurrentResult(page, "Completed global metrics");
    await expect(page.locator(".history-detail .history-status")).toHaveText("Completed");
    await expect(page.getByText("Completed global metrics", { exact: true }).first()).toBeVisible();
    await expect(page.getByText("Other", { exact: true }).last()).toBeVisible();
    await expectCompleteMetrics(page, "1m 5s");

    await openHistoryTaskFromResult(page, "Running global metrics");
    await expect(page.locator(".history-detail .history-status")).toHaveText("Running");
    await expect(page.getByText("Running global metrics", { exact: true }).first()).toBeVisible();
    await expect(page.getByText("Other", { exact: true }).last()).toBeVisible();
    await expectCompleteMetrics(page, "3s");
    await transitionWorkspaceFixtureTask(application, "Running global metrics", "pause");
    await expectCompleteMetrics(page, "3s");
    await transitionWorkspaceFixtureTask(application, "Running global metrics", "resume");
    await expectCompleteMetrics(page, "5s");

    await openCurrentResult(page, "Partial metrics");
    await expect(page.getByLabel("Requests")).toHaveText("2");
    await expect(page.getByLabel("Input tokens")).toHaveText("—");
    await expect(page.getByLabel("Output tokens")).toHaveText("≥ 678");
    await expect(page.getByLabel("First-response latency")).toHaveText("—");
    await expect(page.getByLabel("Active execution duration")).toHaveText("4s");
    await expect(page.getByLabel("Cache hit rate")).toHaveText("—");

    await openCurrentResult(page, "Unavailable metrics");
    await expect(page.locator(".task-resource-status [role='status']"))
      .toHaveText("Task resource status is unavailable");
    for (const label of [
      "Requests",
      "Input tokens",
      "Output tokens",
      "First-response latency",
      "Active execution duration",
      "Cache hit rate",
    ]) await expect(page.getByLabel(label)).toHaveText("—");
    expect(await page.evaluate(async () => {
      try {
        await window.onePix.history.resourceUsage("task_fixture_unknown" as never);
        return false;
      } catch {
        return true;
      }
    })).toBe(true);

    await application.close();
    application = await launchWorkspaceFixture(profile);
    const restarted = await application.firstWindow({ timeout: 20_000 });
    await restarted.setViewportSize(historyViewport);
    await openCurrentResult(restarted, "Completed global metrics");
    await openHistoryTaskFromResult(restarted, "Running global metrics");
    await expect(restarted.getByText("Running global metrics", { exact: true }).first())
      .toBeVisible();
    await expect(restarted.getByText("Other", { exact: true }).last()).toBeVisible();
    await expectCompleteMetrics(restarted, "5s");
  } finally {
    await application?.close().catch(() => undefined);
    await rm(profile, { force: true, recursive: true });
  }
});

test("uses a Files drawer without separators at 900px and returns focus", async () => {
  const profile = await mkdtemp(join(tmpdir(), "onepix-project-medium-"));
  let application: ElectronApplication | undefined;
  try {
    application = await launchWorkspaceFixture(profile, 900, 800);
    const medium = await application.firstWindow({ timeout: 20_000 });
    await expect(medium.locator("main")).toHaveAttribute("data-layout", "medium");
    await expect(medium.getByRole("separator")).toHaveCount(0);
    await medium.getByRole("button", { exact: true, name: "Open files" }).click();
    await expect(medium.getByRole("dialog", { name: "Global files" })).toBeVisible();
    await medium.getByRole("dialog", { name: "Global files" }).press("Escape");
    await expect(medium.getByRole("button", { exact: true, name: "Open files" })).toBeFocused();

  } finally {
    await application?.close().catch(() => undefined);
    await rm(profile, { force: true, recursive: true });
  }
});

test("uses a Projects drawer without horizontal overflow at 390px", async () => {
  const profile = await mkdtemp(join(tmpdir(), "onepix-project-compact-"));
  let application: ElectronApplication | undefined;
  try {
    application = await launchWorkspaceFixture(profile, 390, 844);
    const compact = await application.firstWindow({ timeout: 20_000 });
    await expect(compact.locator("main")).toHaveAttribute("data-layout", "compact");
    await compact.getByRole("button", { exact: true, name: "Open projects" }).click();
    await expect(compact.getByRole("dialog", { name: "Project navigation" }))
      .toBeVisible();
    expect(await compact.evaluate(() =>
      document.documentElement.scrollWidth === document.documentElement.clientWidth,
    )).toBe(true);
  } finally {
    await application?.close().catch(() => undefined);
    await rm(profile, { force: true, recursive: true });
  }
});
