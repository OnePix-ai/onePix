import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdir,readFile,readdir,writeFile} from 'node:fs/promises';
import {resolve,join} from 'node:path';
const base=resolve('.superpowers/sdd/2026-09-07-creation-resource-integration/creation-quality/observer-controls');
const observer=resolve('tests/support/creation-quality-process-observer.cjs');
async function run(name,code,nativeLimit){
 const root=join(base,`${name}-${process.pid}-${Date.now()}`);await mkdir(root,{recursive:true});const config=join(root,'config.json');
 await writeFile(config,JSON.stringify({root,deadline_at:Date.now()+30000,limits:{native:nativeLimit,render:1,controlled:1,bytes:8*1024*1024}}));
 const child=spawn(process.execPath,['--require',observer,'-e',code],{env:{...process.env,ONEPIX_QUALITY_OBSERVER_CONFIG:config},stdio:['ignore','pipe','pipe']});let stdout='',stderr='';child.stdout.on('data',b=>stdout+=b);child.stderr.on('data',b=>stderr+=b);
 const result=await new Promise((res,rej)=>{child.once('error',rej);child.once('close',(exit,signal)=>res({exit,signal}));});await writeFile(join(root,'owner-original.json'),JSON.stringify({pid:child.pid,result,stdout,stderr}));
 const rows=[];for(const file of await readdir(root))if(file.endsWith('.jsonl'))rows.push(...(await readFile(join(root,file),'utf8')).trim().split('\n').filter(Boolean).map(JSON.parse));return {root,rows,result,stderr};
}
test('preserves original execFile callback/promisify child and real Worker exit with observer installed before imports',async()=>{
 const h=await run('handles',`(async()=>{const {promisify}=require('node:util'),cp=require('node:child_process'),{Worker}=require('node:worker_threads'),o=globalThis[Symbol.for('onepix.quality.observer')];const p=promisify(cp.execFile)(process.execPath,['-e','process.stdout.write("bytes")']);if(!p.child)throw Error('child missing');if((await p).stdout!=='bytes')throw Error('stdout changed');await new Promise((res,rej)=>{const w=new Worker('if(!globalThis[Symbol.for("onepix.quality.observer")])throw Error("missing worker observer")',{eval:true});w.once('error',rej);w.once('exit',res);});await o.join();o.finish();})().catch(e=>{console.error(e);process.exitCode=1;});`,4);
 assert.equal(h.result.exit,0,h.stderr);assert.equal(h.rows.filter(r=>r.event==='launch'&&r.kind==='execFile').length,1);assert.equal(h.rows.filter(r=>r.event==='close'&&r.kind==='execFile').length,1);assert.equal(h.rows.filter(r=>r.event==='exit'&&r.kind==='worker').length,1);assert.ok(h.rows.some(r=>r.event==='observer-ready'&&r.thread_id>0));assert.ok(h.rows.find(r=>r.event==='launch'&&r.kind==='execFile').executable.sha256);
});
test('reserves the finite shared count before effect and propagates a literal bound failure',async()=>{
 const h=await run('bound',`(async()=>{const cp=require('node:child_process'),o=globalThis[Symbol.for('onepix.quality.observer')];try{cp.spawn(process.execPath,['-e','throw Error("must not launch")']);throw Error('missing refusal');}catch(e){if(!String(e).includes('quality_native_limit'))throw e;}await o.join();o.finish();})().catch(e=>{console.error(e);process.exitCode=1;});`,0);
 assert.equal(h.result.exit,0,h.stderr);assert.equal(h.rows.filter(r=>r.event==='launch').length,0);assert.equal(JSON.parse(await readFile(join(h.root,'abort.json'),'utf8')).reason,'quality_native_limit');
});

test('a cap abort reaches the owning signal while the original child close and business promise are joined',async()=>{
 const h=await run('abort-join',`(async()=>{const cp=require('node:child_process'),o=globalThis[Symbol.for('onepix.quality.observer')],child=cp.spawn(process.execPath,['-e','setInterval(()=>{},1000)']);const close=new Promise(resolve=>child.once('close',resolve));o.signal.addEventListener('abort',()=>child.kill('SIGTERM'),{once:true});o.reserve('controlled');try{o.reserve('controlled');}catch(e){if(!String(e).includes('quality_controlled_limit'))throw e;}await o.trackPromise('owner-cancellation',close);await o.join();o.finish();})().catch(e=>{console.error(e);process.exitCode=1;});`,2);
 assert.equal(h.result.exit,0,h.stderr);assert.equal(h.rows.filter(r=>r.event==='close').length,1);assert.ok(h.rows.some(r=>r.event==='promise-fulfilled'&&r.label==='owner-cancellation'));assert.ok(h.rows.some(r=>r.event==='originals-joined'&&r.live.length===0));
});
test('join keeps original unref child callbacks observable until close without replacing terminal evidence',async()=>{
 const h=await run('unref-join',`(async()=>{const cp=require('node:child_process'),o=globalThis[Symbol.for('onepix.quality.observer')],child=cp.spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});const closed=new Promise(resolve=>child.once('close',resolve));child.unref();child.kill('SIGTERM');const joined=o.join();const held=process.getActiveResourcesInfo().includes('Timeout');if(!held){child.ref();o.record({event:'control-restored-ref-for-red-drain'});}await closed;await joined;o.finish();if(!held)throw Error('join must hold a bounded referenced timer while receiving original close');})().catch(e=>{console.error(e);process.exitCode=1;});`,2);
 assert.equal(h.result.exit,0,h.stderr);assert.equal(h.rows.filter(r=>r.event==='close').length,1);assert.ok(h.rows.some(r=>r.event==='originals-joined'&&r.live.length===0));
});
