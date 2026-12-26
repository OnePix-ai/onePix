import { constants, createWriteStream } from "node:fs";
import { access, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { delimiter, dirname, isAbsolute, join, relative } from "node:path";
import { pipeline } from "node:stream/promises";
import type { CliSkillAgentId, CliSkillStatus } from "@onepix/contracts";
import { ZipFile } from "yazl";

export type CliSkillRuntime = {
  readonly schema_version: 1;
  readonly mode: CliSkillStatus["mode"];
  readonly executable: string;
  readonly arguments: readonly string[];
  readonly onePixRoot: string;
  readonly repositoryRoot: string;
  readonly resourcesRoot: string;
  readonly nativeFsGuardResourcesRoot: string;
  readonly documentRuntimeRoot: string;
};

interface Options {
  readonly assets: string;
  readonly home: string;
  readonly runtime: CliSkillRuntime;
  readonly env?: NodeJS.ProcessEnv;
  readonly pickSavePath: (name: string) => Promise<string | undefined>;
}

interface Agent {
  readonly id: CliSkillAgentId;
  readonly label: string;
  readonly command?: string;
  readonly config?: readonly string[];
  readonly skills?: readonly string[];
  readonly applications?: readonly string[];
  readonly windowsFolder?: string;
}

const agents: readonly Agent[] = [
  { id: "codex", label: "Codex", command: "codex", config: [".codex"], skills: [".agents", "skills"], applications: ["Codex"] },
  { id: "claude", label: "Claude Code", command: "claude", config: [".claude"], skills: [".claude", "skills"] },
  { id: "cursor", label: "Cursor", command: "cursor", config: [".cursor"], skills: [".cursor", "skills"], applications: ["Cursor"] },
  { id: "gemini", label: "Gemini CLI", command: "gemini", config: [".gemini"], skills: [".gemini", "skills"] },
  { id: "windsurf", label: "Windsurf", command: "windsurf", config: [".codeium", "windsurf"], skills: [".codeium", "windsurf", "skills"], applications: ["Windsurf"] },
  { id: "doubao", label: "豆包", applications: ["豆包", "豆包工作", "Doubao", "Doubao Work"] },
  { id: "qwen", label: "千问办公", config: [".qwenworkcn"], skills: [".qwenworkcn", "skills"], applications: ["千问办公", "QwenWork"] },
  { id: "qwen-code", label: "Qwen Code", command: "qwen", config: [".qwen"], skills: [".qwen", "skills"], applications: ["Qwen Code"] },
  { id: "workbuddy", label: "WorkBuddy", config: [".workbuddy"], skills: [".workbuddy", "skills"], applications: ["WorkBuddy"] },
  { id: "deepseek-harness", label: "DeepSeek Harness", command: "dsh", config: [".dsh"], skills: [".dsh", "skills"] },
  { id: "opencode", label: "OpenCode", command: "opencode", config: [".config", "opencode"], skills: [".config", "opencode", "skills"], applications: ["OpenCode"], windowsFolder: "ai.opencode.desktop" },
];

const Markdown = "SKILL.md";
const Runtime = "runtime.json";
const script = "scripts/onepix.mjs";
const reference = "references/requests.md";
const guides = ["references/task-history.md", "references/creation-text-comparison.md", "references/preview-inspection.md"];

async function metadata(path: string) {
  try { return await lstat(path); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
}

async function regular(path: string) {
  return (await stat(path).catch(() => undefined))?.isFile() === true;
}

async function executable(path: string) {
  try {
    await access(path, constants.X_OK);
    return regular(path);
  } catch { return false; }
}

export class CliSkillService {
  readonly #name: "onepix-cli" | "onepix-cli-dev";
  #installing = false;

  constructor(private readonly options: Options) {
    this.#name = options.runtime.mode === "packaged" ? "onepix-cli" : "onepix-cli-dev";
  }

  async status(): Promise<CliSkillStatus> {
    const agents = await this.detected();
    return { mode: this.options.runtime.mode, agents: await Promise.all(agents.map(async agent => ({
      id: agent.id,
      label: agent.label,
      installed: agent.skills !== undefined && await this.managed(join(this.options.home, ...agent.skills, this.#name)).catch(() => false),
      ...(agent.skills === undefined ? { can_install: false as const } : {}),
    }))) };
  }

  async install(ids: readonly CliSkillAgentId[]): Promise<{ installed: CliSkillAgentId[] }> {
    if (this.#installing) return { installed: [] };
    this.#installing = true;
    try {
      const files = await this.files();
      const installed: CliSkillAgentId[] = [];
      for (const agent of await this.detected()) {
        if (!ids.includes(agent.id) || agent.skills === undefined) continue;
        try {
          await this.installOne(agent.skills, files);
          installed.push(agent.id);
        } catch {
          // Report successful targets even when another local Agent directory is unavailable.
        }
      }
      return { installed };
    } finally {
      this.#installing = false;
    }
  }

  async download(): Promise<{ saved: boolean }> {
    const selected = await this.options.pickSavePath(`${this.#name}.zip`);
    if (selected === undefined) return { saved: false };
    if (!isAbsolute(selected) || !selected.toLowerCase().endsWith(".zip")) throw Error("Invalid skill destination");
    const existing = await metadata(selected);
    if (existing && !existing.isFile()) throw Error("Invalid skill destination");
    const files = await this.files();
    const scratch = await mkdtemp(join(dirname(selected), ".onepix-skill-"));
    try {
      const archive = join(scratch, "skill.zip");
      const zip = new ZipFile();
      for (const [path, bytes] of files) zip.addBuffer(bytes, `${this.#name}/${path}`);
      const saved = pipeline(zip.outputStream, createWriteStream(archive, { flags: "wx" }));
      zip.end();
      await saved;
      await rename(archive, selected);
      return { saved: true };
    } finally {
      await rm(scratch, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  private async detected() {
    const { home, env = process.env } = this.options;
    const paths = (env.PATH ?? env.Path ?? "").split(delimiter).filter(isAbsolute);
    const windows = process.platform === "win32";
    const matches = await Promise.all(agents.map(async agent => {
      if (agent.config && (await stat(join(home, ...agent.config)).catch(() => undefined))?.isDirectory()) return agent;
      const names = agent.command === undefined ? [] : windows ? [`${agent.command}.exe`, `${agent.command}.cmd`] : [agent.command];
      const commands = paths.flatMap(path => names.map(name => join(path, name)));
      const applications = agent.applications ?? [];
      if (applications.length && process.platform === "darwin") {
        const bundles = ["/Applications", join(home, "Applications")].flatMap(path => applications.map(name => join(path, `${name}.app`)));
        if ((await Promise.all(bundles.map(async path => (await stat(path).catch(() => undefined))?.isDirectory() === true))).includes(true)) return agent;
      }
      if (applications.length && windows) {
        const programs = [env.LOCALAPPDATA && join(env.LOCALAPPDATA, "Programs"), env.ProgramFiles].filter((path): path is string => !!path && isAbsolute(path));
        commands.push(...programs.flatMap(path => applications.map(name => join(path, agent.windowsFolder ?? name, `${name}.exe`))));
      }
      if ((await Promise.all(commands.map(executable))).includes(true)) return agent;
    }));
    return matches.filter((agent): agent is Agent => agent !== undefined);
  }

  private async files(): Promise<Map<string, Buffer>> {
    const { assets, runtime } = this.options;
    const [instructions, launcher, requests, additional] = await Promise.all([
      readFile(join(assets, Markdown), "utf8"),
      readFile(join(assets, script)),
      readFile(join(assets, reference)),
      Promise.all(guides.map(async path => [path, await readFile(join(assets, path))] as const)),
    ]);
    const skill = instructions.replace(/^name: onepix-cli-dev$/m, `name: ${this.#name}`);
    return new Map([
      [Markdown, Buffer.from(skill)],
      [script, launcher],
      [reference, requests],
      ...additional,
      [Runtime, Buffer.from(JSON.stringify(runtime, null, 2) + "\n")],
    ]);
  }

  private async installOne(skills: readonly string[], files: Map<string, Buffer>) {
    let parent = await realpath(this.options.home);
    for (const segment of skills) {
      parent = join(parent, segment);
      await mkdir(parent).catch(error => { if (error.code !== "EEXIST") throw error; });
      if (!(await lstat(parent)).isDirectory()) throw Error("Invalid Agent skill directory");
    }
    const target = join(parent, this.#name);
    const previous = await metadata(target);
    if (previous && (!previous.isDirectory() || !await this.managed(target))) throw Error("Skill already exists");
    const scratch = await mkdtemp(join(dirname(parent), ".onepix-skill-"));
    const source = join(scratch, "payload");
    const backup = join(scratch, "previous");
    let preserveBackup = false;
    try {
      for (const [path, bytes] of files) {
        const output = join(source, path);
        await mkdir(dirname(output), { recursive: true });
        await writeFile(output, bytes, { flag: "wx" });
      }
      if (previous) await rename(target, backup);
      try { await rename(source, target); }
      catch (error) {
        if (previous) {
          preserveBackup = true;
          await rename(backup, target);
          preserveBackup = false;
        }
        throw error;
      }
    } finally {
      if (!preserveBackup) await rm(scratch, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  private async managed(target: string) {
    if (!(await metadata(target))?.isDirectory()) return false;
    const entries = await readdir(target, { recursive: true, withFileTypes: true });
    const expected = new Map([[Markdown, "file"], [Runtime, "file"], ["scripts", "directory"],
      [script, "file"], ["references", "directory"], [reference, "file"]]);
    // Existing managed installs predate the guides. Accept exactly the old or
    // current inventory and never replace an installation with extra user files.
    if (entries.length === expected.size + guides.length) {
      for (const path of guides) expected.set(path, "file");
    }
    if (entries.length !== expected.size) return false;
    for (const entry of entries) {
      const path = relative(target, join(entry.parentPath, entry.name)).replaceAll("\\", "/");
      const kind = expected.get(path);
      if (kind === undefined || (kind === "file" ? !entry.isFile() : !entry.isDirectory())) return false;
    }
    const binding = join(target, Runtime);
    const info = await metadata(binding);
    if (!info?.isFile() || info.size > 64 * 1024) return false;
    const runtime = JSON.parse(await readFile(binding, "utf8")) as Partial<CliSkillRuntime>;
    return runtime.schema_version === 1 && runtime.mode === this.options.runtime.mode && runtime.arguments?.at(-1) === "--onepix-agent";
  }
}
