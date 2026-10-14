import { chmod, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

const race = vi.hoisted(() => ({ armedPath: "" }));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    open: async (...args: Parameters<typeof actual.open>) => {
      const handle = await actual.open(...args);
      if (String(args[0]) !== race.armedPath) return handle;
      let changed = false;
      return new Proxy(handle, {
        get(target, property) {
          if (property === "read") {
            return async (...readArgs: Parameters<typeof handle.read>) => {
              if (!changed) {
                changed = true;
                await actual.chmod(race.armedPath, 0o644);
              }
              return handle.read(...readArgs);
            };
          }
          const value = Reflect.get(target, property, target);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
    },
  };
});

import {
  asStorageFailure,
  readPrivateAtomicJson,
  storageFailureRecord,
  writeAtomicCanonicalJson,
} from "../src/atomic-json.js";

const roots: string[] = [];

afterEach(async () => {
  race.armedPath = "";
  await Promise.all(roots.splice(0).map((root) => rm(root, { force: true, recursive: true })));
});

async function temporaryRoot(): Promise<string> {
  const root = await realpath(await mkdtemp(join(tmpdir(), "onepix-private-json-")));
  roots.push(root);
  return root;
}

describe("private atomic JSON reads", () => {
  it("retains the original storage cause privately while keeping public errors sanitized", () => {
    const original = Object.assign(Error("private filesystem location"), { code: "ENOSPC" });
    const failure = asStorageFailure(original);
    expect(failure.cause).toBe(original);
    expect(asStorageFailure(failure)).toBe(failure);
    expect(failure.message).not.toContain(original.message);
    expect(Object.keys(failure)).not.toContain("cause");
    expect(storageFailureRecord()).toEqual({
      code: "STORAGE_FAILED", message: failure.message, retryable: false,
    });
    expect(JSON.stringify(storageFailureRecord())).not.toContain(original.message);
  });

  it("accepts only an exact private 0600 authority", async () => {
    const root = await temporaryRoot();
    const target = join(root, "private.json");
    await writeAtomicCanonicalJson(root, "private.json", { schema_version: 1 });

    await expect(readPrivateAtomicJson(root, "private.json", (value) => value))
      .resolves.toEqual({ schema_version: 1 });

    await chmod(target, 0o644);
    await expect(readPrivateAtomicJson(root, "private.json", (value) => value))
      .rejects.toMatchObject({ code: "STORAGE_FAILED" });
  });

  it("revalidates private mode through the open handle after the bounded read", async () => {
    const root = await temporaryRoot();
    const target = join(root, "private.json");
    await writeAtomicCanonicalJson(root, "private.json", { schema_version: 1 });
    race.armedPath = target;

    await expect(readPrivateAtomicJson(root, "private.json", (value) => value))
      .rejects.toMatchObject({ code: "STORAGE_FAILED" });
  });
});
