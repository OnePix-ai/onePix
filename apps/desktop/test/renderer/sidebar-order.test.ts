import { expect, it } from "vitest";

import {
  applySidebarOrder,
  moveSidebarSibling,
  readSidebarOrder,
  sidebarOrderScopeKey,
  writeSidebarOrder,
} from "../../src/renderer/src/features/projects/sidebar-order.js";

const projects = { kind: "projects" } as const;
const project = { kind: "project-tasks", projectId: "project-one" } as const;
const other = { kind: "other-tasks" } as const;
const children = { kind: "child-tasks", parentId: "parent-one" } as const;
const id = (value: string) => value;

it("keeps the original slots of new and previously unranked siblings", () => {
  const natural = ["new", "recent", "unranked", "middle", "old"];
  expect(applySidebarOrder(natural, id, {}, project)).toEqual(natural);

  const order = moveSidebarSibling({}, project, ["recent", "middle", "old"], "old", "recent", "before");
  expect(applySidebarOrder(natural, id, order, project)).toEqual(["new", "old", "unranked", "recent", "middle"]);
  expect(applySidebarOrder(natural, id, order, other)).toEqual(natural);
});

it("keeps previously ranked siblings that are outside the currently loaded pages", () => {
  const natural = ["a", "unloaded-1", "b", "unloaded-2", "c"];
  const prior = { [sidebarOrderScopeKey(project)]: natural };
  const order = moveSidebarSibling(prior, project, ["a", "b", "c"], "a", "c", "after");

  expect(applySidebarOrder(["a", "b", "c"], id, order, project)).toEqual(["b", "c", "a"]);
  expect(applySidebarOrder(natural, id, order, project)).toEqual(["b", "unloaded-1", "c", "unloaded-2", "a"]);
  expect(applySidebarOrder(natural, id, prior, project)).toEqual(natural);
});

it("orders child rows by stable identity when a representative version changes", () => {
  const order = moveSidebarSibling({}, children, ["episode-1", "episode-2"], "episode-2", "episode-1", "before");
  const nextVersions = [{ key: "episode-1", version: 3 }, { key: "episode-2", version: 1 }];

  expect(applySidebarOrder(nextVersions, row => row.key, order, children)).toEqual([nextVersions[1], nextVersions[0]]);
  expect(applySidebarOrder(nextVersions, row => row.key, order, { kind: "child-tasks", parentId: "parent-two" })).toEqual(nextVersions);
});

it("declines non-sibling, self and already-satisfied moves", () => {
  const prior = moveSidebarSibling({}, projects, ["left", "right"], "left", "right", "after");
  const siblings = ["right", "left"];

  expect(moveSidebarSibling(prior, projects, siblings, "hidden", "left", "before")).toBe(prior);
  expect(moveSidebarSibling(prior, projects, siblings, "right", "foreign", "after")).toBe(prior);
  expect(moveSidebarSibling(prior, projects, siblings, "right", "right", "before")).toBe(prior);
  expect(moveSidebarSibling(prior, projects, siblings, "right", "left", "before")).toBe(prior);
});

it("restores independent manual orders after the sidebar reloads", () => {
  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
  };
  const siblings = ["first", "second", "third"];
  let order = readSidebarOrder(storage);
  order = moveSidebarSibling(order, projects, siblings, "second", "first", "before");
  order = moveSidebarSibling(order, project, siblings, "third", "first", "before");
  order = moveSidebarSibling(order, other, siblings, "first", "third", "after");
  order = moveSidebarSibling(order, children, siblings, "second", "third", "after");
  writeSidebarOrder(order, storage);

  const restored = readSidebarOrder(storage);
  expect(applySidebarOrder(siblings, id, restored, projects)).toEqual(["second", "first", "third"]);
  expect(applySidebarOrder(siblings, id, restored, project)).toEqual(["third", "first", "second"]);
  expect(applySidebarOrder(siblings, id, restored, other)).toEqual(["second", "third", "first"]);
  expect(applySidebarOrder(siblings, id, restored, children)).toEqual(["first", "third", "second"]);
});

it("ignores corrupt preferences and unavailable storage", () => {
  expect(readSidebarOrder({ getItem: () => "{broken" })).toEqual({});
  expect(readSidebarOrder({ getItem: () => { throw Error("Storage denied"); } })).toEqual({});
  const partial = readSidebarOrder({ getItem: () => JSON.stringify({
    [sidebarOrderScopeKey(project)]: ["b", "a"],
    [sidebarOrderScopeKey(other)]: ["b", "a", 5],
  }) });
  expect(applySidebarOrder(["a", "b"], id, partial, project)).toEqual(["b", "a"]);
  expect(applySidebarOrder(["a", "b"], id, partial, other)).toEqual(["a", "b"]);
  expect(() => writeSidebarOrder(partial, { setItem: () => { throw Error("Storage denied"); } })).not.toThrow();
});
