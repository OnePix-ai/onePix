import type { OnePixApi } from "./api.js";

declare global {
  interface Window {
    readonly onePix: OnePixApi;
  }
}

export {};
