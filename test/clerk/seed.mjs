import pg from 'pg';
import { createClerkClient } from '@clerk/backend';
import { clerkSetup } from '@clerk/testing/playwright';
import { createPostgresDatabase } from '@accelerate/data/postgres';
import { createPostgresScopedGrantStore } from '@accelerate/identity/authorization/postgres/scoped';
import { migrateLab } from '../../lib/migrations.mjs';
import { fixtureEmail, roles, settings } from './settings.mjs';

const tenantId='clerk-e2e-fixtures';
const owner='trading-lab-clerk-e2e';

async function fixtureUser(client,role) {
  const email=fixtureEmail(role);
  const {data}=await client.users.getUserList({emailAddress:[email],limit:2});
  if (data.length===0) {
    return client.users.createUser({
      emailAddress:[email],skipPasswordRequirement:true,
      privateMetadata:{fixtureOwner:owner,fixtureRole:role}
    });
  }
  const [user]=data;
  if (data.length!==1 || user.privateMetadata.fixtureOwner!==owner ||
      user.privateMetadata.fixtureRole!==role || !user.emailAddresses.some(x=>x.emailAddress===email)) {
    throw Error('A Clerk fixture address is already in use.');
  }
  return user;
}

export default async function seed() {
  const {secretKey,databaseURL}=settings();
  const db=createPostgresDatabase(new pg.Pool({connectionString:databaseURL,max:1}));
  let stage='apply fixture migrations';
  try {
    await migrateLab(db);
    stage='request a Clerk testing token';
    await clerkSetup();
    const client=createClerkClient({secretKey});
    const accounts=[];
    stage='provision Clerk fixture users';
    for (const role of Object.keys(roles)) accounts.push([role,(await fixtureUser(client,role)).id]);
    stage='assign tenant roles';
    await db.transaction(async tx=>{
      const grants=createPostgresScopedGrantStore(tx);
      await tx.query('INSERT INTO lab_tenants(id,name) VALUES($1,$2) ON CONFLICT DO NOTHING',[tenantId,'Clerk role fixtures']);
      for (const [role,userId] of accounts) {
        const {rows:[entry]}=await tx.query('SELECT id FROM authorization_roles WHERE role_key=$1 AND active',[role]);
        if (!entry) throw Error('Missing fixture role.');
        await tx.query('INSERT INTO accelerate_identities(id) VALUES($1) ON CONFLICT DO NOTHING',[userId]);
        await tx.query('INSERT INTO lab_memberships(tenant_id,identity_id) VALUES($1,$2) ON CONFLICT DO NOTHING',[tenantId,userId]);
        await grants.changeAssignment({
          action:'assign',actorId:owner,
          assignment:{userId,roleId:entry.id,scope:{kind:'tenant',tenantId}}
        });
      }
    });
  } catch (error) {
    const status=Number.isInteger(error?.status) && error.status>=400 && error.status<=599
      ? ` (HTTP ${error.status})` : '';
    throw Error(`Clerk role setup could not ${stage}${status}.`);
  } finally {
    await db.close();
  }
}
