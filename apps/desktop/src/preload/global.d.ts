import type { OnePixApi } from "./api.js";

declare global {
  interface Window {
    onePix: OnePixApi;
  }
}

export {};
