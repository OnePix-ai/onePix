import { execFile, spawn } from "node:child_process";
import { mkdtemp, open, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { promisify } from "node:util";

import { describe, expect, it } from "vitest";

// @ts-expect-error Added by this task.
import { loadCurrentWorktreeFiles, loadTrackedFiles, scanTrackedFiles } from "../../scripts/migration/self-contained-policy.mjs";

const sourceName = ["Pixelle", "Video"].join("-");
const referenceVariable = ["PIXELLE", "REFERENCE", "ROOT"].join("_");
const directPython = ["py", "thon"].join("");
const directPython3 = `${directPython}3`;
const directPythonTestRunner = ["py", "test"].join("");
const directPythonLinter = ["ru", "ff"].join("");
const execFileAsync = promisify(execFile);
const repositoryRoot = join(import.meta.dirname, "../..");

function addRawTrackedPath(repositoryRoot: string, objectId: string, path: Buffer): Promise<void> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn("git", ["update-index", "--add", "-z", "--index-info"], {
      cwd: repositoryRoot,
      stdio: ["pipe", "ignore", "pipe"],
    });
    let stderr = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.once("error", reject);
    child.once("close", (code) => {
      if (code === 0) {
        resolvePromise();
        return;
      }
      reject(new Error(stderr));
    });
    child.stdin.end(Buffer.concat([Buffer.from(`100644 ${objectId}\t`), path, Buffer.from("\0")]));
  });
}

describe("migration self-contained policy", () => {
  it("keeps the tracked repository self contained", async () => {
    const files = await loadCurrentWorktreeFiles(repositoryRoot);
    expect(scanTrackedFiles(files)).toEqual([]);
  });

  it("allows one README history statement and rejects operational references", () => {
    const violations = scanTrackedFiles([
      { path: "README.md", bytes: Buffer.from(`Migrated from ${sourceName}.\n`) },
      { path: "scripts/gate.mjs", bytes: Buffer.from(`const root = \"../${sourceName}\";`) },
      { path: ".github/workflows/build.yml", bytes: Buffer.from(`${referenceVariable}: legacy`) },
    ]);
    expect(violations.map(({ code, path }: { code: string; path: string }) => [code, path]))
      .toEqual([
        ["legacy-name", "scripts/gate.mjs"],
        ["sibling-path", "scripts/gate.mjs"],
        ["legacy-environment", ".github/workflows/build.yml"],
      ]);
  });

  it("rejects duplicate README history, constructed names, and runnable Markdown commands", () => {
    const constructed = `["Pixelle", "Video"].join("-")`;
    const concatenated = `"Pixelle" + "-" + "Video"`;
    const violations = scanTrackedFiles([
      { path: "README.md", bytes: Buffer.from(`${sourceName} ${sourceName}`) },
      { path: "scripts/join.mjs", bytes: Buffer.from(constructed) },
      { path: "scripts/concat.mjs", bytes: Buffer.from(concatenated) },
      { path: "docs/runbook.md", bytes: Buffer.from("```sh\npython3 tool.py\n```\n") },
    ]);
    expect(violations.map(({ code }: { code: string }) => code)).toEqual([
      "legacy-readme-count", "constructed-legacy-name", "constructed-legacy-name", "python-execution",
    ]);
  });

  it("rejects bounded legacy-name token constructions on operational surfaces", () => {
    const firstToken = ["Pix", "elle"].join("");
    const secondToken = ["Vid", "eo"].join("");
    const octalPrintf = String.raw`printf '%s\055%s' ${firstToken} ${secondToken}`;
    const characterPrintf = `printf '%s%c%s' ${firstToken} - ${secondToken}`;
    const execPrintf = `exec printf '%s-%s' ${firstToken} ${secondToken}`;
    const cases: ReadonlyArray<readonly [path: string, source: string]> = [
      ["scripts/token-hyphen.mjs", `"${firstToken}-" + "${secondToken}"`],
      ["scripts/template.mjs", `\`${firstToken}-\${"${secondToken}"}\``],
      ["scripts/trailing-join.mjs", `["${firstToken}", "${secondToken}",].join("-")`],
      ["scripts/template-join.mjs", `["${firstToken}", "${secondToken}"].join(\`-\`)`],
      ["scripts/parenthesized-join.mjs", `(["${firstToken}", "${secondToken}"]).join("-")`],
      ["scripts/optional-member-join.mjs", `["${firstToken}", "${secondToken}"]?.join("-")`],
      ["scripts/optional-call-join.mjs", `["${firstToken}", "${secondToken}"].join?.("-")`],
      ["scripts/name.sh", `printf '%s-%s\\n' ${firstToken} ${secondToken}`],
      ["scripts/backtick-name.sh", `name=\`printf '%s-%s' ${firstToken} ${secondToken}\``],
      ["scripts/quoted-substitution.sh", `name="$(printf '%s-%s' ${firstToken} ${secondToken})"`],
      ["scripts/quoted-backtick.sh", `name="\`printf '%s-%s' ${firstToken} ${secondToken}\`"`],
      ["scripts/continued-printf.sh", `printf '%s-%s' ${firstToken} ` + "\\" + `\n ${secondToken}`],
      ["scripts/fragmented-token.sh", `printf '%s-%s' ${firstToken.slice(0, 3)}"${firstToken.slice(3)}" ${secondToken}`],
      ["scripts/octal-format.sh", octalPrintf],
      ["scripts/character-format.sh", characterPrintf],
      ["scripts/exec-printf.sh", execPrintf],
      ["package.json", JSON.stringify({ scripts: { legacy: `printf '%s-%s' ${firstToken} ${secondToken}` } })],
      ["packages/tool/package.json", JSON.stringify({ scripts: { legacy: `printf '%s-%s' ${firstToken} ${secondToken}` } })],
      ["packages/octal/package.json", JSON.stringify({ scripts: { legacy: octalPrintf } })],
      ["packages/character/package.json", JSON.stringify({ scripts: { legacy: characterPrintf } })],
      ["packages/exec/package.json", JSON.stringify({ scripts: { legacy: execPrintf } })],
      [".github/workflows/name.yml", `jobs:\n  test:\n    steps:\n      - run: printf '%s-%s' ${firstToken} ${secondToken}\n`],
      [".github/workflows/quoted-name.yml", `jobs:\n  test:\n    steps:\n      - run: "printf %s-%s ${firstToken} ${secondToken}"\n`],
      [".github/workflows/folded-name.yml", `jobs:\n  test:\n    steps:\n      - run: >\n          printf '%s-%s' ${firstToken}\n          ${secondToken}\n`],
      [".github/workflows/continued-name.yml", `jobs:\n  test:\n    steps:\n      - run: |\n          printf '%s-%s' ${firstToken} \\\n          ${secondToken}\n`],
      [".github/workflows/octal-name.yml", `jobs:\n  test:\n    steps:\n      - run: ${octalPrintf}\n`],
      [".github/workflows/character-name.yml", `jobs:\n  test:\n    steps:\n      - run: ${characterPrintf}\n`],
      [".github/workflows/exec-name.yml", `jobs:\n  test:\n    steps:\n      - run: ${execPrintf}\n`],
    ];

    expect(scanTrackedFiles(cases.map(([path, source]) => ({ path, bytes: Buffer.from(source) })))
      .map(({ code, path }: { code: string; path: string }) => [code, path])).toEqual(
      cases.map(([path]) => ["constructed-legacy-name", path]),
    );
  });

  it("leaves prose, comments, and test fixtures outside operational construction enforcement", () => {
    const firstToken = ["Pix", "elle"].join("");
    const secondToken = ["Vid", "eo"].join("");
    const expression = `"${firstToken}-" + "${secondToken}"`;

    expect(scanTrackedFiles([
      { path: "docs/history.md", bytes: Buffer.from(`${firstToken}, ${secondToken} were historical project words.\n`) },
      { path: "scripts/history.mjs", bytes: Buffer.from(`// ${firstToken}, ${secondToken} were historical project words.\nexport {};\n`) },
      { path: "scripts/history.sh", bytes: Buffer.from(`printf 'current\\n' # ${firstToken}, ${secondToken} were historical project words.\n`) },
      { path: "scripts/control-comment.sh", bytes: Buffer.from(`echo current;# ${firstToken}, ${secondToken} were historical project words.\n`) },
      { path: "scripts/quoted-prose.sh", bytes: Buffer.from(`echo "${firstToken}, ${secondToken} history"\n`) },
      { path: "scripts/separate-quoted-prose.sh", bytes: Buffer.from(`echo "${firstToken}," "${secondToken} history"\n`) },
      { path: "scripts/unquoted-prose.sh", bytes: Buffer.from(`echo ${firstToken}, ${secondToken} history\n`) },
      { path: "scripts/split-quoted-prose.sh", bytes: Buffer.from(`echo "${firstToken}" "-" "${secondToken}" history\n`) },
      { path: "scripts/backtick-comment.sh", bytes: Buffer.from(`name=\`echo current; # ${firstToken} - ${secondToken}\n\`\n`) },
      { path: ".github/workflows/history.yml", bytes: Buffer.from(`jobs:\n  test:\n    steps:\n      - run: echo current # ${firstToken}, ${secondToken} were historical project words.\n`) },
      { path: ".github/workflows/block-history.yml", bytes: Buffer.from(`jobs:\n  test:\n    steps:\n      - run: |\n          echo current\n        env:\n          HISTORY: ${firstToken}, ${secondToken}\n`) },
      { path: "scripts/calls.mjs", bytes: Buffer.from(`${firstToken}(); ${secondToken}();\n`) },
      { path: "scripts/member.mjs", bytes: Buffer.from(`${firstToken}.${secondToken};\n`) },
      { path: "scripts/types.ts", bytes: Buffer.from(`type Historical = ${firstToken} | ${secondToken};\n`) },
      { path: "scripts/prose.mjs", bytes: Buffer.from(`export const history = "${firstToken}, ${secondToken} history";\n`) },
      { path: "scripts/prose-concat.mjs", bytes: Buffer.from(`export const history = "${firstToken}" + ", " + "${secondToken} history";\n`) },
      { path: "scripts/prose-join.mjs", bytes: Buffer.from(`export const history = ["${firstToken}", "${secondToken}"].join(", ");\n`) },
      { path: "scripts/regex.mjs", bytes: Buffer.from(`export const pattern = /"${firstToken}" + "-" + "${secondToken}"/;\n`) },
      { path: "scripts/return-regex.mjs", bytes: Buffer.from(`export function pattern() { return /"${firstToken}" + "-" + "${secondToken}"/; }\n`) },
      { path: "scripts/elision.mjs", bytes: Buffer.from(`["${firstToken}",, "${secondToken}"].join("-");\n`) },
      { path: "scripts/tagged-template.mjs", bytes: Buffer.from(`const tag = () => "safe"; tag\`${firstToken}-\${"${secondToken}"}\`;\n`) },
      { path: "package.json", bytes: Buffer.from(JSON.stringify({ description: `${firstToken}, ${secondToken} history` })) },
      { path: "package.json", bytes: Buffer.from(JSON.stringify({ scripts: { history: `echo "${firstToken}, ${secondToken} history"` } })) },
      { path: ".github/workflows/separate-commands.yml", bytes: Buffer.from(`jobs:\n  test:\n    steps:\n      - run: >\n          printf '%s' ${firstToken}\n\n          ${secondToken}\n`) },
      { path: "tests/fixtures/history.ts", bytes: Buffer.from(expression) },
      { path: "tests/contract/policy-fixture.test.ts", bytes: Buffer.from(expression) },
    ])).toEqual([]);
  });

  it("rejects prompted, console, and tilde-fenced runnable Markdown commands", () => {
    const cases: ReadonlyArray<readonly [path: string, source: string]> = [
      ["docs/prompt.md", `\`\`\`bash\n$ ${directPython3} tool.py\n\`\`\`\n`],
      ["docs/console.md", `\`\`\`console\n${directPython3} tool.py\n\`\`\`\n`],
      ["docs/tilde.md", `~~~bash\n${directPython3} tool.py\n~~~\n`],
      ["docs/test-runner.md", `\`\`\`console\n> ${directPythonTestRunner} -q\n\`\`\`\n`],
      ["docs/linter.md", `~~~shell\n$ ${directPythonLinter} check .\n~~~\n`],
      ["docs/attributes.md", `\`\`\`bash title=setup\n${directPython3} tool.py\n\`\`\`\n`],
    ];

    expect(scanTrackedFiles([
      ...cases.map(([path, source]) => ({ path, bytes: Buffer.from(source) })),
      { path: "docs/prose.md", bytes: Buffer.from(`Run ${directPython3} tool.py only in an archived environment.`) },
      { path: "docs/identifiers.md", bytes: Buffer.from("`pythonRunner` and `archived_probe.py` are historical identifiers.\n") },
    ]).map(({ code, path }: { code: string; path: string }) => [code, path])).toEqual(
      cases.map(([path]) => ["python-execution", path]),
    );
  });

  it("fails closed before amplifying oversized static string constructions", () => {
    const separator = "x".repeat(32 * 1024);
    expect(() => scanTrackedFiles([{
      path: "scripts/amplification.mjs",
      bytes: Buffer.from(`["a", "b", "c", "d"].join(${JSON.stringify(separator)})`),
    }])).toThrow(/static|string|limit/iu);
  });

  it("fails closed when a Markdown fence opener exceeds the line bound", () => {
    const oversizedOpener = `\`\`\`bash${" ".repeat((16 * 1024) + 1)}`;
    expect(() => scanTrackedFiles([{
      path: "docs/oversized-fence.md",
      bytes: Buffer.from(`${oversizedOpener}\n${directPython3} tool.py\n\`\`\`\n`),
    }])).toThrow(/Markdown|line|limit/iu);
  });

  it("fails closed on malformed operational package manifests", () => {
    expect(() => scanTrackedFiles([
      { path: "packages/tool/package.json", bytes: Buffer.from('{"scripts":') },
    ])).toThrow(/JSON|package|parse|unexpected/iu);
  });

  it("loads nonignored untracked current-worktree paths", async () => {
    const files = await loadCurrentWorktreeFiles(process.cwd(), {
      listCurrentPaths: async () => Buffer.from("untracked.py\0"),
      openFile: async () => ({
        close: async () => undefined,
        read: async (buffer: Buffer) => { buffer.write("pass\n"); return { bytesRead: 5 }; },
        stat: async () => ({ isFile: () => true, size: 5 }),
      }),
    });
    expect(scanTrackedFiles(files)).toEqual([{ code: "python-source", path: "untracked.py" }]);
  });

  it("rejects executable Python and committed process artifacts", () => {
    expect(scanTrackedFiles([
      { path: "scripts/check.py", bytes: Buffer.from("print('x')\n") },
      { path: ".superpowers/sdd/report.md", bytes: Buffer.from("report\n") },
      { path: "scripts/check.mjs", bytes: Buffer.from(`spawn('${directPython}', [])\n`) },
    ]).map(({ code }: { code: string }) => code)).toEqual([
      "python-source",
      "process-artifact",
      "python-execution",
    ]);
  });

  it("rejects direct child-process Python invocations without scanning prose", () => {
    const absoluteInterpreter = ["/usr", "bin", directPython3].join("/");
    const cases: ReadonlyArray<readonly [source: string, path: string]> = [
      [`spawnSync(\"${directPython3}\", [])`, "scripts/spawn-sync.mjs"],
      [`exec(\"${directPython3} tool.py\")`, "scripts/shell-exec.mjs"],
      [`execSync(\"${directPython3} tool.py\")`, "scripts/shell-exec-sync.mjs"],
      [`spawn(\"${absoluteInterpreter}\", [])`, "scripts/absolute.mjs"],
    ];

    expect(scanTrackedFiles([
      ...cases.map(([source, path]) => ({ path, bytes: Buffer.from(source) })),
      { path: "docs/usage.md", bytes: Buffer.from(`Use spawnSync(\"${directPython3}\", []) locally.`) },
    ]).map(({ code, path }: { code: string; path: string }) => [code, path])).toEqual([
      ...cases.map(([, path]) => ["python-execution", path]),
    ]);
  });

  it("reads only the opened descriptor when a tracked path is replaced", async () => {
    const repositoryRoot = await mkdtemp(join(tmpdir(), "onepix-migration-loader-"));
    const trackedPath = join(repositoryRoot, "tracked.mjs");
    const replacementPath = join(repositoryRoot, "replacement.mjs");
    await writeFile(trackedPath, "safe source\n");
    await writeFile(replacementPath, "replacement target\n");

    try {
      let swapped = false;
      const files = await loadTrackedFiles(repositoryRoot, {
        listTrackedPaths: async () => Buffer.from("tracked.mjs\0"),
        openFile: async (path: string, flags: number) => {
          const handle = await open(path, flags);
          const stat = handle.stat.bind(handle);
          return {
            async stat() {
              const metadata = await stat();
              if (!swapped) {
                swapped = true;
                await rm(path);
                await symlink(replacementPath, path);
              }
              return metadata;
            },
            read: handle.read.bind(handle),
            close: handle.close.bind(handle),
          };
        },
      });
      expect(files).toHaveLength(1);
      expect(files[0]?.bytes.toString("utf8")).toBe("safe source\n");
    } finally {
      await rm(repositoryRoot, { force: true, recursive: true });
    }
  });

  it("fails closed before opening when atomic no-follow is unavailable", async () => {
    let opened = false;
    await expect(loadTrackedFiles(process.cwd(), {
      listTrackedPaths: async () => Buffer.from("tracked.mjs\0"),
      noFollowFlag: 0,
      openFile: async () => {
        opened = true;
        throw new Error("open must not be called");
      },
    })).rejects.toThrow(/Atomic no-follow/u);
    expect(opened).toBe(false);
  });

  it("rejects non-UTF-8 tracked names before they can be decoded lossily", async () => {
    const repositoryRoot = await mkdtemp(join(tmpdir(), "onepix-migration-utf8-"));
    const name = Buffer.from([0x66, 0x80]);
    await writeFile(join(repositoryRoot, "payload"), "source\n");
    try {
      await execFileAsync("git", ["init", "--quiet"], { cwd: repositoryRoot });
      const { stdout } = await execFileAsync("git", ["hash-object", "-w", "payload"], { cwd: repositoryRoot });
      await addRawTrackedPath(repositoryRoot, stdout.trim(), name);
      await expect(loadTrackedFiles(repositoryRoot)).rejects.toThrow(/UTF-8/u);
    } finally {
      await rm(repositoryRoot, { force: true, recursive: true });
    }
  });

  it("finds Python commands on operational file surfaces but not prose", () => {
    const windowsPython = ["C:", "\\Python311", "\\", directPython, ".exe"].join("");
    const uppercaseWindowsPython = ["C:", "\\Python311", "\\", directPython.toUpperCase(), ".EXE"].join("");
    const virtualenvPython = [".", "/.venv/bin/", directPython].join("");
    const launcher = ["py", ".exe"].join("");
    const windowedLauncher = [directPython, "w.exe"].join("");
    const cases: ReadonlyArray<readonly [path: string, source: string]> = [
      ["scripts/windows.mjs", `spawn(\"${windowsPython}\", [])`],
      ["scripts/upper.mjs", `spawn(\"${uppercaseWindowsPython}\", [])`],
      ["scripts/upper.MJS", `spawn(\"${directPython}\", [])`],
      ["scripts/relative.mjs", `spawn(\"${virtualenvPython}\", [])`],
      ["scripts/launcher.mjs", `spawn(\"${launcher}\", [])`],
      ["scripts/windowed-launcher.mjs", `spawn(\"${windowedLauncher}\", [])`],
      ["package.json", JSON.stringify({ scripts: { check: `${directPython}.exe tools/check.py` } })],
      ["package.json", JSON.stringify({ scripts: { wrapped: `pnpm exec ${directPython}3 tools/check.py` } })],
      ["apps/desktop/package.json", JSON.stringify({ scripts: { check: `${directPython}3 tools/check.py` } })],
      [".github/workflows/ci.yml", `jobs:\n  test:\n    steps:\n      - run: ${directPython}3 tools/check.py`],
      [".github/workflows/quoted.yml", `jobs:\n  test:\n    steps:\n      - run: \"${directPython}3 tool.py\"`],
      ["scripts/check.sh", `#!/bin/sh\n${virtualenvPython} tools/check.py`],
      ["scripts/environment.sh", `#!/bin/sh\nFOO=1 ${directPython}3 tool.py`],
    ];

    expect(scanTrackedFiles([
      ...cases.map(([path, source]) => ({ path, bytes: Buffer.from(source) })),
      { path: "LICENSE", bytes: Buffer.from(`This prose describes ${directPython}3 usage.`) },
    ]).map(({ code, path }: { code: string; path: string }) => [code, path])).toEqual(
      cases.map(([path]) => ["python-execution", path]),
    );
  });
});
