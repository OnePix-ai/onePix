// Invoked inside the outer trial Job; the nested owned Job must cancel the
// original descendant even after its direct parent exits while retaining pipes.
import {runOriginalProcess,drainOriginalProcesses} from './windows-workspace-process.mjs';
import {mkdir,readFile,writeFile} from 'node:fs/promises';import {join} from 'node:path';import {tmpdir} from 'node:os';
const [executor]=process.argv.slice(2),root=join(tmpdir(),'original-job-causal');await mkdir(root);
const trace=join(root,'descendant.jsonl'),jobReceipt=join(root,'job.json'),config=join(root,'config.json');
const descendant=`require('node:fs').appendFileSync(${JSON.stringify(trace)},JSON.stringify({event:'ready',pid:process.pid,parent:process.ppid})+'\\n');process.stdout.write('original descendant retains output\\n');process.send('ready');setInterval(()=>{},1000);`;
const script=`const child=require('node:child_process').spawn(process.execPath,['-e',${JSON.stringify(descendant)}],{stdio:['ignore',process.stdout,process.stderr,'ipc']});child.once('message',()=>process.exit(0));`;
await writeFile(config,JSON.stringify({command:process.execPath,args:['-e',script],cwd:process.cwd(),work_ms:1500,cleanup_ms:8000,receipt:jobReceipt})+'\n',{flag:'wx'});
try{
 const original=await runOriginalProcess({command:executor,args:[config],cwd:process.cwd(),env:{...process.env,NODE_OPTIONS:''},workMs:3000,cleanupMs:10000,prefix:join(root,'executor')});
 const job=JSON.parse(await readFile(jobReceipt,'utf8')),descendantTrace=await readFile(trace,'utf8');
 await writeFile(join(root,'result.json'),JSON.stringify({original,job,descendantTrace})+'\n',{flag:'wx'});
 if(original.unknown||original.close?.code!==1||!job.assigned_before_resume||job.atomic_job_assignment!=="PROC_THREAD_ATTRIBUTE_JOB_LIST"||!job.job_zero_observed||job.unknown||!job.timed_out||job.original_exit_code!==0||!job.stdout.eof||!job.stderr.eof||!descendantTrace.includes('ready'))throw Error('actual original Job descendant cancellation not established');
}finally{const cleanup=await drainOriginalProcesses(0);if(cleanup.missing.length)throw Error('original executor close missing');}
