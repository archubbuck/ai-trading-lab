# Production release verification and recovery

Keep Vercel Authentication enabled while the authorized smoke or signed-in browser flow is outstanding. Record the production deployment link, commit, CI run, migration count, test time and pass/fail results on the release issue. Keep session tokens, connection strings, cookies, credentials, responses and raw data out of issue comments, logs and CI artifacts.

## Application and credential gates

1. Verify CI on the candidate commit, including the published SDK, PostgreSQL integration and production build.
2. Verify the target team, project, production branch, protection scope and preview database bindings before promoting. Preview should have no production database or cron secret. Production `DATABASE_URL` uses the restricted runtime role. Use a distinct direct operator connection from a secured workstation for migrations. 
3. Audit the production Vercel variable **names** for unused unpooled and password bindings, including integration-managed aliases. Verify which binding the running deployment actually consumes. Confirm an operator connection is independently available before removing any injected binding. Remove unused operator credentials from the hosted app and redeploy before treating separation as verified. A rollback to an older deployment restores that deployment's environment snapshot.
4. Run `npm run db:migrate -- --dry-run` from the operator environment to check the published manifest against recorded migrations. Treat a checksum mismatch as a stop condition. Apply additive forward migrations through the operator connection and confirm reapplication yields an empty plan.
5. A signed-in production risk administrator can use `/release-check` to run the authenticated smoke in a browser. Record the commit and pass/fail summary. Run the signed-out probes separately. For a combined smoke from a secured operator workstation, run `npm run release:smoke` with an authorized short-lived Clerk session token in `LAB_SMOKE_CLERK_TOKEN` and the existing Vercel Automation Bypass credential in `VERCEL_AUTOMATION_BYPASS_SECRET`. Use an operator who has tenant research read and risk management access. Obtain the token from your own active session and load both values privately into the local environment. The smoke pins the production origin, refuses to follow redirects and prints statuses rather than bodies. Use `--unsigned-only` for the unsigned probe, or `--alpaca` for the optional authenticated historical provider and cache probe.
6. In a browser, verify the authorized tenant sees only its data. Use a separate test session to verify that a revoked session receives HTTP 403. Confirm production still rejects unsigned cron requests. For automatic delivery, correlate a Vercel Cron delivery with its application audit event and persisted checkpoint. A signed manual invocation verifies the worker, and the scheduled invocation verifies automatic delivery.

[Clerk authenticated requests](https://clerk.com/docs/guides/development/making-requests) · [Vercel Protection Bypass](https://vercel.com/docs/deployment-protection/methods-to-bypass-deployment-protection/protection-bypass-automation)

## Recovery drill

1. Identify the previous verified deployment and the last known good UTC database timestamp. Record the migration version and backup age. Check the current Neon history retention setting before choosing a timestamp. The production project reported **six hours** when this runbook was added. If a required recovery point lies outside the restore window, a separate verified backup is required.
2. Stop new writes through the incident controls before a production cutover. Keep the production branch and current deployment available for investigation. For a rehearsal, create an isolated restoration target from the chosen time or restore a logical backup into an isolated database. Review current storage and compute allowance before provisioning. Use separate operator and runtime credentials. Do not attach the restored data to a public preview.
3. On the restore target, verify its source branch, timestamp and row counts for tenants, workflows, saved datasets and paper ledger. Point `LAB_RECOVERY_DATABASE_URL` at the isolated restore and run `npm run recovery:check` from the matching application revision. The script checks SDK migration history and aggregate row counts in a read-only transaction. Verify the runtime role has only its intended grants and smoke-test the isolated application using fixture identities. The production smoke command is intentionally pinned to the production origin. Compare completed workflow counts, sampled dataset hashes and paper ledger reconciliation with the recorded backup evidence.
4. For an app-only regression, use the previous ready Vercel deployment after checking compatibility with the current additive database schema and with the environment snapshot on that deployment. A Vercel rollback does not restore Neon. For a data incident, require an approved database cutover plan, review writes after the chosen restore timestamp and reconcile paper ledgers before resuming jobs.
5. Capture the achieved recovery point, restore duration, findings and any gaps. Keep incident records private and leave the original source untouched until the recovery is independently verified.

[Neon point-in-time recovery](https://neon.com/docs/introduction/branch-restore) · [Vercel Instant Rollback](https://vercel.com/docs/instant-rollback)

### Unattended production role verification

In the `production-verification` GitHub environment, set the
`CLERK_PUBLISHABLE_KEY` variable and the `CLERK_SECRET_KEY` and
`VERCEL_AUTOMATION_BYPASS_SECRET` secrets. Add `DATABASE_URL_UNPOOLED`
as a temporary environment secret containing a direct connection to the
production Neon database with the migration role.

Run **One-time production role enrollment** from `main`. It enrolls the three
dedicated accounts and then verifies their hosted permissions. Enrollment can
be retried if a run is interrupted. Remove the temporary database secret after
verification succeeds. Use **Production role verification** for subsequent
checks.

#### Local operator enrollment

Use a trusted operator runner with Node.js 24 and the locked dependencies installed.
Bind the publishable and secret keys for the Clerk instance currently serving
the canonical Vercel deployment as `CLERK_PUBLISHABLE_KEY` and `CLERK_SECRET_KEY`.
The runner checks both keys against that deployment before creating accounts or
sessions. The deployment may use Clerk development keys while a production
domain is being configured. Bind `VERCEL_AUTOMATION_BYPASS_SECRET` to this
project's Vercel Protection Bypass for Automation secret. For enrollment only,
also bind the production migration connection as `DATABASE_URL_UNPOOLED`.
The enrollment command provisions three dedicated Clerk users and assigns one
role per user in the separate `production-release-verification` tenant:

```sh
node scripts/verify-production-roles.mjs enroll
```

After enrollment, run the **Production role verification** workflow from
`main`. Set the Clerk publishable key as a variable and the Clerk backend key
and Vercel automation credential as secrets in the `production-verification`
GitHub environment. Verification does not need a database connection. Use a
trusted runner because the Clerk backend key can manage identities.

```sh
npx playwright install chromium
node scripts/verify-production-roles.mjs verify
```

The runner uses Clerk sign-in tokens, verifies each signed-in identity and its
permissions against the canonical production app, and revokes the sessions it
creates. Vercel deployment protection and the deployed app’s Clerk sign-in settings
stay enabled. This probe verifies role access. The market-close and
paper-order lifecycle acceptance checks require separate evidence.
