import { mkdir, writeFile } from 'node:fs/promises';
import openapiTS, { astToString } from 'openapi-typescript';
import { document } from './document.js';

const json = JSON.stringify(document, null, 2) + '\n';
const types = astToString(await openapiTS(json));
await mkdir('openapi/generated', { recursive: true });
await writeFile('openapi/generated/openapi.json', json);
await writeFile('openapi/generated/schema.ts', types);
await writeFile(
  'openapi/generated/client.ts',
  `import createClient from 'openapi-fetch';
import type { paths } from './schema.js';

// Create separate clients for device and admin sessions. Replace the client on token rotation.
export function createNijoMartClient(baseUrl:string,token?:string){
  return createClient<paths>({baseUrl,headers:token?{Authorization:'Bearer '+token}:{}});
}
`,
);
console.log('Generated OpenAPI 3.1 and TypeScript client in openapi/generated');
