# AI Trading Lab

AI Trading Lab teaches trading through a simulated practice account. Start with $100,000 in practice money, trade fictional shares, and learn how price changes affect your balance. Each practice round can be completed once and uses the same account. PostgreSQL saves guest practice progress. An HTTP-only cookie identifies the guest account without requiring sign-in. Research and internal paper simulation tools use the consolidated Accelerate SDK and are accessible separately from the practice experience at `/backtests`.

## Start

Use Node 24 for parity with CI. The local demo uses deterministic fixtures and an offline identity.

```sh
npm ci
npm test
npm run test:sdk
cp .env.example .env.local
npm run dev -- --hostname 127.0.0.1
```

Open http://localhost:3000. Run `npm run build` to verify production compilation. The hosted app uses Clerk sign-in and tenant grants. Keep Vercel Authentication enabled until hosted sign-in is verified.

## Available features

- Local browser research registry for three experimental rules and a matched-allocation buy-and-hold control.
- Alpaca IEX split-adjusted daily OHLCV, deterministic synthetic daily bars or supplied aligned JSON bars; minimum 202, maximum 5000 observations. Synthetic weekdays are not a real exchange calendar.
- 200-bar warmup, close-time signals, next-open execution, configurable capital and transaction cost, long-only whole shares, 10% maximum entry allocation, 20% cash reserve at entry. Position exposure can drift after entry. Mark-to-market final equity; open positions are not forcibly liquidated.
- Equity curve, trade journal, return, maximum drawdown, illustrative annualized Sharpe (252 days, zero risk-free rate). Hosted IEX and fixture results are price-only and do not account for survivorship. Imported research portfolios support explicit corporate actions and liquidity assumptions.
- Server-side demo authorization; the default endpoint is disabled unless explicitly enabled. There is no real user login.

Custom dataset format (provide at least 202 aligned, sorted rows in each array):

```json
{"bars":[{"date":"2024-01-02","open":100,"close":101}],"benchmark":[{"date":"2024-01-02","open":400,"close":402}]}
```

Use consistent split/dividend-adjustment conventions for open and close. The upload is processed in memory and is not persisted. The benchmark strategy uses the supplied benchmark series at the same allocation as the tested strategy; it is not a fully invested total-return SPY benchmark.

## SDK integration

The lockfile pins the published Accelerate and application dependencies. Imports use consolidated family subpaths.

| Capability | Current integration |
| --- | --- |
| `@accelerate/core/decimal` | Cash and fill accounting, explicit half-even rounding |
| `@accelerate/core/time` | Run timestamp |
| `@accelerate/identity/authorization` | Backend demo role and permission checks |
| `@accelerate/observability/logging` | Structured completion logging |
| `@accelerate/testing/fixtures` | Seeded synthetic data |
| `@accelerate/sdk` | Catalog dependency for future discovery |
| `@accelerate/data`, `@accelerate/messaging`, `@accelerate/ai` | Pinned for subsequent work; not yet used by runtime |

Domain tests use an independent integer-cent adapter. CI uses `npm ci`, tests the published SDK and a real PostgreSQL instance, and builds the production application.

## Remaining implementation (not implemented)

2. Add real authentication/OIDC, contextual authorization, service identities and hosted tenant isolation. Never use the demo role on a hosted service.
3. Neon persistence and migration orchestration using `@accelerate/data/postgres`, `@accelerate/data/migrations/postgres`; journal using `@accelerate/data/ledger/postgres`, time-series storage, provenance and experiments.
4. Durable research ingestion and scheduling using `@accelerate/messaging/workflows/postgres`, jobs, outbox, events, scheduler. Integrate `@accelerate/data/document-ingestion`, search, and provenance; validate current API signatures before coding.
5. AI research extraction using `@accelerate/ai/structured`, gateway, durable agents and PostgreSQL budgets, with source evidence and human approval. No model can execute trades.
6. Licensed historical market data and point-in-time security universe; corporate actions, trading calendar, validation of the original 60 strategy candidates, walk-forward validation and untouched holdout. Current rules are simplified experiments, not exact replications of the initial strategy specifications.
7. Persistent multi-asset portfolios, exact ledger reconciliation, portfolio risk limits, deterministic execution simulator and independent benchmarks. Then Alpaca paper-only adapter, idempotent order handling, emergency halt, reconciliation and integration tests. No live-trading capability.
8. Deploy web and worker separately after configuration, real authentication, isolation, migrations, persistence, operational checks and approved infrastructure. Vercel and Neon are intended targets, not provisioned resources.

## Alpaca Basic historical data

Set `ALPACA_API_KEY_ID` and `ALPACA_API_SECRET_KEY` server-side (Vercel sensitive variables or untracked local .env.local). Never commit credentials. The adapter uses `@accelerate/http/client`, `/resilience`, and `/rate-limit` with `/rate-limit/memory`. It fetches historical daily stock/ETF bars from the fixed Alpaca data host, using IEX and split adjustment only. Dividend returns are excluded. Requests cover the selected date range including the 200-session warmup; today is excluded. The adapter validates and aligns stock and benchmark dates strictly, fails rather than silently filling gaps, and never falls back to synthetic data on an Alpaca error. Pagination and response sizes are bounded. Rate limiting is per process; distributed rate limiting and durable historical storage remain future work. Paper trading endpoint configuration is reserved for future use; no orders are submitted. Provider attribution is returned with each result. Actual API entitlement, data quality and credentials must be verified in the hosted environment.

## PostgreSQL and migrations

Set production `DATABASE_URL` to the pooled Neon connection for the restricted `lab_runtime` role. Apply `scripts/runtime-grants.sql` as the migration owner after creating the role. The runtime role reads the migration journal and appends audit events. Apply additional runtime grants when a migration adds tables that the application uses. The practice experience requires the `lab-practice-accounts/1` migration and the corresponding runtime grants. For local database-backed practice, set `DATABASE_URL` and run with `LAB_LOCAL_DEMO` unset. Local offline demos and hosted previews use temporary practice progress.

Supply the direct `DATABASE_URL_UNPOOLED` connection for the migration owner from an operator environment. Run `npm run db:migrate -- --dry-run`, `npm run db:migrate`, then repeat the dry run to verify an empty plan. Preview persistence stays disabled and production connection variables belong only in their intended environment.

Accelerate manages the migration lock and checksums. Issue #3 recorded a repair to the original `lab-paper-books/1` and `lab-paper-fills/1` checksums after verifying the production schema against a clean SDK replay. The append-only event `migration-checksum-repair-issue-3` records both original checksums, their replacements and the source commit.

Historical IEX snapshots are content-addressed with split-adjusted OHLCV and source metadata. Hosted historical requests check coverage against the exchange calendar, including sessions absent from both the stock and benchmark. Identical queries reuse snapshots for 24 hours. Split corrections can produce new versions. Offline development retains deterministic fixtures.

## Durable research (v0.6.0)
Apply the workflow migration before using /research-jobs. The Accelerate durable runner checkpoints one asset per activity, stores content-addressed results and resumes after expiry. The protected demo UI can advance jobs manually. The authenticated cron endpoint is implemented but scheduling and CRON_SECRET are not configured; enable LAB_RESEARCH_CRON_ENABLED only after verifying isolation and provider quotas. No always-running worker is required. All jobs currently share the protected demo identity; production tenant isolation remains pending. No trading orders are supported.

## Scheduled research worker
The production cron runs daily at 03:00 UTC (Vercel Hobby-compatible cadence). Configure a cryptographically random CRON_SECRET as a production-only sensitive variable and LAB_RESEARCH_CRON_ENABLED=1 to activate. Each invocation advances at most two jobs by one activity each. Manual advancement remains available. Do not disable deployment protection. No brokerage execution. Higher-frequency scheduling requires confirming the team plan and consumption budget. A successful build alone does not verify scheduled delivery.

## Clerk access
Use the Vercel Marketplace Clerk integration or standard Clerk keys. The application accepts NEXT_PUBLIC_AUTHENTICATION_CLERK_PUBLISHABLE_KEY and AUTHENTICATION_CLERK_SECRET_KEY. Configure LAB_APP_URL to the canonical HTTPS origin. Clerk verifies user and live session status, and Accelerate enforces database-backed tenant permissions. Sign in at /sign-in. An operator must provision the exact Clerk user ID (user_...) in accelerate_identities, exactly one active lab_memberships row, and a scoped role grant. Never provision by email alone or grant access automatically. Preview API access remains denied until isolated storage is available. Existing OIDC schema definitions are retained for migration compatibility, but custom login/callback/session issuance is disabled. Local demo is offline only. Production must remain protected by Vercel Authentication until real sign-in is verified. The unit and PostgreSQL suites inject a verified identity boundary; actual Clerk session verification must also be smoke-tested with the configured service.

### Local role fixtures

Create an empty PostgreSQL database named `trading_lab_role_test` on loopback and run `npm run test:seed-roles` with `TEST_DATABASE_URL` set to that database. The command applies the current migrations and prints a stable identity for each active role in the isolated fixture tenant. Reapplication preserves existing grants and their audit records.

These fixture IDs are for tests that inject a verified identity, such as the PostgreSQL authorization suite. They have no passwords or Clerk login. The service fixture tests machine permissions. Hosted acceptance requires distinct enrolled Clerk identities for the independent operators.

### Unattended Clerk role tests

Use a separate Clerk development application with email enabled and an empty loopback PostgreSQL database named `trading_lab_role_test`. Set `CLERK_E2E_PUBLISHABLE_KEY`, `CLERK_E2E_SECRET_KEY`, `CLERK_E2E_FRONTEND_HOST` (the development Frontend API hostname), and `TEST_DATABASE_URL` through your local secret store. Install Chromium with `npx playwright install chromium`, then run `npm run test:clerk`.

To run the same checks without a workstation, store the two test keys as GitHub Actions secrets and the frontend hostname as an Actions variable under the names above. Run **Clerk role tests** from Actions on `main`. It provisions a fresh PostgreSQL service for the job.

The runner starts its own loopback app server, creates or reuses five tagged Clerk test users, and binds their roles to an isolated fixture tenant. The tests use distinct browser sessions and the real Clerk session verifier. The Service role remains covered by the database fixtures. The run contains no broker operations and does not replace production acceptance.



## Operational diagnostics
Authenticated `/api/health` reports sanitized database, migration and provider-configuration health. Research operations emit correlation IDs, elapsed time, and append-only Accelerate audit events. The SDK emits a counter, duration histogram and spans through OpenTelemetry when a provider is registered. Audit triggers reject UPDATE, DELETE and TRUNCATE. Audit storage failures return 503. Inspect persisted results before retrying. The market and research cron flags default to disabled and require production. External paper brokerage and AI inference remain disabled.

## Saved research and paper portfolios

Saved run history is tenant-scoped. Use the status filter and pagination in Batch Research to find a result and export its content-addressed JSON artifact. An export checks its hash before returning the stored data. Batch leaderboards group results by identical session dates, source, feed and adjustment. Each comparison uses the capital and transaction costs of its batch.

Internal paper proposals and executions both require fresh server-side quotes, a reconciled book, an open exchange session and a current risk baseline. Execution also requires independent approval. A risk administrator can halt the book and reverse the latest active fill using a reason. The correction appends an offsetting journal entry, preserves the original receipt and restores positions and cash in the same transaction.

The production market cron syncs up to two watchlist symbols per invocation. If coverage is incomplete, the worker keeps the existing checkpoint, logs a sanitized failure code, and retries that range on a later run.

### Portfolio equity and audit history

Risk administrators can record a valuation during a trusted exchange session. Each append-only sample stores current ledger cash, market value and quote timestamps for the holdings, and a SPY midpoint when available. The dashboard labels stale snapshots and changes in holdings since the last sample. The SPY comparison uses matched samples and excludes dividends. Valuation history begins with the first recorded mark and has no fabricated backfill. The journal filter also scopes the downloaded activity. Apply the valuation migration and rerun the runtime grants before deploying this dashboard.

### SDK boundaries and offline mode

Run `npm run check:architecture` to validate pinned family imports against the published SDK catalog and package exports. The gate also restricts the pure strategy, accounting, and risk modules to imports from other pure modules. Pass pricing and accounting dependencies at the call boundary. The catalog identifies installed entry points. Project discovery and scoped feature-flag edits are available through Accelerate's source checkout under `tools/operations`. The published SDK does not install that agent CLI.

Start with `LAB_LOCAL_DEMO=1 npm run dev` for local deterministic fixtures and uploaded datasets. The research page at `/backtests` defaults to the fixture and omits provider-backed actions in this mode. The server denies Alpaca requests from the offline identity. Unset the flag for normal signed-in operation.

### Point-in-time portfolio research

Use **Import point-in-time dataset** in Shared-capital portfolio. Offline mode supports this workflow without Alpaca or a database. Signed-in runs save the normalized dataset, its hash, strategy versions, execution assumptions, order attempts and accounting events in the tenant-scoped run export.

| Dataset field | Required content |
| --- | --- |
| `version`, `adjustment`, `benchmarkAdjustment`, `benchmarkSymbol` | `1`, `"raw"`, `"split"`, and the benchmark ticker. The benchmark remains a price series. |
| `provenance` | Source identifier, calendar identifier and ISO UTC `asOf` timestamp. |
| `sessions`, `benchmark` | Ordered exchange sessions with date and UTC open/close. Benchmark opening and closing prices cover the same dates. Supply at least 202 completed sessions. |
| `securities` | Up to eight stable IDs, `listedOn`, optional exclusive `delistedOn`, raw daily bars with integer volume, dated `symbols` and `membership`, and an `actions` array. |
| History entries | `from` and `knownOn`, plus `until` and `endKnownOn` for closed intervals. Symbol entries also carry `symbol`. Dates use YYYY-MM-DD. |
| Action entries | Stable `id`, `type`, effective `date` and `knownOn`. Splits use integer `numerator` and `denominator`. Cash dividends use per-share USD `amount` and `payOn`. |

The simulator uses the supplied exchange calendar, validates bar coverage for eligible securities, and computes each signal from completed observations available at that close. Date-only publication information becomes usable at the close of its stated date. It adjusts prior prices for effective splits when computing signals, and uses raw prices and whole shares for execution. A cash dividend becomes a receivable at its ex-date and spendable cash at the first supplied session on or after its payment date. Runs fail closed when a held security lacks a bar, a split would create a fractional entitlement, or simultaneous actions leave the entitlement basis ambiguous.

Orders get a single attempt at the next opening price. Spread and adverse slippage adjust that price, commissions are charged per executed order, and an optional participation limit uses the prior session's volume. An unfilled remainder expires. This deliberately avoids using the current day's volume to size an opening fill or inferring the order in which daily high and low prices were reached.

Hosted Alpaca IEX results continue to use split-adjusted quotes and a fixed, user-selected universe. The application does not use IEX availability or the current asset list as evidence of historical universe membership, publication timing, delisting proceeds, or a total-return benchmark. Alpaca documents corporate-action processing delays and supports several bar adjustment modes. Use a separately sourced point-in-time export when the research needs those fields, and only upload data you are entitled to use. [Alpaca corporate actions](https://docs.alpaca.markets/us/reference/corporateactions-1) · [Alpaca historical bars](https://docs.alpaca.markets/us/v1.1/reference/stockbars)

### Portfolio controls and validation experiments

The shared-capital report compares identical sessions against a fully invested benchmark, a daily exposure-matched benchmark, cash, and a seeded random control. The exposure control only uses the strategy's previous close weight and trades at the next open. Reference trades model whole shares, slippage, spread and commissions. Their liquidity is unmodeled. The random control uses the same universe, sizing, cash reserve, and volume checks as the strategy. Benchmark alpha and beta are unavailable for unmatched dates or zero benchmark variance. Expectancy is realized profit or loss per sell fill. The chart and controls report exposure and paid commissions alongside returns.

Hosted SPY is price-only. To compare a supplied total-return benchmark, declare `benchmarkAdjustment: "total-return"` and provide its name or source in `provenance.benchmarkSource`. The reference simulation uses the supplied index levels. It does not establish an executable market price for those levels.

Validation freezes the dataset, strategy versions, configuration, seed, and deployment commit when available. Training sessions provide preceding history, and each validation window begins flat. The engine ranks candidates by mean validation return, tests wider spreads and smaller allocation on validation windows, and then evaluates only the selected baseline on the untouched holdout. The main chart shows the first validation window. A validation experiment with insufficient sessions or simulation failures remains exportable when its input is accepted. Hosted records include an Accelerate experiment specification and a tenant-scoped provenance entry, with the market input required to replay the result. An interrupted request before a saved report has no resumable experiment. Separate exploratory runs remain available and should not be used to tune a published holdout.

### Durable portfolio runs and replay

Signed-in researchers can queue shared-capital runs from the portfolio page for IEX queries or imported datasets. Use **View job and advance** to monitor the run, advance up to two activities per request, or request cancellation. The protected research cron also advances up to two jobs per invocation when enabled. The existing independent research-job submission remains available.

Accelerate workflows cap each run at two concurrent activities. Provider jobs checkpoint individual symbol snapshots before freezing a matched benchmark and the portfolio inputs. Strategy results are computed separately and assembled in their original order. The tenant-scoped result becomes visible only once the workflow records completion. Cancellation stops new claims while active leases settle, and keeps any unpublished result private.

Use **Replay saved inputs** to create a new job from a compatible completed run. Replay uses the saved bars, benchmark, seed, execution settings, and strategy versions without requesting current data. A normal synchronous portfolio run now retains provider inputs for replay too. The replay job and its export retain the original run ID. Chronological experiments use the separate validation path, so splitting strategy work across workers cannot expose additional holdouts.

### Private market watch and ingestion health

In a signed-in production session, open `/market` and search by exact ticker. The read-only Alpaca paper asset directory verifies active listed US equities and ETFs. The result shows the latest available split-adjusted IEX daily close, its exchange-session timestamp, around one month of closes and any missing sessions. The view labels historical and stale daily prices and does not expose a public data feed or bulk export. A private watchlist holds up to 25 symbols per tenant membership and does not enroll symbols in shared ingestion.

Apply `lab-market-watchlists/1` with the existing migration operator, then apply the restricted grants in `scripts/runtime-grants.sql`. Shared ingestion shows the latest sanitized failure alongside the prior successful checkpoint. On production, use the scheduled path in Vercel and confirm both request logs and persisted `last_attempt` / `last_success` for AAPL and SPY. A 403 without a bearer credential only verifies the route guard.

### Research source registry

Open `/research-sources` in a signed-in production session. Research readers can search the tenant corpus and inspect immutable source versions. Strategy reviewers can import permitted plain text with its canonical HTTPS source and category (Reddit, academic, SEC, news, or other). Use an excerpt or document you have permission to store. The URL is a provenance reference and the application does not retrieve it. The import records server retrieval time, raw and normalized hashes, and normalized text offsets measured in UTF-16 code units, with an exclusive end offset.

Imports are idempotent per tenant, URL and raw content. Changed content becomes a separate version. The application stores a maximum of 250 versions per tenant and 64 KiB per version. Imports use the published Accelerate document, provenance and PostgreSQL search APIs. Search and the source page render imported text as data. No model, automated provider scraping or brokerage tools are involved. Apply `lab-research-sources/1` and the matching restricted runtime grants before deploying.

### AI research drafting budget

Production drafting starts disabled. After explicit approval for model spend, an operator can define a UTC monthly application budget with `npm run research:budget -- define YYYY-MM LIMIT_MICRODOLLARS` using direct migration credentials. Use `report YYYY-MM` to inspect held, spent and available microdollars. The runtime can reserve and settle credit but cannot provision or raise budgets. Limits do not roll over.

Before enabling `LAB_RESEARCH_AI_ENABLED`, provide a production-only `LAB_RESEARCH_OPENAI_KEY` plus a dated price version and conservative input and output rates in USD microdollars per million tokens for the pinned `gpt-4.1-mini-2025-04-14` snapshot. Verify the account rates and provider-side limits at activation. A missing or exhausted budget blocks requests before they reach the provider. Each billed attempt or schema repair gets its own reservation; missing usage or an ambiguous provider failure holds the estimate for operator reconciliation. Review the provider receipts before settling an uncertain reservation. There is no scheduled inference or automatic spend.

Authorized reviewers can draft from one saved passage at a time. Results preserve the source hashes, an exact quoted excerpt with character offsets, prompt and schema versions, and per-run usage accounting. Drafts remain unreviewed research evidence. The generator supplies no tools, orders, or brokerage credentials. CI evaluates deterministic responses without a paid provider.

### Durable draft review

When production drafting is enabled and the monthly cap is funded, eligible reviewers can queue a saved passage from the research sources page. Jobs are tenant-scoped and idempotent for the source, passage and pinned prompt/model/pricing version. Use **Advance job** to run an activity immediately, or the existing protected research worker can advance queued jobs. A waiting review does not consume scheduler capacity.

Generation checkpoints the saved draft ID. A restarted worker reuses the saved draft and budget reservations. An ambiguous paid attempt is blocked for reconciliation and is not sent to the provider again. A different reviewer must approve or reject a candidate with a reason. Review decisions are append-only. Approval is for research only and creates no strategy promotion or order. Apply `lab-research-draft-review/1` and matching runtime grants before deploying.

### Weekly source discovery

Research reviewers can open `/research-discovery` to choose a Crossref topic and a weekly day at 03:00 UTC. Automatic dispatch requires both `LAB_RESEARCH_CRON_ENABLED=1` and `LAB_RESEARCH_DISCOVERY_ENABLED=1` in production, plus an active tenant schedule. These settings reuse the existing Vercel research cron and SDK PostgreSQL scheduler. Late deliveries within three days can dispatch. Pause the schedule to stop dispatching new scheduled searches. Dispatched searches recheck the setting before calling the provider.

Reviewers can queue and advance a manual search independently of the automatic schedule. Each search checks up to ten Crossref metadata records for the seven completed UTC days preceding its slot. Manual runs use the preceding full calendar week and deduplicate repeat requests for that schedule and week. The application stores titles, canonical DOI links and retrieval timestamps. It does not fetch article text or run inference. Search topics go to Crossref.

The run history shows the number of new candidates. The review queue is the in-app notification and shows the total waiting for a decision. DOI deduplication is tenant-scoped and preserves prior decisions across runs. Accept or dismiss each lead with a reason. Accepting a lead leaves document import and strategy approval as separate actions. Apply both the published scheduler migration and `lab-source-discovery/1` before deploying.

[Crossref REST API](https://www.crossref.org/documentation/retrieve-metadata/rest-api/)

### Daily report inbox

Signed-in research readers can choose their report topics on `/reports`. Preferences are private and initially off. Opting in queues a digest for the previous completed UTC day on the existing protected research cron. Each invocation queues and delivers at most 20 digests; longer queues are served oldest first. The inbox shows delivery attempts and terminal failures. Delivery is in-app and sends no email or external webhook.

Reports use persisted workflow outcomes, discovered leads, approved drafts, paper valuations and paper risk events. Portfolio totals use the latest saved marks before the cutoff, show how many portfolios were marked during the day, and show equity changes for portfolios with comparable prior observations. Missing marks stay unavailable. Risk reports include counts without raw order payloads, credentials, or audit reasons.

Apply `accelerate-outbox/1` and `lab-daily-reports/1` and then their restricted runtime grants. The Accelerate outbox uses a unique delivery per member and date. A delivery receipt and inbox update commit together. Changed preferences or revoked membership suppress a pending report.

### Production release gate

See the [production verification and recovery runbook](docs/release-runbook.md) for the authenticated smoke, deployment settings, credential separation and restore evidence. The operator-only `/api/diagnostics/release` reports sanitized readiness checks.

### Alpaca paper broker boundary

The application defaults to internal simulation. The operator-only `/api/diagnostics/paper` can verify a configured dedicated paper account when `LAB_PAPER_DIAGNOSTICS_ENABLED=1` in production. This check uses only the paper account GET endpoint and can run with both broker dispatch flags off. Do not activate external execution until broker-to-portfolio mapping, risk rechecks, fill reconciliation, cancellation recovery and sandbox checks are complete.

The adapter accepts whole-share day limit orders only. Its endpoint is pinned to `https://paper-api.alpaca.markets`, redirects are rejected, and every operation verifies the dedicated paper account using the server-side `ALPACA_API_KEY_ID` and `ALPACA_API_SECRET_KEY` pair configured for that paper account. The server derives the stable client order ID from the internal book and order identities. Before a first submit, the adapter commits a permanent intent and an Accelerate idempotency claim. Concurrent, interrupted, expired and conflicting requests cannot issue a second POST. Uncertain outcomes require reconciliation by client order ID. A successful cancellation request is distinct from confirmation that the order is cancelled. No external fill is posted to the local ledger by this adapter.

[Alpaca client order lookup](https://docs.alpaca.markets/us/reference/getorderbyclientorderid) · [Alpaca paper trading](https://docs.alpaca.markets/us/docs/paper-trading)

### Read-only paper account reconciliation

If `ALPACA_PAPER_ACCOUNT_ID` already holds the paper account number, a signed-in risk administrator can open `/api/diagnostics/paper?resolveAccountId=1` on production to retrieve the UUID. The lookup requires the account number returned by the paper API to match the configured number. Replace the configured number with that UUID and redeploy to run normal verification.

To prepare a clean sandbox portfolio, a risk administrator in the tenant named by `LAB_PAPER_PREFLIGHT_TENANT_ID` can open `/api/diagnostics/paper?preflight=1`. The read-only preflight verifies the configured account and reports USD cash and the counts of positions and open orders. Create a halted portfolio with the reported opening cash only when both counts are zero and the preflight reports ready.

An operator can map one dedicated Alpaca paper account to one halted portfolio using `npm run paper:map -- TENANT_ID BOOK_UUID` from the migration environment, with `ALPACA_PAPER_ACCOUNT_ID` supplied privately. A mapping is exclusive across tenants. Hosted runtime credentials can read the mapping and append reconciliation receipts but cannot create or change mappings. Apply `lab-paper-broker-reconciliation/1` and its runtime grants first.

The risk administrator's broker check uses the separate production-only `LAB_PAPER_RECONCILIATION_ENABLED=1` flag and the configured Alpaca credential pair. It has only read access to the broker adapter. The account must match the mapping before balances are fetched. Cash and whole-share long equity quantities are compared to the local ledger. Unsupported precision, open orders, missing snapshots and unexplained variances keep the book halted. Reviewing a match never releases the halt. Mapped books cannot resume the internal simulator while the external fill and cancellation flows are unfinished. The review stores a reason code and time, without broker credentials, raw response contents or ledger postings.

### Recovering already-submitted paper orders

When the separately gated paper observer is available, a risk administrator can link an approved order by its internal ID and record observed fills from the broker reconciliation panel. Linking requires the existing mapped account, an independent approval, a recorded submission intent and a matching broker client order ID, symbol, side, quantity and limit. The read-only broker adapter looks up account activities and the corresponding order. The hosted panel creates no orders and sends no cancellation requests.

Posting checks the complete cumulative quantity through the latest broker order observation. The current boundary supports up to 24 whole-share, exact-cent fill activities per order, with zero paper fees. Fractions, sub-cent prices, changed activity IDs, outside-limit prices and incomplete history fail closed. Valid broker executions post atomically to the existing paper ledger while the book stays halted. Each source activity maps to one immutable receipt. Broker executions require a broker-side correction rather than the simulator's journal reversal.

The internal cancellation coordinator records a durable intent before asking the paper adapter to cancel. After an ambiguous response, recovery polls the original order and does not repeat DELETE. An acknowledged cancellation is pending until a terminal broker state is observed. The coordinator awaits a hosted execution workflow and live sandbox verification before activation. Apply `lab-paper-broker-fills/1` with the restricted grants before deploying.

### Hosted paper dispatch workflow

External paper order submission and reconciliation are separately gated. The dispatch controls appear only for mapped portfolios with both production flags explicitly enabled and the Alpaca key pair and paper account ID configured. A risk administrator must arm a halted mapped portfolio after exact broker reconciliation. An independently approved order can then be queued and advanced by a paper trader. Mapped books remain blocked from the internal simulator.

Each workflow reserves the portfolio for one order. Before a first submission it rechecks independent approval, current broker holdings and cash, open orders, completed local reconciliation, the exchange session, fresh quotes, limit price, and current risk limits. The book is halted when a submission is attempted. A recovered durable intent is polled by client order ID without another submission. Polls post verified executions, and release the outstanding-order reservation only after a terminal broker status and exact reconciliation. Open or unexplained orders leave the portfolio halted. A risk administrator may request cancellation of a linked order through the durable cancellation coordinator.

The existing research cron polls previously submitted jobs when both broker flags are enabled. It does not place new orders. Advance queued submissions during regular exchange hours from the authorized panel. Apply `lab-paper-dispatch/1` and its runtime grants before deployment. Keep both flags disabled until live Alpaca paper sandbox checks, credentials, and explicit operational activation are approved.

### Scheduled strategy evaluation

A signed-in strategy reviewer can configure a watched symbol, a separate watched benchmark, and one approved strategy version under `/scheduled-evaluations`. Both symbols must have persisted split-adjusted IEX data through the most recent completed session supported by the stored exchange calendar. Each session and configuration share one durable job across manual and automatic dispatch.

The worker pins the session cutoff, strategy definition hash and historical dataset. It evaluates the fixed rule with the same chronological validation and separate holdout used by comparative evaluations. Another worker can resume from the saved dataset without a provider request. Retiring a version prevents publication of in-progress evidence. Disable the schedule to stop new automatic jobs. Existing evidence remains available.

Automatic dispatch requires both `LAB_RESEARCH_CRON_ENABLED=1` and `LAB_SCHEDULED_EVALUATIONS_ENABLED=1` in production, plus an enabled tenant configuration. The existing research cron queues at most four tenant evaluations per invocation. It does not place orders. The workflow generates research evidence only. Apply `lab-scheduled-evaluations/1` and the restricted runtime grant before deploying.

### End-of-day paper portfolio valuation

A risk administrator can opt an internal simulated portfolio in from `/paper-books`.
Production requires `LAB_PAPER_CLOSE_VALUATIONS_ENABLED=1` and the existing research
cron settings. Each tick attempts at most four eligible books for the latest settled
exchange session. It skips holidays, uses the calendar's actual closing time on short
sessions, and retries missing data for that session on a subsequent tick. Broker-mapped
books are excluded pending verification of broker fill completeness.

Closing equity uses the ledger's cash and whole-share positions as of the close, with
the last available raw Alpaca IEX minute close from the final 30 minutes of regular
trading. Missing prices for held symbols defer publication. The immutable point records
its timestamps and price source, shares the portfolio history and export, and leaves
intraday risk marks alone. Apply `lab-paper-close-valuations/1` before deployment.

### Durable incremental ingestion

The signed market cron starts one Accelerate workflow for the UTC cutoff date, with
at most two watched symbols. The workflow pins the cutoff and the starting checkpoints.
After an interrupted or incomplete batch, the next market trigger or the research cron
can resume it. A resumed batch skips symbols whose checkpoints already advanced.
The market dashboard shows sanitized provider or coverage failures. For verification,
match the cron audit event to the persisted workflow, its history and the market checkpoints.

### Scheduled paper signal review

Scheduled evaluations save a versioned close-time signal alongside the pinned
research evidence. The signal reports the flat and holding price-rule decisions.
Holding-age exits stay with the simulator's own position lifecycle. A paper trader
can open an actionable evaluation, select an internal portfolio and enter a
quantity and limit price. One proposal is allowed per book, symbol and signal
session. The next exchange session, current position and strategy approval are
checked at proposal and simulation time. Independent approval, reconciliation,
fresh quotes and deterministic execution risk checks still apply. Signal-linked
orders are excluded from broker dispatch. Existing evaluation artifacts remain
readable and require a new scheduled evaluation to include signal information.

## Multi-asset practice

The Markets page uses one guest practice account for stocks, BTC/USD, ETH/USD, and fractional interests in the curated property catalog. All trades are simulated. New accounts receive $100,000 once. Existing accounts keep their original balance and lesson progress, including accounts that began with $10,000.

Apply the practice migrations and runtime grants before deploying. Enable order entry for verified asset classes through the server-only `LAB_PRACTICE_TRADING` comma-separated setting (`stock,crypto,property`). Alpaca data credentials supply equity and crypto prices. Create an API key in the [RentCast API dashboard](https://app.rentcast.io/app/api) and set it as the Production secret `RENTCAST_API_KEY` in the Trading Lab Vercel project. Verify both property pages show a current RentCast estimate before enabling property order entry. The application records the time each estimate was retrieved, refreshes it on demand after 48 hours, and pauses fills after three days without a successful refresh. Recorded sales are cached for 30 days and shown separately from estimates. Trading Lab caps RentCast calls at 50 in any 31 days and allows at most one attempt per property and endpoint every six hours. Stock and crypto order entry requires a quote up to 30 seconds old. Production fills use zero simulated commission and a 0.5% re-confirmation tolerance. Closing a position whose proceeds round below one cent may return zero cents.

Local demo and Vercel preview use dated sample data and a temporary practice account. Hosted orders and holdings use PostgreSQL. Removing an asset class from the flag pauses its order entry while preserving its holdings and receipts.
