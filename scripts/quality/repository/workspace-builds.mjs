import { isDeepStrictEqual } from "node:util";
import { parse } from "yaml";

// A clean pnpm install needs explicit decisions for dependency build scripts.
// Voice uses Sherpa's prebuilt addon and does not need a terminal or FFI build.
const reviewed = Object.freeze({
  "@deepseek-ai/dsh-subprocess-local": false,
  electron: true,
  "electron-winstaller": true,
  esbuild: true,
  koffi: false,
  "node-pty": false,
});

export function assertWorkspaceAllowBuilds(source, owner) {
  const workspace = parse(source);
  if (!isDeepStrictEqual(workspace?.allowBuilds, reviewed)) {
    throw new Error(`${owner} workspace allowBuilds changed`);
  }
}
