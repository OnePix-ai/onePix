import {createRequire} from 'node:module';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {resolve,join,dirname} from 'node:path';
import {pathToFileURL} from 'node:url';
const require=createRequire(import.meta.url);
export async function buildQualityUi(esbuild,out){
 const desktop=createRequire(resolve('apps/desktop/package.json'));
 await mkdir(out,{recursive:true});
 const result=await esbuild.build({bundle:true,entryPoints:[resolve('tests/visual/fixtures/creation-quality-ui.tsx')],platform:'browser',format:'esm',target:'chrome140',outfile:join(out,'ui.js'),metafile:true,logLevel:'silent',alias:{react:dirname(desktop.resolve('react/package.json')),'react-dom':dirname(desktop.resolve('react-dom/package.json'))}});
 const source=await readFile('tests/visual/fixtures/creation-quality-ui.html','utf8');
 if(source.split('./creation-quality-ui.tsx').length!==2)throw Error('UI entry must match exactly');
 await writeFile(join(out,'creation-quality-ui.html'),source.replace('./creation-quality-ui.tsx','./ui.js').replace('</head>','<link rel="stylesheet" href="./ui.css"></head>'));
 await writeFile(join(out,'metafile.json'),JSON.stringify(result.metafile,null,2));return result;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 const root=resolve('.superpowers/sdd/2026-09-07-creation-resource-integration/creation-quality',`ui-build-${Date.now()}-${process.pid}`);await mkdir(root);const config=join(root,'observer-config.json');await writeFile(config,JSON.stringify({root,deadline_at:Date.now()+60000,limits:{native:8,render:0,controlled:0,bytes:64*1024*1024}}));process.env.ONEPIX_QUALITY_OBSERVER_CONFIG=config;
 const observer=require(resolve('tests/support/creation-quality-process-observer.cjs')).install(config);let esbuild;
 try{esbuild=await import('esbuild');await observer.trackPromise('build:current-ui',buildQualityUi(esbuild,join(root,'current-ui')));console.log(JSON.stringify({root,status:'built'}));}finally{if(esbuild)await esbuild.stop();await observer.join();observer.finish();}
}
