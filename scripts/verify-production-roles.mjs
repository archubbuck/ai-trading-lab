import { createClerkClient } from '@clerk/backend';
import { clerk, clerkSetup } from '@clerk/testing/playwright';
import { chromium } from '@playwright/test';
import { createPostgresScopedGrantStore } from '@accelerate/identity/authorization/postgres/scoped';
import { migrationDb } from '../lib/db.mjs';

const origin = 'https://ai-trading-lab-accelerate-dabb0854.vercel.app';
const tenantId = 'production-release-verification';
const actorId = 'production-release-verification-operator';
const roles = ['strategy-reviewer', 'paper-trader', 'risk-admin'];
const emailFor = role => `ai-trading-lab-production-${role}@example.com`;

function requireCheck(condition, step) {
  if (!condition) throw Error(step);
}

async function findAccount(client, role, provision) {
  const email = emailFor(role);
  const { data } = await client.users.getUserList({ emailAddress: [email], limit: 2 });
  if (data.length === 0 && provision) {
    return client.users.createUser({
      emailAddress: [email],
      skipPasswordRequirement: true,
      privateMetadata: { fixtureOwner: actorId, fixtureRole: role }
    });
  }
  const [user] = data;
  requireCheck(data.length === 1 && user.privateMetadata.fixtureOwner === actorId &&
    user.privateMetadata.fixtureRole === role && user.emailAddresses.some(entry => entry.emailAddress === email),
  `Missing or conflicting Clerk identity for ${role}.`);
  return user;
}

async function enroll(accounts) {
  const db = migrationDb();
  try {
    await db.transaction(async tx => {
      await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))', [tenantId]);
      await tx.query('INSERT INTO lab_tenants(id,name) VALUES($1,$2) ON CONFLICT DO NOTHING',
        [tenantId, 'Production release verification']);
      const grants = createPostgresScopedGrantStore(tx);
      for (const [role, user] of accounts) {
        const { rows: [entry] } = await tx.query(
          'SELECT id FROM authorization_roles WHERE role_key=$1 AND active', [role]);
        requireCheck(entry, `Missing application role ${role}.`);
        const { rows: [conflict] } = await tx.query(`
          SELECT EXISTS(SELECT 1 FROM lab_memberships WHERE identity_id=$1 AND tenant_id<>$2)
            OR EXISTS(SELECT 1 FROM authorization_scoped_assignments WHERE user_id=$1
              AND (kind<>'tenant' OR tenant_id<>$2 OR role_id<>$3))
            OR EXISTS(SELECT 1 FROM authorization_user_roles WHERE user_id=$1) AS found
        `, [user.id, tenantId, entry.id]);
        requireCheck(!conflict.found, `Unexpected membership or grant for ${role}.`);
        await tx.query('INSERT INTO accelerate_identities(id) VALUES($1) ON CONFLICT DO NOTHING', [user.id]);
        await tx.query(`INSERT INTO lab_memberships(tenant_id,identity_id) VALUES($1,$2)
          ON CONFLICT DO NOTHING`, [tenantId, user.id]);
        const { rows: [membership] } = await tx.query(
          'SELECT active FROM lab_memberships WHERE tenant_id=$1 AND identity_id=$2', [tenantId, user.id]);
        requireCheck(membership.active, `Membership for ${role} is disabled.`);
        await grants.changeAssignment({ action: 'assign', actorId,
          assignment: { userId: user.id, roleId: entry.id, scope: { kind: 'tenant', tenantId } } });
      }
    });
  } finally {
    await db.close();
  }
}

async function verifyRole(browser, client, role, user) {
  const context = await browser.newContext();
  const bypass = { 'x-vercel-protection-bypass': process.env.VERCEL_AUTOMATION_BYPASS_SECRET };
  const page = await context.newPage();
  let sessionId;
  let ticket;
  try {
    await page.route(`${origin}/**`, async route => {
      const response = await route.fetch({ headers: { ...route.request().headers(), ...bypass }, maxRedirects: 0 });
      await route.fulfill({ response });
    });
    const response = await page.goto(origin, { waitUntil: 'domcontentloaded' });
    requireCheck(response?.ok() && new URL(page.url()).origin === origin, 'Production app did not load.');
    ticket = await client.signInTokens.createSignInToken({ userId: user.id, expiresInSeconds: 60 });
    await clerk.signIn({ page, signInParams: { strategy: 'ticket', ticket: ticket.token } });
    sessionId = await page.evaluate(() => window.Clerk?.session?.id);
    const session = sessionId && await client.sessions.getSession(sessionId);
    requireCheck(session?.userId === user.id && session.status === 'active', 'Unexpected Clerk session.');
    const books = await page.request.get(origin + '/api/paper-books', { headers: bypass, maxRedirects: 0 });
    requireCheck(books.ok(), 'Paper portfolio access failed.');
    const { capabilities } = await books.json();
    requireCheck(capabilities?.canManage === (role === 'risk-admin') &&
      capabilities?.canPropose === (role === 'paper-trader'), 'Paper role permissions differ from expected.');
    const scheduled = await page.request.get(origin + '/api/scheduled-evaluations',
      { headers: bypass, maxRedirects: 0 });
    requireCheck(scheduled.status() === (role === 'strategy-reviewer' ? 200 : 403),
      'Strategy reviewer permissions differ from expected.');
  } finally {
    try {
      sessionId ??= await page.evaluate(() => window.Clerk?.session?.id).catch(() => undefined);
      if (sessionId) {
        const session = await client.sessions.getSession(sessionId);
        if (session.userId === user.id && session.status === 'active') await client.sessions.revokeSession(sessionId);
      } else if (ticket) {
        await client.signInTokens.revokeSignInToken(ticket.id);
      }
    } finally {
      await context.close();
    }
  }
}

async function main() {
  const mode = process.argv[2];
  requireCheck(process.argv.length === 3 && ['enroll', 'verify'].includes(mode),
    'Choose exactly one operation: enroll or verify.');
  const { CLERK_SECRET_KEY: secretKey, CLERK_PUBLISHABLE_KEY: publishableKey } = process.env;
  requireCheck(secretKey?.startsWith('sk_live_') && publishableKey?.startsWith('pk_live_'),
    'Production Clerk credentials are required.');
  const client = createClerkClient({ secretKey });
  if (mode === 'enroll') {
    // Check that the operator credential is configured before creating Clerk accounts.
    const db = migrationDb();
    try {
      await db.query('SELECT id FROM lab_tenants LIMIT 1');
    } finally {
      await db.close();
    }
  }
  const accounts = [];
  for (const role of roles) accounts.push([role, await findAccount(client, role, mode === 'enroll')]);
  if (mode === 'enroll') {
    await enroll(accounts);
    console.log('Enrolled three separate Clerk identities in the production release verification tenant.');
    return;
  }
  requireCheck(process.env.VERCEL_AUTOMATION_BYPASS_SECRET, 'Vercel automation credential is required.');
  await clerkSetup();
  const browser = await chromium.launch();
  try {
    for (const [role, user] of accounts) {
      await verifyRole(browser, client, role, user);
      console.log(`Verified production role: ${role}`);
    }
  } finally {
    await browser.close();
  }
}

main().catch(() => {
  // SDK and browser errors can include headers, URLs or tokens.
  console.error('Production role enrollment or verification failed. Check the selected operation and credentials.');
  process.exitCode = 1;
});
