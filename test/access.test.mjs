import test from 'node:test';import assert from 'node:assert/strict';import {localDemo,sameOrigin,access} from '../lib/access.mjs';
test('hosted demo is denied, even with legacy flag',async()=>{assert.equal(localDemo({NODE_ENV:'production',LAB_LOCAL_DEMO:'1'}),false);assert.equal(localDemo({VERCEL:'1',LAB_LOCAL_DEMO:'1'}),false);assert.equal(await access(new Request('https://example.test'), 'research.read',{db:null,env:{NODE_ENV:'production',LAB_LOCAL_DEMO:'1'}}),null)});
test('local demo never gets risk or paper grants',async()=>{const env={LAB_LOCAL_DEMO:'1'};const req=new Request('http://localhost:3000');assert.ok(await access(req,'research.read',{db:null,env}));assert.equal(await access(req,'paper.execute',{db:null,env}),null)});
test('cross-origin mutations rejected',()=>{assert.equal(sameOrigin(new Request('https://lab.test',{method:'POST',headers:{origin:'https://other.test'}}),{LAB_APP_URL:'https://lab.test'}),false)});
test('failed provider verification denies access',async()=>{const req=new Request('https://lab.test');assert.equal(await access(req,'research.read',{db:{},env:{NODE_ENV:'production'},verify:async()=>{throw Error('revoked')}}),null)});

test('offline demo accepts only equivalent loopback origins on the same port',()=>{
 const request=origin=>new Request('http://localhost:3000/api/backtest',{method:'POST',headers:{origin}});
 const env={NODE_ENV:'development',LAB_LOCAL_DEMO:'1'};
 assert.equal(sameOrigin(request('http://127.0.0.1:3000'),env),true);
 assert.equal(sameOrigin(request('http://127.0.0.1:3000'),{...env,LAB_APP_URL:''}),true);
 assert.equal(sameOrigin(request('http://127.0.0.1:4000'),env),false);
 assert.equal(sameOrigin(request('http://example.test:3000'),env),false);
 assert.equal(sameOrigin(request('http://127.0.0.1:3000'),{...env,VERCEL:'1'}),false);
 assert.equal(sameOrigin(request('http://localhost:3000'),{NODE_ENV:'production',LAB_APP_URL:''}),false);
});
