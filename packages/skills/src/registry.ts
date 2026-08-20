import type { ContractVersion } from "@onepix/domain";
import { skillReferenceSchema } from "@onepix/domain";
import { ToolRegistry } from "@onepix/tools";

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

export class SkillRegistry {
  #commands: ReadonlySet<string> | undefined;
  #manifests: ReadonlyMap<string, SkillManifestV1>;
  readonly #tools: ToolRegistry;

  constructor(
    tools: ToolRegistry,
    manifests: readonly unknown[] = [],
    commands?: readonly { readonly id: string; readonly version: ContractVersion }[],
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
    return Object.freeze([...this.#manifests.keys()].sort());
  }

  list(): readonly { readonly id: string; readonly version: ContractVersion }[] {
    return Object.freeze(
      this.keys().map((key) => {
        const manifest = this.#manifests.get(key);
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
    if (this.#commands !== undefined && manifest.execution !== undefined) {
      for (const command of manifest.execution.allowed_commands) {
        if (!this.#commands.has(`${command.id}@${command.version}`)) {
          throw new UnknownAgentCommandError();
        }
      }
    }
    return manifest;
  }
}
