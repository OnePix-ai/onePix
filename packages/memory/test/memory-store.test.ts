import { describe, expect, test } from "vitest";

import {
  InMemoryMemoryStore,
  NullMemoryStore,
  type MemoryEntryV1,
  type MemoryScopeV1,
} from "@onepix/memory";

const PROJECT_P1 = "project:p1" as const;
const PROJECT_P10 = "project:p10" as const;

function entry(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "memory-a",
    schema_version: 1,
    scope: PROJECT_P1,
    value: { note: "quiet sea" },
    ...overrides,
  };
}

function jsonBytes(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).byteLength;
}

function entryAtBytes(targetBytes: number, unit: string): Record<string, unknown> {
  const base = entry({ value: { text: "" } });
  const baseBytes = jsonBytes(base);
  const unitBytes = jsonBytes(unit) - 2;
  const payloadBytes = targetBytes - baseBytes;
  const count = Math.floor(payloadBytes / unitBytes);
  const remainder = payloadBytes - count * unitBytes;
  const padded = entry({ value: { text: unit.repeat(count) + "a".repeat(remainder) } });
  expect(jsonBytes(padded)).toBe(targetBytes);
  return padded;
}

async function expectInputInvalid(promise: Promise<unknown>, forbidden?: string): Promise<void> {
  const failure = await promise.then(
    () => ({ unexpected: "success" }),
    (error: unknown) => error,
  );
  expect(failure).toMatchObject({ code: "INPUT_INVALID", retryable: false });
  expect(Object.isFrozen(failure)).toBe(true);
  if (forbidden !== undefined) {
    expect(JSON.stringify(failure)).not.toContain(forbidden);
  }
}

describe("InMemoryMemoryStore", () => {
  test("upserts by global ID, moves scope, and supports exact lifecycle operations", async () => {
    const store = new InMemoryMemoryStore();
    await store.put(entry());
    await store.put(entry({ scope: "user:u1", value: { note: "moved" } }));

    expect(await store.list({ limit: 64, scopes: [PROJECT_P1] })).toEqual([]);
    expect(await store.get("memory-a")).toMatchObject({ scope: "user:u1", value: { note: "moved" } });
    expect(await store.clearScope(PROJECT_P1)).toBe(0);
    expect(await store.clearScope("user:u1")).toBe(1);
    expect(await store.get("memory-a")).toBeUndefined();
    expect(await store.delete("memory-a")).toBe(false);

    await store.put(entry());
    expect(await store.delete("memory-a")).toBe(true);
    expect(await store.delete("memory-a")).toBe(false);
  });

  test("isolates exact scopes, sorts ASCII IDs, then applies the limit", async () => {
    const store = new InMemoryMemoryStore();
    for (const value of [
      entry({ id: "memory-z" }),
      entry({ id: "memory-a" }),
      entry({ id: "memory-p10", scope: PROJECT_P10 }),
      entry({ id: "memory-run", scope: "run:task_fixture" }),
      entry({ id: "memory-user", scope: "user:p1" }),
      entry({ id: "memory-episodic", scope: "episodic:e1" }),
      entry({ id: "memory-artifact", scope: `artifact:${"a".repeat(64)}` }),
    ]) {
      await store.put(value);
    }

    expect((await store.list({ limit: 1, scopes: [PROJECT_P1] })).map(({ id }) => id)).toEqual(["memory-a"]);
    expect((await store.list({ limit: 64, scopes: [PROJECT_P1, PROJECT_P10] })).map(({ id }) => id)).toEqual([
      "memory-a",
      "memory-p10",
      "memory-z",
    ]);
    expect((await store.list({ limit: 64, scopes: ["user:p1"] })).map(({ id }) => id)).toEqual(["memory-user"]);
  });

  test("is independent of insertion and scope-query order", async () => {
    const values = [entry({ id: "memory-c" }), entry({ id: "memory-a", scope: PROJECT_P10 }), entry({ id: "memory-b" })];
    const first = new InMemoryMemoryStore();
    const second = new InMemoryMemoryStore();
    for (const value of values) await first.put(value);
    for (const value of [...values].reverse()) await second.put(value);

    const queryA = { limit: 64, scopes: [PROJECT_P1, PROJECT_P10] } as const;
    const queryB = { limit: 64, scopes: [PROJECT_P10, PROJECT_P1] } as const;
    expect(await first.list(queryA)).toEqual(await second.list(queryB));
  });

  test.each([0, 65, 1.5, Number.POSITIVE_INFINITY])("rejects invalid query limit %s", async (limit) => {
    await expectInputInvalid(new InMemoryMemoryStore().list({ limit, scopes: [PROJECT_P1] }));
  });

  test("rejects empty, duplicate, and malformed scopes", async () => {
    const store = new InMemoryMemoryStore();
    await expectInputInvalid(store.list({ limit: 1, scopes: [] }));
    await expectInputInvalid(store.list({ limit: 1, scopes: [PROJECT_P1, PROJECT_P1] }));
    await expectInputInvalid(store.list({ limit: 1, scopes: ["project:p1/child"] as MemoryScopeV1[] }));
    await expectInputInvalid(store.clearScope("artifact:frames/01.png" as MemoryScopeV1));
  });

  test.each(["界", "\n"])("enforces the exact entry byte boundary with %j padding", async (unit) => {
    const store = new InMemoryMemoryStore();
    await expect(store.put(entryAtBytes(65_536, unit))).resolves.toBeUndefined();
    await expectInputInvalid(store.put(entryAtBytes(65_537, unit)));
  });

  test("rejects recursive credential keys and values with sanitized errors", async () => {
    const secrets = [
      { nested: { api_key: "value" } },
      { note: "raw provider response: private body" },
      { note: "sk-proj-abcdefghijklmnop" },
      { note: "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.dGVzdHNpZ25hdHVyZQ" },
      { note: "https://user:password@provider.test/resource" },
      { note: "https://provider.test/file?X-Amz-Signature=secret-value" },
    ];
    for (const value of secrets) {
      const raw = JSON.stringify(value);
      await expectInputInvalid(new InMemoryMemoryStore().put(entry({ value })), raw);
    }
  });

  test("rejects credential syntax through every scalar and query ingress", async () => {
    const store = new InMemoryMemoryStore();
    const token = "sk-proj-abcdefghijklmnop";
    await expectInputInvalid(store.put(entry({ id: token })), token);
    await expectInputInvalid(store.put(entry({ scope: `project:${token}` })), token);
    await expectInputInvalid(store.get(token), token);
    await expectInputInvalid(store.delete(token), token);
    await expectInputInvalid(store.clearScope(`project:${token}`), token);
    await expectInputInvalid(store.list({ limit: 1, scopes: [`project:${token}`] }), token);
  });

  test("rejects hostile descriptors and JSON-incompatible values without invoking getters", async () => {
    let getterCalls = 0;
    const accessorValue: Record<string, unknown> = {};
    Object.defineProperty(accessorValue, "note", {
      enumerable: true,
      get() {
        getterCalls += 1;
        return "unsafe";
      },
    });

    const symbolValue = { note: "safe" };
    Object.defineProperty(symbolValue, Symbol("hidden"), { enumerable: true, value: "unsafe" });
    const nonEnumerableValue = { note: "safe" };
    Object.defineProperty(nonEnumerableValue, "hidden", { enumerable: false, value: "unsafe" });
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    const sparse = new Array(2);
    sparse[1] = "value";
    const extended = ["value"];
    Object.defineProperty(extended, "extra", { enumerable: true, value: true });
    const ownProto = Object.create(null) as Record<string, unknown>;
    Object.defineProperty(ownProto, "__proto__", { enumerable: true, value: "pollute" });

    for (const value of [
      accessorValue,
      symbolValue,
      nonEnumerableValue,
      Object.assign(Object.create({ inherited: true }), { note: "unsafe" }),
      cyclic,
      sparse,
      extended,
      ownProto,
      { value: () => "unsafe" },
      { value: BigInt(1) },
      { value: Number.NaN },
      { toJSON: () => ({ note: "unsafe" }) },
    ]) {
      await expectInputInvalid(new InMemoryMemoryStore().put(entry({ value })));
    }
    expect(getterCalls).toBe(0);
  });

  test("isolates caller mutations and returns fresh recursively frozen snapshots", async () => {
    const store = new InMemoryMemoryStore();
    const raw = entry({ value: { nested: ["original"] } }) as {
      value: { nested: string[] };
    } & Record<string, unknown>;
    const pending = store.put(raw);
    raw.value.nested[0] = "mutated";
    await pending;

    const first = await store.get("memory-a") as MemoryEntryV1;
    const second = await store.get("memory-a") as MemoryEntryV1;
    expect(first).not.toBe(second);
    expect(first.value).toEqual({ nested: ["original"] });
    expect(Object.isFrozen(first)).toBe(true);
    expect(Object.isFrozen(first.value)).toBe(true);
    expect(Reflect.set(first.value as object, "nested", [])).toBe(false);
  });
});

describe("NullMemoryStore", () => {
  test("validates every input but stores nothing", async () => {
    const store = new NullMemoryStore();
    await expect(store.put(entry())).resolves.toBeUndefined();
    expect(await store.get("memory-a")).toBeUndefined();
    const listed = await store.list({ limit: 64, scopes: [PROJECT_P1] });
    const listedAgain = await store.list({ limit: 64, scopes: [PROJECT_P1] });
    expect(listed).toEqual([]);
    expect(Object.isFrozen(listed)).toBe(true);
    expect(listed).not.toBe(listedAgain);
    expect(await store.delete("memory-a")).toBe(false);
    expect(await store.clearScope(PROJECT_P1)).toBe(0);
    await expectInputInvalid(store.put(entry({ value: { token: "secret" } })));
    await expectInputInvalid(store.get("Invalid ID"));
  });
});
