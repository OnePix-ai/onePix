// Invoked inside the outer trial Job; the nested owned Job must cancel the
// original descendant even after its direct parent exits while retaining pipes.
import {runOriginalProcess,drainOriginalProcesses} from './windows-workspace-process.mjs';
import {mkdir,readFile,writeFile} from 'node:fs/promises';import {join} from 'node:path';import {tmpdir} from 'node:os';
const [executor]=process.argv.slice(2),root=join(tmpdir(),'original-job-causal');await mkdir(root);
const trace=join(root,'descendant.jsonl'),jobReceipt=join(root,'job.json'),config=join(root,'config.json');
const descendant=`require('node:fs').appendFileSync(${JSON.stringify(trace)},JSON.stringify({event:'ready',pid:process.pid,parent:process.ppid})+'\\n');process.stdout.write('original descendant retains output\\n');process.send('ready');setInterval(()=>{},1000);`;
// Node v24.21.0 libuv skips its kill-on-parent-exit Job for detached children;
// it does not request CREATE_BREAKAWAY_FROM_JOB. The enclosing owned Job remains.
const script=`const child=require('node:child_process').spawn(process.execPath,['-e',${JSON.stringify(descendant)}],{detached:true,stdio:['ignore',process.stdout,process.stderr,'ipc']});child.once('message',message=>{if(message==='ready')process.exit(0);});`;
await writeFile(config,JSON.stringify({command:process.execPath,args:['-e',script],cwd:process.cwd(),work_ms:1500,cleanup_ms:8000,receipt:jobReceipt})+'\n',{flag:'wx'});
try{
 const original=await runOriginalProcess({command:executor,args:[config],cwd:process.cwd(),env:{...process.env,NODE_OPTIONS:''},workMs:3000,cleanupMs:10000,prefix:join(root,'executor')});
 const job=JSON.parse(await readFile(jobReceipt,'utf8')),descendantTrace=await readFile(trace,'utf8');
 await writeFile(join(root,'result.json'),JSON.stringify({original,job,descendantTrace})+'\n',{flag:'wx'});
 const ready=descendantTrace.trim().split('\n').map(JSON.parse),survivor=job.survivor_after_original_exit;
 const cancellations=job.signals.filter(signal=>signal.action==='TerminateJobObject'),cancellation=cancellations[0],before=cancellation?.before_termination;
 const open=pipe=>pipe?.eof===false&&pipe.close===false&&pipe.error===null;
 const closed=pipe=>pipe?.eof===true&&pipe.close===true&&pipe.error===null;
 const drained=pipe=>pipe?.end===true&&pipe.close===true;
 if(original.unknown!==false||original.error!==null||original.timedOut!==false||original.overflow!==false||original.exit?.code!==1||original.exit.signal!==null||original.close?.code!==1||original.close.signal!==null||!drained(original.pipes.stdout)||!drained(original.pipes.stderr)||
    job.assigned_before_resume!==true||job.atomic_job_assignment!=="PROC_THREAD_ATTRIBUTE_JOB_LIST"||job.kill_on_job_close!==true||job.breakaway!==false||job.job_zero_observed!==true||job.unknown!==false||job.error!==null||job.timed_out!==true||job.original_exit_observed!==true||job.original_exit_code!==0||!closed(job.stdout)||!closed(job.stderr)||
    ready.length!==1||ready[0].event!=='ready'||ready[0].parent!==job.target_pid||!Number.isSafeInteger(ready[0].pid)||ready[0].pid<=0||ready[0].pid===job.target_pid||
    survivor?.original_exit_code!==0||survivor.active_processes!==1||!Number.isSafeInteger(survivor.elapsed_ms)||survivor.elapsed_ms<0||survivor.elapsed_ms>=1500||!open(survivor.stdout)||!open(survivor.stderr)||
    cancellations.length!==1||cancellation.sent!==true||before?.original_exit_observed!==true||before.original_exit_code!==0||before.active_processes!==1||!Number.isSafeInteger(before.elapsed_ms)||before.elapsed_ms<1500||before.elapsed_ms<=survivor.elapsed_ms||!open(before.stdout)||!open(before.stderr))throw Error('actual original Job descendant cancellation not established');
}finally{const cleanup=await drainOriginalProcesses(0);if(cleanup.missing.length)throw Error('original executor close missing');}
