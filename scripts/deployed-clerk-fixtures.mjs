import { pathToFileURL } from 'node:url';
import { createClerkClient } from '@clerk/backend';
import { clerk, clerkSetup } from '@clerk/testing/playwright';
import { createPostgresScopedGrantStore } from '@accelerate/identity/authorization/postgres/scoped';
import { chromium } from '@playwright/test';
import { migrationDb } from '../lib/db.mjs';
import { roles } from '../test/clerk/settings.mjs';

const origin='https://ai-trading-lab-accelerate-dabb0854.vercel.app';
const clerkInstance='ins_3MiW6ueVLwhmX672lxt1Xpxa29P';
const clerkFrontend='literate-wren-1090.clerk.accounts.dev';
const databaseHost='ep-cold-resonance-bce5nw9e.c-16.us-east-1.aws.neon.tech';
const tenantId='trading-lab-hosted-acceptance';
const tenantName='Trading Lab hosted acceptance';
const owner='trading-lab-hosted-acceptance';
const address=role=>`trading-lab-hosted-${role}@example.com`;
const userIdPattern=/^user_[A-Za-z0-9_-]{1,200}$/;

async function ensureUser(client,role) {
  const email=address(role);
  const existing=(await client.users.getUserList({emailAddress:[email],limit:2})).data;
  const metadata={fixtureOwner:owner,fixtureRole:role};
  const user=existing.length===0
    ? await client.users.createUser({emailAddress:[email],skipPasswordRequirement:true,privateMetadata:metadata})
    : existing[0];
  if (existing.length>1 || !userIdPattern.test(user.id) || user.privateMetadata.fixtureOwner!==owner ||
      user.privateMetadata.fixtureRole!==role || user.emailAddresses.length!==1 ||
      user.emailAddresses[0].emailAddress!==email || user.emailAddresses[0].verification?.status!=='verified') {
    throw Error('The fixture identity could not be verified.');
  }
  return user.id;
}

async function assignRoles(db,accounts,actorId) {
  await db.transaction(async tx=>{
    await tx.query('INSERT INTO lab_tenants(id,name) VALUES($1,$2) ON CONFLICT DO NOTHING',[tenantId,tenantName]);
    const {rows:[tenant]}=await tx.query('SELECT name FROM lab_tenants WHERE id=$1 FOR UPDATE',[tenantId]);
    if (tenant?.name!==tenantName) throw Error('The fixture tenant is already in use.');
    const ids=accounts.map(({userId})=>userId);
    const outsiders=await tx.query('SELECT 1 FROM lab_memberships WHERE tenant_id=$1 AND NOT (identity_id=ANY($2))',[tenantId,ids]);
    if (outsiders.rowCount) throw Error('The fixture tenant contains unrelated identities.');
    const grants=createPostgresScopedGrantStore(tx);
    for (const {role,userId} of accounts) {
      const {rows:[entry]}=await tx.query('SELECT id FROM authorization_roles WHERE role_key=$1 AND active',[role]);
      if (!entry) throw Error('An expected role is unavailable.');
      const conflict=await tx.query(`
        SELECT 1 FROM lab_memberships WHERE identity_id=$1 AND (tenant_id<>$2 OR NOT active)
        UNION ALL
        SELECT 1 FROM authorization_scoped_assignments
        WHERE user_id=$1 AND (tenant_id<>$2 OR kind<>'tenant' OR role_id<>$3)
      `,[userId,tenantId,entry.id]);
      if (conflict.rowCount) throw Error('A fixture user already has other access or was suspended.');
      await tx.query('INSERT INTO accelerate_identities(id) VALUES($1) ON CONFLICT DO NOTHING',[userId]);
      await tx.query('INSERT INTO lab_memberships(tenant_id,identity_id) VALUES($1,$2) ON CONFLICT DO NOTHING',[tenantId,userId]);
      await grants.changeAssignment({action:'assign',actorId,assignment:{userId,roleId:entry.id,scope:{kind:'tenant',tenantId}}});
    }
  });
}

async function verifyAccounts(client,accounts,env) {
  await clerkSetup({publishableKey:env.LAB_HOSTED_CLERK_PUBLISHABLE_KEY,secretKey:env.LAB_HOSTED_CLERK_SECRET_KEY,dotenv:false});
  const browser=await chromium.launch({headless:true});
  try {
    for (const {role,userId} of accounts) {
      const context=await browser.newContext({baseURL:origin});
      const page=await context.newPage();
      let attemptedSignIn=false;
      try {
        const response=await context.request.get('/',{maxRedirects:0,headers:{
          'x-vercel-protection-bypass':env.VERCEL_AUTOMATION_BYPASS_SECRET,
          'x-vercel-set-bypass-cookie':'true'
        }});
        if (response.status()>=400) throw Error('Deployment protection check failed.');
        await page.goto(origin);
        if (new URL(page.url()).origin!==origin) throw Error('The deployed app redirected away from its configured origin.');
        const ticket=await client.signInTokens.createSignInToken({userId,expiresInSeconds:60});
        attemptedSignIn=true;
        await clerk.signIn({page,signInParams:{strategy:'ticket',ticket:ticket.token}});
        const session=await page.request.get('/api/auth/session',{maxRedirects:0});
        const books=await page.request.get('/api/paper-books',{maxRedirects:0});
        const evaluations=await page.request.get('/api/scheduled-evaluations',{maxRedirects:0});
        const identity=session.ok()?await session.json():null;
        const access=books.ok()?(await books.json()).capabilities:null;
        const expected=roles[role];
        if (identity?.signedIn!==true || identity.local!==false ||
            access?.canManage!==expected.canManage || access?.canPropose!==expected.canPropose ||
            evaluations.status()!==(expected.canReview?200:403)) {
          throw Error('The deployed role checks failed.');
        }
      } finally {
        try {
          if (attemptedSignIn) await clerk.signOut({page});
        } finally {
          await context.close();
        }
      }
    }
  } finally {
    await browser.close();
  }
}

export async function provisionHostedFixtures(env=process.env) {
  const {LAB_HOSTED_CLERK_PUBLISHABLE_KEY:publishableKey,LAB_HOSTED_CLERK_SECRET_KEY:secretKey,LAB_HOSTED_FIXTURE_ACTOR:actorId}=env;
  if (!publishableKey?.startsWith('pk_test_') ||
      Buffer.from(publishableKey.slice(8),'base64').toString()!==clerkFrontend+'$' ||
      !secretKey?.startsWith('sk_test_') || !userIdPattern.test(actorId??'') ||
      !env.VERCEL_AUTOMATION_BYPASS_SECRET) throw Error('The deployed Clerk or operator configuration is incomplete.');
  if (!env.DATABASE_URL_UNPOOLED || new URL(env.DATABASE_URL_UNPOOLED).hostname!==databaseHost) {
    throw Error('A direct connection to the deployed production database is required.');
  }
  const client=createClerkClient({secretKey});
  const db=migrationDb(env);
  let stage='verify the production database and Clerk instance';
  try {
    const instance=await client.instance.get();
    if (instance.id!==clerkInstance) throw Error('Unexpected Clerk instance.');
    const {rows:[target]}=await db.query('SELECT current_database() AS name');
    if (target?.name!=='neondb') throw Error('Unexpected database target.');
    stage='verify the provisioning operator';
    await client.users.getUser(actorId);
    if (!(await db.query('SELECT 1 FROM lab_memberships WHERE identity_id=$1 AND active AND tenant_id<>$2',[actorId,tenantId])).rowCount) {
      throw Error('Unexpected provisioning operator.');
    }
    const accounts=[];
    stage='provision the dedicated Clerk users';
    for (const role of Object.keys(roles)) accounts.push({role,userId:await ensureUser(client,role)});
    stage='assign and audit the tenant roles';
    await assignRoles(db,accounts,actorId);
    stage='verify the deployed short-lived sessions and permissions';
    await verifyAccounts(client,accounts,env);
    return {tenantId,verifiedRoles:accounts.map(({role})=>role)};
  } catch {
    throw Error(`Could not ${stage}.`);
  } finally {
    await db.close();
  }
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  if (process.argv.length!==3 || process.argv[2]!=='--apply') {
    console.error('Run with --apply from a trusted operator environment to provision and verify hosted test accounts.');
    process.exitCode=2;
  } else {
    try { console.log(JSON.stringify(await provisionHostedFixtures())); }
    catch (error) { console.error(error.message); process.exitCode=1; }
  }
}
