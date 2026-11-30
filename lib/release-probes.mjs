const session=expected=>value=>value?.signedIn===expected && value?.local===false;
const hasArray=key=>value=>Array.isArray(value?.[key]);
const healthy=value=>value?.checks?.database?.status==='healthy' && value?.checks?.migrations?.status==='healthy';

export const signedReleaseProbes=[
  ['session','/api/auth/session',200,session(true)],
  ['health','/api/health',200,healthy],
  ['release','/api/diagnostics/release',200,value=>value?.ready===true && value?.migrations?.pending===0],
  ['market-status','/api/market-status',200,hasArray('watch')],
  ['market-watch','/api/market-watch',200,hasArray('symbols')],
  ['daily-reports','/api/daily-reports',200,hasArray('reports')],
  ['paper-books','/api/paper-books',200,hasArray('books')]
];
export const paperAccountProbe=['paper-account','/api/diagnostics/paper',200,value=>
  value?.enabled===true && value?.verified===true];

export async function inspectReleaseProbe([name,path,expectedStatus,verify],request) {
  let status=null;
  try {
    const response=await request(path,name);
    status=response.status;
    const type=response.headers.get('content-type')??'';
    if (status!==expectedStatus || !type.startsWith('application/json')) {
      await response.body?.cancel().catch(()=>{});
      return {name,status,passed:false};
    }
    return {name,status,passed:Boolean(verify(await response.json()))};
  } catch {
    return {name,status,passed:false};
  }
}
