const {app,ipcMain,utilityProcess}=require('electron');
const {appendJsonl}=require('./product-entry-jsonl.cjs');
const {resolve}=require('node:path');
const observer=require('./product-entry-observer.cjs').installProductEntryObserver(process.env.ONEPIX_PRODUCT_ENTRY_IPC);
observer.installUtility(utilityProcess);
const handle=ipcMain.handle.bind(ipcMain);let sequence=0;
ipcMain.handle=(channel,listener)=>handle(channel,async(event,request)=>{
 const tracked=channel==='provider:model-refresh'||channel==='provider:model-capability-probe'||channel.startsWith('task-session:')||channel==='task:start'||channel==='task:prepare'||channel.startsWith('history:')||channel.startsWith('resource:')||channel.startsWith('workspace-grant:')||channel.startsWith('project-file:')||channel.startsWith('project:');
 const id=sequence++,log=process.env.ONEPIX_PRODUCT_ENTRY_IPC;
 if(tracked&&log)appendJsonl(log,{event:'request',id,channel,request,at:Date.now()});
 try{const response=await listener(event,request);if(tracked&&log)appendJsonl(log,{event:'response',id,channel,response,at:Date.now()});return response;}
 catch(error){if(tracked&&log)appendJsonl(log,{event:'rejected',id,channel,error:String(error),at:Date.now()});throw error;}
});
if(process.env.ONEPIX_PRODUCT_ENTRY_RESEARCH_ORIGIN){if(app.isPackaged||process.env.ONEPIX_E2E_TEST_MODE!=='1')throw Error('fixture_research_network_forbidden');require('./product-entry-research-network.cjs').install(process.env.ONEPIX_PRODUCT_ENTRY_RESEARCH_ORIGIN,process.env.ONEPIX_PRODUCT_ENTRY_IPC+'.research-network.jsonl');}
require('./onepix-home-electron-main.cjs');
