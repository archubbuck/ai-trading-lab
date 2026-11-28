import test from 'node:test';
import assert from 'node:assert/strict';
import { releaseSmoke } from '../scripts/release-smoke.mjs';

const env={VERCEL_AUTOMATION_BYPASS_SECRET:'bypass-fixture',LAB_SMOKE_CLERK_TOKEN:'clerk-fixture'};
const origin='https://ai-trading-lab-accelerate-dabb0854.vercel.app';

function response(path,signed) {
  if (path==='/api/auth/session') return Response.json({signedIn:signed,local:false});
  if (!signed) return Response.json({error:'Forbidden'},{status:403});
  const bodies={
    '/api/health':{checks:{database:{status:'healthy'},migrations:{status:'healthy'}}},
    '/api/diagnostics/release':{ready:true,migrations:{pending:0}},
    '/api/market-status':{watch:[]},'/api/market-watch':{symbols:[]},
    '/api/daily-reports':{reports:[]},'/api/paper-books':{books:[]}
  };
  return Response.json(bodies[path]);
}

test('release smoke uses only the production origin and reports no credentials or payloads',async()=>{
  const result=await releaseSmoke({env,fetcher:async(url,options)=>{
    const target=new URL(url);
    assert.equal(target.origin,origin);
    assert.equal(options.redirect,'manual');
    assert.equal(options.method,'GET');
    assert.equal(options.headers['x-vercel-protection-bypass'],env.VERCEL_AUTOMATION_BYPASS_SECRET);
    if (options.headers.authorization) assert.equal(options.headers.authorization,'Bearer '+env.LAB_SMOKE_CLERK_TOKEN);
    return response(target.pathname,Boolean(options.headers.authorization));
  }});
  assert.equal(result.passed,true);
  assert.equal(result.checks.length,14);
  assert.doesNotMatch(JSON.stringify(result),/bypass-fixture|clerk-fixture/);
});

test('a redirect, edge response or false credential posture fails the application gate',async()=>{
  const result=await releaseSmoke({env,fetcher:async(url,options)=>{
    const path=new URL(url).pathname;
    if (path==='/api/cron/market') return new Response('edge denied',{status:403,headers:{'content-type':'text/html'}});
    if (path==='/api/cron/research') return Response.redirect('https://example.invalid');
    if (path==='/api/diagnostics/release' && options.headers.authorization) return Response.json({ready:false},{status:503});
    return response(path,Boolean(options.headers.authorization));
  }});
  assert.equal(result.passed,false);
  assert.deepEqual(result.checks.filter(check=>!check.passed).map(check=>check.name),['market-cron','research-cron','release']);
  const missing=await releaseSmoke({env:{},fetcher:()=>assert.fail('No requests without required credentials.')});
  assert.equal(missing.passed,false);
});
