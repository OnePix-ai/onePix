import { join } from "node:path";
import { lstat, realpath } from "node:fs/promises";
import { Worker } from "node:worker_threads";
import { renderRequestedPayloadSchema, type RenderRequestedPayload } from "@onepix/contracts";
import { inspectPng } from "@onepix/media/node";
import { mediaLimits, type RenderRequest } from "@onepix/media";
import type { ProtocolHandler } from "./internal/main/protocols.js";
import { RenderWindowPool } from "./internal/main/render-window/pool.js";
import type { RenderCapture } from "./internal/main/render-window/create-render-window.js";
import { createVerifiedRenderBootstrapFactory, assertRenderGrantMatchesRequest } from "./internal/main/render-window/bootstrap.js";
import { createScopedProtocolHandlers, RenderGrantRegistry, type ActiveRenderGrant, type VerifiedContentPort, type VerifiedTemplateBundleLoader } from "./internal/main/protocols/index.js";
import { verifyDocumentRuntime } from "./internal/utility/document-runtime.js";

export interface StandaloneRenderOptions {
  documentRuntimeRoot: string;
  templateLoader: VerifiedTemplateBundleLoader;
  content: VerifiedContentPort;
  lifecycle?(event: {kind: string; request_id?: string}): void;
}

export async function standaloneRenderAvailable(directory: string): Promise<boolean> {
  try { await verifyDocumentRuntime(directory, new AbortController().signal); return true; }
  catch { return false; }
}

// Reuse the expensive full-tree check while the executable portion of this
// installation is unchanged. Revalidate after updates, including atomic swaps.
async function runtimeIdentity(root: string) {
  if (await realpath(root) !== root) throw Error("render_runtime_path");
  const parts = await Promise.all(["manifest.json", "style-worker.mjs", "canvas.cjs", "canvas.node"].map(async name => {
    const file = await lstat(join(root, name), {bigint: true});
    if (!file.isFile()) throw Error("render_runtime_asset");
    return [file.dev, file.ino, file.size, file.mtimeNs, file.ctimeNs].join(":");
  }));
  return parts.join("|");
}

async function draw(root: string, request: RenderRequest, read: ProtocolHandler, signal: AbortSignal) {
  signal.throwIfAborted();
  const worker = new Worker(join(root, "style-worker.mjs"), {
    workerData: request, execArgv: [], env: { DISABLE_SYSTEM_FONTS_LOAD: "1" },
    stdout: true, stderr: true, resourceLimits: { maxOldGenerationSizeMb: 256, stackSizeMb: 4 },
  });
  let abort: (() => void) | undefined;
  try {
    const result = await new Promise<RenderCapture>((resolve, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener("abort", abort, {once: true});
      worker.once("error", reject);
      worker.once("exit", () => reject(Error("render_worker_stopped")));
      worker.stdout.resume();
      worker.stderr.resume();
      let requests = 0;
      worker.on("message", (message) => {
        if (signal.aborted) return;
        if (message?.kind === "capture") return resolve(message.capture);
        if (message?.kind !== "read" || !Number.isSafeInteger(message.id) || typeof message.url !== "string" ||
            message.url.length > 4096 || message.method !== "GET" || ++requests > 256) {
          reject(Error("render_worker_protocol"));
          return;
        }
        void read({url: message.url, method: "GET"}).then(async response => {
          const bytes = await response.arrayBuffer();
          if (!signal.aborted) worker.postMessage({
            id: message.id, status: response.status, headers: Object.fromEntries(response.headers), bytes,
          }, [bytes]);
        }).catch(reject);
      });
      if (signal.aborted) abort();
    });
    signal.throwIfAborted();
    const inspected = inspectPng(new Uint8Array(result.png), {...request.expected_canvas, maxBytes: request.max_png_bytes});
    return {...result, hasAlpha: inspected.hasAlpha};
  } finally {
    if (abort) signal.removeEventListener("abort", abort);
    await worker.terminate();
  }
}

/** The main process and CLI use the same isolated native renderer and scoped resource grants. */
export class StandaloneRenderHost {
  readonly #registry = new RenderGrantRegistry();
  readonly #pool: RenderWindowPool;
  readonly #jobs = new Set<Promise<RenderCapture>>();
  readonly #shutdown = new AbortController();
  #verified: {identity: string; directory: Promise<string>} | undefined;
  constructor(private readonly options: StandaloneRenderOptions) {
    this.#pool = new RenderWindowPool({
      revoke: grant => this.#registry.revoke(grant),
      execute: (request, grant, signal) => {
        const job = this.#execute(request, grant, signal);
        this.#jobs.add(job);
        void job.finally(() => this.#jobs.delete(job)).catch(() => {});
        return job;
      },
    });
  }

  async #runtime() {
    try {
      const root = this.options.documentRuntimeRoot;
      const identity = await runtimeIdentity(root);
      if (this.#verified?.identity !== identity) {
        const directory = verifyDocumentRuntime(root, this.#shutdown.signal).then(async verified => {
          if (identity !== await runtimeIdentity(root)) throw Error("render_runtime_changed");
          return verified;
        });
        this.#verified = {identity, directory};
      }
      return await this.#verified.directory;
    } catch {
      this.#verified = undefined;
      throw Error("render_host_unavailable");
    }
  }

  async available() {
    if (this.#shutdown.signal.aborted) return false;
    try { await this.#runtime(); return true; } catch { return false; }
  }

  async render(raw: RenderRequestedPayload, signal: AbortSignal) {
    if (this.#shutdown.signal.aborted) throw Error("render_host_closed");
    const {request, grant_scope: scope} = renderRequestedPayloadSchema.parse(raw);
    if (scope.media.some(item => item.size > mediaLimits.templateAssetBytes)) throw Error("render_asset_size_limit");
    const map = (item: typeof scope.resources[number]) => ({
      digest: item.digest, mediaType: item.media_type, size: item.size, target: item.target,
    });
    const binding = {bundle: scope.bundle, media: scope.media.map(map), resources: scope.resources.map(map),
      purpose: scope.purpose, taskId: scope.task_id};
    const grant = this.#registry.consume(this.#registry.issue(binding, request.timeout_ms), binding);
    if (!grant) throw Error("render_grant_unavailable");
    return this.#pool.render(request, grant, AbortSignal.any([signal, this.#shutdown.signal]));
  }

  async #execute(request: RenderRequest, grant: ActiveRenderGrant, signal: AbortSignal) {
    try {
      this.options.lifecycle?.({kind: "render_started", request_id: request.request_id});
      signal.throwIfAborted();
      assertRenderGrantMatchesRequest(this.#registry, grant, request);
      const directory = await this.#runtime();
      signal.throwIfAborted();
      // A render reads one immutable revision. Reuse that snapshot for
      // stylesheet, fonts and image while retaining per-file digest checks.
      const {id, version, digest} = request.bundle;
      const bundle = await this.options.templateLoader.load(id, version, digest);
      signal.throwIfAborted();
      const templateLoader: VerifiedTemplateBundleLoader = {
        async load(nextId, nextVersion, nextDigest) {
          if (nextId !== id || nextVersion !== version || nextDigest !== digest) throw Error("render_bundle_changed");
          return bundle;
        },
      };
      const renderBootstrap = await createVerifiedRenderBootstrapFactory({loader: templateLoader, registry: this.#registry})(request, grant);
      const handlers = createScopedProtocolHandlers({registry: this.#registry, grant, renderBootstrap, templateLoader, content: this.options.content});
      const result = await draw(directory, request, handlers["onepix-render"], signal);
      signal.throwIfAborted();
      assertRenderGrantMatchesRequest(this.#registry, grant, request);
      this.options.lifecycle?.({kind: "render_ready", request_id: request.request_id});
      return result;
    } finally {
      this.#registry.revoke(grant);
      this.options.lifecycle?.({kind: "render_settled", request_id: request.request_id});
    }
  }

  async close() {
    if (this.#shutdown.signal.aborted) return;
    this.#shutdown.abort(Error("render_host_closed"));
    await Promise.allSettled([...this.#jobs]);
    this.options.lifecycle?.({kind: "renderer_closed"});
  }
}
