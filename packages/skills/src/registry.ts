import type { ContractVersion } from "@onepix/domain";
import { skillReferenceSchema } from "@onepix/domain";
import { ToolRegistry } from "@onepix/tools";

import {
  compiledSkillBundleV2Schema,
  type CompiledSkillBundleV2,
  type SkillBundleManifestV2,
} from "./bundle.js";
import { projectSkillManifestV1 } from "./compatibility.js";
import {
  skillKey,
  skillManifestSchema,
  type SkillManifestV1,
} from "./manifest.js";

class DuplicateSkillError extends Error {
  constructor() {
    super("Duplicate Skill registration");
    this.name = "DuplicateSkillError";
  }
}

class UnknownToolError extends Error {
  constructor() {
    super("Unknown Tool");
    this.name = "UnknownToolError";
  }
}

class UnknownAgentCommandError extends Error {
  constructor() {
    super("Unknown Agent command");
    this.name = "UnknownAgentCommandError";
  }
}

export interface ResolvedSkillV2 {
  readonly bundle_digest: string;
  readonly files: CompiledSkillBundleV2["files"];
  readonly manifest: SkillBundleManifestV2;
  readonly source: "v1-projected" | "v2-bundle";
}

function jsonEqual(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function isCompiledProjectionOfV1(
  bundle: CompiledSkillBundleV2,
  manifest: SkillManifestV1,
): boolean {
  const projection = projectSkillManifestV1(manifest);
  if (!jsonEqual(bundle.manifest, projection.manifest) || bundle.files.length !== projection.files.length) {
    return false;
  }
  return bundle.files.every((file, index) => {
    const projected = projection.files[index];
    return projected !== undefined &&
      file.content === projected.content &&
      file.encoding === projected.encoding &&
      file.media_type === projected.media_type &&
      file.path === projected.path;
  });
}

function resolvedRuntime(bundle: CompiledSkillBundleV2, source: ResolvedSkillV2["source"]): ResolvedSkillV2 {
  return Object.freeze({
    bundle_digest: bundle.bundle_digest,
    files: bundle.files,
    manifest: bundle.manifest,
    source,
  });
}

export class SkillRegistry {
  #commands: ReadonlySet<string> | undefined;
  #manifests: ReadonlyMap<string, SkillManifestV1>;
  #runtime: ReadonlyMap<string, ResolvedSkillV2>;
  readonly #tools: ToolRegistry;

  constructor(
    tools: ToolRegistry,
    manifests: readonly unknown[] = [],
    commands?: readonly { readonly id: string; readonly version: ContractVersion }[],
    runtimeBundles: readonly unknown[] = [],
  ) {
    if (!(tools instanceof ToolRegistry)) {
      throw new Error("Invalid Tool registry");
    }
    this.#tools = tools;
    this.#commands = commands === undefined
      ? undefined
      : new Set(commands.map(({ id, version }) => `${id}@${version}`));
    try {
      const registered = new Map<string, SkillManifestV1>();
      for (const rawManifest of manifests) {
        const parsed = this.#validate(rawManifest);
        const key = skillKey(parsed);
        if (registered.has(key)) {
          throw new DuplicateSkillError();
        }
        registered.set(key, parsed);
      }
      this.#manifests = registered;
      const runtime = new Map<string, ResolvedSkillV2>();
      for (const rawBundle of runtimeBundles) {
        const bundle = this.#validateRuntime(rawBundle);
        const key = skillKey(bundle.manifest);
        if (runtime.has(key)) {
          throw new DuplicateSkillError();
        }
        const v1Manifest = registered.get(key);
        if (v1Manifest !== undefined && !isCompiledProjectionOfV1(bundle, v1Manifest)) {
          throw new DuplicateSkillError();
        }
        runtime.set(key, resolvedRuntime(bundle, v1Manifest === undefined ? "v2-bundle" : "v1-projected"));
      }
      this.#runtime = runtime;
      Object.freeze(this);
    } catch (error) {
      if (
        error instanceof DuplicateSkillError ||
        error instanceof UnknownAgentCommandError ||
        error instanceof UnknownToolError
      ) {
        throw error;
      }
      throw new Error("Invalid Skill manifest");
    }
  }

  keys(): readonly string[] {
    return Object.freeze([...new Set([...this.#manifests.keys(), ...this.#runtime.keys()])].sort());
  }

  list(): readonly { readonly id: string; readonly version: ContractVersion }[] {
    return Object.freeze(
      this.keys().map((key) => {
        const manifest = this.#manifests.get(key) ?? this.#runtime.get(key)?.manifest;
        if (manifest === undefined) {
          throw new Error("Skill registry key disappeared");
        }
        return Object.freeze({ id: manifest.id, version: manifest.version });
      }),
    );
  }

  register(rawManifest: unknown): SkillRegistry {
    try {
      const manifest = this.#validate(rawManifest);
      const key = skillKey(manifest);
      if (this.#manifests.has(key)) {
        throw new DuplicateSkillError();
      }
      const registry = new SkillRegistry(this.#tools);
      registry.#commands = this.#commands;
      registry.#manifests = new Map([...this.#manifests, [key, manifest]]);
      const runtime = new Map(this.#runtime);
      const existingRuntime = runtime.get(key);
      if (existingRuntime !== undefined) {
        const compiled = compiledSkillBundleV2Schema.parse({
          bundle_digest: existingRuntime.bundle_digest,
          files: existingRuntime.files,
          manifest: existingRuntime.manifest,
          schema_version: 2,
        });
        if (!isCompiledProjectionOfV1(compiled, manifest)) {
          throw new DuplicateSkillError();
        }
        runtime.set(key, resolvedRuntime(compiled, "v1-projected"));
      }
      registry.#runtime = runtime;
      return registry;
    } catch (error) {
      if (
        error instanceof DuplicateSkillError ||
        error instanceof UnknownAgentCommandError ||
        error instanceof UnknownToolError
      ) {
        throw error;
      }
      throw new Error("Invalid Skill manifest");
    }
  }

  resolve(reference: { readonly id: string; readonly version: ContractVersion }): SkillManifestV1 | undefined {
    try {
      const parsed = skillReferenceSchema.parse(reference);
      return this.#manifests.get(skillKey(parsed));
    } catch {
      throw new Error("Invalid Skill reference");
    }
  }

  resolveRuntime(reference: { readonly id: string; readonly version: ContractVersion }): ResolvedSkillV2 | undefined {
    try {
      const parsed = skillReferenceSchema.parse(reference);
      return this.#runtime.get(skillKey(parsed));
    } catch {
      throw new Error("Invalid Skill reference");
    }
  }

  #validateRuntime(rawBundle: unknown): CompiledSkillBundleV2 {
    const bundle = compiledSkillBundleV2Schema.parse(rawBundle);
    if (this.#commands !== undefined) {
      for (const command of bundle.manifest.dependencies.commands) {
        if (!this.#commands.has(`${command.id}@${command.version}`)) {
          throw new UnknownAgentCommandError();
        }
      }
    }
    return bundle;
  }

  #validate(rawManifest: unknown): SkillManifestV1 {
    const manifest = skillManifestSchema.parse(rawManifest);
    for (const tool of manifest.allowed_tools) {
      let resolved: unknown;
      try {
        resolved = this.#tools.resolve(tool);
      } catch {
        throw new UnknownToolError();
      }
      if (resolved === undefined) {
        throw new UnknownToolError();
      }
    }
    if (this.#commands !== undefined) {
      for (const command of manifest.execution.allowed_commands) {
        if (!this.#commands.has(`${command.id}@${command.version}`)) {
          throw new UnknownAgentCommandError();
        }
      }
    }
    return manifest;
  }
}
