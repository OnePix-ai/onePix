const path=require('node:path');
/** Exact original product-entry fixture output; never a product or release admission. */
exports.isOriginalProductEntryOutput=(directory,repositoryRoot)=>{
 const parts=path.relative(path.join(repositoryRoot,'test-results/playwright'),directory).split(path.sep);
 if(!/^invocation-[A-Za-z0-9]{6}$/u.test(parts[0]))return false;
 if(parts.length===2)return parts[1] === 'e2e-agent-planning.electro-bd4e3-nto-durable-output-controls';
 return parts.length===3&&
  (parts[1]==='e2e-product-entry-resource-974cf--script-across-cold-restart'||
   /^e2e-product-entry-quick\.el-[a-z0-9-]{1,160}$/u.test(parts[1]))&&
  /^original-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u.test(parts[2]);
};
