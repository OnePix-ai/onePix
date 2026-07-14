import type {
  JsonObject,
  JsonValue,
  PipelineDefinition,
  PipelineServices,
} from "@onepix/application";
import type { ContractVersion } from "@onepix/domain";

import { validatePipelineDefinition } from "./definition.js";

export class PipelineRegistry<
  Input = unknown,
  Context extends JsonObject = JsonObject,
  Output extends JsonValue = JsonValue,
  Services extends PipelineServices = PipelineServices,
> {
  readonly #definitions: ReadonlyMap<
    string,
    PipelineDefinition<Input, Context, Output, Services>
  >;

  constructor(definitions: readonly PipelineDefinition<Input, Context, Output, Services>[]) {
    const registered = new Map<string, PipelineDefinition<Input, Context, Output, Services>>();

    for (const definition of definitions) {
      const validated = validatePipelineDefinition(definition);
      const key = `${validated.id}@${validated.version}`;
      if (registered.has(key)) {
        throw new Error(`Duplicate pipeline: ${key}`);
      }
      registered.set(key, validated);
    }

    this.#definitions = registered;
  }

  get(id: string, version: ContractVersion): PipelineDefinition<Input, Context, Output, Services> | undefined {
    return this.#definitions.get(`${id}@${version}`);
  }
}
