// @vitest-environment happy-dom
import { createElement } from "react";
import { fireEvent, render, cleanup } from "@testing-library/react";
import { afterEach, it, expect, vi } from "vitest";
import { WorkspaceNavigation, StudioFrame } from "../src/client/index.js";

afterEach(cleanup);
it("mounts the real sidebar, its palette and sprite, and keeps local search and projects reachable", () => {
  const start = vi.fn(), search = vi.fn();
  const controls = createElement(WorkspaceNavigation, {
     search:"", onSearch:search, onNew:start, disabled:false,
    children: "Video projects",  newLabel:"New task", searchLabel:"Find a task",
  });
  const frame = (panel: "conversation" | "settings") => createElement(StudioFrame, {
    title: "onePix", locale: "en", panel, projects: controls,
    footer: "Settings", main: panel === "settings" ? "Providers" : "Produce video",
    context: "Files", overlay: "Editor", showContext: true,
  });
  const view = render(frame("conversation"));
  expect(view.getByText("Produce video")).toBeTruthy();
  expect(document.title).toBe("onePix");
  expect(view.container.querySelector("[data-rightbar-col]")?.textContent).toBe("Files");
  expect(view.container.querySelector("[data-shell-overlay]")?.textContent).toBe("Editor");
  expect(view.queryByText(/sign in|account|login|remote access|登录/i)).toBeNull();
  view.rerender(frame("settings"));
  expect(view.container.querySelector("[data-global-panel]")?.textContent).toBe("Providers");
  expect(document.querySelector("svg[data-dsh-icon-sprite] symbol")).toBeTruthy();
  expect(document.adoptedStyleSheets.some(sheet => Array.from(sheet.cssRules).some(rule =>
    rule.cssText.includes("--dsw-alias-label-primary:")))).toBe(true);
  expect(document.adoptedStyleSheets.some(sheet => Array.from(sheet.cssRules).some(rule =>
    rule.cssText.includes("--workspace-canvas: var(--dsw-alias-bg-base)")))).toBe(true);
  const toggle = view.container.querySelector("[data-sidebar-toggle]");
  expect(toggle?.getAttribute("aria-label")).toBeTruthy();
  expect(view.getByText("Video projects")).toBeTruthy();
  expect(view.getByText("Settings")).toBeTruthy();
  fireEvent.click(view.getByRole("button", {name: "New task"}));
  expect(start).toHaveBeenCalledOnce();
  fireEvent.change(view.getByRole("searchbox"), {target:{value:"hello"}});
  expect(search).toHaveBeenCalledWith("hello");
  fireEvent.click(toggle!);
  expect(view.container.querySelector("[data-sidebar-collapsed=true]")).toBeTruthy();
  fireEvent.click(toggle!);
  expect(view.container.querySelector("[data-sidebar-collapsed=true]")).toBeNull();
});
