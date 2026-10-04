import {readCredentialDescriptor} from '../../src/credentials.ts';
try{const credentials=await readCredentialDescriptor(3,{timeoutMs:100});process.stdout.write(JSON.stringify({configured:await credentials.configured(`credential_${'a'.repeat(26)}`)}));credentials.dispose();}catch(error){process.stdout.write(JSON.stringify({code:error.code??'FAILED'}));process.exitCode=2;}
