// @vitest-environment happy-dom
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { getClient } from "../src/client/modules.js";

it("provides the official conversation, management and search controls without a persistent loader", async () => {
  const client = getClient();
  expect(client).toBe(getClient());
  expect(window).not.toHaveProperty("__ModuleLoader__");
  expect(client.layout.apply).toBeTypeOf("function");
  expect(client.renderer.apply).toBeTypeOf("function");
  expect(client.settings.apply).toBeTypeOf("function");
  expect(client.conversation.apply).toBeTypeOf("function");
  const search = renderToStaticMarkup(createElement(client.primitives.Input, { placeholder: "查找任务" }));
  const className = /<input[^>]*class="([^"]+)"/u.exec(search)?.[1];
  expect(className).toBeTruthy();
  const rules = document.adoptedStyleSheets.flatMap(sheet => Array.from(sheet.cssRules, rule => rule.cssText));
  expect(rules.some(rule => rule.includes("." + className))).toBe(true);
  const count = document.adoptedStyleSheets.length;
  getClient();
  expect(document.adoptedStyleSheets).toHaveLength(count);
});
