import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { parse } from "@babel/parser";
import { describe, expect, it } from "vitest";

const repositoryRoot = process.cwd();
const providerSdkSpecifier =
  /^(?:openai|dashscope|runninghub|comfyui|@(?:aws-sdk|openai|runninghub|comfyui))(?:\/|$)/u;

const expectedWorkflowPaths = Object.freeze([
  "runninghub/af_scail.json",
  "runninghub/analyse_image.json",
  "runninghub/digital_combination.json",
  "runninghub/digital_customize.json",
  "runninghub/digital_image.json",
  "runninghub/i2v_LTX2.json",
  "runninghub/image_Z-image.json",
  "runninghub/image_flux.json",
  "runninghub/image_flux2.json",
  "runninghub/image_qwen.json",
  "runninghub/image_qwen_chinese_cartoon.json",
  "runninghub/image_sd3.5.json",
  "runninghub/image_sdxl.json",
  "runninghub/tts_edge.json",
  "runninghub/tts_index2.json",
  "runninghub/tts_spark.json",
  "runninghub/video_Z_image_wan2.2.json",
  "runninghub/video_qwen_wan2.2.json",
  "runninghub/video_understanding.json",
  "runninghub/video_wan2.1_fusionx.json",
  "runninghub/video_wan2.2.json",
  "selfhost/analyse_image.json",
  "selfhost/analyse_video.json",
  "selfhost/image_flux.json",
  "selfhost/image_nano_banana.json",
  "selfhost/image_qwen.json",
  "selfhost/tts_edge.json",
  "selfhost/tts_index2.json",
  "selfhost/video_wan2.1_fusionx.json",
]);

async function sourceFiles(root: string): Promise<string[]> {
  const entries = await readdir(root, { withFileTypes: true });
  const paths: string[] = [];
  for (const entry of entries) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) paths.push(...await sourceFiles(path));
    else if (/\.tsx?$/u.test(entry.name)) paths.push(path);
  }
  return paths.sort();
}

async function moduleSpecifiers(root: string): Promise<string[]> {
  const modules: string[] = [];
  for (const path of await sourceFiles(root)) {
    const tree = parse(await readFile(path, "utf8"), {
      plugins: ["typescript", "jsx"],
      sourceType: "module",
    });
    const nodes: Array<Record<string, any>> = [];
    const pending: unknown[] = [tree.program];
    while (pending.length > 0) {
      const node = pending.pop();
      if (node === null || typeof node !== "object") continue;
      const record = node as { source?: { value?: unknown }; type?: string };
      nodes.push(node as Record<string, any>);
      if (
        ["ImportDeclaration", "ExportAllDeclaration", "ExportNamedDeclaration"].includes(record.type ?? "") &&
        typeof record.source?.value === "string"
      ) modules.push(record.source.value);
      for (const value of Object.values(record)) {
        if (Array.isArray(value)) pending.push(...value);
        else if (value !== null && typeof value === "object") pending.push(value);
      }
    }
    const factories = new Set<string>();
    const loaders = new Set<string>(["require"]);
    for (const node of nodes) {
      if (node.type === "ImportDeclaration" && ["module", "node:module"].includes(node.source.value)) {
        for (const specifier of node.specifiers) {
          if (specifier.imported?.name === "createRequire") factories.add(specifier.local.name);
        }
      }
      if (
        node.type === "VariableDeclarator" &&
        node.id.type === "ObjectPattern" &&
        node.init?.type === "CallExpression" &&
        node.init.callee?.type === "Identifier" &&
        node.init.callee.name === "require" &&
        ["module", "node:module"].includes(node.init.arguments[0]?.value)
      ) {
        for (const property of node.id.properties) {
          if (property.key?.name === "createRequire" && property.value?.type === "Identifier") {
            factories.add(property.value.name);
          }
        }
      }
    }
    let changed = true;
    while (changed) {
      changed = false;
      for (const node of nodes) {
        if (
          node.type === "VariableDeclarator" &&
          node.id.type === "Identifier" &&
          node.init?.type === "CallExpression" &&
          node.init.callee?.type === "Identifier" &&
          factories.has(node.init.callee.name) &&
          !loaders.has(node.id.name)
        ) {
          loaders.add(node.id.name);
          changed = true;
        }
      }
    }
    for (const node of nodes) {
      if (node.type === "ImportExpression" && node.source?.type === "StringLiteral") {
        modules.push(node.source.value);
      }
      if (node.type !== "CallExpression") continue;
      const argument = node.arguments[0];
      if (argument?.type !== "StringLiteral") continue;
      if (node.callee?.type === "Import") modules.push(argument.value);
      if (node.callee?.type === "Identifier" && loaders.has(node.callee.name)) {
        modules.push(argument.value);
      }
      if (
        node.callee?.type === "MemberExpression" &&
        node.callee.object?.type === "Identifier" &&
        node.callee.object.name === "process" &&
        node.callee.property?.name === "getBuiltinModule"
      ) modules.push(argument.value);
    }
  }
  return [...new Set(modules)].sort();
}

async function syntaxNames(root: string): Promise<string[]> {
  const names: string[] = [];
  for (const path of await sourceFiles(root)) {
    const tree = parse(await readFile(path, "utf8"), {
      plugins: ["typescript", "jsx"],
      sourceType: "module",
    });
    const pending: unknown[] = [tree.program];
    while (pending.length > 0) {
      const node = pending.pop();
      if (node === null || typeof node !== "object") continue;
      const record = node as { name?: unknown; type?: string; value?: unknown };
      if (record.type === "Identifier" && typeof record.name === "string") names.push(record.name);
      if (record.type === "StringLiteral" && typeof record.value === "string") names.push(record.value);
      for (const value of Object.values(record)) {
        if (Array.isArray(value)) pending.push(...value);
        else if (value !== null && typeof value === "object") pending.push(value);
      }
    }
  }
  return names;
}

describe("M5B workflow provider boundaries", () => {
  it("keeps the full-gate orchestrator outside the preload guard", async () => {
    const source = await readFile(join(repositoryRoot, "scripts", "run-m5b-gate.mjs"), "utf8");
    expect(source).not.toContain("m5a/public-entrypoint.mjs");
    expect(source).toContain("runM5BGate");
  });

  it("detects dynamic Node and package loader capabilities in boundary sources", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-m5b-boundary-loaders-"));
    try {
      await writeFile(join(root, "probe.ts"), [
        'void import("node:fs")',
        'require("electron")',
        'const { createRequire } = require("node:module")',
        'const load = createRequire(import.meta.url)',
        'load("@runninghub/sdk")',
        'process.getBuiltinModule("node:child_process")',
      ].join("\n"), "utf8");

      await expect(moduleSpecifiers(root)).resolves.toEqual([
        "@runninghub/sdk",
        "electron",
        "node:child_process",
        "node:fs",
        "node:module",
      ]);
      expect(providerSdkSpecifier.test("@runninghub/sdk")).toBe(true);
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });

  it("keeps stable workflow contracts independent of desktop and provider SDKs", async () => {
    const modules = await moduleSpecifiers(join(repositoryRoot, "packages", "model-ports", "src", "provider"));
    expect(modules).not.toContain("electron");
    expect(modules).not.toContain("react");
    expect(modules).not.toContain("@onepix/provider-adapters");
    expect(modules.some((value) => providerSdkSpecifier.test(value))).toBe(false);
  });

  it("keeps Renderer source outside Node and executable workflow material", async () => {
    const roots = [
      join(repositoryRoot, "apps", "desktop", "src", "renderer"),
      join(repositoryRoot, "apps", "desktop", "src", "render-window"),
    ];
    const modules = (await Promise.all(roots.map(moduleSpecifiers))).flat();
    expect(modules.some((value) => value.startsWith("node:") || value === "electron")).toBe(false);
    expect(modules.some((value) => value.startsWith("@onepix/provider-adapters"))).toBe(false);
    const names = new Set((await Promise.all(roots.map(syntaxNames))).flat());
    for (const sensitive of [
      "Authorization",
      "credential_ref",
      "graph",
      "nodeInfoList",
      "remote_workflow_ref",
    ]) expect(names.has(sensitive)).toBe(false);
  });

  it("binds the exact 29-source inventory to the safe catalog", async () => {
    const manifest = JSON.parse(await readFile(
      join(repositoryRoot, "resources", "workflows", "manifest.json"),
      "utf8",
    )) as { entries: Array<{ path: string }> };
    const catalog = JSON.parse(await readFile(
      join(repositoryRoot, "resources", "workflows", "compiled", "catalog.json"),
      "utf8",
    )) as { entries: Array<{ descriptor: { workflow_id: string } }> };
    expect(manifest.entries.map(({ path }) => path)).toEqual(expectedWorkflowPaths);
    expect(manifest.entries).toHaveLength(29);
    expect(catalog.entries).toHaveLength(29);
  });

  it("publishes honest provider cancellation metadata", async () => {
    const catalog = JSON.parse(await readFile(
      join(repositoryRoot, "resources", "workflows", "compiled", "catalog.json"),
      "utf8",
    )) as {
      entries: Array<{ descriptor: { provider_id: string; supports_cancel: boolean } }>;
    };
    const comfyUi = catalog.entries.filter(({ descriptor }) => descriptor.provider_id === "comfyui.local");
    const runningHub = catalog.entries.filter(({ descriptor }) => descriptor.provider_id === "runninghub");
    expect(comfyUi).toHaveLength(8);
    expect(comfyUi.every(({ descriptor }) => descriptor.supports_cancel)).toBe(true);
    expect(runningHub).toHaveLength(21);
    expect(runningHub.every(({ descriptor }) => !descriptor.supports_cancel)).toBe(true);
  });
});
