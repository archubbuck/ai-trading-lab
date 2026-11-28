import { pathToFileURL } from 'node:url';

const origin='https://ai-trading-lab-accelerate-dabb0854.vercel.app';
const forbidden=value=>value?.error==='Forbidden';
const session=expected=>value=>value?.signedIn===expected && value?.local===false;
const hasArray=key=>value=>Array.isArray(value?.[key]);
const healthy=value=>value?.checks?.database?.status==='healthy' && value?.checks?.migrations?.status==='healthy';

export async function releaseSmoke({env=process.env,fetcher=fetch,unsignedOnly=false,alpaca=false}={}) {
  const bypass=env.VERCEL_AUTOMATION_BYPASS_SECRET;
  const token=env.LAB_SMOKE_CLERK_TOKEN;
  if (!bypass || (!unsignedOnly && !token) || (unsignedOnly && alpaca)) {
    return {passed:false,mode:unsignedOnly?'unsigned':'authorized',checks:[],error:'Required verification credentials or mode are missing.'};
  }
  const unsigned=[
    ['session','/api/auth/session',200,session(false)],
    ['health','/api/health',403,forbidden],
    ['release','/api/diagnostics/release',403,forbidden],
    ['market-watch','/api/market-watch',403,forbidden],
    ['daily-reports','/api/daily-reports',403,forbidden],
    ['market-cron','/api/cron/market',403,forbidden],
    ['research-cron','/api/cron/research',403,forbidden]
  ];
  const signed=[
    ['session','/api/auth/session',200,session(true)],
    ['health','/api/health',200,healthy],
    ['release','/api/diagnostics/release',200,value=>value?.ready===true && value?.migrations?.pending===0],
    ['market-status','/api/market-status',200,hasArray('watch')],
    ['market-watch','/api/market-watch',200,hasArray('symbols')],
    ['daily-reports','/api/daily-reports',200,hasArray('reports')],
    ['paper-books','/api/paper-books',200,hasArray('books')]
  ];
  if (alpaca) signed.push(['alpaca','/api/diagnostics/alpaca',200,value=>
    value?.source==='Alpaca' && value?.feed==='iex' && value?.observations>=202 && value?.repeatCacheHit===true]);

  async function inspect([name,path,expectedStatus,verify],profile) {
    let status=null;
    try {
      const headers={accept:'application/json','x-vercel-protection-bypass':bypass};
      if (profile==='authorized') headers.authorization='Bearer '+token;
      const response=await fetcher(origin+path,{method:'GET',headers,redirect:'manual',
        cache:'no-store',signal:AbortSignal.timeout(name==='alpaca'?60000:15000)});
      status=response.status;
      const type=response.headers.get('content-type')??'';
      if (status!==expectedStatus || !type.startsWith('application/json')) {
        await response.body?.cancel().catch(()=>{});
        return {profile,name,status,passed:false};
      }
      return {profile,name,status,passed:Boolean(verify(await response.json()))};
    } catch {
      return {profile,name,status,passed:false};
    }
  }
  // Authentication tokens are short-lived. Complete the independent probes concurrently.
  const checks=await Promise.all([
    ...unsigned.map(probe=>inspect(probe,'unsigned')),
    ...(unsignedOnly?[]:signed.map(probe=>inspect(probe,'authorized')))
  ]);
  return {passed:checks.every(check=>check.passed),mode:unsignedOnly?'unsigned':'authorized',checks};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args=process.argv.slice(2);
  if (args.some(arg=>!['--unsigned-only','--alpaca'].includes(arg))) {
    console.error('Supported options: --unsigned-only and --alpaca');
    process.exitCode=2;
  } else {
    const result=await releaseSmoke({unsignedOnly:args.includes('--unsigned-only'),alpaca:args.includes('--alpaca')});
    console.log(JSON.stringify(result,null,2));
    if (!result.passed) process.exitCode=1;
  }
}
