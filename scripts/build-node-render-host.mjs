import {build} from 'esbuild';
import {mkdir,writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
const root=fileURLToPath(new URL('../',import.meta.url));
const outdir=fileURLToPath(new URL('../packages/node-engine/dist/render-host/',import.meta.url));
await mkdir(outdir,{recursive:true});
await build({absWorkingDir:root,entryPoints:['packages/node-engine/src/render-host/host.ts'],outdir,bundle:true,platform:'browser',format:'esm',target:'chrome149',sourcemap:false,metafile:false});
await writeFile(new URL('../packages/node-engine/dist/render-host/index.html',import.meta.url),`<!doctype html><html lang="en"><head><meta charset="UTF-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src https://onepix-render.invalid/host.js; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self'; media-src 'self'; font-src 'self'; worker-src 'none'; child-src 'none'; frame-src 'none'; object-src 'none'; form-action 'none'; base-uri 'self'"><meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no"><base href="https://onepix-render.invalid/"><title>onePix Render Host</title><link rel="stylesheet" href="./host.css"><script type="module" src="./host.js"></script></head><body><div id="onepix-render-root"></div></body></html>`);
