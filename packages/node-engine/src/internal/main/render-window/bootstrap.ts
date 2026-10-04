import { isProxy } from "node:util/types";

import { renderTextFieldsSchema, type RenderRequest } from "@onepix/media";
import {
  parseTemplateManifest,
  validateTemplateParameters,
} from "@onepix/resources";

import type {
  ActiveRenderGrant,
  RenderBootstrapPort,
  RenderGrantRegistry,
} from "../protocols/index.js";

interface VerifiedRenderDescriptorLoader {
  load(
    bundleId: string,
    version: string,
    digest: string,
  ): Promise<unknown>;
}

interface BootstrapFactoryDependencies {
  readonly loader: VerifiedRenderDescriptorLoader;
  readonly registry: RenderGrantRegistry;
}

export type RenderBootstrapFactory = (
  request: RenderRequest,
  grant: ActiveRenderGrant,
) => Promise<RenderBootstrapPort>;

export function createVerifiedRenderBootstrapFactory(
  dependencies: BootstrapFactoryDependencies,
): RenderBootstrapFactory {
  return async (request, grant) => {
    assertRenderGrantMatchesRequest(dependencies.registry, grant, request);
    const loaded = await dependencies.loader.load(
      request.bundle.id,
      request.bundle.version,
      request.bundle.digest,
    );
    const manifest = parseTemplateManifest(readManifest(loaded));
    if (
      manifest.id !== request.bundle.id ||
      manifest.version !== request.bundle.version ||
      manifest.digest !== request.bundle.digest ||
      manifest.canvas.dpr !== 1 ||
      manifest.canvas.width !== request.expected_canvas.width ||
      manifest.canvas.height !== request.expected_canvas.height
    ) {
      throw new TypeError("Render descriptor does not match the request");
    }
    const parameters = validateTemplateParameters(
      manifest.parameters,
      request.parameters,
    );
    const measureText = renderTextFieldsSchema.parse(request.measure_text ?? []);
    for (const field of measureText) {
      const text = parameters[field];
      if (typeof text !== "string" || text.length === 0 || text.length > 20_000 ||
          text !== request.parameters[field]) {
        throw new TypeError("Measured text must be an explicit declared string parameter");
      }
    }
    const resourceGrants = projectResourceGrants(
      dependencies.registry,
      grant,
      request,
      parameters,
    );
    assertRenderGrantMatchesRequest(dependencies.registry, grant, request);
    const bytes = new TextEncoder().encode(
      JSON.stringify({
        allowVisualFallback:
          request.purpose === "preview" ||
          !manifest.capabilities.inputs.includes("image"),
        canvas: {
          height: manifest.canvas.height,
          width: manifest.canvas.width,
        },
        entry: manifest.entry,
        fonts: manifest.fonts.map(({ family, path, style, weight }) => ({
          family,
          path,
          style,
          weight,
        })),
        parameters,
        ...(measureText.length === 0 ? {} : { measureText }),
        requestId: request.request_id,
        resourceGrants,
        schemaVersion: 1,
      }),
    );
    return Object.freeze({
      async read() {
        return {
          bytes: new Uint8Array(bytes),
          mediaType: "application/json",
        };
      },
    });
  };
}

function readManifest(value: unknown): unknown {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    isProxy(value)
  ) {
    throw new TypeError("Verified render descriptor is unavailable");
  }
  const descriptor = Object.getOwnPropertyDescriptor(value, "manifest");
  if (
    descriptor === undefined ||
    !("value" in descriptor) ||
    !descriptor.enumerable
  ) {
    throw new TypeError("Verified render descriptor is unavailable");
  }
  return descriptor.value;
}

export function assertRenderGrantMatchesRequest(
  registry: RenderGrantRegistry,
  grant: ActiveRenderGrant,
  request: RenderRequest,
): void {
  const contentDigests = [
    ...new Set(
      Object.values(request.resource_grants).map(({ digest }) => digest),
    ),
  ];
  if (
    !registry.matchesRequestScope(grant, {
      bundle: request.bundle,
      contentDigests,
      purpose: request.purpose,
      taskId: request.task_id,
    })
  ) {
    throw new TypeError("Render grant does not match the request");
  }
}

function projectResourceGrants(
  registry: RenderGrantRegistry,
  grant: ActiveRenderGrant,
  request: RenderRequest,
  parameters: Readonly<Record<string, boolean | number | string>>,
): Readonly<
  Record<
    string,
    {
      readonly digest: string;
      readonly protocol: "media" | "resource";
    }
  >
> {
  const bindings: Record<
    string,
    {
      readonly digest: string;
      readonly protocol: "media" | "resource";
    }
  > = {};
  const entries = Object.entries(request.resource_grants).sort(
    ([left], [right]) => (left < right ? -1 : left > right ? 1 : 0),
  );
  for (const [field, reference] of entries) {
    if (
      field.length === 0 ||
      Object.prototype.hasOwnProperty.call(parameters, field)
    ) {
      throw new TypeError("Render field bindings are ambiguous");
    }
    const protocol = registry.contentProtocolFor(grant, reference.digest);
    if (protocol === undefined) {
      throw new TypeError("Render resource grant is unavailable");
    }
    bindings[field] = Object.freeze({
      digest: reference.digest,
      protocol,
    });
  }
  return Object.freeze(bindings);
}
