import { execFile, spawn } from "node:child_process";
import { mkdir, mkdtemp, open, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { promisify } from "node:util";

import { describe, expect, it } from "vitest";

// @ts-expect-error Added by this task.
import { loadCurrentWorktreeFiles, loadTrackedFiles, scanTrackedFiles } from "../../scripts/quality/repository/self-contained-policy.mjs";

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

describe("repository self-contained policy", () => {
  it("keeps the tracked repository self contained", async () => {
    const files = await loadCurrentWorktreeFiles(repositoryRoot);
    expect(scanTrackedFiles(files)).toEqual([]);
  }, 60_000);

  it("excludes compiler-owned template transaction roots from worktree scanning", async () => {
    const temporaryRoot = await mkdtemp(
      join(repositoryRoot, "resources", ".templates-build-policy-"),
    );
    try {
      const marker = join(temporaryRoot, "templates", "marker.txt");
      await mkdir(join(temporaryRoot, "templates"), { recursive: true });
      await writeFile(marker, "temporary compiler output", "utf8");
      const files = await loadCurrentWorktreeFiles(repositoryRoot);
      expect(files.some(({ path }: { readonly path: string }) =>
        path.startsWith("resources/.templates-build-")
      )).toBe(false);
    } finally {
      await rm(temporaryRoot, { force: true, recursive: true });
    }
  }, 10_000);

  it.each(["README.md", "README.en.md"])("allows %s without a legacy history statement", (path) => {
    expect(scanTrackedFiles([
      { path, bytes: Buffer.from("# onePix / 一素\n") },
    ])).toEqual([]);
  });

  it.each(["README.md", "README.en.md"])("rejects a legacy history statement in %s", (path) => {
    expect(scanTrackedFiles([
      { path, bytes: Buffer.from(`Migrated from ${sourceName}.\n`) },
    ])).toEqual([{ code: "legacy-name", path }]);
  });

  it("rejects operational references", () => {
    const violations = scanTrackedFiles([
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

  it("propagates generic provider-expansion findings in deterministic entry order", () => {
    const unsupportedExecutable = ["provider-service", ".", "exe"].join("");
    const violations = scanTrackedFiles([
      {
        path: "src/provider.ts",
        bytes: Buffer.from('import runtime from "../../outside/runtime.js";'),
      },
      {
        path: "scripts/bridge.mjs",
        bytes: Buffer.from(
          'import { spawn } from "node:child_process"; spawn("node", ["provider-sidecar.js"]);',
        ),
      },
      {
        path: `archive/app.asar.unpacked/bin/${unsupportedExecutable}`,
        bytes: Buffer.from("package inventory entry"),
      },
    ]);

    expect(violations.map(({ code, path }: { code: string; path: string }) => [code, path]))
      .toEqual([
        ["cross-repository-path", "src/provider.ts"],
        ["sidecar-command", "scripts/bridge.mjs"],
        ["unexpected-packaged-executable", `archive/app.asar.unpacked/bin/${unsupportedExecutable}`],
      ]);
  });

  it("makes the enforce CLI fail on a generic provider-expansion finding", async () => {
    const temporaryRoot = await mkdtemp(join(tmpdir(), "onepix-provider-boundary-enforce-"));
    try {
      await execFileAsync("git", ["init", "--quiet"], { cwd: temporaryRoot });
      await mkdir(join(temporaryRoot, "src"));
      await writeFile(
        join(temporaryRoot, "src", "provider.ts"),
        'import runtime from "../../outside/runtime.js";\n',
      );
      await execFileAsync("git", ["add", "src/provider.ts"], { cwd: temporaryRoot });

      const policyPath = join(
        repositoryRoot,
        "scripts",
        "quality",
        "repository",
        "self-contained-policy.mjs",
      );
      await expect(execFileAsync(process.execPath, [policyPath, "--enforce"], {
        cwd: temporaryRoot,
      })).rejects.toMatchObject({ code: 1 });
    } finally {
      await rm(temporaryRoot, { force: true, recursive: true });
    }
  });

  it("propagates semantic shell launchers without treating inert package prose as execution", () => {
    expect(scanTrackedFiles([
      {
        path: "scripts/bridge.sh",
        bytes: Buffer.from("bash provider-sidecar.sh\n"),
      },
      {
        path: "package.json",
        bytes: Buffer.from(JSON.stringify({
          scripts: {
            note: "echo sidecar risks are reviewed",
            noteNode: 'node app.js --note "sidecar risks are reviewed"',
            noteShell: 'bash -c "echo sidecar risks are reviewed"',
          },
        })),
      },
    ])).toEqual([
      { code: "sidecar-command", path: "scripts/bridge.sh" },
    ]);
  });

  it("excludes only approved historical documents from repository reference checks", () => {
    const historicalLine = `- Do not modify or delete \`../${sourceName}\`; the packaged application must not bundle or invoke Python.`;
    const pythonCommand = `\`\`\`sh\n${directPython3} tool.py\n\`\`\`\n`;
    const violations = scanTrackedFiles([
      { path: "docs/superpowers/plans/archived.md", bytes: Buffer.from(`${historicalLine}\n`) },
      { path: "docs/superpowers/specs/archived.md", bytes: Buffer.from(`${historicalLine}\n`) },
      { path: "docs/migration/provider-completion-audit.md", bytes: Buffer.from(`${historicalLine}\n`) },
      { path: "docs/migration/final-completion-audit.md", bytes: Buffer.from(`${historicalLine}\n`) },
      { path: "docs/development/current.md", bytes: Buffer.from(`${historicalLine}\n${pythonCommand}`) },
      { path: "docs/migration/current.md", bytes: Buffer.from(`${historicalLine}\n${pythonCommand}`) },
      { path: "scripts/current.mjs", bytes: Buffer.from(`// ${historicalLine}\nconst root = "../${sourceName}"; spawn("${directPython3}", []);`) },
    ]);

    expect(violations.map(({ code, path }: { code: string; path: string }) => [code, path]))
      .toEqual([
        ["legacy-name", "docs/development/current.md"],
        ["python-execution", "docs/development/current.md"],
        ["legacy-name", "docs/migration/current.md"],
        ["python-execution", "docs/migration/current.md"],
        ["legacy-name", "scripts/current.mjs"],
        ["sibling-path", "scripts/current.mjs"],
        ["python-execution", "scripts/current.mjs"],
      ]);
  });

  it("does not exclude executable or Python files in historical document directories", () => {
    const executable = `const root = "../${sourceName}"; spawn("${directPython3}", []);`;
    const pythonSource = `root = "../${sourceName}"\n`;
    const violations = scanTrackedFiles([
      { path: "docs/superpowers/plans/current.mjs", bytes: Buffer.from(executable) },
      { path: "docs/superpowers/plans/current.py", bytes: Buffer.from(pythonSource) },
      { path: "docs/superpowers/specs/current.mjs", bytes: Buffer.from(executable) },
      { path: "docs/superpowers/specs/current.py", bytes: Buffer.from(pythonSource) },
    ]);

    expect(violations.map(({ code, path }: { code: string; path: string }) => [code, path]))
      .toEqual([
        ["legacy-name", "docs/superpowers/plans/current.mjs"],
        ["sibling-path", "docs/superpowers/plans/current.mjs"],
        ["python-execution", "docs/superpowers/plans/current.mjs"],
        ["python-source", "docs/superpowers/plans/current.py"],
        ["legacy-name", "docs/superpowers/plans/current.py"],
        ["sibling-path", "docs/superpowers/plans/current.py"],
        ["legacy-name", "docs/superpowers/specs/current.mjs"],
        ["sibling-path", "docs/superpowers/specs/current.mjs"],
        ["python-execution", "docs/superpowers/specs/current.mjs"],
        ["python-source", "docs/superpowers/specs/current.py"],
        ["legacy-name", "docs/superpowers/specs/current.py"],
        ["sibling-path", "docs/superpowers/specs/current.py"],
      ]);
  });

  it("rejects decoded operational legacy names without duplicating raw-name violations", () => {
    const firstToken = ["Pix", "elle"].join("");
    const secondToken = ["Vid", "eo"].join("");
    const hexPath = String.raw`const root = "../${firstToken}\x2d${secondToken}";`;
    const unicodePath = String.raw`const root = "../${firstToken}\u002d${secondToken}";`;
    const foldedName = `${firstToken}-${secondToken}`.toUpperCase();
    const rawPath = `const root = "../${firstToken}-${secondToken}";`;
    const decodedProse = String.raw`const history = "${firstToken}\x2d${secondToken} history";`;

    expect(scanTrackedFiles([
      { path: "scripts/hex-path.mjs", bytes: Buffer.from(hexPath) },
      { path: "scripts/unicode-path.mjs", bytes: Buffer.from(unicodePath) },
      { path: "scripts/folded-name.mjs", bytes: Buffer.from(`const name = "${foldedName}";`) },
      { path: "scripts/raw-path.mjs", bytes: Buffer.from(rawPath) },
      { path: "scripts/decoded-prose.mjs", bytes: Buffer.from(decodedProse) },
    ]).map(({ code, path }: { code: string; path: string }) => [code, path])).toEqual([
      ["constructed-legacy-name", "scripts/hex-path.mjs"],
      ["sibling-path", "scripts/hex-path.mjs"],
      ["constructed-legacy-name", "scripts/unicode-path.mjs"],
      ["sibling-path", "scripts/unicode-path.mjs"],
      ["constructed-legacy-name", "scripts/folded-name.mjs"],
      ["legacy-name", "scripts/raw-path.mjs"],
      ["sibling-path", "scripts/raw-path.mjs"],
    ]);
  });

  it("rejects repeated README references, constructed names, and runnable Markdown commands", () => {
    const constructed = `["Pixelle", "Video"].join("-")`;
    const concatenated = `"Pixelle" + "-" + "Video"`;
    const violations = scanTrackedFiles([
      { path: "README.md", bytes: Buffer.from(`${sourceName} ${sourceName}`) },
      { path: "scripts/join.mjs", bytes: Buffer.from(constructed) },
      { path: "scripts/concat.mjs", bytes: Buffer.from(concatenated) },
      { path: "docs/runbook.md", bytes: Buffer.from("```sh\npython3 tool.py\n```\n") },
    ]);
    expect(violations.map(({ code }: { code: string }) => code)).toEqual([
      "legacy-name", "constructed-legacy-name", "constructed-legacy-name", "python-execution",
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

  it("inspects large literal prompts and still detects decoded forbidden paths", () => {
    const padding = "Guidance ".repeat(2_048);
    const literal = (value: string) => `export const instructions = ${String.fromCharCode(96)}${value}${String.fromCharCode(96)};`;
    const path = "src/creation-prompt.ts";
    expect(scanTrackedFiles([{ path, bytes: Buffer.from(literal(padding)) }])).toEqual([]);
    const [firstToken, secondToken] = sourceName.split("-");
    const encodedPath = `../${firstToken}\\x2d${secondToken}/runtime.js`;
    expect(scanTrackedFiles([{ path, bytes: Buffer.from(literal(padding + encodedPath)) }])).toEqual([
      { code: "constructed-legacy-name", path },
      { code: "sibling-path", path },
    ]);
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

  it("loads live tracked and untracked files while omitting tracked deletions", async () => {
    const temporaryRoot = await mkdtemp(join(tmpdir(), "onepix-current-worktree-deleted-"));
    const liveSource = "export const current = true;\n";
    const hostileSource = "print('hostile')\n";
    try {
      await execFileAsync("git", ["init", "--quiet"], { cwd: temporaryRoot });
      await writeFile(join(temporaryRoot, "live.mjs"), liveSource);
      await writeFile(join(temporaryRoot, "obsolete.py"), "pass\n");
      await execFileAsync("git", ["add", "--", "live.mjs", "obsolete.py"], {
        cwd: temporaryRoot,
      });
      await rm(join(temporaryRoot, "obsolete.py"));
      await writeFile(join(temporaryRoot, "hostile.py"), hostileSource);

      const opened: string[] = [];
      const files = await loadCurrentWorktreeFiles(temporaryRoot, {
        openFile: async (path: string, flags: number) => {
          opened.push(path);
          return open(path, flags);
        },
      });
      expect(files).toEqual([
        { path: "hostile.py", bytes: Buffer.from(hostileSource) },
        { path: "live.mjs", bytes: Buffer.from(liveSource) },
      ]);
      expect(opened).toEqual([
        join(temporaryRoot, "hostile.py"),
        join(temporaryRoot, "live.mjs"),
      ]);
      expect(scanTrackedFiles(files)).toEqual([
        { code: "python-source", path: "hostile.py" },
      ]);
    } finally {
      await rm(temporaryRoot, { force: true, recursive: true });
    }
  });

  it("preserves the original ENOENT for an injected current path that is missing", async () => {
    const temporaryRoot = await mkdtemp(join(tmpdir(), "onepix-current-worktree-missing-"));
    const missingPath = join(temporaryRoot, "missing.mjs");
    try {
      let openError: unknown;
      const opened: string[] = [];
      const result = loadCurrentWorktreeFiles(temporaryRoot, {
        listCurrentPaths: async () => Buffer.from("missing.mjs\0"),
        openFile: async (path: string, flags: number) => {
          opened.push(path);
          try {
            return await open(path, flags);
          } catch (error) {
            openError = error;
            throw error;
          }
        },
      });
      await expect(result).rejects.toMatchObject({ code: "ENOENT", path: missingPath });
      expect(opened).toEqual([missingPath]);
      expect(openError).toBeDefined();
      await expect(result).rejects.toBe(openError);
    } finally {
      await rm(temporaryRoot, { force: true, recursive: true });
    }
  });

  it("preserves the original ENOENT when a default-listed live file disappears before open", async () => {
    const temporaryRoot = await mkdtemp(join(tmpdir(), "onepix-current-worktree-open-race-"));
    const livePath = join(temporaryRoot, "live.mjs");
    try {
      await execFileAsync("git", ["init", "--quiet"], { cwd: temporaryRoot });
      await writeFile(livePath, "export {};\n");
      await execFileAsync("git", ["add", "--", "live.mjs"], { cwd: temporaryRoot });
      let openError: unknown;
      const opened: string[] = [];
      const result = loadCurrentWorktreeFiles(temporaryRoot, {
        openFile: async (path: string, flags: number) => {
          opened.push(path);
          expect(path).toBe(livePath);
          await rm(path);
          try {
            return await open(path, flags);
          } catch (error) {
            openError = error;
            throw error;
          }
        },
      });
      await expect(result).rejects.toMatchObject({ code: "ENOENT", path: livePath });
      expect(opened).toEqual([livePath]);
      expect(openError).toBeDefined();
      await expect(result).rejects.toBe(openError);
    } finally {
      await rm(temporaryRoot, { force: true, recursive: true });
    }
  });

  it("rejects a default-listed symbolic link already present before open", async () => {
    const temporaryRoot = await mkdtemp(join(tmpdir(), "onepix-current-worktree-symlink-"));
    const root = join(temporaryRoot, "repository");
    const target = join(temporaryRoot, "target.mjs");
    try {
      await mkdir(root);
      await execFileAsync("git", ["init", "--quiet"], { cwd: root });
      await writeFile(target, "export {};\n");
      await symlink(target, join(root, "linked.mjs"));
      await execFileAsync("git", ["add", "--", "linked.mjs"], { cwd: root });
      await expect(loadCurrentWorktreeFiles(root)).rejects.toThrow(
        "Tracked symbolic link is not allowed: linked.mjs",
      );
    } finally {
      await rm(temporaryRoot, { force: true, recursive: true });
    }
  });

  it.each(["tracked", "untracked"])(
    "rejects a non-UTF-8 %s name at the filesystem or current-worktree boundary",
    async (kind) => {
      const temporaryRoot = await mkdtemp(join(tmpdir(), "onepix-current-worktree-utf8-"));
      try {
        await execFileAsync("git", ["init", "--quiet"], { cwd: temporaryRoot });
        const path = Buffer.concat([
          Buffer.from(join(temporaryRoot, "invalid-")),
          Buffer.from([0x80]),
          Buffer.from(".mjs"),
        ]);
        try {
          await writeFile(path, "export {};\n");
        } catch (error) {
          // APFS rejects this byte sequence before Git can enumerate it.
          expect(error).toMatchObject({ code: "EILSEQ" });
          return;
        }
        if (kind === "tracked") {
          await execFileAsync("git", ["add", "--all"], { cwd: temporaryRoot });
        }
        await expect(loadCurrentWorktreeFiles(temporaryRoot)).rejects.toThrow(/UTF-8/u);
      } finally {
        await rm(temporaryRoot, { force: true, recursive: true });
      }
    },
  );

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
      [`childProcess.spawn(\"${directPython3}\", [])`, "scripts/member-spawn.mjs"],
      [`childProcess[\"spawnSync\"](\"${directPython3}\", [])`, "scripts/computed-spawn.mjs"],
      [`childProcess.spawn?.(\"${directPython3}\", [])`, "scripts/optional-spawn.mjs"],
      [`childProcess?.exec?.(\"${directPython3} tool.py\")`, "scripts/optional-exec.mjs"],
      [`childProcess[\"sp\" + \"awn\"](\"${directPython3}\", [])`, "scripts/concatenated-callee.mjs"],
      [`childProcess[\`spawn\`](\"${directPython3}\", [])`, "scripts/template-callee.mjs"],
      [`childProcess?.[\"sp\" + \"awn\"]?.(\"${directPython3}\", [])`, "scripts/optional-computed-callee.mjs"],
      [`spawn!(\"${directPython3}\", [])`, "scripts/non-null-callee.ts"],
      [`childProcess.spawn!(\"${directPython3}\", [])`, "scripts/member-non-null-callee.ts"],
      [`(childProcess.spawn as any)(\"${directPython3}\", [])`, "scripts/as-callee.ts"],
      [`(0, childProcess.spawn)(\"${directPython3}\", [])`, "scripts/sequence-callee.mjs"],
      [`import * as proc from \"node:child_process\"; proc.spawn(\"${directPython3}\", [])`, "scripts/imported-namespace.mjs"],
      [`import { spawn as run } from \"node:child_process\"; run(\"${directPython3}\", [])`, "scripts/imported-alias.mjs"],
      [`const { spawn: run } = require(\"child_process\"); run(\"${directPython3}\", [])`, "scripts/required-alias.cjs"],
      [`exec(\"env FOO=1 ${directPython3} tool.py\")`, "scripts/env-exec.mjs"],
      [`exec(\"command ${directPython3} tool.py\")`, "scripts/command-exec.mjs"],
      [`exec(\"/usr/bin/env ${directPython3} tool.py\")`, "scripts/path-env-exec.mjs"],
      [`exec(\"env -S \\\"${directPython3} tool.py\\\"\")`, "scripts/split-env-exec.mjs"],
      [`exec(\"pnpm exec -- ${directPython3} tool.py\")`, "scripts/pnpm-separator-exec.mjs"],
      [`require(\"child_\" + \"process\").spawn(\"${directPython3}\", [])`, "scripts/constructed-require.mjs"],
      [`(0, require)(\"child_process\").spawn(\"${directPython3}\", [])`, "scripts/sequence-require.mjs"],
      [`const proc = require(\"child_process\"); const run = proc.spawn; run(\"${directPython3}\", [])`, "scripts/receiver-alias.cjs"],
      [`function runCheck() { const { spawn: run } = require(\"child_process\"); run(\"${directPython3}\", []); } runCheck();`, "scripts/nested-required-alias.cjs"],
      [`const { exec: run } = require(\"child_process\"); run(\"env -C /tmp ${directPython3} tool.py\")`, "scripts/env-chdir-exec.cjs"],
      [`exec(\"pnpm --silent exec -- ${directPython3} tool.py\")`, "scripts/pnpm-option-exec.mjs"],
      [`var cp = require(\"child_process\"); cp.spawn(\"${directPython3}\", [])`, "scripts/var-receiver.cjs"],
      [`let cp = require(\"child_process\"); cp.spawn(\"${directPython3}\", [])`, "scripts/let-receiver.cjs"],
      [`var { spawn: run } = require(\"child_process\"); run(\"${directPython3}\", [])`, "scripts/var-destructure.cjs"],
      [`let run = require(\"child_process\").spawn; run(\"${directPython3}\", []); run = () => {};`, "scripts/call-before-write.cjs"],
      [`import { spawn as run } from \"node:child_process\"; class X { static { const run = () => {}; run(\"${directPython3}\", []); } } run(\"${directPython3}\", []);`, "scripts/static-block-shadow.mjs"],
      [`class First { static { const cp = require(\"child_process\"); cp.spawn(\"${directPython3}\", []); } } class Second { static { const cp = { spawn() {} }; cp.spawn(\"${directPython3}\", []); } }`, "scripts/separate-static-blocks.cjs"],
      [`function check(value = require(\"child_process\").spawn(\"${directPython3}\", [])) { const require = () => {}; } check();`, "scripts/default-parameter.cjs"],
      [`const check = (value = require(\"child_process\").spawn(\"${directPython3}\", [])) => { const require = () => {}; }; check();`, "scripts/default-arrow.cjs"],
      [`let cp = require(\"child_process\"); if (false) cp = { spawn() {} }; cp.spawn(\"${directPython3}\", []);`, "scripts/conditional-write.cjs"],
      [`function check(flag) { let cp = require(\"child_process\"); if (flag) { cp = { spawn() {} }; return; } cp.spawn(\"${directPython3}\", []); }`, "scripts/returning-branch-write.cjs"],
      [`let cp = require(\"child_process\"); false && (cp = { spawn() {} }); cp.spawn(\"${directPython3}\", []);`, "scripts/logical-write.cjs"],
      [`let cp = require(\"child_process\"); while (false) { cp = { spawn() {} }; } cp.spawn(\"${directPython3}\", []);`, "scripts/loop-write.cjs"],
      [`for (let cp = require(\"child_process\"); false; cp = { spawn() {} }) { cp.spawn(\"${directPython3}\", []); }`, "scripts/for-update-write.cjs"],
      [`let run; ({ spawn: run } = require(\"child_process\")); run(\"${directPython3}\", []);`, "scripts/destructure-write.cjs"],
      [`let cp = require(\"child_process\"); function deferred(value = (cp = { spawn() {} })) {} cp.spawn(\"${directPython3}\", []);`, "scripts/deferred-default-write.cjs"],
      [`let cp = require(\"child_process\"); class Deferred { value = (cp = { spawn() {} }); } cp.spawn(\"${directPython3}\", []);`, "scripts/deferred-field-write.cjs"],
      [`class X { static { var childProcess = { spawn() {} }; } } childProcess.spawn(\"${directPython3}\", []);`, "scripts/static-var-shadow.cjs"],
      [`class First { static { var cp = require(\"child_process\"); cp.spawn(\"${directPython3}\", []); } } class Second { static { var cp = { spawn() {} }; } }`, "scripts/separate-static-var.cjs"],
      [`var cp = require(\"child_process\"); var cp; cp.spawn(\"${directPython3}\", []);`, "scripts/initialized-empty-var.cjs"],
      [`var cp; var cp = require(\"child_process\"); cp.spawn(\"${directPython3}\", []);`, "scripts/empty-initialized-var.cjs"],
      [`var cp = require(\"child_process\"); if (false) { var cp = { spawn() {} }; } cp.spawn(\"${directPython3}\", []);`, "scripts/conditional-var-merge.cjs"],
      [`var run = require(\"child_process\").spawn; function run() {} run(\"${directPython3}\", []);`, "scripts/var-function-merge.cjs"],
      [`function run() {} var run = require(\"child_process\").spawn; run(\"${directPython3}\", []);`, "scripts/function-var-merge.cjs"],
      [`function check(cp = require(\"child_process\")) { var cp; cp.spawn(\"${directPython3}\", []); } check();`, "scripts/parameter-var-merge.cjs"],
      [`class X { static { var cp = require(\"child_process\"); var cp; cp.spawn(\"${directPython3}\", []); } }`, "scripts/static-var-merge.cjs"],
      [`cp = { spawn() {} }; var cp = require(\"child_process\"); cp.spawn(\"${directPython3}\", []);`, "scripts/initializer-after-write.cjs"],
      [`let cp = { spawn() {} }; class X { static value = (cp = require(\"child_process\")); } cp.spawn(\"${directPython3}\", []);`, "scripts/static-field-write.cjs"],
      [`let cp = { spawn() {} }; class X { static { cp = require(\"child_process\"); } } cp.spawn(\"${directPython3}\", []);`, "scripts/static-block-write.cjs"],
      [`let cp = { spawn() {} }; class X { static { cp = require(\"child_process\"); } static { cp.spawn(\"${directPython3}\", []); } }`, "scripts/static-block-chain.cjs"],
      [`if (flag) { var cp = require(\"child_process\"); cp.spawn(\"${directPython3}\", []); }`, "scripts/guarded-initializer.cjs"],
      [`let cp = { spawn() {} }; if (flag) { cp = require(\"child_process\"); cp.spawn(\"${directPython3}\", []); }`, "scripts/guarded-write.cjs"],
      [`while (flag) { var cp = require(\"child_process\"); cp.spawn(\"${directPython3}\", []); break; }`, "scripts/guarded-loop-initializer.cjs"],
      [`let cp = { spawn() {} }; while (flag) { cp = require(\"child_process\"); cp.spawn(\"${directPython3}\", []); break; }`, "scripts/guarded-loop-write.cjs"],
      [`try { var cp = require(\"child_process\"); cp.spawn(\"${directPython3}\", []); } catch {}`, "scripts/guarded-try.cjs"],
      [`switch (value) { case 1: { var cp = require(\"child_process\"); cp.spawn(\"${directPython3}\", []); break; } }`, "scripts/guarded-switch.cjs"],
      [`flag && (cp = require(\"child_process\"), cp.spawn(\"${directPython3}\", []));`, "scripts/guarded-logical.cjs"],
      [`flag ? (cp = require(\"child_process\"), cp.spawn(\"${directPython3}\", [])) : undefined;`, "scripts/guarded-ternary.cjs"],
      [`let cp = { spawn() {} }; if (flag) cp = require(\"child_process\"); cp.spawn(\"${directPython3}\", []);`, "scripts/optional-receiver-path.cjs"],
      [`let cp = { spawn() {} }; const value = { [cp = require(\"child_process\")]() {} }; cp.spawn(\"${directPython3}\", []);`, "scripts/object-method-key.cjs"],
      [`let cp = { spawn() {} }; class X { [cp = require(\"child_process\")]() {} } cp.spawn(\"${directPython3}\", []);`, "scripts/class-method-key.cjs"],
      [`let cp = { spawn() {} }; class X { [cp = require(\"child_process\")] = 1; } cp.spawn(\"${directPython3}\", []);`, "scripts/class-field-key.cjs"],
      [`let cp = { spawn() {} }; let index = 0; while (index++ < 2) { cp.spawn(\"${directPython3}\", []); cp = require(\"child_process\"); }`, "scripts/while-backedge.cjs"],
      [`let cp = { spawn() {} }; let index = 0; do { cp.spawn(\"${directPython3}\", []); cp = require(\"child_process\"); } while (++index < 2);`, "scripts/do-backedge.cjs"],
      [`let cp = { spawn() {} }; for (let index = 0; index < 2; index += 1, cp = require(\"child_process\")) { cp.spawn(\"${directPython3}\", []); }`, "scripts/for-update-backedge.cjs"],
      [`let cp = require(\"child_process\"); function check() { cp.spawn(\"${directPython3}\", []); } check();`, "scripts/captured-initializer.cjs"],
      [`let cp = { spawn() {} }; cp = require(\"child_process\"); function check() { cp.spawn(\"${directPython3}\", []); } check();`, "scripts/captured-write.cjs"],
      [`let cp = { spawn() {} }; function check() { cp.spawn(\"${directPython3}\", []); } cp = require(\"child_process\"); check();`, "scripts/captured-write-after-definition.cjs"],
      [`let cp = require(\"child_process\"); function check() { cp.spawn(\"${directPython3}\", []); } check(); cp = { spawn() {} };`, "scripts/captured-call-before-safe-write.cjs"],
      [`if (flag) { const cp = require(\"child_process\"); function check() { cp.spawn(\"${directPython3}\", []); } check(); }`, "scripts/guarded-captured-constant.cjs"],
      [`let cp = { spawn() {} }; let index = 0; while (index++ < 2) { if (index === 1) { cp = require(\"child_process\"); } else { cp.spawn(\"${directPython3}\", []); } }`, "scripts/if-arm-backedge.cjs"],
      [`let cp = { spawn() {} }; let index = 0; while (index++ < 2) { index === 1 ? (cp = require(\"child_process\")) : cp.spawn(\"${directPython3}\", []); }`, "scripts/ternary-arm-backedge.cjs"],
      [`let cp = { spawn() {} }; let index = 0; while (index++ < 2) { switch (index) { case 1: cp = require(\"child_process\"); break; default: cp.spawn(\"${directPython3}\", []); break; } }`, "scripts/switch-arm-backedge.cjs"],
      [`let cp = { spawn() {} }; let index = 0; while (index++ < 2) { for (let inner = 0; inner < 1; inner += 1) { if (index === 1) cp = require(\"child_process\"); else cp.spawn(\"${directPython3}\", []); } }`, "scripts/nested-loop-arm-backedge.cjs"],
      [`let cp = { spawn() {} }; const check = () => cp.spawn(\"${directPython3}\", []); const alias = check; cp = require(\"child_process\"); alias();`, "scripts/captured-alias-receiver.cjs"],
      [`let cp = { spawn() {} }; let index = 0; outer: while (index++ < 2) { cp.spawn(\"${directPython3}\", []); cp = require(\"child_process\"); continue outer; }`, "scripts/labeled-loop-continue.cjs"],
      [`let cp = { spawn() {} }; let index = 0; while (index++ < 2) { cp.spawn(\"${directPython3}\", []); current: switch (index) { default: cp = require(\"child_process\"); break current; } }`, "scripts/labeled-switch-break.cjs"],
      [`let cp = { spawn() {} }; let index = 0; outer: while (index++ < 2) { try { cp.spawn(\"${directPython3}\", []); cp = require(\"child_process\"); break outer; } finally { continue outer; } }`, "scripts/finally-overrides-break.cjs"],
      [`let cp = { spawn() {} }; let index = 0; outer: while (index++ < 2) { try { cp.spawn(\"${directPython3}\", []); cp = require(\"child_process\"); continue outer; } finally { void 0; } }`, "scripts/normal-finally-preserves-continue.cjs"],
      [`let cp = { spawn() {} }; let index = 0; outer: while (index++ < 2) { try { cp.spawn(\"${directPython3}\", []); cp = require(\"child_process\"); break outer; } finally { do { continue outer; } while (false); } }`, "scripts/finally-do-overrides-break.cjs"],
      [`let cp = { spawn() {} }; let index = 0; outer: while (index++ < 2) { try { cp.spawn(\"${directPython3}\", []); cp = require(\"child_process\"); break outer; } finally { switch (value) { default: continue outer; } } }`, "scripts/finally-switch-default-overrides-break.cjs"],
      [`let cp = { spawn() {} }; let index = 0; outer: while (index++ < 2) { try { cp.spawn(\"${directPython3}\", []); cp = require(\"child_process\"); continue outer; } finally { switch (value) { case 1: break outer; } } }`, "scripts/finally-switch-no-default-preserves-continue.cjs"],
      [`let cp = { spawn() {} }; let index = 0; outer: while (index++ < 2) { try { cp.spawn(\"${directPython3}\", []); cp = require(\"child_process\"); continue outer; } finally { switch (value) { default: break; } } }`, "scripts/finally-inner-switch-break-preserves-continue.cjs"],
      [`let cp = { spawn() {} }; let index = 0; outer: while (index++ < 2) { try { cp.spawn(\"${directPython3}\", []); cp = require(\"child_process\"); break outer; } finally { while (true) { continue outer; } } }`, "scripts/finally-while-continue.cjs"],
      [`let cp = { spawn() {} }; let index = 0; outer: while (index++ < 2) { try { cp.spawn(\"${directPython3}\", []); cp = require(\"child_process\"); continue outer; } finally { while (true) { break; } } }`, "scripts/finally-inner-loop-break.cjs"],
      [`let cp = { spawn() {} }; let index = 0; outer: while (index++ < 2) { try { cp.spawn(\"${directPython3}\", []); cp = require(\"child_process\"); continue outer; } finally { while (0) {} } }`, "scripts/finally-falsy-loop-preserves-continue.cjs"],
      [`let cp = { spawn() {} }; let index = 0; outer: while (index++ < 2) { try { cp.spawn(\"${directPython3}\", []); cp = require(\"child_process\"); continue outer; } finally { while (\`\`) {} } }`, "scripts/finally-empty-template-preserves-continue.cjs"],
      [`let cp = { spawn() {} }; let index = 0; outer: while (index++ < 2) { try { cp.spawn(\"${directPython3}\", []); cp = require(\"child_process\"); continue outer; } finally { while (\`\${value}\`) {} } }`, "scripts/finally-dynamic-template-preserves-continue.cjs"],
      [`spawn(\"${directPython3}\", [])`, "tests/unit/runtime.test.ts"],
    ];

    expect(scanTrackedFiles([
      ...cases.map(([source, path]) => ({ path, bytes: Buffer.from(source) })),
      { path: "scripts/commented-spawn.mjs", bytes: Buffer.from(`// spawn(\"${directPython3}\", [])\nexport {};\n`) },
      { path: "scripts/string-prose.mjs", bytes: Buffer.from(`const example = 'spawn(\"${directPython3}\", [])';\n`) },
      { path: "scripts/regexp-exec.mjs", bytes: Buffer.from(`const pattern = /${directPython}/; pattern.exec(\"${directPython3} tool.py\");\n`) },
      { path: "scripts/arbitrary-spawn.mjs", bytes: Buffer.from(`runner.spawn(\"${directPython3}\", []);\n`) },
      { path: "scripts/arbitrary-exec.mjs", bytes: Buffer.from(`runner.exec(\"${directPython3} tool.py\");\n`) },
      { path: "scripts/unapproved-method.mjs", bytes: Buffer.from(`childProcess.launch(\"${directPython3}\", []);\n`) },
      { path: "scripts/type-only-import.ts", bytes: Buffer.from(`import type { spawn as run } from \"node:child_process\"; run(\"${directPython3}\", []);\n`) },
      { path: "scripts/command-lookup.mjs", bytes: Buffer.from(`exec(\"command -v ${directPython3}\"); exec(\"command -V ${directPython3}\");\n`) },
      { path: "scripts/shadowed-import.mjs", bytes: Buffer.from(`import { spawn as run } from \"node:child_process\"; function check(run) { run(\"${directPython3}\", []); }\n`) },
      { path: "scripts/separate-scope-alias.cjs", bytes: Buffer.from(`function first() { const { spawn: run } = require(\"child_process\"); } function second() { const run = () => {}; run(\"${directPython3}\", []); }\n`) },
      { path: "scripts/local-receiver.mjs", bytes: Buffer.from(`const cp = { spawn() {} }; cp.spawn(\"${directPython3}\", []);\n`) },
      { path: "scripts/shadowed-bare.mjs", bytes: Buffer.from(`function check(spawn) { spawn(\"${directPython3}\", []); }\n`) },
      { path: "scripts/local-conventional.mjs", bytes: Buffer.from(`const childProcess = { exec() {} }; childProcess.exec(\"${directPython3} tool.py\");\n`) },
      { path: "scripts/call-after-write.cjs", bytes: Buffer.from(`let run = require(\"child_process\").spawn; run = () => {}; run(\"${directPython3}\", []);\n`) },
      { path: "scripts/loop-shadow.mjs", bytes: Buffer.from(`import { spawn as run } from \"node:child_process\"; for (const run of [() => {}]) run(\"${directPython3}\", []);\n`) },
      { path: "scripts/catch-shadow.mjs", bytes: Buffer.from(`import { spawn as run } from \"node:child_process\"; try {} catch (run) { run(\"${directPython3}\", []); }\n`) },
      { path: "scripts/block-shadow.mjs", bytes: Buffer.from(`import { spawn as run } from \"node:child_process\"; { const run = () => {}; run(\"${directPython3}\", []); }\n`) },
      { path: "scripts/body-require-shadow.cjs", bytes: Buffer.from(`function check() { const require = () => {}; require(\"child_process\").spawn(\"${directPython3}\", []); }\n`) },
      { path: "scripts/parameter-require-shadow.cjs", bytes: Buffer.from(`function check(require, value = require(\"child_process\").spawn(\"${directPython3}\", [])) {}\n`) },
      { path: "scripts/var-before-initializer.cjs", bytes: Buffer.from(`cp.spawn(\"${directPython3}\", []); var cp = require(\"child_process\");\n`) },
      { path: "scripts/let-before-initializer.cjs", bytes: Buffer.from(`cp.spawn(\"${directPython3}\", []); let cp = require(\"child_process\");\n`) },
      { path: "scripts/initializer-overrides-write.cjs", bytes: Buffer.from(`cp = require(\"child_process\"); var cp = { spawn() {} }; cp.spawn(\"${directPython3}\", []);\n`) },
      { path: "scripts/static-field-safe-write.cjs", bytes: Buffer.from(`let cp = require(\"child_process\"); class X { static value = (cp = { spawn() {} }); } cp.spawn(\"${directPython3}\", []);\n`) },
      { path: "scripts/static-block-safe-write.cjs", bytes: Buffer.from(`let cp = require(\"child_process\"); class X { static { cp = { spawn() {} }; } } cp.spawn(\"${directPython3}\", []);\n`) },
      { path: "scripts/guarded-safe-write.cjs", bytes: Buffer.from(`let cp = require(\"child_process\"); if (flag) { cp = { spawn() {} }; cp.spawn(\"${directPython3}\", []); }\n`) },
      { path: "scripts/shadowed-method-key.cjs", bytes: Buffer.from(`function outer(require) { class X { [require(\"child_process\").spawn(\"${directPython3}\", [])]() {} } }\n`) },
      { path: "scripts/captured-safe-write.cjs", bytes: Buffer.from(`let cp = require(\"child_process\"); cp = { spawn() {} }; function check() { cp.spawn(\"${directPython3}\", []); } check();\n`) },
      { path: "scripts/captured-safe-write-after-definition.cjs", bytes: Buffer.from(`let cp = require(\"child_process\"); function check() { cp.spawn(\"${directPython3}\", []); } cp = { spawn() {} }; check();\n`) },
      { path: "scripts/loop-dominating-safe-write.cjs", bytes: Buffer.from(`let cp = require(\"child_process\"); while (flag) { cp = { spawn() {} }; cp.spawn(\"${directPython3}\", []); cp = require(\"child_process\"); }\n`) },
      { path: "scripts/loop-let-tdz.cjs", bytes: Buffer.from(`while (flag) { cp.spawn(\"${directPython3}\", []); let cp = require(\"child_process\"); }\n`) },
      { path: "scripts/loop-const-tdz.cjs", bytes: Buffer.from(`while (flag) { cp.spawn(\"${directPython3}\", []); const cp = require(\"child_process\"); }\n`) },
      { path: "scripts/loop-breaking-write.cjs", bytes: Buffer.from(`let cp = { spawn() {} }; while (flag) { cp.spawn(\"${directPython3}\", []); cp = require(\"child_process\"); break; }\n`) },
      { path: "scripts/labeled-loop-breaking-write.cjs", bytes: Buffer.from(`let cp = { spawn() {} }; outer: while (flag) { cp.spawn(\"${directPython3}\", []); cp = require(\"child_process\"); break outer; }\n`) },
      { path: "scripts/nested-labeled-loop-breaking-write.cjs", bytes: Buffer.from(`let cp = { spawn() {} }; outer: while (flag) { inner: while (other) { cp.spawn(\"${directPython3}\", []); cp = require(\"child_process\"); break outer; } }\n`) },
      { path: "scripts/two-labeled-loop-breaks.cjs", bytes: Buffer.from(`let cp = { spawn() {} }; outer: while (flag) { inner: while (other) { cp.spawn(\"${directPython3}\", []); cp = require(\"child_process\"); break inner; } break outer; }\n`) },
      { path: "scripts/finally-overrides-continue.cjs", bytes: Buffer.from(`let cp = { spawn() {} }; outer: while (flag) { try { cp.spawn(\"${directPython3}\", []); cp = require(\"child_process\"); continue outer; } finally { break outer; } }\n`) },
      { path: "scripts/normal-finally-preserves-break.cjs", bytes: Buffer.from(`let cp = { spawn() {} }; outer: while (flag) { try { cp.spawn(\"${directPython3}\", []); cp = require(\"child_process\"); break outer; } finally { void 0; } }\n`) },
      { path: "scripts/finally-do-overrides-continue.cjs", bytes: Buffer.from(`let cp = { spawn() {} }; outer: while (flag) { try { cp.spawn(\"${directPython3}\", []); cp = require(\"child_process\"); continue outer; } finally { do { break outer; } while (false); } }\n`) },
      { path: "scripts/finally-switch-default-overrides-continue.cjs", bytes: Buffer.from(`let cp = { spawn() {} }; outer: while (flag) { try { cp.spawn(\"${directPython3}\", []); cp = require(\"child_process\"); continue outer; } finally { switch (value) { default: break outer; } } }\n`) },
      { path: "scripts/finally-while-break.cjs", bytes: Buffer.from(`let cp = { spawn() {} }; outer: while (flag) { try { cp.spawn(\"${directPython3}\", []); cp = require(\"child_process\"); continue outer; } finally { while (true) { break outer; } } }\n`) },
      { path: "scripts/finally-for-break.cjs", bytes: Buffer.from(`let cp = { spawn() {} }; outer: while (flag) { try { cp.spawn(\"${directPython3}\", []); cp = require(\"child_process\"); continue outer; } finally { for (;;) { break outer; } } }\n`) },
      { path: "scripts/finally-infinite-while.cjs", bytes: Buffer.from(`let cp = { spawn() {} }; outer: while (flag) { try { cp.spawn(\"${directPython3}\", []); cp = require(\"child_process\"); continue outer; } finally { while (true) {} } }\n`) },
      { path: "scripts/finally-infinite-for.cjs", bytes: Buffer.from(`let cp = { spawn() {} }; outer: while (flag) { try { cp.spawn(\"${directPython3}\", []); cp = require(\"child_process\"); continue outer; } finally { for (;;) {} } }\n`) },
      { path: "scripts/finally-infinite-do.cjs", bytes: Buffer.from(`let cp = { spawn() {} }; outer: while (flag) { try { cp.spawn(\"${directPython3}\", []); cp = require(\"child_process\"); continue outer; } finally { do {} while (true); } }\n`) },
      { path: "scripts/finally-infinite-self-continue.cjs", bytes: Buffer.from(`let cp = { spawn() {} }; outer: while (flag) { try { cp.spawn(\"${directPython3}\", []); cp = require(\"child_process\"); continue outer; } finally { while (true) { continue; } } }\n`) },
      { path: "scripts/finally-infinite-conditional-exit.cjs", bytes: Buffer.from(`let cp = { spawn() {} }; outer: while (flag) { try { cp.spawn(\"${directPython3}\", []); cp = require(\"child_process\"); continue outer; } finally { while (1) { if (other) break outer; } } }\n`) },
      { path: "scripts/finally-infinite-numeric-for.cjs", bytes: Buffer.from(`let cp = { spawn() {} }; outer: while (flag) { try { cp.spawn(\"${directPython3}\", []); cp = require(\"child_process\"); continue outer; } finally { for (; 1;) {} } }\n`) },
      { path: "scripts/finally-infinite-true-for.cjs", bytes: Buffer.from(`let cp = { spawn() {} }; outer: while (flag) { try { cp.spawn(\"${directPython3}\", []); cp = require(\"child_process\"); continue outer; } finally { for (; true;) {} } }\n`) },
      { path: "scripts/finally-infinite-negative-while.cjs", bytes: Buffer.from(`let cp = { spawn() {} }; outer: while (flag) { try { cp.spawn(\"${directPython3}\", []); cp = require(\"child_process\"); continue outer; } finally { while (-1) {} } }\n`) },
      { path: "scripts/finally-infinite-negative-bigint.cjs", bytes: Buffer.from(`let cp = { spawn() {} }; outer: while (flag) { try { cp.spawn(\"${directPython3}\", []); cp = require(\"child_process\"); continue outer; } finally { while (-1n) {} } }\n`) },
      { path: "scripts/finally-infinite-template.cjs", bytes: Buffer.from(`let cp = { spawn() {} }; outer: while (flag) { try { cp.spawn(\"${directPython3}\", []); cp = require(\"child_process\"); continue outer; } finally { while (\`x\`) {} } }\n`) },
      { path: "scripts/finally-infinite-object.cjs", bytes: Buffer.from(`let cp = { spawn() {} }; outer: while (flag) { try { cp.spawn(\"${directPython3}\", []); cp = require(\"child_process\"); continue outer; } finally { while ({}) {} } }\n`) },
      { path: "scripts/finally-infinite-array.cjs", bytes: Buffer.from(`let cp = { spawn() {} }; outer: while (flag) { try { cp.spawn(\"${directPython3}\", []); cp = require(\"child_process\"); continue outer; } finally { while ([]) {} } }\n`) },
      { path: "scripts/finally-infinite-regexp.cjs", bytes: Buffer.from(`let cp = { spawn() {} }; outer: while (flag) { try { cp.spawn(\"${directPython3}\", []); cp = require(\"child_process\"); continue outer; } finally { while (/x/) {} } }\n`) },
      { path: "scripts/finally-infinite-function.cjs", bytes: Buffer.from(`let cp = { spawn() {} }; outer: while (flag) { try { cp.spawn(\"${directPython3}\", []); cp = require(\"child_process\"); continue outer; } finally { while (function () {}) {} } }\n`) },
      { path: "scripts/finally-infinite-class.cjs", bytes: Buffer.from(`let cp = { spawn() {} }; outer: while (flag) { try { cp.spawn(\"${directPython3}\", []); cp = require(\"child_process\"); continue outer; } finally { while (class {}) {} } }\n`) },
      { path: "scripts/captured-alias-safe.cjs", bytes: Buffer.from(`let cp = require(\"child_process\"); const check = () => cp.spawn(\"${directPython3}\", []); const alias = check; cp = { spawn() {} }; alias();\n`) },
      { path: "scripts/incompatible-if-arm.cjs", bytes: Buffer.from(`let cp = { spawn() {} }; if (flag) { cp = require(\"child_process\"); } else { cp.spawn(\"${directPython3}\", []); }\n`) },
      { path: "scripts/incompatible-ternary-arm.cjs", bytes: Buffer.from(`let cp = { spawn() {} }; flag ? (cp = require(\"child_process\")) : cp.spawn(\"${directPython3}\", []);\n`) },
      { path: "scripts/incompatible-switch-case.cjs", bytes: Buffer.from(`let cp = { spawn() {} }; switch (value) { case 1: cp = require(\"child_process\"); break; case 2: cp.spawn(\"${directPython3}\", []); break; }\n`) },
      { path: "tests/unit/comment.test.ts", bytes: Buffer.from(`// spawn(\"${directPython3}\", [])\nexport {};\n`) },
      { path: "tests/unit/string.test.ts", bytes: Buffer.from(`const example = 'spawn(\"${directPython3}\", [])';\n`) },
      { path: "docs/usage.md", bytes: Buffer.from(`Use spawnSync(\"${directPython3}\", []) locally.`) },
    ]).map(({ code, path }: { code: string; path: string }) => [code, path])).toEqual([
      ...cases.map(([, path]) => ["python-execution", path]),
    ]);
  });

  it("fails closed on invalid lexical duplicate bindings", () => {
    expect(() => scanTrackedFiles([{
      path: "scripts/duplicate-lexical.mjs",
      bytes: Buffer.from("let local = 1; let local = 2;\n"),
    }])).toThrow(/Identifier|declar|parse|syntax|already/iu);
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
    const rootPython = `/${directPython3}`;
    const localPython = `./${directPython3}`;
    const uncPython = `\\\\server\\share\\${directPython}.exe`;
    const notPython = "C:\\tools\\notpython.exe";
    const launcher = ["py", ".exe"].join("");
    const windowedLauncher = [directPython, "w.exe"].join("");
    const cases: ReadonlyArray<readonly [path: string, source: string]> = [
      ["scripts/windows.mjs", `spawn(${JSON.stringify(windowsPython)}, [])`],
      ["scripts/upper.mjs", `spawn(${JSON.stringify(uppercaseWindowsPython)}, [])`],
      ["scripts/upper.MJS", `spawn(\"${directPython}\", [])`],
      ["scripts/relative.mjs", `spawn(\"${virtualenvPython}\", [])`],
      ["scripts/launcher.mjs", `spawn(\"${launcher}\", [])`],
      ["scripts/windowed-launcher.mjs", `spawn(\"${windowedLauncher}\", [])`],
      ["scripts/local-interpreter.mjs", `spawn(${JSON.stringify(localPython)}, [])`],
      ["scripts/root-interpreter.mjs", `spawn(${JSON.stringify(rootPython)}, [])`],
      ["scripts/unc-interpreter.mjs", `spawn(${JSON.stringify(uncPython)}, [])`],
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
      { path: "scripts/not-python.mjs", bytes: Buffer.from(`spawn(${JSON.stringify(notPython)}, [])`) },
      { path: "LICENSE", bytes: Buffer.from(`This prose describes ${directPython}3 usage.`) },
    ]).map(({ code, path }: { code: string; path: string }) => [code, path])).toEqual(
      cases.map(([path]) => ["python-execution", path]),
    );
  });
});
