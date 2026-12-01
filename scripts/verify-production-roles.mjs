import { createClerkClient } from '@clerk/backend';
import { clerk, clerkSetup } from '@clerk/testing/playwright';
import { chromium } from '@playwright/test';
import { createPostgresScopedGrantStore } from '@accelerate/identity/authorization/postgres/scoped';
import { migrationDb } from '../lib/db.mjs';

const origin = 'https://ai-trading-lab-accelerate-dabb0854.vercel.app';
const sandboxBook = 'v1.0 Alpaca sandbox verification';
const release = {
  tenantId: 'production-release-verification',
  actorId: 'production-release-verification-operator',
  roles: ['strategy-reviewer', 'paper-trader', 'risk-admin'],
  emailFor: role => `ai-trading-lab-production-${role}@example.com`
};
const sandbox = {
  tenantId: 'trading-lab',
  actorId: 'production-alpaca-sandbox-verification-operator',
  roles: ['paper-trader', 'risk-admin'],
  emailFor: role => `ai-trading-lab-sandbox-${role}@example.com`
};

class VerificationError extends Error {}

function requireCheck(condition, step) {
  if (!condition) throw new VerificationError(step);
}

async function checkClerkInstance(client, publishableKey, bypassSecret) {
  const encoded = publishableKey.slice(8);
  const decoded = Buffer.from(encoded, 'base64').toString('utf8');
  const match = /^([a-z0-9.-]+)\$$/i.exec(decoded);
  requireCheck(match, 'Invalid Clerk publishable key.');

  const response = await fetch(origin + '/sign-in', {
    headers: { 'x-vercel-protection-bypass': bypassSecret },
    redirect: 'manual', cache: 'no-store', signal: AbortSignal.timeout(15000)
  });
  requireCheck(response.ok, 'Could not reach the deployed sign-in page with the Vercel automation credential.');
  const renderedKeys = (await response.text()).match(/pk_(?:test|live)_[A-Za-z0-9+/=]+/g) ?? [];
  requireCheck(renderedKeys.includes(publishableKey),
    'CLERK_PUBLISHABLE_KEY does not match the deployed app.');

  const { data } = await client.domains.list();
  requireCheck(data.some(domain => {
    const frontend = domain.frontendApiUrl;
    return frontend === match[1] || frontend === 'https://' + match[1];
  }), 'CLERK_SECRET_KEY does not match the deployed Clerk instance.');
}

async function findAccount(client, role, provision, { actorId, emailFor }) {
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

async function requireHaltedSandbox(db) {
  const { rows } = await db.query(`
    SELECT b.halted FROM lab_paper_books b JOIN lab_paper_broker_accounts a
      ON a.tenant_id=b.tenant_id AND a.book_id=b.id
    WHERE b.tenant_id=$1 AND b.name=$2
  `, [sandbox.tenantId, sandboxBook]);
  requireCheck(rows.length === 1 && rows[0].halted,
    'The dedicated mapped Alpaca sandbox must exist and be halted before enrollment.');
}

async function enroll(accounts, profile) {
  const { tenantId, actorId } = profile;
  const db = migrationDb();
  try {
    await db.transaction(async tx => {
      await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))', [tenantId]);
      if (profile === sandbox) {
        await requireHaltedSandbox(tx);
      } else {
        await tx.query('INSERT INTO lab_tenants(id,name) VALUES($1,$2) ON CONFLICT DO NOTHING',
          [tenantId, 'Production release verification']);
      }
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

const verificationBook = 'Hosted scheduled paper verification';
const verificationSchedule = { symbol: 'AAPL', benchmark: 'SPY', strategy: 'momentum', version: '1.0.0' };
const reviewEvidence = 'Production verification only. Alpaca IEX catalog evidence e77501fee701dc70d5e545146319f77b81b9910ef68beb6148f45f6a885c00f4 includes AAPL, SPY, and momentum v1.0.0.';

async function prepareSchedule(role, request) {
  if (role === 'strategy-reviewer') {
    const dashboard = await request('/api/scheduled-evaluations');
    requireCheck(dashboard.automatic, 'Automatic evaluation is disabled on the deployed app.');
    requireCheck(!dashboard.settings || Object.entries(verificationSchedule).every(
      ([name, value]) => dashboard.settings[name] === value),
    'The verification tenant already has a different schedule.');
    const registry = await request('/api/strategies');
    const match = registry.strategies.find(entry =>
      entry.id === verificationSchedule.strategy && entry.version === verificationSchedule.version);
    requireCheck(['candidate', 'validated', 'approved'].includes(match?.state),
      'The pinned verification strategy is unavailable for approval.');
    if (match.state === 'candidate') {
      await request('/api/strategies', { id: match.id, version: match.version,
        from: 'candidate', to: 'validated', evidence: reviewEvidence });
    }
    if (match.state !== 'approved') {
      await request('/api/strategies', { id: match.id, version: match.version,
        from: 'validated', to: 'approved', evidence: reviewEvidence });
    }
    const result = await request('/api/scheduled-evaluations',
      { action: 'save', ...verificationSchedule, enabled: true });
    requireCheck(result.settings?.enabled && result.automatic, 'The verification schedule was not enabled.');
    console.log('Approved momentum v1.0.0 and enabled automatic AAPL/SPY evaluation.');
  }

  if (role === 'risk-admin') {
    const { books } = await request('/api/paper-books');
    const matches = books.filter(book => book.name === verificationBook);
    requireCheck(matches.length <= 1, 'More than one verification portfolio matches.');
    const bookId = matches[0]?.id ?? (await request('/api/paper-books',
      { action: 'create', name: verificationBook, capital: '10000.00' })).id;
    const path = '/api/paper-books?id=' + encodeURIComponent(bookId);
    const detail = await request(path);
    requireCheck(detail.closeValuationAutomatic && detail.externalExecution === false,
      'Automatic valuation is unavailable for the internal verification portfolio.');
    await request('/api/paper-books', { action: 'scheduleClose', bookId, enabled: true });
    const scheduled = await request(path);
    requireCheck(scheduled.book?.close_valuation_since, 'The verification portfolio did not opt in to closing valuation.');
    console.log('Enabled automatic closing valuations for the internal verification portfolio.');
  }
}

async function verifySignalApproval(browser, client, accounts) {
  const evidenceId = process.env.ROLE_VERIFICATION_EVIDENCE_ID;
  requireCheck(/^[a-f0-9]{64}$/.test(evidenceId ?? ''), 'Supply the completed scheduled evaluation evidence ID.');
  const users = new Map(accounts);
  const booksPath = '/api/paper-books';
  const reason = 'Hosted internal verification for issue #33';
  await verifyRole(browser, client, 'risk-admin', users.get('risk-admin'), 'verify', async admin => {
    const evidence = await admin('/api/evaluations?id=' + evidenceId);
    const signal = evidence.scheduledEvaluation?.signal;
    requireCheck(evidence.status === 'complete' && evidence.feed === 'iex' &&
      signal?.symbol === verificationSchedule.symbol && signal.strategy === verificationSchedule.strategy &&
      signal.strategyVersion === verificationSchedule.version && signal.flat === 'buy',
    'The saved evaluation has no qualifying paper buy signal.');
    const { books } = await admin(booksPath);
    const matches = books.filter(book => book.name === verificationBook);
    requireCheck(matches.length === 1 && matches[0].halted, 'The dedicated verification portfolio must be halted.');
    const bookId = matches[0].id;
    const book = await admin(booksPath + '?id=' + encodeURIComponent(bookId));
    const broker = await admin('/api/paper-broker-reconciliation?bookId=' + encodeURIComponent(bookId));
    requireCheck(book.externalExecution === false && broker.mapped === false && book.positions.length === 0 &&
      book.orders.every(order => order.payload?.signalEvidence === evidenceId),
    'The portfolio contains a broker mapping, positions, or another test order.');
    const mark = await admin(booksPath, { action: 'mark', bookId });
    requireCheck(mark.marked, 'The current market session could not be marked.');
    try {
      await admin(booksPath, { action: 'halt', bookId, halted: false, reason });
      const order = await verifyRole(browser, client, 'paper-trader', users.get('paper-trader'), 'verify', async trader => {
        const proposed = await trader(booksPath,
          { action: 'proposeSignal', bookId, evidenceId, shares: 1, limitPrice: '500.00' });
        requireCheck(typeof proposed.id === 'string' && ['proposed', 'approved'].includes(proposed.state),
          'The signal proposal did not reach an expected state.');
        await trader(booksPath, { action: 'decide', bookId, id: proposed.id, decision: 'approved', reason }, 403);
        return proposed;
      });
      const approval = await admin(booksPath, { action: 'decide', bookId, id: order.id, decision: 'approved', reason });
      requireCheck(approval.state === 'approved', 'Independent approval was not recorded.');
      console.log(`Verified hosted proposal and independent approval: ${order.id}`);
    } finally {
      await admin(booksPath, { action: 'halt', bookId, halted: true, reason });
      const restored = await admin(booksPath + '?id=' + encodeURIComponent(bookId));
      requireCheck(restored.book?.halted === true, 'Verification portfolio halt could not be confirmed.');
    }
  });
}

async function verifyRole(browser, client, role, user, mode, operation) {
  const context = await browser.newContext();
  const bypass = { 'x-vercel-protection-bypass': process.env.VERCEL_AUTOMATION_BYPASS_SECRET };
  const page = await context.newPage();
  let sessionId;
  let ticket;
  try {
    const signInUrl = origin + '/sign-in';
    // The browser context shares cookies with its request client. Keep the
    // bypass credential on this request and let Vercel set the browser cookie.
    const bootstrap = await context.request.get(signInUrl, {
      headers: { ...bypass, 'x-vercel-set-bypass-cookie': 'true' },
      maxRedirects: 0
    });
    const bootstrapStatus = bootstrap.status();
    requireCheck(bootstrap.ok() || bootstrapStatus === 302 || bootstrapStatus === 307,
      `Vercel browser bootstrap failed (HTTP ${bootstrapStatus}).`);
    const response = await page.goto(signInUrl, { waitUntil: 'domcontentloaded' });
    requireCheck(response?.ok() && new URL(page.url()).origin === origin,
      `Production sign-in page did not load (HTTP ${response?.status() ?? 'unavailable'}).`);
    ticket = await client.signInTokens.createSignInToken({ userId: user.id, expiresInSeconds: 60 });
    await clerk.signIn({ page, signInParams: { strategy: 'ticket', ticket: ticket.token } });
    await page.waitForFunction(() => Boolean(window.Clerk?.session?.id), undefined, { timeout: 15000 });
    sessionId = await page.evaluate(() => window.Clerk.session.id);
    const session = sessionId && await client.sessions.getSession(sessionId);
    requireCheck(session?.userId === user.id && session.status === 'active', 'Unexpected Clerk session.');
    const books = await page.request.get(origin + '/api/paper-books', { headers: bypass, maxRedirects: 0 });
    requireCheck(books.ok(), 'Paper portfolio access failed.');
    const { capabilities, books: visibleBooks } = await books.json();
    requireCheck(capabilities?.canManage === (role === 'risk-admin') &&
      capabilities?.canPropose === (role === 'paper-trader'), 'Paper role permissions differ from expected.');
    const scheduled = await page.request.get(origin + '/api/scheduled-evaluations',
      { headers: bypass, maxRedirects: 0 });
    requireCheck(scheduled.status() === (role === 'strategy-reviewer' ? 200 : 403),
      'Strategy reviewer permissions differ from expected.');
    if (mode === 'verify-sandbox') {
      const matching = visibleBooks.filter(book => book.name === sandboxBook);
      requireCheck(matching.length === 1 && matching[0].halted,
        'The dedicated halted sandbox is not visible to the verification role.');
      const url = origin + '/api/paper-broker-reconciliation?bookId=' + encodeURIComponent(matching[0].id);
      const result = await page.request.get(url, { headers: bypass, maxRedirects: 0 });
      if (role === 'risk-admin') {
        requireCheck(result.ok(), 'Sandbox reconciliation visibility check failed.');
        const status = await result.json();
        requireCheck(status.enabled && status.mapped && status.latest?.status === 'matched',
          'The sandbox mapping or opening reconciliation was not verified.');
      } else {
        requireCheck(result.status() === 403, 'The paper trader can access risk-only reconciliation.');
      }
    }
    if (mode === 'prepare-schedule' || operation) {
      const request = async (path, data, expectedStatus) => {
        const options = { headers: { ...bypass, origin }, maxRedirects: 0 };
        const response = data === undefined ? await page.request.get(origin + path, options) :
          await page.request.post(origin + path, { ...options, data });
        requireCheck(expectedStatus === undefined ? response.ok() : response.status() === expectedStatus,
          `Hosted verification request failed for ${role} (HTTP ${response.status()}).`);
        return response.json();
      };
      if (operation) return await operation(request);
      await prepareSchedule(role, request);
    }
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
  requireCheck(process.argv.length === 3 && ['enroll', 'verify', 'prepare-schedule', 'enroll-sandbox', 'verify-sandbox', 'verify-proposal'].includes(mode),
    'Choose exactly one supported enrollment or verification operation.');
  const profile = mode.endsWith('-sandbox') ? sandbox : release;
  const provision = mode.startsWith('enroll');
  const {
    CLERK_SECRET_KEY: secretKey, CLERK_PUBLISHABLE_KEY: publishableKey,
    VERCEL_AUTOMATION_BYPASS_SECRET: bypassSecret
  } = process.env;
  requireCheck(['test', 'live'].some(type =>
    secretKey?.startsWith(`sk_${type}_`) && publishableKey?.startsWith(`pk_${type}_`)),
  'Supply matching development or production Clerk keys for the deployed app.');
  requireCheck(bypassSecret, 'Vercel automation credential is required.');
  const client = createClerkClient({ secretKey });
  await checkClerkInstance(client, publishableKey, bypassSecret);
  if (provision) {
    requireCheck(process.env.DATABASE_URL_UNPOOLED, 'The enrollment job requires DATABASE_URL_UNPOOLED.');
    // Check that the operator credential is configured before creating Clerk accounts.
    const db = migrationDb();
    try {
      if (profile === sandbox) await requireHaltedSandbox(db);
      else await db.query('SELECT id FROM lab_tenants LIMIT 1');
    } finally {
      await db.close();
    }
  }
  const accounts = [];
  for (const role of profile.roles) accounts.push([role, await findAccount(client, role, provision, profile)]);
  if (provision) {
    await enroll(accounts, profile);
    console.log(`Enrolled ${accounts.length} dedicated Clerk identities in ${profile.tenantId}.`);
    return;
  }
  await clerkSetup();
  const browser = await chromium.launch();
  try {
    if (mode === 'verify-proposal') {
      await verifySignalApproval(browser, client, accounts);
      return;
    }
    for (const [role, user] of accounts) {
      await verifyRole(browser, client, role, user, mode);
      console.log(`Verified production role: ${role}`);
    }
  } finally {
    await browser.close();
  }
}

main().catch(error => {
  // SDK and browser errors can include headers, URLs or tokens.
  console.error(error instanceof VerificationError ? error.message :
    'Production role enrollment or verification failed. Check the selected operation and credentials.');
  process.exitCode = 1;
});
