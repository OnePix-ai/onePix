import { join } from "node:path";
import { app, BrowserWindow, session } from "electron";
import { renderRequestedPayloadSchema } from "@onepix/contracts";
import type { StandaloneRenderDependencies, StandaloneRenderPort } from "@onepix/node-engine/standalone";

import { RenderGrantRegistry } from "./protocols/index.js";
import {
  createFileRenderHost,
  createRenderWindowExecutor,
  createVerifiedRenderBootstrapFactory,
  RenderWindowPool,
  type RenderBrowserWindowLike,
  type RenderCapture,
  type RenderSessionLike,
} from "./render-window/index.js";
import { registryScope } from "./render-window/bridge.js";
import { resolveRendererRoot } from "./renderer-root.js";

export async function createDesktopCliRenderer(
  { content, templateLoader }: StandaloneRenderDependencies,
): Promise<StandaloneRenderPort> {
  await app.whenReady();
  const renderHost = createFileRenderHost(join(resolveRendererRoot(app.getAppPath(), app.isPackaged), "render-window"));
  const registry = new RenderGrantRegistry();
  const executor = createRenderWindowExecutor({
    content,
    createBootstrap: createVerifiedRenderBootstrapFactory({ loader: templateLoader, registry }),
    createBrowserWindow: options => new BrowserWindow(
      options as unknown as Electron.BrowserWindowConstructorOptions,
    ) as unknown as RenderBrowserWindowLike,
    registry,
    renderHost,
    sessionFromPartition: (partition, options) =>
      session.fromPartition(partition, options) as unknown as RenderSessionLike,
    templateLoader,
  });
  const active = new Set<Promise<RenderCapture>>();
  let closed = false;
  const pool = new RenderWindowPool({
    revoke: grant => executor.revoke(grant),
    execute(...args) {
      const job = executor.execute(...args);
      active.add(job);
      void job.finally(() => active.delete(job)).catch(() => {});
      return job;
    },
  });

  return {
    async available() {
      if (closed) return false;
      try {
        await Promise.all([renderHost.read("index.html"), renderHost.read("host.js"), renderHost.read("host.css")]);
        return true;
      } catch {
        return false;
      }
    },
    async render(payload, signal) {
      if (closed) throw Error("render_host_closed");
      const { request, grant_scope: suppliedScope } = renderRequestedPayloadSchema.parse(payload);
      const scope = registryScope(suppliedScope);
      const grant = registry.consume(registry.issue(scope, request.timeout_ms), scope);
      if (grant === undefined) throw Error("render_grant_unavailable");
      return pool.render(request, grant, signal);
    },
    async close() {
      closed = true;
      await Promise.allSettled(active);
    },
  };
}
