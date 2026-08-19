// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useRef, useState } from "react";
import { afterEach, describe, expect, test } from "vitest";

import { FocusDrawer } from "../../src/renderer/src/features/workspace/FocusDrawer.js";

afterEach(cleanup);

function DrawerHarness(): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button onClick={() => setOpen(true)} ref={triggerRef} type="button">
        Open drawer
      </button>
      <FocusDrawer
        label="Project navigation"
        onClose={() => setOpen(false)}
        open={open}
        restoreFocusRef={triggerRef}
        side="left"
      >
        <button type="button">First action</button>
        <a href="#next">Next link</a>
      </FocusDrawer>
    </>
  );
}

function ViewportHarness(): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button onClick={() => setOpen(true)} ref={triggerRef} type="button">
        Open drawer
      </button>
      <button onClick={() => setOpen(false)} type="button">Change viewport</button>
      <FocusDrawer
        label="Project navigation"
        onClose={() => setOpen(false)}
        open={open}
        restoreFocusRef={triggerRef}
        side="left"
      >
        <button type="button">Drawer action</button>
      </FocusDrawer>
    </>
  );
}

function DynamicTabbableHarness(): React.JSX.Element {
  const [enabled, setEnabled] = useState(false);
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button onClick={() => setOpen(true)} ref={triggerRef} type="button">
        Open drawer
      </button>
      <button onClick={() => setEnabled(true)} type="button">Enable action</button>
      <FocusDrawer
        label="Project navigation"
        onClose={() => setOpen(false)}
        open={open}
        restoreFocusRef={triggerRef}
        side="left"
      >
        <button disabled={!enabled} type="button">Dynamic action</button>
      </FocusDrawer>
    </>
  );
}

describe("FocusDrawer", () => {
  test("traps focus with fresh tabbables and restores the explicit trigger after Escape", () => {
    render(<DrawerHarness />);
    const trigger = screen.getByRole("button", { name: "Open drawer" });
    fireEvent.click(trigger);

    const dialog = screen.getByRole("dialog", { name: "Project navigation" });
    const first = screen.getByRole("button", { name: "First action" });
    const link = screen.getByRole("link", { name: "Next link" });
    expect(document.activeElement).toBe(first);

    fireEvent.keyDown(first, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(link);
    fireEvent.keyDown(link, { key: "Tab" });
    expect(document.activeElement).toBe(first);

    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  test("closes only for a backdrop pointer down", () => {
    render(<DrawerHarness />);
    fireEvent.click(screen.getByRole("button", { name: "Open drawer" }));
    const dialog = screen.getByRole("dialog", { name: "Project navigation" });
    const backdrop = dialog.parentElement;
    if (backdrop === null) throw new Error("Drawer backdrop is missing");

    fireEvent.pointerDown(dialog);
    expect(screen.getByRole("dialog", { name: "Project navigation" })).toBe(dialog);
    fireEvent.pointerDown(backdrop);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  test("restores the trigger when a viewport transition unmounts the drawer", () => {
    render(<ViewportHarness />);
    const trigger = screen.getByRole("button", { name: "Open drawer" });
    fireEvent.click(trigger);
    expect(document.activeElement).toBe(screen.getByRole("button", {
      name: "Drawer action",
    }));

    fireEvent.click(screen.getByRole("button", { name: "Change viewport" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  test("cycles from the panel after a dynamic tabbable becomes enabled", () => {
    render(<DynamicTabbableHarness />);
    fireEvent.click(screen.getByRole("button", { name: "Open drawer" }));
    const dialog = screen.getByRole("dialog", { name: "Project navigation" });
    expect(document.activeElement).toBe(dialog);

    fireEvent.click(screen.getByRole("button", { name: "Enable action" }));
    expect(fireEvent.keyDown(dialog, { key: "Tab", shiftKey: true })).toBe(false);
    expect(document.activeElement).toBe(screen.getByRole("button", {
      name: "Dynamic action",
    }));
  });
});
