import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { CliSkillService } from "../src/main/cli-skill-service.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

async function setup(mode: "packaged" | "development") {
  const root = await mkdtemp(join(tmpdir(), "onepix-skill-service-"));
  roots.push(root);
  const assets = join(root, "assets");
  const home = join(root, "home");
  const executable = join(root, "onePix");
  const args = mode === "development" ? [join(root, "app"), "--onepix-agent"] : ["--onepix-agent"];
  const runtime = {
    schema_version: 1 as const,
    mode,
    executable,
    arguments: args,
    onePixRoot: join(home, ".onepix"),
    repositoryRoot: root,
    resourcesRoot: root,
    nativeFsGuardResourcesRoot: root,
    documentRuntimeRoot: root,
  };
  await Promise.all([
    mkdir(join(assets, "scripts"), { recursive: true }),
    mkdir(join(assets, "references"), { recursive: true }),
    mkdir(join(home, ".codex"), { recursive: true }),
    mkdir(join(home, ".claude"), { recursive: true }),
  ]);
  await Promise.all([
    writeFile(join(assets, "SKILL.md"), "---\nname: onepix-cli-dev\ndescription: onePix CLI\n---\n"),
    writeFile(join(assets, "scripts", "onepix.mjs"), "// launcher"),
    writeFile(join(assets, "references", "requests.md"), "# Requests"),
    ...["task-history", "creation-text-comparison", "preview-inspection"].map(name =>
      writeFile(join(assets, "references", name + ".md"), "# " + name)),
  ]);
  const pickSavePath = vi.fn<(_: string) => Promise<string | undefined>>();
  return { root, home, runtime, pickSavePath, service: new CliSkillService({ assets, home, runtime, pickSavePath, env: {} }) };
}

it.each(["development", "packaged"] as const)("installs only selected detected Agents with the %s CLI binding", async mode => {
  const { home, runtime, service } = await setup(mode);
  expect(await service.status()).toEqual({ mode, agents: expect.arrayContaining([
    { id: "codex", label: "Codex", installed: false },
    { id: "claude", label: "Claude Code", installed: false },
  ]) });
  expect(await service.install(["codex", "gemini"])).toEqual({ installed: ["codex"] });
  const skill = join(home, ".agents", "skills", mode === "development" ? "onepix-cli-dev" : "onepix-cli");
  expect(JSON.parse(await readFile(join(skill, "runtime.json"), "utf8"))).toEqual(runtime);
  expect(await readFile(join(skill, "SKILL.md"), "utf8")).toContain(`name: ${mode === "development" ? "onepix-cli-dev" : "onepix-cli"}\n`);
  expect(await readFile(join(skill, "scripts", "onepix.mjs"), "utf8")).toBe("// launcher");
  for (const name of ["task-history", "creation-text-comparison", "preview-inspection"]) {
    expect(await readFile(join(skill, "references", name + ".md"), "utf8")).toBe("# " + name);
  }
  expect((await service.status()).agents[0]?.installed).toBe(true);
  expect(await service.install(["codex"])).toEqual({ installed: ["codex"] });
  await expect(readFile(join(home, ".claude", "skills", "onepix-cli-dev", "SKILL.md"))).rejects.toMatchObject({ code: "ENOENT" });
});

it("preserves a user-managed same-name Skill and exports a mode-specific ZIP", async () => {
  const { home, root, service, pickSavePath } = await setup("development");
  const skill = join(home, ".claude", "skills", "onepix-cli-dev");
  await mkdir(skill, { recursive: true });
  await writeFile(join(skill, "SKILL.md"), "# User content");
  expect((await service.status()).agents.find(agent => agent.id === "claude")?.installed).toBe(false);
  expect(await service.install(["claude"])).toEqual({ installed: [] });
  expect(await readFile(join(skill, "SKILL.md"), "utf8")).toBe("# User content");
  pickSavePath.mockResolvedValueOnce(undefined).mockResolvedValueOnce(join(root, "skill.zip"));
  expect(await service.download()).toEqual({ saved: false });
  expect(await service.download()).toEqual({ saved: true });
  expect(pickSavePath).toHaveBeenLastCalledWith("onepix-cli-dev.zip");
  const zip = await readFile(join(root, "skill.zip"));
  expect(zip.subarray(0, 4).toString("hex")).toBe("504b0304");
  expect(zip.includes(Buffer.from("onepix-cli-dev/runtime.json"))).toBe(true);
  expect(zip.includes(Buffer.from("onepix-cli-dev/SKILL.md"))).toBe(true);
  expect(zip.includes(Buffer.from("onepix-cli-dev/references/task-history.md"))).toBe(true);
});

it("updates an existing managed Skill and preserves unexpected user reference files", async () => {
  const { home, service } = await setup("development");
  const refs = join(home, ".agents", "skills", "onepix-cli-dev", "references");
  expect(await service.install(["codex"])).toEqual({ installed: ["codex"] });
  for (const name of ["task-history", "creation-text-comparison", "preview-inspection"]) await rm(join(refs, name + ".md"));
  expect(await service.install(["codex"])).toEqual({ installed: ["codex"] });
  await writeFile(join(refs, "my-notes.md"), "user content");
  expect(await service.install(["codex"])).toEqual({ installed: [] });
  expect(await readFile(join(refs, "my-notes.md"), "utf8")).toBe("user content");
});

it("installs into the native user directories for Qwen, WorkBuddy, DeepSeek Harness and OpenCode", async () => {
  const { home, service } = await setup("development");
  const targets = {
    qwen: [".qwenworkcn"],
    "qwen-code": [".qwen"],
    workbuddy: [".workbuddy"],
    "deepseek-harness": [".dsh"],
    opencode: [".config", "opencode"],
  } as const;
  const ids = ["qwen", "qwen-code", "workbuddy", "deepseek-harness", "opencode"] as const;
  await Promise.all(ids.map(id => mkdir(join(home, ...targets[id]), { recursive: true })));
  expect((await service.status()).agents.map(({ id }) => id)).toEqual(expect.arrayContaining([...ids]));
  expect((await service.install(ids)).installed).toEqual(expect.arrayContaining([...ids]));
  for (const id of ids) {
    expect(await readFile(join(home, ...targets[id], "skills", "onepix-cli-dev", "SKILL.md"), "utf8")).toContain("name: onepix-cli-dev");
  }
});

it.skipIf(process.platform !== "darwin")("detects the Doubao desktop app with manual import only", async () => {
  const { home, service } = await setup("development");
  await mkdir(join(home, "Applications", "豆包工作.app"), { recursive: true });
  expect((await service.status()).agents).toContainEqual({ id: "doubao", label: "豆包", installed: false, can_install: false });
  expect(await service.install(["doubao"])).toEqual({ installed: [] });
});
