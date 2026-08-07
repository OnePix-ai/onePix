import type { ContractVersion } from "@onepix/domain";
import { toolReferenceSchema } from "@onepix/domain";

import {
  toolKey,
  validateToolDefinition,
  type RegisteredToolDefinition,
  type ToolDefinition,
} from "./definition.js";

export class ToolRegistry {
  #definitions: ReadonlyMap<string, RegisteredToolDefinition<unknown, unknown>>;

  constructor(definitions: readonly ToolDefinition<unknown, unknown>[] = []) {
    try {
      const registered = new Map<string, RegisteredToolDefinition<unknown, unknown>>();
      for (const definition of definitions) {
        const validated = validateToolDefinition(definition);
        const key = toolKey(validated);
        if (registered.has(key)) {
          throw new DuplicateToolError();
        }
        registered.set(key, validated);
      }
      this.#definitions = registered;
      Object.freeze(this);
    } catch (error) {
      if (error instanceof DuplicateToolError) {
        throw error;
      }
      throw new Error("Invalid Tool definition");
    }
  }

  keys(): readonly string[] {
    return Object.freeze([...this.#definitions.keys()].sort());
  }

  list(): readonly { readonly id: string; readonly version: ContractVersion }[] {
    return Object.freeze(
      this.keys().map((key) => {
        const definition = this.#definitions.get(key);
        if (definition === undefined) {
          throw new Error(`Registry key disappeared: ${key}`);
        }
        return Object.freeze({ id: definition.id, version: definition.version });
      }),
    );
  }

  register(definition: ToolDefinition<unknown, unknown>): ToolRegistry {
    try {
      const validated = validateToolDefinition(definition);
      const key = toolKey(validated);
      if (this.#definitions.has(key)) {
        throw new DuplicateToolError();
      }
      const registry = new ToolRegistry();
      registry.#definitions = new Map([...this.#definitions, [key, validated]]);
      return registry;
    } catch (error) {
      if (error instanceof DuplicateToolError) {
        throw error;
      }
      throw new Error("Invalid Tool definition");
    }
  }

  resolve(reference: { readonly id: string; readonly version: ContractVersion }): RegisteredToolDefinition<unknown, unknown> | undefined {
    try {
      const parsed = toolReferenceSchema.parse(reference);
      return this.#definitions.get(toolKey(parsed));
    } catch {
      throw new Error("Invalid Tool reference");
    }
  }
}

class DuplicateToolError extends Error {
  constructor() {
    super("Duplicate Tool registration");
    this.name = "DuplicateToolError";
  }
}
