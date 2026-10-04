// Runs only as an original target inside the test executor's Job Object.
import {buildNativeFsGuard} from './build.mjs';
import {createHash} from 'node:crypto';
import {readFile,writeFile} from 'node:fs/promises';
const [cargo,rustc,output]=process.argv.slice(2);
const built=await buildNativeFsGuard({target:'win32-x64',toolchain:{cargoPath:cargo,rustcPath:rustc,environment:process.env}});
await writeFile(output,JSON.stringify({...built,binary_sha256:createHash('sha256').update(await readFile(built.binaryPath)).digest('hex'),release_evidence:false})+'\n',{flag:'wx'});
