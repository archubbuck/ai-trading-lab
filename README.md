# AI Trading Lab

Initial local-only research and historical paper-simulation MVP built against the consolidated Accelerate SDK. No live brokerage integration, real funds, credentials, cloud resources  are included.

## Start

Node 24 recommended (Node 22+ required). Install the pinned Accelerate npm packages and the Next.js application dependencies. Do not expose this demo on the internet: its identity is intentionally fixed and is not real authentication.

```sh
npm install
npm test
npm run test:sdk
cp .env.example .env.local
npm run dev -- --hostname 127.0.0.1
```

Open http://localhost:3000. Run `npm run build` to verify production compilation; deployment is not enabled. Keep `LAB_LOCAL_DEMO` unset in public environments; hosted demo access requires Vercel Authentication on all deployments.

## Available features

- Local browser research registry for three experimental rules and a matched-allocation buy-and-hold control.
- Alpaca IEX split-adjusted daily OHLCV, deterministic synthetic daily bars or supplied aligned JSON bars; minimum 202, maximum 5000 observations. Synthetic weekdays are not a real exchange calendar.
- 200-bar warmup, close-time signals, next-open execution, configurable capital and transaction cost, long-only whole shares, 10% maximum entry allocation, 20% cash reserve at entry. Position exposure can drift after entry. Mark-to-market final equity; open positions are not forcibly liquidated.
- Equity curve, trade journal, return, maximum drawdown, illustrative annualized Sharpe (252 days, zero risk-free rate). No survivorship, corporate action, tax, liquidity or dividend model. Do not interpret fixture returns as empirical evidence.
- Server-side demo authorization; the default endpoint is disabled unless explicitly enabled. There is no real user login.

Custom dataset format (provide at least 202 aligned, sorted rows in each array):

```json
{"bars":[{"date":"2024-01-02","open":100,"close":101}],"benchmark":[{"date":"2024-01-02","open":400,"close":402}]}
```

Use consistent split/dividend-adjustment conventions for open and close. The upload is processed in memory and is not persisted. The benchmark strategy uses the supplied benchmark series at the same allocation as the tested strategy; it is not a fully invested total-return SPY benchmark.

## SDK integration

Pinned versions are from the upstream `packages/sdk/README.md` inspected at implementation time. They are not independently confirmed to be published. Imports use consolidated family subpaths only.

| Capability | Current integration |
| --- | --- |
| `@accelerate/core/decimal` | Cash and fill accounting, explicit half-even rounding |
| `@accelerate/core/time` | Run timestamp |
| `@accelerate/identity/authorization` | Backend demo role and permission checks |
| `@accelerate/observability/logging` | Structured completion logging |
| `@accelerate/testing/fixtures` | Seeded synthetic data |
| `@accelerate/sdk` | Catalog dependency for future discovery |
| `@accelerate/data`, `@accelerate/messaging`, `@accelerate/ai` | Pinned for subsequent work; not yet used by runtime |

Domain tests use a deliberately independent integer-cent adapter; the SDK integration test imports the real published packages, never substitutes a mock package. The local environment could not resolve registry.npmjs.org, so installation, SDK test and Next.js build have not been verified. CI is configured to run those steps on GitHub once committed.

## Remaining implementation (not implemented)

1. Verify published SDK artifacts, run scaffolding/agent tooling, add lockfile and CI release gate. Adopt Nx TypeScript workspace if needed as domain modules expand.
2. Add real authentication/OIDC, contextual authorization, service identities and hosted tenant isolation. Never use the demo role on a hosted service.
3. Neon persistence and migration orchestration using `@accelerate/data/postgres`, `@accelerate/data/migrations/postgres`; journal using `@accelerate/data/ledger/postgres`, time-series storage, provenance and experiments.
4. Durable research ingestion and scheduling using `@accelerate/messaging/workflows/postgres`, jobs, outbox, events, scheduler. Integrate `@accelerate/data/document-ingestion`, search, and provenance; validate current API signatures before coding.
5. AI research extraction using `@accelerate/ai/structured`, gateway, durable agents and PostgreSQL budgets, with source evidence and human approval. No model can execute trades.
6. Licensed historical market data and point-in-time security universe; corporate actions, trading calendar, validation of the original 60 strategy candidates, walk-forward validation and untouched holdout. Current rules are simplified experiments, not exact replications of the initial strategy specifications.
7. Persistent multi-asset portfolios, exact ledger reconciliation, portfolio risk limits, deterministic execution simulator and independent benchmarks. Then Alpaca paper-only adapter, idempotent order handling, emergency halt, reconciliation and integration tests. No live-trading capability.
8. Deploy web and worker separately after configuration, real authentication, isolation, migrations, persistence, operational checks and approved infrastructure. Vercel and Neon are intended targets, not provisioned resources.

## Alpaca Basic historical data

Set `ALPACA_API_KEY_ID` and `ALPACA_API_SECRET_KEY` server-side (Vercel sensitive variables or untracked local .env.local). Never commit credentials. The adapter uses `@accelerate/http/client`, `/resilience`, and `/rate-limit` with `/rate-limit/memory`. It fetches historical daily stock/ETF bars from the fixed Alpaca data host, using IEX and split adjustment only. Dividend returns are excluded. Requests cover the selected date range including the 200-session warmup; today is excluded. The adapter validates and aligns stock and benchmark dates strictly, fails rather than silently filling gaps, and never falls back to synthetic data on an Alpaca error. Pagination and response sizes are bounded. Rate limiting is per process; distributed rate limiting and durable historical storage remain future work. Paper trading endpoint configuration is reserved for future use; no orders are submitted. Provider attribution is returned with each result. Actual API entitlement, data quality and credentials must be verified in the hosted environment.

## Database foundation (v0.3.0)
Neon runtime uses DATABASE_URL and explicit migration CLI uses DATABASE_URL_UNPOOLED. Run `npm run db:migrate -- --dry-run` then `npm run db:migrate` against the intended environment before enabling persistent requests. Never run migrations in the build or request lifecycle. The SDK manages migration checksums, locks, quota persistence, time-series batches and provenance. Alpaca dataset snapshots are content-addressed, stored with OHLCV and source metadata, and reused for identical queries for 24 hours. Snapshot identity is immutable; retrieval freshness is tracked separately. Split corrections may produce new dataset versions. Time-series indexes are derived from snapshots; no synthetic fallback on database failure. Offline mode without DATABASE_URL retains memory quota and fixtures. Non-production must use a separate database branch before persistent data is enabled. No authenticated tenant isolation yet; protected demo only.

## Durable research (v0.6.0)
Apply the workflow migration before using /research-jobs. The Accelerate durable runner checkpoints one asset per activity, stores content-addressed results and resumes after expiry. The protected demo UI can advance jobs manually. The authenticated cron endpoint is implemented but scheduling and CRON_SECRET are not configured; enable LAB_RESEARCH_CRON_ENABLED only after verifying isolation and provider quotas. No always-running worker is required. All jobs currently share the protected demo identity; production tenant isolation remains pending. No trading orders are supported.

## Scheduled research worker
The production cron runs daily at 03:00 UTC (Vercel Hobby-compatible cadence). Configure a cryptographically random CRON_SECRET as a production-only sensitive variable and LAB_RESEARCH_CRON_ENABLED=1 to activate. Each invocation advances at most two jobs by one activity each. Manual advancement remains available. Do not disable deployment protection. No brokerage execution. Higher-frequency scheduling requires confirming the team plan and consumption budget. A successful build alone does not verify scheduled delivery.

## Clerk access
Use the Vercel Marketplace Clerk integration or standard Clerk keys. The application accepts NEXT_PUBLIC_AUTHENTICATION_CLERK_PUBLISHABLE_KEY and AUTHENTICATION_CLERK_SECRET_KEY. Configure LAB_APP_URL to the canonical HTTPS origin. Clerk verifies user and live session status, and Accelerate enforces database-backed tenant permissions. Sign in at /sign-in. An operator must provision the exact Clerk user ID (user_...) in accelerate_identities, exactly one active lab_memberships row, and a scoped role grant. Never provision by email alone or grant access automatically. Preview API access remains denied until isolated storage is available. Existing OIDC schema definitions are retained for migration compatibility, but custom login/callback/session issuance is disabled. Local demo is offline only. Production must remain protected by Vercel Authentication until real sign-in is verified. The unit and PostgreSQL suites inject a verified identity boundary; actual Clerk session verification must also be smoke-tested with the configured service.

## Operational diagnostics
Authenticated `/api/health` reports sanitized database, migration and provider-configuration health. Research mutations emit server-generated correlation IDs, elapsed time and append-only Accelerate audit events. No raw headers, credentials or payloads are included. Audit triggers reject UPDATE, DELETE and TRUNCATE (database owners retain administrative DDL capability). Audit storage failures return 503; a simulation may already have persisted, so inspect results before retrying. Paper execution and AI inference are disabled; cron is production-only and explicitly enabled. No external metrics collector is configured.
