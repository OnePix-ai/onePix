import {spawn} from 'node:child_process';
import {appendFileSync} from 'node:fs';
import {writeFile} from 'node:fs/promises';
const active=new Map();
export async function runOriginalProcess({command,args,cwd,env,workMs,cleanupMs,prefix}){
 if(!Number.isSafeInteger(workMs)||workMs<1||workMs>600000||!Number.isSafeInteger(cleanupMs)||cleanupMs<1||cleanupMs>10000)throw Error('invalid original deadline');
 const record=value=>appendFileSync(prefix+'.events.jsonl',JSON.stringify({at:new Date().toISOString(),...value})+'\n');
 const child=spawn(command,args,{cwd,env,stdio:['pipe','pipe','pipe'],shell:false,windowsHide:true});let stdout='',stderr='',exit=null,close=null,error=null,bytes=0,timedOut=false,overflow=false;
 const pipes={stdout:{end:false,close:false},stderr:{end:false,close:false}};let closeDone;const actualClose=new Promise(resolve=>closeDone=resolve);active.set(child,actualClose);
 record({event:'spawn',pid:child.pid,command,args});
 const cancel=reason=>{record({event:'cancel-original',reason,pid:child.pid});if(!child.stdin.destroyed){child.stdin.write('stop\n',failure=>{if(failure)record({event:'cancel-input-error',message:String(failure)});});}};
 child.stdin.on('error',cause=>record({event:'stdin-error',message:String(cause)}));
 for(const stream of ['stdout','stderr']){child[stream].on('data',chunk=>{bytes+=chunk.length;if(bytes>16777216){if(!overflow)cancel('output-limit');overflow=true;return;}if(stream==='stdout')stdout+=chunk;else stderr+=chunk;});child[stream].once('end',()=>{pipes[stream].end=true;record({event:'pipe-end',stream});});child[stream].once('close',()=>{pipes[stream].close=true;record({event:'pipe-close',stream});});child[stream].once('error',cause=>record({event:'pipe-error',stream,error:String(cause)}));}
 child.once('error',cause=>{error={code:cause.code,message:cause.message};record({event:'error',...error});});
 child.once('exit',(code,signal)=>{exit={code,signal,at:new Date().toISOString()};record({event:'exit',...exit});});
 child.once('close',(code,signal)=>{close={code,signal,at:new Date().toISOString()};record({event:'close',...close});active.delete(child);closeDone();});
 const timer=setTimeout(()=>{timedOut=true;cancel('work-deadline');},workMs);
 let terminalTimer;const terminal=new Promise(resolve=>{terminalTimer=setTimeout(()=>{timedOut=true;record({event:'forced-original-executor-stop',signal:'SIGKILL',sent:child.kill('SIGKILL')});resolve();},workMs+cleanupMs);});
 await Promise.race([actualClose,terminal]);
 // This independent terminal path runs even when inherited output prevents close.
 // Late observations are appended to events, never used to rewrite this receipt.
 const receipt={pid:child.pid,exit,close,error,timedOut,overflow,bytes,pipes:structuredClone(pipes),unknown:close===null,cleanup_grace_ms:cleanupMs};
 await writeFile(prefix+'.close.json',JSON.stringify(receipt,null,2)+'\n',{flag:'wx'});await writeFile(prefix+'.stdout.log',stdout,{flag:'wx'});await writeFile(prefix+'.stderr.log',stderr,{flag:'wx'});
 if(close){clearTimeout(timer);clearTimeout(terminalTimer);}else{clearTimeout(timer);record({event:'terminal-with-original-close-missing'});}
 return receipt;
}
export async function drainOriginalProcesses(milliseconds=10000){
 const pending=[...active];if(!pending.length)return {missing:[]};
 for(const [child] of pending)child.kill('SIGKILL');
 let timer;await Promise.race([Promise.all(pending.map(([,closed])=>closed)),new Promise(resolve=>{timer=setTimeout(resolve,milliseconds);})]);clearTimeout(timer);
 return {missing:[...active.keys()].map(child=>child.pid)};
}
