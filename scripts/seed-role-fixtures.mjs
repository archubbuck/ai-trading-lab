import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { createPostgresDatabase } from '@accelerate/data/postgres';
import { createPostgresScopedGrantStore } from '@accelerate/identity/authorization/postgres/scoped';
import { migrateLab } from '../lib/migrations.mjs';

const tenantId='role-fixtures';

export function roleFixtureConnection(env) {
  if (env.VERCEL || env.VERCEL_ENV || env.NODE_ENV==='production') {
    throw Error('Role fixtures are for local tests only.');
  }

  let url;
  try {
    url=new URL(env.TEST_DATABASE_URL);
  } catch {
    throw Error('Set TEST_DATABASE_URL to the local trading_lab_role_test database.');
  }
  if (!['postgres:','postgresql:'].includes(url.protocol) ||
      !['127.0.0.1','[::1]'].includes(url.hostname) ||
      url.pathname!=='/trading_lab_role_test' || url.search || url.hash) {
    throw Error('Set TEST_DATABASE_URL to the local trading_lab_role_test database.');
  }
  return url.toString();
}

export async function seedRoleFixtures(db) {
  await migrateLab(db);
  return db.transaction(async tx=>{
    const {rows:roles}=await tx.query('SELECT id,role_key FROM authorization_roles WHERE active ORDER BY role_key');
    const grants=createPostgresScopedGrantStore(tx);
    await tx.query('INSERT INTO lab_tenants(id,name) VALUES($1,$2) ON CONFLICT DO NOTHING',[tenantId,'Role test fixtures']);
    const accounts=[];
    for (const role of roles) {
      const userId='user_fixture_'+role.role_key;
      await tx.query('INSERT INTO accelerate_identities(id) VALUES($1) ON CONFLICT DO NOTHING',[userId]);
      await tx.query('INSERT INTO lab_memberships(tenant_id,identity_id) VALUES($1,$2) ON CONFLICT DO NOTHING',[tenantId,userId]);
      await grants.changeAssignment({
        action:'assign',actorId:'role-fixture-seeder',
        assignment:{userId,roleId:role.id,scope:{kind:'tenant',tenantId}}
      });
      accounts.push({role:role.role_key,userId});
    }
    return {tenantId,accounts};
  });
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  let db;
  try {
    const connectionString=roleFixtureConnection(process.env);
    db=createPostgresDatabase(new pg.Pool({connectionString,max:1,connectionTimeoutMillis:5000}));
    console.log(JSON.stringify(await seedRoleFixtures(db),null,2));
  } catch (error) {
    console.error(db?'Role fixture seed failed. Check the isolated database locally.':error.message);
    process.exitCode=1;
  } finally {
    await db?.close();
  }
}
