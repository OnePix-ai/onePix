import type { ProtocolHandler } from "../protocols.js";

import type {
  ActiveRenderGrant,
  RenderGrantRegistry,
} from "./grant-registry.js";
import {
  createContentProtocolHandler,
  type VerifiedContentPort,
} from "./resource-protocol.js";

interface MediaProtocolDependencies {
  readonly content?: VerifiedContentPort;
  readonly grant: ActiveRenderGrant;
  readonly registry: RenderGrantRegistry;
}

export function createMediaProtocolHandler(
  dependencies: MediaProtocolDependencies,
): ProtocolHandler {
  return createContentProtocolHandler(
    dependencies,
    "media",
    "onepix-media",
    true,
  );
}
