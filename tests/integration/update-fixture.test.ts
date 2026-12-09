import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import { request } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { checkServerIdentity } from "node:tls";

import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";

import { UpdateAdapterFailure, UpdateCoordinator } from
  "../../apps/desktop/src/main/update-coordinator.js";
import {
  LoopbackUpdateFixtureAdapter,
  startUpdateFixtureServer,
  type UpdateFixtureScenario,
  type UpdateFixtureServer,
} from "../support/update-fixture-server.js";

const fixtureManifestPath = join(
  import.meta.dirname,
  "../fixtures/update/fixture-manifest.json",
);

interface RawResponse {
  readonly body: Buffer;
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
  readonly status: number;
}

function rawRequest(
  server: UpdateFixtureServer,
  path: string,
  headers: Readonly<Record<string, string>> = {},
): Promise<RawResponse> {
  const target = new URL(path, server.origin);
  return new Promise((resolve, reject) => {
    const operation = request({
      ca: server.certificate,
      checkServerIdentity: (_hostname, certificate) =>
        checkServerIdentity(target.hostname, certificate),
      headers,
      hostname: target.hostname,
      method: "GET",
      path: `${target.pathname}${target.search}`,
      port: target.port,
      protocol: target.protocol,
    }, (response) => {
      const chunks: Buffer[] = [];
      response.on("data", (chunk: Buffer) => chunks.push(chunk));
      response.once("end", () => resolve({
        body: Buffer.concat(chunks),
        headers: response.headers,
        status: response.statusCode ?? 0,
      }));
    });
    operation.once("error", reject);
    operation.end();
  });
}

describe.sequential("loopback HTTPS update fixture", () => {
  let downloadRoot: string;
  let server: UpdateFixtureServer;

  beforeAll(async () => {
    server = await startUpdateFixtureServer({ manifestPath: fixtureManifestPath });
  });

  beforeEach(async () => {
    downloadRoot = await mkdtemp(join(tmpdir(), "onepix-release-hardening-update-download-"));
    server.setScenario("complete");
  });

  afterAll(async () => {
    await server.close();
  });

  afterEach(async () => {
    await rm(downloadRoot, { force: true, recursive: true });
  });

  async function adapterFor(scenario: UpdateFixtureScenario) {
    server.setScenario(scenario);
    return new LoopbackUpdateFixtureAdapter({
      certificate: server.certificate,
      downloadDirectory: downloadRoot,
      origin: server.origin,
    });
  }

  async function checkedAdapter(scenario: UpdateFixtureScenario) {
    const adapter = await adapterFor(scenario);
    await expect(adapter.check()).resolves.toEqual({
      channel: "stable",
      generation: 1,
      state: "available",
      version: "0.2.0",
    });
    return adapter;
  }

  it("uses an ephemeral loopback origin and destroys its generated TLS material", async () => {
    expect(server.origin).toMatch(/^https:\/\/127\.0\.0\.1:\d+$/u);
    await expect(stat(server.certificatePath)).resolves.toBeDefined();
    await expect(stat(server.privateKeyPath)).resolves.toBeDefined();

    const isolated = await startUpdateFixtureServer({
      manifestPath: fixtureManifestPath,
    });
    const directory = isolated.directory;
    await isolated.close();
    await expect(stat(directory)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("rejects non-loopback Host values and unknown routes", async () => {
    expect(() => new LoopbackUpdateFixtureAdapter({
      certificate: server.certificate,
      downloadDirectory: downloadRoot,
      origin: "https://updates.example.invalid",
    })).toThrow("Update fixture origin is not isolated loopback HTTPS");

    const hostile = await rawRequest(server, "/stable/latest.json", {
      host: "updates.example.invalid",
    });
    expect(hostile.status).toBe(421);
    expect(hostile.body.toString("utf8")).toBe("loopback host required\n");

    const unknown = await rawRequest(server, "/unknown");
    expect(unknown.status).toBe(404);
    expect(unknown.body.toString("utf8")).toBe("not found\n");
  });

  it("keeps fixture URL authority out of production desktop sources", async () => {
    const productionSources = await Promise.all([
      "../../apps/desktop/src/main/index.ts",
      "../../apps/desktop/src/main/electron-update-adapter.ts",
      "../../apps/desktop/src/main/disabled-update-adapter.ts",
    ].map((path) => readFile(join(import.meta.dirname, path), "utf8")));
    expect(productionSources.join("\n")).not.toContain(
      "ONEPIX_RELEASE_HARDENING_UPDATE_FIXTURE_ORIGIN",
    );
    expect(productionSources.join("\n")).not.toContain(
      "update-fixture-server",
    );
  });

  it("serves complete and ranged immutable bytes", async () => {
    const complete = await rawRequest(server, "/artifact.bin");
    expect(complete.status).toBe(200);
    expect(complete.body).toHaveLength(32);
    expect(createHash("sha256").update(complete.body).digest("hex")).toBe(
      "746619a42ca674586c22a71802d2f8cd067df43835dd34a8d1cb2e891cf53258",
    );

    const ranged = await rawRequest(server, "/artifact.bin", {
      range: "bytes=8-15",
    });
    expect(ranged.status).toBe(206);
    expect(ranged.headers["content-range"]).toBe("bytes 8-15/32");
    expect(ranged.body).toEqual(complete.body.subarray(8, 16));
  });

  it("downloads delayed bytes, emits bounded progress, and verifies before ready", async () => {
    const adapter = await checkedAdapter("delayed");
    const events: unknown[] = [];
    adapter.subscribe((event) => events.push(event));
    const startedAt = performance.now();

    await adapter.download("0.2.0");

    expect(performance.now() - startedAt).toBeGreaterThanOrEqual(20);
    const progress = events.filter((event) =>
      (event as { type?: unknown }).type === "download-progress"
    ) as Array<{ percent: number }>;
    expect(progress.length).toBeGreaterThanOrEqual(2);
    expect(progress.every(({ percent }) => percent >= 0 && percent <= 100)).toBe(true);
    expect(events.at(-1)).toEqual({
      channel: "stable",
      generation: 1,
      integrity: "verified",
      signature: "verified",
      type: "downloaded",
      version: "0.2.0",
    });
    const files = await readdir(downloadRoot);
    expect(files).toEqual([
      "onepix-0.2.0-746619a42ca674586c22a71802d2f8cd067df43835dd34a8d1cb2e891cf53258.bin",
    ]);
    expect(await readFile(join(downloadRoot, files[0]!))).toHaveLength(32);
    await adapter.dispose();
  });

  it.each([
    ["truncated", "NETWORK", true],
    ["disconnected", "NETWORK", true],
    ["corrupt", "INTEGRITY", false],
    ["external_redirect", "NETWORK", false],
  ] as const)(
    "fails closed for %s responses and removes every partial byte",
    async (scenario, code, retryable) => {
      const adapter = await checkedAdapter(scenario);

      await expect(adapter.download("0.2.0")).rejects.toMatchObject({
        retryable,
        updateCode: code,
      });
      expect(await readdir(downloadRoot)).toEqual([]);
      await adapter.dispose();
    },
  );

  it("follows only a same-origin redirect", async () => {
    const adapter = await checkedAdapter("redirected");
    await expect(adapter.download("0.2.0")).resolves.toBeUndefined();
    expect(await readdir(downloadRoot)).toHaveLength(1);
    await adapter.dispose();
  });

  it("does not request installation before verified bytes are ready", async () => {
    const adapter = await checkedAdapter("complete");

    expect(() => adapter.install()).toThrow(UpdateAdapterFailure);
    expect(adapter.snapshot().install_requests).toBe(0);
    await adapter.download("0.2.0");
    void adapter.install();
    expect(adapter.snapshot().install_requests).toBe(1);
    await adapter.dispose();
  });

  it("upgrades an installed RC to its final release through the verified download", async () => {
    const adapter = await adapterFor("complete");
    const coordinator = new UpdateCoordinator({
      activity: { isActive: () => false },
      adapter,
      channel: "rc",
      currentVersion: "0.2.0-rc.9",
      logger: { error: () => undefined },
    });
    try {
      await expect(coordinator.check()).resolves.toMatchObject({ state: "available", version: "0.2.0" });
      await expect(coordinator.download()).resolves.toMatchObject({ state: "ready", version: "0.2.0" });
      expect(adapter.snapshot().install_requests).toBe(0);
      await coordinator.restartAndInstall();
      expect(adapter.snapshot().install_requests).toBe(1);
    } finally {
      await coordinator.dispose();
    }
  });

  it("closes an active download before deleting partial bytes", async () => {
    const adapter = await checkedAdapter("delayed");
    const operation = adapter.download("0.2.0");
    for (let attempt = 0; attempt < 50; attempt += 1) {
      if (adapter.snapshot().partial_bytes > 0) break;
      await delay(2);
    }
    expect(adapter.snapshot().partial_bytes).toBeGreaterThan(0);

    await adapter.dispose();

    await expect(operation).rejects.toBeInstanceOf(UpdateAdapterFailure);
    expect(adapter.snapshot()).toMatchObject({
      active_requests: 0,
      disposed: true,
      partial_bytes: 0,
    });
    expect(await readdir(downloadRoot)).toEqual([]);
  });

  it("allows a clean retry after a disconnected attempt", async () => {
    const adapter = await checkedAdapter("disconnect_once");
    await expect(adapter.download("0.2.0")).rejects.toBeInstanceOf(
      UpdateAdapterFailure,
    );
    expect(await readdir(downloadRoot)).toEqual([]);

    await expect(adapter.check()).resolves.toMatchObject({
      generation: 2,
      state: "available",
    });
    await expect(adapter.download("0.2.0")).resolves.toBeUndefined();
    expect(await readdir(downloadRoot)).toHaveLength(1);
    await adapter.dispose();
  });
});
