import type { Page } from "@playwright/test";

/** Open the rail or drawer using the controls provided by the active frame. */
export async function openWorkspaceProjects(page: Page): Promise<void> {
  const sidebar = page.locator('[data-slot="sidebar"] [data-sidebar-toggle]');
  await sidebar.waitFor({ state: "attached" });
  if (await page.locator('[data-sidebar-collapsed="true"]').count()) {
    const drawerOpener = page.locator("[data-sidebar-opener]");
    await (await drawerOpener.count() ? drawerOpener : sidebar).click();
  }
  await page.locator(".workspace-sidebar").waitFor();
}

export async function dragWorkspacePanel(page: Page, side: "sidebar" | "rightbar", dx: number) {
  const handle = page.locator(`[data-slot="root"] [data-side="${side}"]`);
  await handle.hover();
  const box = await handle.boundingBox();
  if (!box) throw new Error(`No hit target for the ${side} resize handle`);
  await page.mouse.down();
  try {
    await page.mouse.move(box.x + box.width / 2 + dx, box.y + box.height / 2, { steps: 3 });
  } finally {
    await page.mouse.up();
  }
}

/** Measure the resolved tracks after the frame has applied responsive bounds. */
export function workspaceColumns(page: Page) {
  return page.locator(".workspace-center").evaluate(element => {
    const center = element.getBoundingClientRect();
    return {
      sidebar: Math.round(center.left),
      center: Math.round(center.width),
      rightbar: Math.round(innerWidth - center.right),
      overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
    };
  });
}
