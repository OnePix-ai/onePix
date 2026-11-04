import { isAbsolute, resolve } from "node:path";
import { CompositeTemplateBundleLoader } from "@onepix/resources/node";
import { StandaloneRenderHost } from "../../../../packages/node-engine/src/render.js";
import { createRenderContentReader, type RenderContentReaderDependencies } from "../../../../packages/node-engine/src/internal/main/render-content-reader.js";

/** Fresh production captures for tests that change the selected source layout. */
export async function nativeStyleRenderBridge(options: RenderContentReaderDependencies & { readonly managedPlaneRoot: string; readonly lifecycle?: (event:{kind:string;request_id?:string})=>void }) {
  const executablePath = process.env.ONEPIX_STANDARD_CHROMIUM_EXECUTABLE;
  const assetsRoot = process.env.ONEPIX_STANDARD_RENDER_ASSETS_ROOT;
  if (!executablePath || !assetsRoot || !isAbsolute(executablePath) || !isAbsolute(assetsRoot)) {
    throw Error("Style integration requires an existing Chromium executable and built render host assets");
  }
  const host = new StandaloneRenderHost({
    executablePath, assetsRoot,
    templateLoader: new CompositeTemplateBundleLoader(resolve("resources"), options.managedPlaneRoot),
    content: createRenderContentReader(options),
    ...(options.lifecycle?{lifecycle:options.lifecycle}:{}),
  });
  if (!await host.available()) {
    await host.close();
    throw Error("Style integration render installation is unavailable");
  }
  let captures = 0;
  return {
    bridge: { async render(payload: Parameters<StandaloneRenderHost["render"]>[0], signal: AbortSignal) {
      // The production pool validates and hashes the actual PNG and measurements.
      const result = await host.render(payload, signal);
      captures += 1;
      return result;
    } },
    captures: () => captures,
    close: () => host.close(),
  };
}
