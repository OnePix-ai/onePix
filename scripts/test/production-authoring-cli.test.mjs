import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
const run=promisify(execFile),root=fileURLToPath(new URL('../../',import.meta.url)),entry=new URL('../../packages/agent-planning/src/execution-request.ts',import.meta.url).href;
test('current production contracts load in the actual skill compiler Node runtime under existing schema bounds',async()=>{
 const code=`import {agentExecutionRequestInputJsonSchema as schema} from ${JSON.stringify(entry)};let nodes=0;function count(value){nodes++;if(Array.isArray(value))value.forEach(count);else if(value&&typeof value==='object')Object.values(value).forEach(count);}count(schema);process.stdout.write(JSON.stringify({definitions:Object.keys(schema.$defs??{}).length,nodes,bytes:Buffer.byteLength(JSON.stringify(schema))})+'\\n');`;
 const {stdout}=await run(process.execPath,['--import','./scripts/register-typescript-relative-loader.mjs','--input-type=module','-e',code],{cwd:root,maxBuffer:16*1024*1024});
 const stats=JSON.parse(stdout.trim().split('\n').at(-1));assert.ok(stats.definitions>0&&stats.definitions<=256);assert.ok(stats.nodes<=8192);assert.ok(stats.bytes<=256*1024);
});
