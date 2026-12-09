import { createAtomicFileAdapter } from "./atomic-file-adapter.js";

/** Check current user consent immediately before sharing a local video with the third-party host. */
export async function readTemporaryVideoHostingEnabled(configRoot: string): Promise<boolean> {
  try {
    const bytes = await createAtomicFileAdapter(configRoot, "settings.json").readAtomic();
    if (!bytes) return false;
    const settings: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    return typeof settings === "object" && settings !== null && Object.hasOwn(settings, "beacon_enabled") &&
      Reflect.get(settings, "beacon_enabled") === true;
  } catch {
    return false;
  }
}
