import type { OnePixApi } from "../../../../preload/api.js";

type DirectStart = OnePixApi["task"]["start"];
type BatchStart = OnePixApi["batch"]["start"];

export type WorkspaceScopedOnePixApi = Omit<OnePixApi, "batch" | "task"> & {
  readonly batch: Omit<OnePixApi["batch"], "start"> & {
    start(
      input: Parameters<BatchStart>[0],
    ): ReturnType<BatchStart>;
  };
  readonly task: Omit<OnePixApi["task"], "start"> & {
    start(
      taskId: Parameters<DirectStart>[0],
      input: Parameters<DirectStart>[1],
    ): ReturnType<DirectStart>;
  };
};
