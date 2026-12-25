// @vitest-environment happy-dom
import { isValidElement } from "react";
import { expect, it } from "vitest";
import { getClient } from "../src/client/modules.js";
import { createConversationSlots, disposeConversationSlots } from "../src/client/composer-slots.js";

it("mounts the official conversation content and editor with isolated local sessions", async () => {
  const client = getClient();
  const slots = createConversationSlots(client);
  expect(isValidElement(slots.render())).toBe(true);
  expect(createConversationSlots(client)).toBe(slots);
  await slots.ready;
  const first = slots.open("task-a");
  const second = slots.open("task-b");
  expect(first.id).not.toBe(second.id);
  first.input.setDraft("我看看");
  expect(first.input.state.getSnapshot().draft).toBe("我看看");
  expect(second.input.state.getSnapshot().draft).toBe("");
  first.dispose();
  second.input.setDraft("第二段");
  expect(second.input.state.getSnapshot().draft).toBe("第二段");
  second.dispose();
  disposeConversationSlots(client);
  expect(createConversationSlots(client)).not.toBe(slots);
  disposeConversationSlots(client);
});
