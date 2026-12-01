import test from 'node:test';
import assert from 'node:assert/strict';
import { roleFixtureConnection } from '../scripts/seed-role-fixtures.mjs';

test('role fixture CLI accepts only its dedicated loopback database',()=>{
  const env={TEST_DATABASE_URL:'postgresql://test@127.0.0.1:5432/trading_lab_role_test'};
  assert.equal(roleFixtureConnection(env),env.TEST_DATABASE_URL);
  for(const data of [
    {...env,VERCEL:'1'},
    {...env,VERCEL_ENV:'preview'},
    {...env,NODE_ENV:'production'},
    {TEST_DATABASE_URL:env.TEST_DATABASE_URL.replace('127.0.0.1','database.example.com')},
    {TEST_DATABASE_URL:env.TEST_DATABASE_URL.replace('trading_lab_role_test','neondb')},
    {TEST_DATABASE_URL:env.TEST_DATABASE_URL+'?host=database.example.com'},
  ]) assert.throws(()=>roleFixtureConnection(data));
});
