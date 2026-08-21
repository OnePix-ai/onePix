import { describe, expect, it } from "vitest";

import { messageCatalogs } from "../src/renderer/src/localization/catalogs.js";
import {
  createTranslate,
  effectiveLocale,
  isLocalePreference,
  resolveSystemLocale,
} from "../src/renderer/src/localization/core.js";

describe("Renderer localization core", () => {
  it("keeps exact, frozen English and Simplified Chinese catalogs", () => {
    const englishKeys = Object.keys(messageCatalogs["en-US"]).sort();
    const chineseKeys = Object.keys(messageCatalogs["zh-CN"]).sort();

    expect(chineseKeys).toEqual(englishKeys);
    expect(englishKeys.length).toBeGreaterThan(150);
    expect(Object.isFrozen(messageCatalogs)).toBe(true);
    expect(Object.isFrozen(messageCatalogs["en-US"])).toBe(true);
    expect(Object.isFrozen(messageCatalogs["zh-CN"])).toBe(true);
  });

  it("accepts only the bounded persisted preference values", () => {
    expect(isLocalePreference("system")).toBe(true);
    expect(isLocalePreference("en-US")).toBe(true);
    expect(isLocalePreference("zh-CN")).toBe(true);
    expect(isLocalePreference("zh-TW")).toBe(false);
    expect(isLocalePreference("en")).toBe(false);
    expect(isLocalePreference({ ui_language: "zh-CN" })).toBe(false);
  });

  it("resolves Chinese language tags and otherwise falls back to English", () => {
    expect(resolveSystemLocale(["zh-Hans-CN", "en-US"])).toBe("zh-CN");
    expect(resolveSystemLocale(["ZH_cn"])).toBe("zh-CN");
    expect(resolveSystemLocale(["fr-FR", "ja-JP"])).toBe("en-US");
    expect(resolveSystemLocale([])).toBe("en-US");

    expect(effectiveLocale("system", ["zh-Hans-CN"])).toBe("zh-CN");
    expect(effectiveLocale("en-US", ["zh-Hans-CN"])).toBe("en-US");
    expect(effectiveLocale("zh-CN", ["en-US"])).toBe("zh-CN");
  });

  it("interpolates plain text and preserves missing value tokens", () => {
    const chinese = createTranslate("zh-CN");
    const english = createTranslate("en-US");
    expect(english("workspace.newTask.similarTitle", { title: "Campaign" }))
      .toBe("Campaign · New task");
    expect(chinese("workspace.newTask.similarTitle", { title: "活动" }))
      .toBe("活动 · 新任务");

    expect(chinese("history.page", { page: 3, pages: 8 })).toBe(
      "第 3 / 8 页",
    );
    expect(english("history.page", { page: 3, pages: 8 })).toBe(
      "Page 3 of 8",
    );
    expect(english("history.page", { page: 3 })).toBe(
      "Page 3 of {pages}",
    );
    expect(english("history.itemCount", { count: "<b>2</b>" })).toBe(
      "<b>2</b> items",
    );
  });
});
