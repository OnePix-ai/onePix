import { createHash } from "node:crypto";
import {
  mkdtemp,
  mkdir,
  open,
  readFile,
  rename,
  rm,
  writeFile,
  type FileHandle,
} from "node:fs/promises";
import type { ClientRequest, IncomingMessage } from "node:http";
import {
  createServer,
  request,
  type Server,
} from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";

import selfsigned from "selfsigned";

import type {
  AdapterUpdateEvent,
  AdapterUpdateObservation,
  UpdateAdapter,
} from "../../apps/desktop/src/main/update-coordinator.js";
import { UpdateAdapterFailure } from
  "../../apps/desktop/src/main/update-coordinator.js";

export type UpdateFixtureScenario =
  | "complete"
  | "corrupt"
  | "delayed"
  | "disconnect_once"
  | "disconnected"
  | "external_redirect"
  | "redirected"
  | "truncated";

interface FixtureArtifact {
  readonly path: string;
  readonly sha256: string;
  readonly signature: "fixture-verified";
  readonly size: number;
}

interface FixtureManifest {
  readonly artifact: FixtureArtifact;
  readonly channel: "stable";
  readonly payload: Buffer;
  readonly schema_version: 1;
  readonly version: string;
}

interface PublicFixtureManifest {
  readonly artifact: FixtureArtifact;
  readonly channel: "stable";
  readonly schema_version: 1;
  readonly version: string;
}

export interface UpdateFixtureRequestRecord {
  readonly host: string;
  readonly method: string;
  readonly path: string;
  readonly range: string | undefined;
}

export interface UpdateFixtureServer {
  readonly certificate: string;
  readonly certificatePath: string;
  readonly directory: string;
  readonly origin: string;
  readonly privateKeyPath: string;
  close(): Promise<void>;
  requests(): readonly UpdateFixtureRequestRecord[];
  setScenario(scenario: UpdateFixtureScenario): void;
}

export interface StartUpdateFixtureServerOptions {
  readonly manifestPath: string;
}

export interface LoopbackUpdateFixtureAdapterOptions {
  readonly certificate: string;
  readonly downloadDirectory: string;
  readonly origin: string;
}

export interface LoopbackUpdateFixtureSnapshot {
  readonly active_requests: number;
  readonly disposed: boolean;
  readonly install_requests: number;
  readonly partial_bytes: number;
}

const digestPattern = /^[a-f0-9]{64}$/u;
const versionPattern = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/u;

function exactKeys(value: object, keys: readonly string[]): boolean {
  return Object.keys(value).sort().join("\n") === [...keys].sort().join("\n");
}

function parseManifest(value: unknown): FixtureManifest {
  if (
    value === null ||
    typeof value !== "object" ||
    !exactKeys(value, [
      "artifact",
      "channel",
      "payload_base64",
      "schema_version",
      "version",
    ])
  ) {
    throw new TypeError("Update fixture manifest is invalid");
  }
  const candidate = value as Record<string, unknown>;
  const artifact = candidate.artifact;
  if (
    artifact === null ||
    typeof artifact !== "object" ||
    !exactKeys(artifact, ["path", "sha256", "signature", "size"])
  ) {
    throw new TypeError("Update fixture artifact is invalid");
  }
  const artifactCandidate = artifact as Record<string, unknown>;
  if (
    candidate.schema_version !== 1 ||
    candidate.channel !== "stable" ||
    typeof candidate.version !== "string" ||
    !versionPattern.test(candidate.version) ||
    typeof candidate.payload_base64 !== "string" ||
    artifactCandidate.path !== "/artifact.bin" ||
    typeof artifactCandidate.sha256 !== "string" ||
    !digestPattern.test(artifactCandidate.sha256) ||
    artifactCandidate.signature !== "fixture-verified" ||
    !Number.isSafeInteger(artifactCandidate.size) ||
    Number(artifactCandidate.size) < 1
  ) {
    throw new TypeError("Update fixture manifest values are invalid");
  }
  const payload = Buffer.from(candidate.payload_base64, "base64");
  const digest = createHash("sha256").update(payload).digest("hex");
  if (payload.length !== artifactCandidate.size || digest !== artifactCandidate.sha256) {
    throw new TypeError("Update fixture payload identity is invalid");
  }
  return Object.freeze({
    artifact: Object.freeze({
      path: artifactCandidate.path,
      sha256: artifactCandidate.sha256,
      signature: artifactCandidate.signature,
      size: artifactCandidate.size,
    }) as FixtureArtifact,
    channel: candidate.channel,
    payload,
    schema_version: candidate.schema_version,
    version: candidate.version,
  });
}

function publicManifest(manifest: FixtureManifest): PublicFixtureManifest {
  return {
    artifact: manifest.artifact,
    channel: manifest.channel,
    schema_version: manifest.schema_version,
    version: manifest.version,
  };
}

function writeText(
  response: import("node:http").ServerResponse,
  status: number,
  value: string,
): void {
  response.writeHead(status, {
    "content-length": Buffer.byteLength(value),
    "content-type": "text/plain; charset=utf-8",
  });
  response.end(value);
}

function parseRange(value: string | undefined, size: number): {
  readonly end: number;
  readonly start: number;
} | undefined {
  if (value === undefined) return undefined;
  const match = /^bytes=(\d+)-(\d+)$/u.exec(value);
  if (match === null) return undefined;
  const start = Number(match[1]);
  const end = Number(match[2]);
  return Number.isSafeInteger(start) && Number.isSafeInteger(end) &&
      start >= 0 && start <= end && end < size
    ? { end, start }
    : undefined;
}

async function listen(server: Server): Promise<number> {
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.removeListener("error", reject);
      resolve();
    });
  });
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new TypeError("Update fixture has no loopback TCP address");
  }
  return address.port;
}

export async function startUpdateFixtureServer(
  options: StartUpdateFixtureServerOptions,
): Promise<UpdateFixtureServer> {
  const manifest = parseManifest(JSON.parse(await readFile(
    options.manifestPath,
    "utf8",
  )));
  const directory = await mkdtemp(join(tmpdir(), "onepix-release-hardening-update-server-"));
  const certificatePath = join(directory, "certificate.pem");
  const privateKeyPath = join(directory, "private-key.pem");
  const now = Date.now();
  let server: Server | undefined;
  try {
    const authority = await selfsigned.generate(
      [{ name: "commonName", value: "onePix ReleaseHardening fixture authority" }],
      {
        algorithm: "sha256",
        extensions: [
          { cA: true, critical: true, name: "basicConstraints" },
          {
            cRLSign: true,
            critical: true,
            digitalSignature: true,
            keyCertSign: true,
            name: "keyUsage",
          },
        ],
        keySize: 2048,
        keyType: "rsa",
        notAfterDate: new Date(now + 60 * 60 * 1_000),
        notBeforeDate: new Date(now - 60 * 1_000),
      },
    );
    const credentials = await selfsigned.generate(
      [{ name: "commonName", value: "127.0.0.1" }],
      {
        algorithm: "sha256",
        ca: { cert: authority.cert, key: authority.private },
        extensions: [
          { cA: false, critical: true, name: "basicConstraints" },
          {
            critical: true,
            digitalSignature: true,
            keyEncipherment: true,
            name: "keyUsage",
          },
          { name: "extKeyUsage", serverAuth: true },
          {
            altNames: [{ ip: "127.0.0.1", type: 7 }],
            name: "subjectAltName",
          },
        ],
        keySize: 2048,
        keyType: "rsa",
        notAfterDate: new Date(now + 60 * 60 * 1_000),
        notBeforeDate: new Date(now - 60 * 1_000),
      },
    );
    await writeFile(certificatePath, authority.cert, { mode: 0o600 });
    await writeFile(privateKeyPath, credentials.private, { mode: 0o600 });

    let artifactAttempts = 0;
    let expectedHost = "";
    let scenario: UpdateFixtureScenario = "complete";
    const records: UpdateFixtureRequestRecord[] = [];
    server = createServer({ cert: credentials.cert, key: credentials.private }, (
      incoming,
      response,
    ) => {
      const host = incoming.headers.host ?? "";
      const path = incoming.url ?? "";
      records.push({
        host,
        method: incoming.method ?? "",
        path,
        range: incoming.headers.range,
      });
      if (host !== expectedHost) {
        writeText(response, 421, "loopback host required\n");
        return;
      }
      if (incoming.method !== "GET") {
        writeText(response, 405, "method not allowed\n");
        return;
      }
      if (path === "/stable/latest.json") {
        const value = `${JSON.stringify(publicManifest(manifest))}\n`;
        response.writeHead(200, {
          "cache-control": "no-store",
          "content-length": Buffer.byteLength(value),
          "content-type": "application/json",
        });
        response.end(value);
        return;
      }
      if (path !== manifest.artifact.path && path !== "/payload.bin") {
        writeText(response, 404, "not found\n");
        return;
      }
      if (path === manifest.artifact.path) {
        artifactAttempts += 1;
        if (scenario === "redirected") {
          response.writeHead(302, { location: "/payload.bin" });
          response.end();
          return;
        }
        if (scenario === "external_redirect") {
          response.writeHead(302, {
            location: "https://updates.example.invalid/artifact.bin",
          });
          response.end();
          return;
        }
        if (
          scenario === "disconnected" ||
          (scenario === "disconnect_once" && artifactAttempts === 1)
        ) {
          incoming.socket.destroy();
          return;
        }
      }

      const rangeHeader = incoming.headers.range;
      const range = parseRange(rangeHeader, manifest.payload.length);
      if (rangeHeader !== undefined && range === undefined) {
        response.writeHead(416, {
          "content-range": `bytes */${String(manifest.payload.length)}`,
        });
        response.end();
        return;
      }
      const payload = scenario === "corrupt"
        ? Buffer.from(manifest.payload)
        : manifest.payload;
      if (scenario === "corrupt") payload[0] = payload[0]! ^ 0xff;
      if (range !== undefined) {
        const body = payload.subarray(range.start, range.end + 1);
        response.writeHead(206, {
          "accept-ranges": "bytes",
          "content-length": body.length,
          "content-range":
            `bytes ${String(range.start)}-${String(range.end)}/${String(payload.length)}`,
          "content-type": "application/octet-stream",
        });
        response.end(body);
        return;
      }
      response.writeHead(200, {
        "accept-ranges": "bytes",
        "content-length": payload.length,
        "content-type": "application/octet-stream",
      });
      if (scenario === "truncated") {
        response.write(payload.subarray(0, Math.floor(payload.length / 2)));
        response.destroy();
        return;
      }
      if (scenario === "delayed") {
        const middle = Math.floor(payload.length / 2);
        response.write(payload.subarray(0, middle));
        setTimeout(() => response.end(payload.subarray(middle)), 25);
        return;
      }
      response.end(payload);
    });
    const port = await listen(server);
    expectedHost = `127.0.0.1:${String(port)}`;
    const activeServer = server;
    let closed = false;
    return Object.freeze({
      certificate: authority.cert,
      certificatePath,
      directory,
      origin: `https://${expectedHost}`,
      privateKeyPath,
      async close() {
        if (closed) return;
        closed = true;
        activeServer.closeAllConnections?.();
        await new Promise<void>((resolve, reject) => {
          activeServer.close((error) => error === undefined ? resolve() : reject(error));
        });
        await rm(directory, { force: true, recursive: true });
      },
      requests: () => records.map((record) => ({ ...record })),
      setScenario(next: UpdateFixtureScenario) {
        scenario = next;
        artifactAttempts = 0;
      },
    });
  } catch (error) {
    server?.closeAllConnections?.();
    server?.close();
    await rm(directory, { force: true, recursive: true });
    throw error;
  }
}

function closedFailure(code: "INTEGRITY" | "NETWORK", retryable: boolean) {
  return new UpdateAdapterFailure(code, retryable);
}

function parsePublicManifest(value: unknown): PublicFixtureManifest {
  if (
    value === null ||
    typeof value !== "object" ||
    !exactKeys(value, ["artifact", "channel", "schema_version", "version"])
  ) {
    throw closedFailure("INTEGRITY", false);
  }
  const candidate = value as Record<string, unknown>;
  const artifact = candidate.artifact;
  if (
    artifact === null ||
    typeof artifact !== "object" ||
    !exactKeys(artifact, ["path", "sha256", "signature", "size"])
  ) {
    throw closedFailure("INTEGRITY", false);
  }
  const artifactCandidate = artifact as Record<string, unknown>;
  if (
    candidate.schema_version !== 1 ||
    candidate.channel !== "stable" ||
    typeof candidate.version !== "string" ||
    !versionPattern.test(candidate.version) ||
    artifactCandidate.path !== "/artifact.bin" ||
    typeof artifactCandidate.sha256 !== "string" ||
    !digestPattern.test(artifactCandidate.sha256) ||
    artifactCandidate.signature !== "fixture-verified" ||
    !Number.isSafeInteger(artifactCandidate.size) ||
    Number(artifactCandidate.size) < 1
  ) {
    throw closedFailure("INTEGRITY", false);
  }
  return {
    artifact: {
      path: artifactCandidate.path,
      sha256: artifactCandidate.sha256,
      signature: artifactCandidate.signature,
      size: artifactCandidate.size,
    } as FixtureArtifact,
    channel: candidate.channel,
    schema_version: candidate.schema_version,
    version: candidate.version,
  };
}

async function consume(response: IncomingMessage): Promise<void> {
  try {
    for await (const _chunk of response) {
      // Redirect and error bodies are intentionally discarded.
    }
  } catch {
    response.destroy();
  }
}

export class LoopbackUpdateFixtureAdapter implements UpdateAdapter {
  readonly #certificate: string;
  readonly #downloadDirectory: string;
  readonly #listeners = new Set<(event: AdapterUpdateEvent) => void>();
  readonly #origin: URL;
  readonly #requests = new Set<ClientRequest>();
  #candidate: PublicFixtureManifest | undefined;
  #disposed = false;
  #downloadOperation: Promise<void> | undefined;
  #generation = 0;
  #installRequests = 0;
  #partialBytes = 0;
  #partialPath: string | undefined;
  #ready = false;

  constructor(options: LoopbackUpdateFixtureAdapterOptions) {
    const origin = new URL(options.origin);
    if (
      origin.protocol !== "https:" ||
      origin.hostname !== "127.0.0.1" ||
      origin.port.length === 0 ||
      origin.pathname !== "/" ||
      origin.search.length > 0 ||
      origin.hash.length > 0 ||
      typeof options.certificate !== "string" ||
      !options.certificate.includes("BEGIN CERTIFICATE")
    ) {
      throw new TypeError("Update fixture origin is not isolated loopback HTTPS");
    }
    this.#certificate = options.certificate;
    this.#downloadDirectory = options.downloadDirectory;
    this.#origin = origin;
  }

  async check(): Promise<AdapterUpdateObservation> {
    this.#requireAvailable();
    this.#generation += 1;
    this.#candidate = undefined;
    this.#ready = false;
    let response: IncomingMessage;
    try {
      response = await this.#open(new URL("/stable/latest.json", this.#origin));
      if (response.statusCode !== 200) {
        await consume(response);
        throw closedFailure("NETWORK", true);
      }
      const body = await this.#readBounded(response, 16 * 1_024);
      const manifest = parsePublicManifest(JSON.parse(body.toString("utf8")));
      this.#candidate = manifest;
      return {
        channel: manifest.channel,
        generation: this.#generation,
        state: "available",
        version: manifest.version,
      };
    } catch (error) {
      throw this.#mapFailure(error, true);
    }
  }

  download(version: string): Promise<void> {
    this.#requireAvailable();
    if (this.#downloadOperation !== undefined) return this.#downloadOperation;
    const operation = this.#runDownload(version);
    this.#downloadOperation = operation;
    const release = (): void => {
      if (this.#downloadOperation === operation) {
        this.#downloadOperation = undefined;
      }
    };
    void operation.then(release, release);
    return operation;
  }

  async #runDownload(version: string): Promise<void> {
    const candidate = this.#candidate;
    if (candidate === undefined || candidate.version !== version) {
      throw new UpdateAdapterFailure("STATE", false);
    }
    await mkdir(this.#downloadDirectory, { mode: 0o700, recursive: true });
    const stem = `onepix-${version}-${candidate.artifact.sha256}`;
    const partialPath = join(this.#downloadDirectory, `${stem}.partial`);
    const finalPath = join(this.#downloadDirectory, `${stem}.bin`);
    this.#partialPath = partialPath;
    this.#partialBytes = 0;
    this.#ready = false;
    await rm(partialPath, { force: true });
    let handle: FileHandle | undefined;
    try {
      handle = await open(partialPath, "wx", 0o600);
      const response = await this.#open(
        new URL(candidate.artifact.path, this.#origin),
      );
      if (response.statusCode !== 200) {
        await consume(response);
        throw closedFailure("NETWORK", true);
      }
      const contentLength = Number(response.headers["content-length"]);
      if (contentLength !== candidate.artifact.size) {
        await consume(response);
        throw closedFailure("INTEGRITY", false);
      }
      const digest = createHash("sha256");
      let offset = 0;
      for await (const value of response) {
        this.#requireAvailable();
        const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value);
        if (offset + chunk.length > candidate.artifact.size) {
          throw closedFailure("INTEGRITY", false);
        }
        await handle.write(chunk, 0, chunk.length, offset);
        digest.update(chunk);
        offset += chunk.length;
        this.#partialBytes = offset;
        this.#emit({
          generation: this.#generation,
          percent: Math.min(100, (offset / candidate.artifact.size) * 100),
          type: "download-progress",
          version,
        });
      }
      if (
        offset !== candidate.artifact.size ||
        digest.digest("hex") !== candidate.artifact.sha256
      ) {
        throw closedFailure("INTEGRITY", false);
      }
      await handle.sync();
      await handle.close();
      handle = undefined;
      await rename(partialPath, finalPath);
      this.#partialPath = undefined;
      this.#partialBytes = 0;
      this.#ready = true;
      this.#emit({
        channel: candidate.channel,
        generation: this.#generation,
        integrity: "verified",
        signature: "verified",
        type: "downloaded",
        version,
      });
    } catch (error) {
      try {
        await handle?.close();
      } catch {
        // Cleanup below remains authoritative.
      }
      await rm(partialPath, { force: true });
      this.#partialPath = undefined;
      this.#partialBytes = 0;
      this.#ready = false;
      throw this.#mapFailure(error, true);
    }
  }

  install(): Promise<never> {
    this.#requireAvailable();
    if (this.#candidate === undefined || !this.#ready) {
      throw new UpdateAdapterFailure("STATE", false);
    }
    this.#installRequests += 1;
    return new Promise<never>(() => undefined);
  }

  subscribe(listener: (event: AdapterUpdateEvent) => void): () => void {
    if (this.#disposed || typeof listener !== "function") return () => undefined;
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  async dispose(): Promise<void> {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#listeners.clear();
    for (const operation of [...this.#requests]) operation.destroy();
    this.#requests.clear();
    const download = this.#downloadOperation;
    if (download !== undefined) {
      try {
        await download;
      } catch {
        // The owned download path performs its own closed cleanup.
      }
    }
    if (this.#partialPath !== undefined) {
      await rm(this.#partialPath, { force: true });
      this.#partialPath = undefined;
      this.#partialBytes = 0;
    }
    this.#candidate = undefined;
    this.#ready = false;
  }

  snapshot(): LoopbackUpdateFixtureSnapshot {
    return Object.freeze({
      active_requests: this.#requests.size,
      disposed: this.#disposed,
      install_requests: this.#installRequests,
      partial_bytes: this.#partialBytes,
    });
  }

  async #open(target: URL, redirects = 0): Promise<IncomingMessage> {
    this.#requireAvailable();
    if (target.origin !== this.#origin.origin) {
      throw closedFailure("NETWORK", false);
    }
    const response = await new Promise<IncomingMessage>((resolve, reject) => {
      const operation = request({
        ca: this.#certificate,
        headers: { accept: "application/octet-stream, application/json" },
        hostname: target.hostname,
        method: "GET",
        path: `${target.pathname}${target.search}`,
        port: target.port,
        protocol: target.protocol,
        rejectUnauthorized: true,
      }, resolve);
      this.#requests.add(operation);
      operation.once("close", () => this.#requests.delete(operation));
      operation.once("error", reject);
      operation.end();
    });
    if (
      response.statusCode !== undefined &&
      response.statusCode >= 300 &&
      response.statusCode < 400
    ) {
      const location = response.headers.location;
      await consume(response);
      if (redirects >= 2 || location === undefined) {
        throw closedFailure("NETWORK", false);
      }
      let redirected: URL;
      try {
        redirected = new URL(location, target);
      } catch {
        throw closedFailure("NETWORK", false);
      }
      if (redirected.origin !== this.#origin.origin) {
        throw closedFailure("NETWORK", false);
      }
      return this.#open(redirected, redirects + 1);
    }
    return response;
  }

  async #readBounded(response: IncomingMessage, limit: number): Promise<Buffer> {
    const chunks: Buffer[] = [];
    let length = 0;
    for await (const value of response) {
      const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value);
      length += chunk.length;
      if (length > limit) {
        response.destroy();
        throw closedFailure("INTEGRITY", false);
      }
      chunks.push(chunk);
    }
    return Buffer.concat(chunks, length);
  }

  #emit(event: AdapterUpdateEvent): void {
    if (this.#disposed) return;
    for (const listener of [...this.#listeners]) {
      try {
        listener(event);
      } catch {
        // Fixture observers cannot affect owned download state.
      }
    }
  }

  #mapFailure(error: unknown, retryable: boolean): UpdateAdapterFailure {
    if (error instanceof UpdateAdapterFailure) return error;
    return new UpdateAdapterFailure("NETWORK", retryable, error);
  }

  #requireAvailable(): void {
    if (this.#disposed) throw new UpdateAdapterFailure("UNAVAILABLE", false);
  }
}
