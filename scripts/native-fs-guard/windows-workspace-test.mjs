import {createVitest} from 'vitest/node';
import {stop} from 'esbuild';
const [pattern,...files]=process.argv.slice(2);
const runner=await createVitest('test',{run:true,watch:false,pool:'forks',maxWorkers:1,testNamePattern:pattern});
try{await runner.start(files);const failed=runner.state.getCountOfFailedTests(),unhandled=runner.state.getUnhandledErrors().length;console.log(JSON.stringify({event:'test-settled',failed,unhandled}));if(failed||unhandled)process.exitCode=1;}
finally{await runner.close();console.log(JSON.stringify({event:'test-runner-close'}));await stop();await globalThis.__onepixWindowsDrain?.();console.log(JSON.stringify({event:'observed-children-drained'}));}
