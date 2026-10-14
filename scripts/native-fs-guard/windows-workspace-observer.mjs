import cp from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { appendFileSync } from 'node:fs';
import { promisify } from 'node:util';
const path=process.env.ONEPIX_WINDOWS_NATIVE_TRIAL_TRACE;
if(!path)throw Error('observer_path_required');
const active=new Map();let sequence=0,native=0,stopping=false;const originalExit=process.exit.bind(process);
const record=value=>appendFileSync(path,JSON.stringify({at:new Date().toISOString(),pid:process.pid,...value})+'\n');
const assertLaunch=command=>{if(stopping)throw Error('trial_effect_deadline');if(String(command).includes('onepix-fs-guard')&&++native>6000)throw Error('native_launch_limit');};
const observe=(child,command,args)=>{
 if(active.has(child))return child;
 const id=++sequence;let settle;const done=new Promise(resolve=>{settle=resolve;});active.set(child,done);
 record({event:'spawn',id,child:child.pid,command,args});
 if(String(command).includes('Electron.app')){let captured=0;for(const stream of ['stdout','stderr'])child[stream]?.on('data',chunk=>{if(captured<65536){captured+=chunk.length;record({event:'electron-early-stdio',id,stream,text:chunk.toString('utf8').slice(0,65536)});}});}
 child.once('error',error=>record({event:'error',id,code:error.code}));
 child.once('exit',(code,signal)=>record({event:'exit',id,code,signal}));
 child.once('close',(code,signal)=>{record({event:'close',id,code,signal});active.delete(child);settle();});return child;
};
const spawn=cp.spawn;cp.spawn=function(command,args,options){assertLaunch(command);return observe(spawn.call(this,command,args,options),command,args);};
const execFile=cp.execFile;cp.execFile=function(...args){assertLaunch(args[0]);return observe(execFile.apply(this,args),args[0],args[1]);};
const descriptor=Object.getOwnPropertyDescriptor(execFile,promisify.custom);
Object.defineProperty(cp.execFile,promisify.custom,{...descriptor,value:function(...args){assertLaunch(args[0]);const result=descriptor.value.apply(this,args);observe(result.child,args[0],args[1]);return result;}});
const fork=cp.fork;cp.fork=function(...args){assertLaunch(args[0]);return observe(fork.apply(this,args),args[0],args[1]);};syncBuiltinESMExports();
globalThis.__onepixWindowsAbort=()=>{stopping=true;for(const child of active.keys())record({event:'deadline-signal',child:child.pid,signal:'SIGKILL',sent:child.kill('SIGKILL')});};
globalThis.__onepixWindowsDrain=async()=>{while(active.size){for(const child of active.keys()){child.ref();child.stdout?.ref?.();child.stderr?.ref?.();}await Promise.all(active.values());}};
process.on('exit',code=>record({event:'process-exit',code,open_children:[...active.keys()].map(c=>c.pid),native}));record({event:'observer-start'});

// This is test-only deadline handling. Once signalled, no new effect can launch.
// Other framework handlers may call process.exit; defer that call only while the
// original handles are settling. A hard cleanup expiry is explicitly UNKNOWN.
const beforeExit=process.exit;process.exit=function(code){if(stopping){process.exitCode=code??143;return;}return beforeExit.call(process,code);};
function requestStop(reason){
 if(stopping)return;stopping=true;process.exitCode=143;record({event:'deadline-cancel-originals',reason,children:[...active.keys()].map(c=>c.pid)});
 process.on('unhandledRejection',error=>record({event:'shutdown-rejection',error:String(error)}));
 for(const child of active.keys()){if(child.connected&&typeof child.send==='function'){try{child.send({onepix_trial_control:'stop-originals-v1'});record({event:'deadline-ipc',child:child.pid,sent:true});}catch(error){record({event:'deadline-ipc',child:child.pid,sent:false,error:String(error)});record({event:'deadline-signal',child:child.pid,signal:'SIGTERM',sent:child.kill('SIGTERM')});}}else record({event:'deadline-signal',child:child.pid,signal:'SIGTERM',sent:child.kill('SIGTERM')});}
 const kill=setTimeout(()=>{for(const child of active.keys())record({event:'deadline-signal',child:child.pid,signal:'SIGKILL',sent:child.kill('SIGKILL')});},2000);
 const expire=setTimeout(()=>{record({event:'cleanup-unknown',open_children:[...active.keys()].map(c=>c.pid)});originalExit(143);},8000);
 void globalThis.__onepixWindowsDrain().then(()=>{clearTimeout(kill);clearTimeout(expire);record({event:'deadline-originals-closed'});originalExit(143);},error=>{record({event:'cleanup-unknown',error:String(error)});originalExit(143);});
 }
process.prependListener('SIGTERM',()=>requestStop('SIGTERM'));
// Windows TerminateProcess does not deliver a cooperative JS SIGTERM handler.
// Node workers use their original IPC channel; only this test control message is intercepted.
const originalEmit=process.emit;process.emit=function(event,...args){if(event==='message'&&args[0]?.onepix_trial_control==='stop-originals-v1'){requestStop('parent-ipc');return true;}return originalEmit.call(this,event,...args);};
if(process.connected){
 const controlListener=()=>{};
 process.on('message',controlListener);process.channel?.unref();
 // The observer alone must not keep a finished worker alive. A real framework
 // listener must retain Node's normal IPC liveness even though ours came first.
 process.on('newListener',event=>{if(event==='message')process.channel?.ref();});
 process.on('removeListener',event=>{if(event==='message'&&process.listeners('message').every(listener=>listener===controlListener))process.channel?.unref();});
}
