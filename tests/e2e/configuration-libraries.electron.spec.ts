import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import type { SettingsResourceAction, SettingsResourceValue } from "@onepix/contracts";
import type { ResourceDescriptor } from "@onepix/domain";
import { launchCleanupElectron } from "./support/configuration-cleanup-electron-evidence.js";

async function settings(page: Page, action: SettingsResourceAction): Promise<SettingsResourceValue> {
  return page.evaluate<SettingsResourceValue, string>(async serialized => {
    const action = JSON.parse(serialized) as SettingsResourceAction;
    const reply = await window.onePix.taskResources.settings({ target: { kind: "workspace" }, action });
    if (reply.kind !== "settings") throw Error(`Original settings request failed: ${JSON.stringify(reply)}`);
    return reply.value;
  }, JSON.stringify(action));
}
async function list(page: Page, resource_kind: ResourceDescriptor["ref"]["kind"]) {
  const value = await settings(page, { kind: "list", resource_kind, query: "", lifecycle: "live", ...(resource_kind === "style" ? { style_type: "preset" as const } : {}) });
  if (value.kind !== "list") throw Error("Expected current resource catalog");
  return value.page.items;
}

test("current shared sources appear on the three existing pages and protected clones stay mutable", async ({}, info) => {
  test.setTimeout(240_000);
  const profile = info.outputPath(`cleanup-${randomUUID()}`);
  const original = await launchCleanupElectron(profile);
  const app = original.application;
  try {
    const page = await app.firstWindow({ timeout: 60_000 });
    await expect.poll(() => page.evaluate(async () => { try { await window.onePix.health.get(); return true; } catch { return false; } })).toBe(true);
    await page.getByTestId("configuration-nav").getByRole("button", { name: /^(Settings|设置)$/u }).click();
    await page.getByRole("combobox", { name: /^(?:Interface language|界面语言)$/u }).selectOption("en-US");
    await expect.poll(() => page.evaluate(() => document.documentElement.lang)).toBe("en-US");
    const fields = { name: "Cleanup shared facts", summary: "Current shared source", applicability: { stages: [], tags: [], languages: [], condition: "" } };
    expect((await settings(page, { kind: "save_collection", id: "cleanup.collection", expected_revision: null, fields: { ...fields, name: "Cleanup shared facts" }, description: "Preserved authored current facts" })).kind).toBe("mutation");
    const nav = page.getByTestId("configuration-nav");
    for (const [kind, label] of [["knowledge", "Knowledge"], ["skill", "Skill library"], ["style", "Styles"]] as const) {
      await nav.getByRole("button", { name: kind === "style" ? "Assets" : label, exact: true }).click();
      if (kind === "style") await page.getByRole("tab", { name: "Styles", exact: true }).click();
      const records = await list(page, kind);
      expect(records.length).toBeGreaterThan(0);
      if (kind === "knowledge") {
        const record = records.find(record => record.ref.id === "cleanup.collection")!;
        await expect(page.getByRole("button", { name: `Select ${record.name}`, exact: true })).toBeVisible();
      }
      if (kind === "skill" || kind === "style") {
        const protectedSource = records.find(record => record.system_protected)!;
        expect(protectedSource).toBeDefined();
        if (kind === "style") {
          const assetType = page.getByLabel("Asset type", { exact: true });
          await expect(assetType).toHaveValue("all");
          await assetType.selectOption("preset");
          await expect(assetType).toHaveValue("preset");
          expect(protectedSource.style_type).toBe("preset");
        }
        const select = kind === "style" ? page.locator(".render-style-table tbody tr") : page.locator(".library-row-select");
        await select.filter({ hasText: protectedSource.name }).first().click();
        const openDetail = page.getByRole("button", { name: kind === "style" ? "Open assets" : "Open skill", exact: true });
        if (await openDetail.isVisible()) await openDetail.click();
        await expect(page.locator(".typed-resource-editor").getByLabel("Name", { exact: true })).toBeDisabled();
        const cloneId = `cleanup.${kind}`;
        await page.getByLabel("New custom ID", { exact: true }).fill(cloneId);
        await page.getByRole("button", { name: "Clone to custom", exact: true }).click();
        await expect.poll(async () => (await list(page, kind)).some(record => record.ref.id === cloneId)).toBe(true);
        const clone = (await list(page, kind)).find(record => record.ref.id === cloneId)!;
        expect(clone.system_protected).toBe(false);
        expect(clone.allowed_operations).toContain("update");
        expect((await list(page, kind)).find(record => record.ref.id === protectedSource.ref.id)?.ref).toEqual(protectedSource.ref);
        // Clone preserves the source name; the existing origin badge identifies the custom row.
        const customRow = select.filter({ hasText: clone.name }).filter({ hasText: "Human added" });
        await expect(customRow).toHaveCount(1);
        await customRow.click();
        const editedName = `Current editable ${kind}`;
        await page.locator(".typed-resource-editor").getByLabel("Name", { exact: true }).fill(editedName);
        await page.locator(".typed-resource-editor").getByRole("button", { name: "Save", exact: true }).click();
        await expect.poll(async () => (await list(page, kind)).find(record => record.ref.id === cloneId)?.name).toBe(editedName);
        const edited = (await list(page, kind)).find(record => record.ref.id === cloneId)!;
        expect(edited.ref.revision).toBe(clone.ref.revision + 1);
        expect(edited.ref.digest).not.toBe(clone.ref.digest);
        expect((await list(page, kind)).find(record => record.ref.id === protectedSource.ref.id)?.ref).toEqual(protectedSource.ref);

      }
      await page.screenshot({ path: info.outputPath(`current-${kind}-page.png`), fullPage: true });
    }
    const originalCollection = (await list(page, "knowledge")).find(record => record.ref.id === "cleanup.collection")!;
    expect((await settings(page, { kind: "save_collection", id: originalCollection.ref.id, expected_revision: originalCollection.ref.revision, fields: { ...fields, name: "Updated current facts" }, description: "Preserve the edited current source precisely." })).kind).toBe("mutation");
    const collection = (await list(page, "knowledge")).find(record => record.ref.id === "cleanup.collection")!;
    expect((await settings(page, { kind: "lifecycle", resource_kind: "knowledge", id: collection.ref.id, action: "validate", expected_revision: collection.ref.revision, expected_state_revision: collection.state_revision })).kind).toBe("mutation");
    const ready = (await list(page, "knowledge")).find(record => record.ref.id === collection.ref.id)!;
    expect(ready.status.effective_ref).toEqual(ready.ref);
    const readback = await settings(page, { kind: "read", page: { ref: ready.ref, offset: 0, limit: 65536 } });
    expect(readback.kind).toBe("read");
    if (readback.kind !== "read") throw Error("Actual knowledge source readback unavailable");
    expect(JSON.parse(readback.page.text)).toMatchObject({ description: "Preserve the edited current source precisely." });
    expect((await settings(page, { kind: "set_default", resource_kind: "knowledge", expected_revision: null, target: ready.ref })).kind).toBe("mutation");
    expect(await settings(page, { kind: "get_default", resource_kind: "knowledge" })).toMatchObject({ kind: "get_default", binding: { target: ready.ref } });
    expect(await page.evaluate(() => ["library", "renderStyles"].filter(key => key in window.onePix))).toEqual([]);
    await page.screenshot({ path: info.outputPath("current-resource-pages.png"), fullPage: true });
  } finally {
    await original.close();
    // Retain isolated profiles, original source bytes, and all cross-process receipts.
  }
});
