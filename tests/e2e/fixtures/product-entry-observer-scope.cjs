const path=require('node:path');
/** Exact original product-entry fixture output; never a product or release admission. */
exports.isOriginalProductEntryOutput=(directory,repositoryRoot)=>{
 const parts=path.relative(path.join(repositoryRoot,'test-results/playwright'),directory).split(path.sep);
 return parts.length===3&&/^invocation-[A-Za-z0-9]{6}$/u.test(parts[0])&&
  /^e2e-product-entry-quick\.el-[a-z0-9-]{1,160}$/u.test(parts[1])&&
  /^original-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u.test(parts[2]);
};
