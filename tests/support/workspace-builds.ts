// Keep the expected policy independent of both pnpm and the production scanners.
export const reviewedBuildScripts = Object.freeze({
  "@deepseek-ai/dsh-subprocess-local": false,
  electron: true,
  "electron-winstaller": true,
  esbuild: true,
  koffi: false,
  "node-pty": false,
});
