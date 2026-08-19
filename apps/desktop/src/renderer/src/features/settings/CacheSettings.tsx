import { useCallback, useEffect, useState } from "react";

import type { OnePixApi } from "../../../../preload/api.js";
import { useI18n } from "../../localization/LocaleProvider.js";

interface CacheSettingsProps {
  readonly storage: OnePixApi["storage"];
}

export function CacheSettings({ storage }: CacheSettingsProps): React.JSX.Element {
  const { t } = useI18n();
  const [status, setStatus] = useState<{ bytes: number; entries: number }>();
  const [state, setState] = useState<"clearing" | "error" | "loading" | "ready">("loading");

  const load = useCallback(async () => {
    setState("loading");
    try {
      setStatus(await storage.cacheStatus());
      setState("ready");
    } catch {
      setStatus(undefined);
      setState("error");
    }
  }, [storage]);

  useEffect(() => {
    void load();
  }, [load]);

  const clear = async (): Promise<void> => {
    setState("clearing");
    try {
      await storage.clearCache();
      await load();
    } catch {
      setState("error");
    }
  };

  return (
    <section aria-labelledby="cache-settings-heading" className="settings-card">
      <div>
        <h3 id="cache-settings-heading">{t("settings.cache.heading")}</h3>
        <p>{state === "error"
          ? t("settings.cache.error")
          : status === undefined
          ? t("settings.cache.loading")
          : t("settings.cache.usage", {
              entries: String(status.entries),
              size: formatBytes(status.bytes),
            })}</p>
      </div>
      <button
        disabled={state === "clearing" || state === "loading"}
        onClick={() => void clear()}
        type="button"
      >
        {state === "clearing" ? t("settings.cache.clearing") : t("settings.cache.clear")}
      </button>
    </section>
  );
}

function formatBytes(bytes: number): string {
  if (bytes < 1_024) return `${bytes} B`;
  if (bytes < 1_048_576) return `${(bytes / 1_024).toFixed(1)} KB`;
  if (bytes < 1_073_741_824) return `${(bytes / 1_048_576).toFixed(1)} MB`;
  return `${(bytes / 1_073_741_824).toFixed(1)} GB`;
}
