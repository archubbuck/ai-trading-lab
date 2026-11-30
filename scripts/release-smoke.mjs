import { pathToFileURL } from 'node:url';
import { inspectReleaseProbe, signedReleaseProbes } from '../lib/release-probes.mjs';

const origin='https://ai-trading-lab-accelerate-dabb0854.vercel.app';
const forbidden=value=>value?.error==='Forbidden';
const session=expected=>value=>value?.signedIn===expected && value?.local===false;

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
  const signed=[...signedReleaseProbes];
  if (alpaca) signed.push(['alpaca','/api/diagnostics/alpaca',200,value=>
    value?.source==='Alpaca' && value?.feed==='iex' && value?.observations>=202 && value?.repeatCacheHit===true]);

  async function inspect(probe,profile) {
    const result=await inspectReleaseProbe(probe,(path,name)=>{
      const headers={accept:'application/json','x-vercel-protection-bypass':bypass};
      if (profile==='authorized') headers.authorization='Bearer '+token;
      return fetcher(origin+path,{method:'GET',headers,redirect:'manual',
        cache:'no-store',signal:AbortSignal.timeout(name==='alpaca'?60000:15000)});
    });
    return {profile,...result};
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
