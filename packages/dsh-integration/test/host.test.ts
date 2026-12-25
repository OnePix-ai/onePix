// @vitest-environment happy-dom
import { createElement } from "react";
import { act, render } from "@testing-library/react";
import { expect, it } from "vitest";
import { createHost, createSlotHost, updateHost } from "../src/client/host.js";

it("renders an isolated slot tree and switches dictionaries without remounting", async () => {
  const ctx = createSlotHost("en-US");
  ctx.locale.register("shortcuts.layout", {
    en: { toggle: "Show projects" },
    zh: { toggle: "显示项目" },
  });
  ctx.slots.register({ name: "root", locale: "shortcuts.layout" }, ({ t }) =>
    createElement("button", null, t("toggle")));
  const view = render(ctx.slots.renderSlot("root", {}));
  try {
    const button = view.getByRole("button", { name: "Show projects" });
    act(() => updateHost(ctx, { locale: "zh-CN" }));
    expect(view.getByRole("button", { name: "显示项目" })).toBe(button);
    expect(ctx.get("layout")).toBeUndefined();
  } finally {
    view.unmount();
    await ctx.fiber.dispose();
  }
});

it("renders the official layout in the existing React tree and applies the local theme", async () => {
  const ctx = createHost("zh-CN");
  ctx.slots.register({ name: "main", key: "conversation" }, () => createElement("main", null, "创作"));
  const view = render(ctx.slots.renderSlot("root", {}));
  try {
    const content = view.getByRole("main");
    expect(content.closest('[data-slot="main"]')?.closest('[data-slot="root"]')).toBeTruthy();
    expect(view.container.querySelector("[data-slot-error]")).toBeNull();
    act(() => updateHost(ctx, { theme: "dark" }));
    expect(document.body.hasAttribute("data-ds-dark-theme")).toBe(true);
    act(() => updateHost(ctx, { theme: "light" }));
    expect(document.body.hasAttribute("data-ds-dark-theme")).toBe(false);
    expect(view.getByRole("main")).toBe(content);
  } finally {
    view.unmount();
    await ctx.fiber.dispose();
  }
});

it("leaves room for production controls on first open and respects subsequent layout preferences", async () => {
  const key = "dsh.layout.widths";
  localStorage.removeItem(key);
  const host = createHost();
  try {
    const initial = JSON.parse(localStorage.getItem(key) ?? "null");
    expect(initial).toEqual({ sidebar: 280, rightbar: 328 });
  } finally {
    await host.fiber.dispose();
  }
  const custom = JSON.stringify({ sidebar: 310, rightbar: 385 });
  localStorage.setItem(key, custom);
  const reopened = createHost();
  try {
    expect(localStorage.getItem(key)).toBe(custom);
  } finally {
    await reopened.fiber.dispose();
    localStorage.removeItem(key);
  }
});

it("registers the official sidebar binding without loading a shortcut editor", async () => {
  const ctx = createHost("en-US");
  try {
    const commands = ctx.get("shortcuts")?.catalog.getSnapshot();
    expect(commands?.map(command => command.id)).toEqual(["sidebar.left.toggle"]);
  } finally {
    await ctx.fiber.dispose();
  }
});

it("boots with the macOS title bar hint before mount and no native DSH keyboard", async () => {
  const root = document.documentElement;
  const previous = root.dataset.platform;
  root.dataset.platform = "darwin";
  try {
    for (let mount = 0; mount < 2; mount++) {
      const ctx = createHost("zh-CN");
      try {
        expect(root.dataset.platform).toBe("darwin");
        expect(ctx.get("shortcuts")?.runtime).toBe("web");
        expect(ctx.get("shortcuts")?.catalog.getSnapshot().map(item => item.id)).toContain("sidebar.left.toggle");
        expect(ctx.get("layout")).toBeDefined();
      } finally {
        await ctx.fiber.dispose();
      }
    }
  } finally {
    if (previous === undefined) delete root.dataset.platform;
    else root.dataset.platform = previous;
  }
});
