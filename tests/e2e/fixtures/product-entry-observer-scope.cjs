const path=require('node:path');
/** Exact original product-entry fixture output; never a product or release admission. */
exports.isOriginalProductEntryOutput=(directory,repositoryRoot,clock)=>{
 const parts=path.relative(path.join(repositoryRoot,'test-results/playwright'),directory).split(path.sep);
 if(!/^invocation-[A-Za-z0-9]{6}$/u.test(parts[0]))return false;
 // These cases verify FFmpeg while the execution lease needs heartbeats.
 // Pin the binary at installation and check its stat version on each probe.
 if(clock!==undefined)return parts.length===3&&
  parts[1]==='e2e-whole-upgrade-mixed.el-fb761-e-minute-current-form-video'&&
  /^fresh-mixed-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u.test(parts[2])&&
  Number.isSafeInteger(clock?.scenario_started_at)&&Number.isSafeInteger(clock.deadline_at)&&
  clock.deadline_at-clock.scenario_started_at===1330000;
 if(parts.length===3&&parts[1]==='e2e-whole-upgrade-resource-e397c-h-exact-full-default-source'){
  return /^fresh-resources-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u.test(parts[2]);
 }
 if(parts.length===2)return parts[1] === 'e2e-agent-planning.electro-bd4e3-nto-durable-output-controls'||
  parts[1] === 'e2e-agent-planning.electro-64a4d-when-its-actual-model-fails';
 return parts.length===3&&
  (parts[1]==='e2e-product-entry-resource-974cf--script-across-cold-restart'||
   /^e2e-product-entry-quick\.el-[a-z0-9-]{1,160}$/u.test(parts[1]))&&
  /^original-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u.test(parts[2]);
};
