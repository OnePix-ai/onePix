// @vitest-environment happy-dom
import { cleanup, fireEvent, render } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { ManagementSettings, StudioFrame } from "@onepix/dsh-integration/client";
import { RendererErrorBoundary } from "../../src/renderer/src/RendererErrorBoundary.js";

function Fault(): never {
  throw Error("private-draft-text");
}

it.each(["frame", "settings"])("keeps the reload action available when the %s plugin fails", async (target) => {
  const logging = vi.spyOn(console, "error").mockImplementation(() => {});
  const reload = vi.fn();
  try {
    const settings = <ManagementSettings locale="en" groups={{}} preferences={{ theme: <Fault /> }} />;
    const view = render(<RendererErrorBoundary onReload={reload}>
      <StudioFrame title="onePix" locale="en" panel="settings" projects={null} showContext={false}
        main={target === "settings" ? settings : <Fault />} context={null} />
    </RendererErrorBoundary>);
    expect((await view.findByRole("alert")).textContent).not.toContain("private-draft-text");
    fireEvent.click(view.getByRole("button"));
    expect(reload).toHaveBeenCalledOnce();
    view.unmount();
  } finally {
    cleanup();
    logging.mockRestore();
  }
});
