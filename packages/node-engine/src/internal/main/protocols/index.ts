import type {
  ProtocolAdapter,
  ProtocolHandler,
  ProtocolRegistration,
} from "../protocols.js";

import {
  RenderGrantRegistry,
  type ActiveRenderGrant,
} from "./grant-registry.js";
import { createMediaProtocolHandler } from "./media-protocol.js";
import {
  createRenderProtocolHandler,
  protocolResponse,
  type RenderBootstrapPort,
  type RenderHostPort,
} from "./render-protocol.js";
import {
  createResourceProtocolHandler,
  type VerifiedContentPort,
} from "./resource-protocol.js";
import {
  createTemplateProtocolHandler,
  type VerifiedTemplateBundleLoader,
} from "./template-protocol.js";
import { ProjectPreviewProtocol } from "../project-preview-protocol.js";

export {
  RenderGrantRegistry,
  type ActiveRenderGrant,
  type RenderBundleIdentity,
  type RenderGrantContent,
  type RenderGrantRequestScope,
  type RenderGrantScope,
} from "./grant-registry.js";
export {
  createRenderProtocolHandler,
  type RenderBootstrapPort,
  type RenderHostContent,
  type RenderHostPath,
  type RenderHostPort,
} from "./render-protocol.js";
export {
  createTemplateProtocolHandler,
  type VerifiedTemplateBundleLoader,
} from "./template-protocol.js";
export {
  createResourceProtocolHandler,
  type ExpectedVerifiedContent,
  type VerifiedContent,
  type VerifiedContentPort,
} from "./resource-protocol.js";
export { createMediaProtocolHandler } from "./media-protocol.js";
export {
  PreviewAccessRegistry,
  createPreviewAccessRegistry,
  createPreviewProtocolHandler,
  type ActivePreviewAccess,
} from "./preview-protocol.js";
export {
  HistoryMediaAccessRegistry,
  createHistoryMediaAccessRegistry,
  createHistoryMediaProtocolHandler,
  type ActiveHistoryMediaAccess,
  type AuthorizedHistoryMedia,
} from "./history-media-protocol.js";
export {
  PlaybackAccessRegistry,
  createPlaybackAccessRegistry,
  createPlaybackProtocolHandler,
  type ActivePlaybackAccess,
  type AuthorizedPlayback,
} from "./playback-protocol.js";
export {
  createProjectPreviewProtocolHandler,
  ProjectPreviewProtocol,
  type ProjectFileIdentity,
  type ProjectPreviewGrantInput,
  type ProjectPreviewMediaType,
} from "../project-preview-protocol.js";

export const privilegedProtocolSchemes = [
  Object.freeze({
    privileges: Object.freeze({ secure: true, standard: true }),
    scheme: "onepix",
  }),
  Object.freeze({
    privileges: Object.freeze({
      secure: true,
      standard: true,
      supportFetchAPI: true,
    }),
    scheme: "onepix-render",
  }),
  Object.freeze({
    privileges: Object.freeze({ secure: true, standard: true }),
    scheme: "onepix-template",
  }),
  Object.freeze({
    privileges: Object.freeze({ secure: true, standard: true }),
    scheme: "onepix-resource",
  }),
  Object.freeze({
    privileges: Object.freeze({
      secure: true,
      standard: true,
      stream: true,
      corsEnabled: true,
    }),
    scheme: "onepix-media",
  }),
  ProjectPreviewProtocol.privilegedScheme,
];
Object.freeze(privilegedProtocolSchemes);

export interface ScopedProtocolDependencies {
  readonly content?: VerifiedContentPort;
  readonly grant: ActiveRenderGrant;
  readonly registry: RenderGrantRegistry;
  readonly renderBootstrap?: RenderBootstrapPort;
  readonly renderHost?: RenderHostPort;
  readonly templateLoader?: VerifiedTemplateBundleLoader;
}

export interface ScopedProtocolHandlers {
  readonly "onepix-media": ProtocolHandler;
  readonly "onepix-render": ProtocolHandler;
  readonly "onepix-resource": ProtocolHandler;
  readonly "onepix-template": ProtocolHandler;
}

export interface ScopedProtocolRegistration extends ProtocolRegistration {
  disable(): void;
}

const scopedSchemes = [
  "onepix-render",
  "onepix-template",
  "onepix-resource",
  "onepix-media",
] as const;
const pendingCleanup = new WeakMap<ProtocolAdapter, Set<() => void>>();

/** Creates handlers while the caller retains ownership of grant revocation. */
export function createScopedProtocolHandlers(
  dependencies: ScopedProtocolDependencies,
): ScopedProtocolHandlers {
  const media = createMediaProtocolHandler(dependencies);
  const resource = createResourceProtocolHandler(dependencies);
  const template = createTemplateProtocolHandler(dependencies);
  return Object.freeze({
    "onepix-media": media,
    "onepix-render": createRenderProtocolHandler({
      ...dependencies,
      delegates: {
        bundle: template,
        media,
        resource,
      },
    }),
    "onepix-resource": resource,
    "onepix-template": template,
  });
}

/** Takes grant ownership and revokes it during rollback or disposal. */
export function registerScopedProtocolHandlers(
  protocol: ProtocolAdapter,
  dependencies: ScopedProtocolDependencies,
): ScopedProtocolRegistration {
  let enabled = true;
  const disable = (): void => {
    if (!enabled) {
      return;
    }
    enabled = false;
    dependencies.registry.revoke(dependencies.grant);
  };
  const unguarded = createScopedProtocolHandlers(dependencies);
  const guard = (handler: ProtocolHandler): ProtocolHandler =>
    async (request) => {
      if (!enabled) {
        return protocolResponse(404);
      }
      const response = await handler(request);
      return enabled ? response : protocolResponse(404);
    };
  const handlers: ScopedProtocolHandlers = Object.freeze({
    "onepix-media": guard(unguarded["onepix-media"]),
    "onepix-render": guard(unguarded["onepix-render"]),
    "onepix-resource": guard(unguarded["onepix-resource"]),
    "onepix-template": guard(unguarded["onepix-template"]),
  });
  const installed = new Set<string>();
  try {
    retryPendingCleanup(protocol);
  } catch (error) {
    disable();
    throw error;
  }
  try {
    for (const scheme of scopedSchemes) {
      protocol.handle(scheme, handlers[scheme]);
      installed.add(scheme);
    }
  } catch {
    rollback(protocol, installed, disable);
    throw new Error("Protocol handler registration failed");
  }
  return {
    disable,
    dispose(): void {
      disable();
      if (!releaseAll(protocol, installed)) {
        throw new Error("Protocol handler cleanup failed");
      }
    },
  };
}

function rollback(
  protocol: ProtocolAdapter,
  installed: Set<string>,
  disable: () => void,
): void {
  disable();
  releaseAll(protocol, installed);
}

function releaseAll(
  protocol: ProtocolAdapter,
  installed: Set<string>,
): boolean {
  let success = true;
  for (const scheme of [...installed].reverse()) {
    const release = () => {
      if (!installed.has(scheme)) {
        return;
      }
      protocol.unhandle(scheme);
      installed.delete(scheme);
    };
    try {
      release();
    } catch {
      success = false;
      const actions = pendingCleanup.get(protocol) ?? new Set<() => void>();
      actions.add(release);
      pendingCleanup.set(protocol, actions);
    }
  }
  return success;
}

function retryPendingCleanup(protocol: ProtocolAdapter): void {
  const actions = pendingCleanup.get(protocol);
  if (actions === undefined) {
    return;
  }
  for (const action of [...actions]) {
    try {
      action();
      actions.delete(action);
    } catch {
      // Keep ownership until a later registration can release it.
    }
  }
  if (actions.size > 0) {
    throw new Error("Protocol cleanup pending");
  }
  pendingCleanup.delete(protocol);
}
