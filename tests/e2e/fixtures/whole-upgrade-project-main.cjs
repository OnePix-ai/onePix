const {dialog}=require('electron');const {lstatSync,realpathSync}=require('node:fs');const {resolve,relative,isAbsolute}=require('node:path');
const root=process.env.ONEPIX_WHOLE_UPGRADE_PROJECT,owned=resolve('test-results/playwright');
if(process.env.ONEPIX_E2E_TEST_MODE!=='1'||!root||!isAbsolute(root)||relative(owned,root).startsWith('..')||root===owned||lstatSync(root).isSymbolicLink()||!lstatSync(root).isDirectory()||realpathSync(root)!==root)throw Error('Fresh owned actual project folder required');
const original=dialog.showOpenDialog.bind(dialog);
dialog.showOpenDialog=(...args)=>{const options=args.at(-1);if(options?.properties?.includes('openDirectory'))return Promise.resolve({canceled:false,filePaths:[root]});return original(...args);};
require('./product-entry-electron-main.cjs');
