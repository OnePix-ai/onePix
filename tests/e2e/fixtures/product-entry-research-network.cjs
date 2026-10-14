const dns=require('node:dns/promises');
const {syncBuiltinESMExports}=require('node:module');
const {appendFileSync}=require('node:fs');
const host='entry-source.onepix.test';
/** Substitute only external DNS/HTTPS transport; retain the real research browser and policy owners. */
module.exports.install=function(origin,log){
 const local=new URL(origin);
 if(local.protocol!=='http:'||local.hostname!=='127.0.0.1'||!local.port||local.username||local.password||local.pathname!=='/'||local.search||local.hash)throw Error('Exact controlled loopback origin required');
 const record=value=>appendFileSync(log,JSON.stringify({at:new Date().toISOString(),...value})+'\n');
 const original=dns.lookup;
 dns.lookup=async function(name,options){
  if(name!==host)throw Error('Research fixture forbids external DNS fallback');
  record({event:'dns-substitution',host,address:'93.184.216.34'});
  return options?.all?[{address:'93.184.216.34',family:4}]:{address:'93.184.216.34',family:4};
 };
 syncBuiltinESMExports();
 record({event:'research-transport-installed',host,origin:local.origin,public_network_or_tls_proven:false});
 return {restore(){dns.lookup=original;syncBuiltinESMExports();}};
};
