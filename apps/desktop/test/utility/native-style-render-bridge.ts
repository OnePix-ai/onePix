import { nativeStyleRuntime } from "../../../../tests/support/native-style-runtime.js";
import { resolve } from "node:path";
import { CompositeTemplateBundleLoader } from "@onepix/resources/node";
import { StandaloneRenderHost } from "../../../../packages/node-engine/src/render.js";
import { createRenderContentReader, type RenderContentReaderDependencies } from "../../../../packages/node-engine/src/internal/main/render-content-reader.js";

/** Fresh production captures for tests that change the selected source layout. */
export async function nativeStyleRenderBridge(options: RenderContentReaderDependencies & { readonly managedPlaneRoot: string; readonly lifecycle?: (event:{kind:string;request_id?:string})=>void }) {
  const host = new StandaloneRenderHost({
    documentRuntimeRoot: await nativeStyleRuntime(),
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
